import { execFile } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { cp, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  CompanyProfile,
  ProblemManifest,
  type Difficulty,
  type GenerateEvent,
  type GenerateStep,
  type GeneratorLanguage,
  type OfferSummary,
  type SizeTarget,
} from '@codespar/shared';
import { stringify as toYaml } from 'yaml';
import type { LlmProvider } from '../llm/provider.js';
import { docker } from '../problems/docker.js';
import { REPO_ROOT } from '../problems/loader.js';
import { validateProblem, type ValidationReport } from '../problems/validate.js';
import { briefLeaks, briefStructureIssues, normalizeBrief } from './brief.js';
import {
  bugTarget,
  calibrate,
  calibrationAdvice,
  designSizeIssues,
  seniorityLevel,
  sizeTarget,
} from './calibration.js';
import {
  CompanyResearch,
  companyNameTokens,
  designIssues,
  designNameIssues,
  MAX_BUGS,
  OfferAnalysis,
  ProblemDesign,
  realNamesIn,
} from './design.js';
import {
  extractJson,
  formatFileBlocks,
  parseFileBlocks,
  safeRelPath,
  type FileMap,
} from './fileBlocks.js';
import { generateLockfile } from './lockfile.js';
import { loadOffer } from './offer.js';
import * as prompts from './prompts.js';
import { companyProfile, gatherCompanySources, type ResearchOptions } from './research.js';
import { TEMPLATES, templatePaths, type LanguageTemplate } from './templates.js';

const execFileAsync = promisify(execFile);

/** Distributes Omit over the union so each event keeps its own fields. */
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
export type GenerateEventInput = DistributiveOmit<GenerateEvent, 'at'>;

/** Error whose message is safe to show to the user (no model output, no hidden data). */
export class GeneratorError extends Error {}

export interface GenerateOptions {
  offer: { url?: string; text?: string; file?: string };
  language?: GeneratorLanguage;
  difficulty?: Difficulty;
  durationMinutes?: number;
  provider: LlmProvider;
  /** Spoiler-free progress (see GenerateEvent). */
  emit: (event: GenerateEventInput) => void;
  /** Repo root: run logs go to `<root>/data/generator/<runId>/`, problems to `data/problems/`. */
  root?: string;
  /** Ids already taken (seed problems): the saved slug gets a suffix on collision. */
  reservedIds?: Set<string>;
  maxRounds?: number;
  validate?: (problemDir: string, log: (line: string) => void) => Promise<ValidationReport>;
  signal?: AbortSignal;
  /** Company research options (fetcher, bounds); `false` skips the step (offer only). */
  research?: Omit<ResearchOptions, 'signal'> | false;
  /** Lockfile resolver (default: `generateLockfile`, in Docker with network). */
  lockfile?: typeof generateLockfile;
}

export interface GenerateResult {
  valid: boolean;
  rounds: number;
  title: string;
  language: GeneratorLanguage;
  /** Saved problem id (valid only). */
  problemId?: string;
  /** Server-side run folder (hidden log + last package). */
  runDir: string;
}

/** In-memory package being generated (HIDDEN content). */
export interface PackageState {
  design: ProblemDesign;
  template: LanguageTemplate;
  difficulty: Difficulty;
  durationMinutes: number;
  /** Correct final codebase (workspace paths), incl. visible tests + template files. */
  reference: FileMap;
  /** Starting-workspace overrides: content, or null = file absent. */
  buggy: Map<string, string | null>;
  /** Hidden tests, paths relative to hidden/tests/. */
  hidden: FileMap;
  brief: string;
  notes: string;
}

/** Docs step attempts (brief structure + leak checks, see brief.ts). */
const BRIEF_ATTEMPTS = 3;

const GIVEAWAY = /\b(BUG|FIXME|planted|intentional(ly)?|deliberate(ly)?)\b|\bbug\b/;

export async function generateProblem(opts: GenerateOptions): Promise<GenerateResult> {
  const root = opts.root ?? REPO_ROOT;
  const maxRounds = opts.maxRounds ?? 4;
  const runId = `${new Date().toISOString().replace(/[:.]/g, '-')}-${randomBytes(3).toString('hex')}`;
  const runDir = path.join(root, 'data', 'generator', runId);
  await mkdir(runDir, { recursive: true });
  const logFile = path.join(runDir, 'log.txt');
  // Hidden, detailed log (model replies, test output). Never streamed to the user.
  // Synchronous so the last lines survive a CLI exiting right after a failure.
  const log = (line: string) => {
    try {
      appendFileSync(logFile, `${new Date().toISOString()} ${line}\n`);
    } catch {
      // logging must never break generation
    }
  };
  let callNo = 0;

  // Size target (seniority × duration); known once the offer is analysed.
  const sized: { target?: SizeTarget } = {};

  const ask = async (name: string, prompt: string, maxTokens = 64_000): Promise<string> => {
    opts.signal?.throwIfAborted();
    const n = String(++callNo).padStart(2, '0');
    await writeFile(path.join(runDir, `${n}-${name}.prompt.txt`), prompt);
    const started = Date.now();
    const reply = await opts.provider.complete({
      system: prompts.system(sized.target),
      prompt,
      maxTokens,
      signal: opts.signal,
    });
    await writeFile(path.join(runDir, `${n}-${name}.reply.txt`), reply);
    log(`${name}: ${reply.length} chars in ${Math.round((Date.now() - started) / 1000)}s`);
    return reply;
  };

  const askJson = async <T>(name: string, prompt: string, parse: (v: unknown) => T): Promise<T> => {
    let lastErr = '';
    for (let attempt = 0; attempt < 2; attempt++) {
      const p =
        attempt === 0
          ? prompt
          : `${prompt}\n\nYour previous reply was invalid (${lastErr}). Reply with the JSON object only.`;
      const reply = await ask(name, p, 16_000);
      try {
        return parse(extractJson(reply));
      } catch (err) {
        lastErr = err instanceof Error ? err.message.slice(0, 2000) : String(err);
        log(`${name}: invalid JSON reply: ${lastErr}`);
      }
    }
    throw new GeneratorError(`the model returned an invalid ${name} twice`);
  };

  const step = async <T>(
    name: GenerateStep,
    fn: () => Promise<T>,
    done?: (v: T) => string | undefined,
    round?: number,
  ): Promise<T> => {
    opts.emit({ type: 'step', step: name, status: 'started', ...(round ? { round } : {}) });
    try {
      const v = await fn();
      const message = done?.(v);
      opts.emit({
        type: 'step',
        step: name,
        status: 'done',
        ...(message ? { message } : {}),
        ...(round ? { round } : {}),
      });
      return v;
    } catch (err) {
      log(
        `step ${name} failed: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`,
      );
      opts.emit({ type: 'step', step: name, status: 'failed', ...(round ? { round } : {}) });
      throw err;
    }
  };

  /**
   * Company research (research.ts): public pages → model summary → public profile. Emits its
   * own step events: a failure is reported as "done · … using the offer only", never as a
   * failed step, because the pipeline goes on without it.
   */
  const researchCompany = async (
    analysis: OfferAnalysis,
  ): Promise<{ profile: CompanyProfile; domain?: { name: string; why: string } } | null> => {
    if (opts.research === false) return null;
    const name = analysis.company.trim().slice(0, 80);
    const skip = (why: string) => {
      opts.emit({
        type: 'step',
        step: 'research',
        status: 'done',
        message: `${why}, using the offer only`,
      });
      return null;
    };
    if (!name || /^unknown$/i.test(name)) {
      opts.emit({ type: 'step', step: 'research', status: 'started' });
      return skip('company name unknown');
    }
    opts.emit({
      type: 'step',
      step: 'research',
      status: 'started',
      message: `Researching ${name}…`,
    });
    try {
      const sources = await gatherCompanySources(
        { analysis, offerText: offer, offerUrl: opts.offer.url },
        { ...opts.research, signal: opts.signal },
      );
      for (const e of sources.errors) log(`research: ${e}`);
      await writeFile(path.join(runDir, 'research.json'), JSON.stringify(sources, null, 2));
      if (sources.pages.length === 0) return skip('no public pages found');
      const research = await askJson(
        'research',
        prompts.researchPrompt(analysis, sources.pages),
        (v) => CompanyResearch.parse(v),
      );
      const profile = CompanyProfile.parse(companyProfile(name, research, sources));
      opts.emit({ type: 'company', profile });
      const site = sources.pages.filter((p) => p.kind === 'site').length;
      const searched = sources.pages.some((p) => p.kind === 'search');
      opts.emit({
        type: 'step',
        step: 'research',
        status: 'done',
        message: [
          `${site} page${site === 1 ? '' : 's'} read`,
          sources.website && new URL(sources.website).hostname,
          searched && 'web search',
        ]
          .filter(Boolean)
          .join(' · '),
      });
      const domain =
        research.chosen_domain?.name && research.chosen_domain.why
          ? research.chosen_domain
          : undefined;
      return { profile, ...(domain ? { domain } : {}) };
    } catch (err) {
      opts.signal?.throwIfAborted();
      log(`research failed: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
      return skip('research failed');
    }
  };

  // 1. Offer.
  const offer = await step(
    'offer',
    async () => {
      try {
        return await loadOffer(opts.offer, opts.signal);
      } catch (err) {
        throw new GeneratorError(err instanceof Error ? err.message : String(err));
      }
    },
    (t) => `${t.length} characters of job offer`,
  );
  await writeFile(path.join(runDir, 'offer.txt'), offer);
  const prefs: prompts.Prefs = {
    language: opts.language,
    difficulty: opts.difficulty,
    durationMinutes: opts.durationMinutes,
  };

  // 2. Company, product, stack, seniority → mini-domain.
  const analysis = await step('analyze', () =>
    askJson('analyze', prompts.analyzePrompt(offer, prefs), (v) => OfferAnalysis.parse(v)),
  );
  if (opts.language) analysis.language = opts.language;
  const template = TEMPLATES[analysis.language];
  const offerSummary: OfferSummary = {
    company: analysis.company.slice(0, 120),
    product: analysis.product.slice(0, 200),
    stack: analysis.stack.slice(0, 12).map((s) => s.slice(0, 40)),
    seniority: analysis.seniority.slice(0, 80),
    domain: analysis.chosen_domain.name.slice(0, 120),
    language: analysis.language,
  };
  opts.emit({ type: 'offer', offer: offerSummary });

  // 2b. Company research (website, search, careers/engineering pages) → public profile.
  // Never fatal: any failure falls back to the offer only.
  const company = await researchCompany(analysis);
  if (company?.domain) {
    analysis.chosen_domain = company.domain;
    opts.emit({
      type: 'offer',
      offer: { ...offerSummary, domain: company.domain.name.slice(0, 120) },
    });
  }

  const durationMinutes = opts.durationMinutes ?? 50;
  const level = seniorityLevel(analysis.seniority);
  const sizeGoal = sizeTarget(level, durationMinutes);
  sized.target = sizeGoal;
  log(`size target (${level}, ${durationMinutes} min): ${JSON.stringify(sizeGoal)}`);

  const expectedBugs = bugTarget(durationMinutes);
  const realNames = companyNameTokens(analysis.company);

  // 3. Design (hidden): bugs, feature, file plan. Hard calibration gate (1–2 bugs, feature) and
  // soft gates (bug count for the duration, file plan vs target, fictional names): one retry
  // with feedback, then the design is accepted.
  const design = await step(
    'design',
    async () => {
      let feedback: string | undefined;
      for (let attempt = 0; attempt < 2; attempt++) {
        const d = await askJson(
          'design',
          prompts.designPrompt(
            offer,
            analysis,
            template,
            prefs,
            sizeGoal,
            feedback,
            company?.profile,
          ),
          (v) => ProblemDesign.parse(v),
        );
        const issues = designIssues(d);
        const soft = [
          ...(d.bugs.length !== expectedBugs
            ? [
                `plan exactly ${expectedBugs} bug${expectedBugs === 1 ? '' : 's'} for ${durationMinutes} minutes (got ${d.bugs.length})`,
              ]
            : []),
          ...designSizeIssues(d, template.codeExtensions, sizeGoal),
          ...designNameIssues(d, analysis.company),
        ];
        if (issues.length === 0 && (soft.length === 0 || attempt === 1)) {
          if (soft.length) log(`design accepted with soft issues: ${soft.join('; ')}`);
          return d;
        }
        feedback = [...issues, ...soft].join('; ');
        log(`design rejected: ${feedback}`);
      }
      throw new GeneratorError(
        `the design did not meet the calibration rules (1–${MAX_BUGS} bugs of different kinds, 1 feature)`,
      );
    },
    (d) => `${d.files.length} files planned`,
  );
  if (template.language === 'typescript') design.package_name = 'app';
  const difficulty: Difficulty =
    opts.difficulty ?? (/senior|staff|lead/i.test(analysis.seniority) ? 'medium' : 'easy');

  const owned = templatePaths(template, design.slug, design.package_name);
  const keepWorkspacePath = (rel: string) =>
    !owned.has(rel) &&
    !rel.startsWith('hidden/') &&
    !rel.startsWith(`${template.hiddenTestsDest}/`);

  // 4. Reference implementation (correct code + feature) + visible tests.
  const reference = await step(
    'reference',
    async () => {
      const { files } = parseFileBlocks(
        await ask('reference', prompts.referencePrompt(design, template)),
      );
      const ref: FileMap = new Map([...files].filter(([rel]) => keepWorkspacePath(rel)));
      if (ref.size < 3) throw new GeneratorError('the model did not return a codebase');
      const fixed = template.workspaceFiles(design.slug, design.package_name);
      for (const [rel, content] of Object.entries(fixed)) {
        if (!ref.has(rel) || owned.has(rel)) ref.set(rel, content);
      }
      // Pinned dependency versions (the manifest is template-owned, so this is done once).
      if (template.lockfile) {
        try {
          ref.set(
            template.lockfile.file,
            await (opts.lockfile ?? generateLockfile)(template, fixed, opts.signal),
          );
        } catch (err) {
          opts.signal?.throwIfAborted();
          log(`lockfile: ${err instanceof Error ? err.message : String(err)}`);
          throw new GeneratorError(
            `could not resolve the ${template.language} dependencies into ${template.lockfile.file} (Docker with network access is needed)`,
          );
        }
      }
      return ref;
    },
    (r) => `${r.size} files`,
  );
  const referenceText = () => formatFileBlocks([...reference].filter(([rel]) => !owned.has(rel)));

  // 5. Hidden tests.
  const hidden = await step(
    'hidden-tests',
    async () => {
      const { files } = parseFileBlocks(
        await ask('hidden-tests', prompts.hiddenTestsPrompt(design, template, referenceText())),
      );
      const h: FileMap = new Map();
      for (const [rel, content] of files) {
        const sub = rel
          .replace(/^hidden\/tests\//, '')
          .replace(new RegExp(`^${template.hiddenTestsDest}/`), '');
        h.set(safeRelPath(sub), content);
      }
      if (h.size === 0) throw new GeneratorError('the model did not return hidden tests');
      return h;
    },
    (h) => `${h.size} files`,
  );

  // 6. Starting workspace: plant the bugs, remove the feature.
  const buggy = await step('workspace', async () => {
    const { files, deletes } = parseFileBlocks(
      await ask('workspace', prompts.workspacePrompt(design, template, referenceText())),
    );
    const b = new Map<string, string | null>();
    for (const [rel, content] of files)
      if (keepWorkspacePath(rel) && reference.has(rel)) b.set(rel, content);
    for (const rel of deletes) if (keepWorkspacePath(rel)) b.set(rel, null);
    if (b.size === 0) throw new GeneratorError('the model did not change the workspace');
    return b;
  });

  // 7. Brief + interviewer notes.
  const state: PackageState = {
    design,
    template,
    difficulty,
    durationMinutes,
    reference,
    buggy,
    hidden,
    brief: '',
    notes: '',
  };

  // The brief is served to the candidate: it must follow the brief skeleton (numbered tasks
  // with "Done when", see brief.ts) and carry no hidden data. A bad brief is regenerated with
  // the reasons as feedback, never shipped.
  await step('docs', async () => {
    const wsPaths = [...workspaceFiles(state).keys()].sort();
    const tree = wsPaths.join('\n');
    const testCommand = state.template.commands(design.package_name).test;
    // Starting versions of the files with planted bugs, so ticket examples are computed from
    // the code the candidate gets (not guessed from the design's symptom).
    const startingCode = formatFileBlocks(
      [...state.buggy].filter((e): e is [string, string] => e[1] !== null),
    );
    let feedback: string | undefined;
    let leaked = false;
    for (let attempt = 0; attempt < BRIEF_ATTEMPTS; attempt++) {
      const { files } = parseFileBlocks(
        await ask(
          'docs',
          prompts.docsPrompt(design, template, tree, prefs, feedback, startingCode),
          32_000,
        ),
      );
      const raw = files.get('brief.md');
      const notes = files.get('notes.md');
      if (!raw || !notes) {
        feedback = 'you must return both brief.md and notes.md';
        log('docs: missing brief.md or notes.md');
        continue;
      }
      const brief = normalizeBrief(raw);
      const leaks = briefLeaks(brief, design, state.hidden.keys());
      const names = realNamesIn(brief, realNames);
      const structure = [
        ...briefStructureIssues(brief, {
          minTasks: design.bugs.length + 1,
          testCommand,
          workspaceFiles: wsPaths,
        }),
        ...(names.length
          ? [
              `it uses the real company name (${names.join(', ')}): use the fictional company${design.company_name ? ` "${design.company_name}"` : ''}`,
            ]
          : []),
      ];
      if (leaks.length === 0 && structure.length === 0) {
        state.brief = brief;
        state.notes = notes;
        return;
      }
      leaked = leaks.length > 0;
      feedback = [
        ...(leaks.length
          ? [
              `brief.md reveals hidden information (${leaks.join('; ')}): describe symptoms and the feature only, never bug ids, hint wording, causes, files at fault, hidden tests or "planted" problems`,
            ]
          : []),
        ...(structure.length
          ? [`brief.md does not follow the required skeleton: ${structure.join('; ')}`]
          : []),
      ].join('. ');
      log(`docs: brief rejected (attempt ${attempt + 1}): ${[...leaks, ...structure].join('; ')}`);
    }
    throw new GeneratorError(
      leaked
        ? `the brief still revealed hidden information after ${BRIEF_ATTEMPTS} attempts`
        : `the brief did not follow the required structure after ${BRIEF_ATTEMPTS} attempts`,
    );
  });

  // 8–9. Assemble, validate in Docker, repair (max N rounds).
  const pkgDir = path.join(runDir, 'package', design.slug);
  let report: ValidationReport | undefined;
  let valid = false;
  let round = 0;
  const builtTags = new Set<string>();
  for (round = 1; round <= maxRounds; round++) {
    opts.signal?.throwIfAborted();
    await step('assemble', () => assemble(state, pkgDir, root), undefined, round);
    const ws = workspaceFiles(state);
    const calibration = calibrate(ws, template.codeExtensions, design, sizeGoal);
    log(`[r${round}] calibration: ${JSON.stringify(calibration)}`);
    const lint = staticChecks(state, realNames);
    report = await step(
      'validate',
      async () => {
        const validate =
          opts.validate ??
          ((dir: string, l: (line: string) => void) =>
            validateProblem(dir, { log: l, testTimeoutMs: 5 * 60_000 }));
        return validate(pkgDir, (line) => log(`[validate r${round}] ${line}`));
      },
      (r) => (r.valid ? 'valid' : 'invalid'),
      round,
    );
    const imageStep = report.steps.find((s) => s.name === 'image' && s.ok);
    if (imageStep) builtTags.add(imageStep.detail.replace(/ \(cached\)$/, ''));
    for (const s of report.steps)
      log(`[r${round}] ${s.ok ? 'ok ' : 'KO '} ${s.name}: ${s.detail}\n${s.output ?? ''}`);
    valid = report.valid && lint.length === 0;
    opts.emit({
      type: 'validation',
      round,
      maxRounds,
      valid,
      checks: [
        ...report.steps.map((s) => ({ name: s.name, ok: s.ok })),
        { name: 'no giveaway comments or real names', ok: lint.length === 0 },
      ],
      calibration,
    });
    if (valid || round === maxRounds) break;

    const failures = [
      ...report.steps
        .filter((s) => !s.ok)
        .map((s) => `## ${s.name}: ${s.detail}\n${s.output ?? ''}`),
      ...lint.map((l) => `## static check: ${l}`),
      ...(round === 1
        ? calibrationAdvice(calibration, ws, template.codeExtensions).map(
            (a) => `## calibration (soft): ${a}`,
          )
        : []),
    ].join('\n\n');
    await step(
      'repair',
      async () => {
        const reply = await ask(
          `repair-r${round}`,
          prompts.repairPrompt(
            design,
            template,
            {
              reference: referenceText(),
              buggy: formatFileBlocks(
                [...state.buggy].map(
                  ([rel, c]) =>
                    [rel, c ?? '(file absent in the starting workspace)'] as [string, string],
                ),
              ),
              hidden: formatFileBlocks(
                [...state.hidden].map(([rel, c]) => [`hidden/tests/${rel}`, c] as [string, string]),
              ),
            },
            failures,
          ),
        );
        applyRepair(state, reply, keepWorkspacePath);
      },
      undefined,
      round,
    );
  }

  // Drop images of failed rounds (a session rebuilds/reuses the final one by content hash).
  const finalTag = report?.steps
    .find((s) => s.name === 'image' && s.ok)
    ?.detail.replace(/ \(cached\)$/, '');
  for (const tag of builtTags) {
    if (!valid || tag !== finalTag) await docker(['image', 'rm', tag]).catch(() => undefined);
  }

  // 10. Save.
  let problemId: string | undefined;
  if (valid) {
    problemId = await step(
      'save',
      () => saveProblem(pkgDir, design.slug, root, opts.reservedIds ?? new Set()),
      (id) => `saved as ${id}`,
    );
  }
  log(`done: valid=${valid} rounds=${round} id=${problemId ?? '-'}`);
  return {
    valid,
    rounds: Math.min(round, maxRounds),
    title: design.title,
    language: template.language,
    problemId,
    runDir,
  };
}

/** Starting workspace = reference ⊕ buggy overrides. */
function workspaceFiles(s: PackageState): FileMap {
  const ws: FileMap = new Map(s.reference);
  for (const [rel, content] of s.buggy) {
    if (content === null) ws.delete(rel);
    else ws.set(rel, content);
  }
  return ws;
}

/**
 * Giveaway markers in code the candidate sees (only lines changed by the bug planting), and
 * real company names (`realNames`, from the offer) in the workspace READMEs.
 */
export function staticChecks(s: PackageState, realNames: string[] = []): string[] {
  const issues: string[] = [];
  for (const [rel, content] of workspaceFiles(s)) {
    if (!/^readme(\.|$)/i.test(path.posix.basename(rel))) continue;
    const found = realNamesIn(content, realNames);
    if (found.length)
      issues.push(
        `${rel} uses the real company name (${found.join(', ')}): use the fictional company${s.design.company_name ? ` "${s.design.company_name}"` : ''}`,
      );
  }
  for (const [rel, content] of s.buggy) {
    if (content === null) continue;
    const before = new Set((s.reference.get(rel) ?? '').split('\n'));
    const added = content.split('\n').filter((l) => !before.has(l));
    const hit = added.find((l) => GIVEAWAY.test(l) && /(\/\/|#|\/\*|\*)/.test(l));
    if (hit)
      issues.push(`${rel}: a comment gives the planted bug away: "${hit.trim().slice(0, 120)}"`);
  }
  const changed = [...s.buggy.keys()].filter((rel) => s.buggy.get(rel) !== s.reference.get(rel));
  if (changed.length === 0) issues.push('the starting workspace is identical to the reference');
  return issues;
}

function applyRepair(s: PackageState, reply: string, keep: (rel: string) => boolean) {
  const { files, deletes } = parseFileBlocks(reply);
  for (const [rel, content] of files) {
    if (rel.startsWith('reference/')) {
      const p = safeRelPath(rel.slice('reference/'.length));
      if (keep(p)) s.reference.set(p, content);
    } else if (rel.startsWith('workspace/')) {
      const p = safeRelPath(rel.slice('workspace/'.length));
      if (keep(p)) s.buggy.set(p, content);
    } else if (rel.startsWith('hidden/tests/')) {
      s.hidden.set(safeRelPath(rel.slice('hidden/tests/'.length)), content);
    }
  }
  for (const rel of deletes) {
    if (rel.startsWith('workspace/')) {
      const p = safeRelPath(rel.slice('workspace/'.length));
      if (keep(p)) s.buggy.set(p, null);
    } else if (rel.startsWith('reference/')) {
      const p = safeRelPath(rel.slice('reference/'.length));
      if (keep(p)) {
        s.reference.delete(p);
        s.buggy.delete(p);
      }
    } else if (rel.startsWith('hidden/tests/')) {
      s.hidden.delete(safeRelPath(rel.slice('hidden/tests/'.length)));
    }
  }
  // A buggy override of a file the reference no longer has is meaningless.
  for (const rel of [...s.buggy.keys()]) if (!s.reference.has(rel)) s.buggy.delete(rel);
}

/** Writes `files` under `dir` (paths already safe-relative); refuses to escape `dir`. */
async function writeTree(dir: string, files: Iterable<[string, string]>) {
  for (const [rel, content] of files) {
    const target = path.resolve(dir, safeRelPath(rel));
    if (!target.startsWith(`${path.resolve(dir)}${path.sep}`))
      throw new Error(`unsafe path ${rel}`);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content);
  }
}

/** solution.patch = git diff starting workspace → reference (built in a throwaway repo). */
export async function buildSolutionPatch(start: FileMap, solved: FileMap): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'codespar-gen-patch-'));
  const git = (...args: string[]) =>
    execFileAsync(
      'git',
      [
        '-c',
        'core.hooksPath=/dev/null',
        '-c',
        'commit.gpgsign=false',
        '-c',
        'user.name=generator',
        '-c',
        'user.email=generator@codespar.local',
        ...args,
      ],
      {
        cwd: dir,
        env: { ...process.env, GIT_CEILING_DIRECTORIES: path.dirname(dir) },
        maxBuffer: 64 * 1024 * 1024,
      },
    );
  try {
    await git('init', '-q');
    await writeTree(dir, start);
    await git('add', '-A');
    await git('commit', '-q', '-m', 'start');
    for (const entry of await readdir(dir))
      if (entry !== '.git') await rm(path.join(dir, entry), { recursive: true, force: true });
    await writeTree(dir, solved);
    await git('add', '-A');
    const { stdout } = await git('diff', '--cached', '--no-color', '--no-ext-diff');
    return stdout;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function assemble(s: PackageState, pkgDir: string, root: string): Promise<void> {
  const { design: d, template: t } = s;
  const manifest = ProblemManifest.parse({
    id: d.slug,
    title: d.title,
    language: t.language,
    difficulty: s.difficulty,
    duration_minutes: s.durationMinutes,
    company_context: d.company_context,
    runtime: t.runtime,
    commands: t.commands(d.package_name),
    agent: { mode: 'edit' },
    bugs: d.bugs.map((b) => ({
      id: b.id,
      kind: b.kind,
      location: b.location,
      symptom: b.symptom,
      hints: b.hints,
    })),
    feature: { summary: d.feature.summary, acceptance: d.feature.acceptance },
    grading: { hidden_tests_dest: t.hiddenTestsDest },
  });
  // Staging lives under data/generator/, never under a problem root.
  if (
    !path.resolve(pkgDir).startsWith(path.join(path.resolve(root), 'data', 'generator') + path.sep)
  ) {
    throw new Error('staging dir outside data/generator');
  }
  await rm(pkgDir, { recursive: true, force: true });
  await mkdir(pkgDir, { recursive: true });
  const ws = workspaceFiles(s);
  await writeTree(path.join(pkgDir, 'workspace'), ws);
  await writeTree(path.join(pkgDir, 'hidden', 'tests'), s.hidden);
  await writeFile(path.join(pkgDir, 'hidden', 'notes.md'), s.notes);
  await writeFile(
    path.join(pkgDir, 'hidden', 'solution.patch'),
    await buildSolutionPatch(ws, s.reference),
  );
  await writeFile(path.join(pkgDir, 'brief.md'), s.brief);
  if (t.dockerfile) await writeFile(path.join(pkgDir, 'Dockerfile'), t.dockerfile);
  await writeFile(
    path.join(pkgDir, 'problem.yaml'),
    `# Generated by CodeSpar (SPEC §8). HIDDEN fields below (bugs, feature.acceptance).\n${toYaml(manifest, { lineWidth: 100 })}`,
  );
}

async function exists(p: string) {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
}

/** Copies the validated package to data/problems/<id> (unique id), rewriting the manifest id. */
async function saveProblem(
  pkgDir: string,
  slug: string,
  root: string,
  reserved: Set<string>,
): Promise<string> {
  const problemsDir = path.join(root, 'data', 'problems');
  await mkdir(problemsDir, { recursive: true });
  let id = slug;
  for (let n = 2; reserved.has(id) || (await exists(path.join(problemsDir, id))); n++) {
    id = `${slug.slice(0, 60)}-${n}`;
  }
  const target = path.join(problemsDir, id);
  await cp(pkgDir, target, { recursive: true });
  if (id !== slug) {
    const yamlPath = path.join(target, 'problem.yaml');
    const raw = await readFile(yamlPath, 'utf8');
    await writeFile(yamlPath, raw.replace(/^id: .*$/m, `id: ${id}`));
  }
  return id;
}
