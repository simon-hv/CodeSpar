import { execFile } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { GenerateEvent, ProblemManifest } from '@codespar/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import type { ValidationReport } from '../problems/validate.js';
import type { CompletionRequest } from '../llm/provider.js';
import { BRIEF_SECTIONS, briefLeaks, briefStructureIssues, normalizeBrief } from './brief.js';
import { bugTarget, calibrate, sizeTarget } from './calibration.js';
import {
  companyNameTokens,
  designIssues,
  designNameIssues,
  OfferAnalysis,
  ProblemDesign,
  realNamesIn,
} from './design.js';
import { extractJson, parseFileBlocks, safeRelPath } from './fileBlocks.js';
import type { Transport } from '../net/fetcher.js';
import { fetchOffer, htmlToText, loadOffer, offerFetchUrl, offerTextFromHtml } from './offer.js';
import { buildSolutionPatch, generateProblem, type GenerateEventInput } from './pipeline.js';
import { designPrompt, docsPrompt, referencePrompt } from './prompts.js';
import { TEMPLATES, templatePaths } from './templates.js';
import {
  ANALYSIS,
  BRIEF,
  CANARY,
  DESIGN,
  FAKE_LOCKFILE,
  FakeProvider,
  fakeLockfile,
  OFFER_TEXT,
} from './testFixtures.js';

const execFileAsync = promisify(execFile);

describe('file blocks', () => {
  it('parses files, deletes and unwraps markdown fences', () => {
    const { files, deletes, rejected } = parseFileBlocks(
      '<<<FILE src/a.ts>>>\nexport const a = 1;\n<<<END FILE>>>\n' +
        '<<<FILE src/b.ts>>>\n```ts\nexport const b = 2;\n```\n<<<END FILE>>>\n' +
        '<<<DELETE src/c.ts>>>\n<<<FILE /etc/passwd>>>\nx\n<<<END FILE>>>',
    );
    expect(files.get('src/a.ts')).toBe('export const a = 1;\n');
    expect(files.get('src/b.ts')).toBe('export const b = 2;\n');
    expect([...deletes]).toEqual(['src/c.ts']);
    expect(rejected).toEqual(['/etc/passwd']);
  });

  it('rejects unsafe paths', () => {
    for (const p of [
      '../x',
      'a/../../x',
      '/abs',
      'C:/win',
      'a/.git/config',
      'node_modules/x',
      '',
    ]) {
      expect(() => safeRelPath(p), p).toThrow();
    }
    expect(safeRelPath('./src//a.ts')).toBe('src/a.ts');
  });

  it('extracts a JSON object from a chatty reply', () => {
    expect(extractJson('Sure!\n```json\n{"a": 1}\n```\nbye')).toEqual({ a: 1 });
    expect(extractJson('prefix {"b": [1, 2]} suffix')).toEqual({ b: [1, 2] });
    expect(() => extractJson('no json')).toThrow();
  });
});

describe('offer extraction', () => {
  it('prefers schema.org JobPosting JSON-LD', () => {
    const html = `<html><head><title>Jobs</title><script type="application/ld+json">${JSON.stringify(
      {
        '@context': 'https://schema.org',
        '@type': 'JobPosting',
        title: 'Senior Engineer',
        hiringOrganization: { name: 'Acme' },
        description: '&lt;p&gt;Build &amp;amp; ship&lt;/p&gt;<ul><li>Node</li></ul>',
      },
    )}</script></head><body>menu menu</body></html>`;
    const text = offerTextFromHtml(html);
    expect(text).toContain('Job title: Senior Engineer');
    expect(text).toContain('Company: Acme');
    expect(text).toContain('Build & ship');
    expect(text).toContain('- Node');
    expect(text).not.toContain('menu');
  });

  it('falls back to the page text without scripts/styles', () => {
    const text = htmlToText(
      '<p>Hello&nbsp;<b>world</b></p><script>alert(1)</script><style>p{}</style>',
    );
    expect(text).toBe('Hello world');
  });

  it('reads JSON-LD whose type attribute is entity-encoded (Hellowork)', () => {
    const ld = JSON.stringify({ '@type': 'JobPosting', title: 'Dev', description: 'x'.repeat(10) });
    const html = `<script type="application/ld&#x2B;json">${ld}</script><body>menu</body>`;
    expect(offerTextFromHtml(html)).toContain('Job title: Dev');
  });

  it("reads Indeed's embedded sanitizedJobDescription", () => {
    const desc = `<p>Build <b>React</b> apps</p><ul><li>Node</li></ul>${'<p>more</p>'.repeat(40)}`;
    const html = `<html><head><title>Dev - Indeed.com</title></head><body>nav nav<script>window._initialData={"jobInfoWrapperModel":{"sanitizedJobDescription":${JSON.stringify(desc)}}};</script></body></html>`;
    const text = offerTextFromHtml(html);
    expect(text).toMatch(/^Job title: Dev - Indeed.com\nBuild React apps/);
    expect(text).toContain('- Node');
    expect(text).not.toContain('nav nav');
  });
});

describe('offer fetching', () => {
  const PUBLIC = async () => [{ address: '93.184.215.14', family: 4 }];
  const transport = (status: number, body: string): Transport => ({
    name: 'mock',
    request: async () => ({
      status,
      headers: new Headers({ 'content-type': 'text/html' }),
      body: Buffer.from(body),
      truncated: false,
    }),
  });

  it('rewrites LinkedIn job URLs to the public guest endpoint', () => {
    const guest = 'https://www.linkedin.com/jobs-guest/jobs/api/jobPosting/1234567890';
    expect(
      offerFetchUrl('https://www.linkedin.com/jobs/view/software-engineer-at-acmepay-1234567890/'),
    ).toBe(guest);
    expect(offerFetchUrl('https://fr.linkedin.com/jobs/view/1234567890')).toBe(guest);
    expect(offerFetchUrl('https://www.linkedin.com/jobs/search/?currentJobId=1234567890')).toBe(
      guest,
    );
    expect(offerFetchUrl('https://www.linkedin.com/company/acmepay')).toBe(
      'https://www.linkedin.com/company/acmepay',
    );
    expect(offerFetchUrl('https://evil.example/jobs/view/1234567890')).toBe(
      'https://evil.example/jobs/view/1234567890',
    );
  });

  it('tells the user to paste the text when the board blocks every transport', async () => {
    await expect(
      fetchOffer('https://www.glassdoor.fr/job-listing/x', undefined, {
        transports: [
          transport(403, 'Forbidden'),
          transport(200, '<title>Just a moment...</title>'),
        ],
        resolver: PUBLIC,
      }),
    ).rejects.toThrow('www.glassdoor.fr blocked automated access — paste the offer text instead');
  });

  it('refuses private offer URLs', async () => {
    await expect(loadOffer({ url: 'http://192.168.0.10:31412/api/problems' })).rejects.toThrow(
      /refusing to fetch 192\.168\.0\.10/,
    );
  });

  it('extracts the offer from the fetched page', async () => {
    const ld = JSON.stringify({
      '@type': 'JobPosting',
      title: 'Dev',
      description: 'y'.repeat(300),
    });
    const text = await fetchOffer('https://jobs.example/1', undefined, {
      transports: [transport(200, `<script type="application/ld+json">${ld}</script>`)],
      resolver: PUBLIC,
    });
    expect(text).toMatch(/^Job title: Dev\n/);
  });
});

describe('design calibration', () => {
  const design = ProblemDesign.parse(DESIGN);

  it('accepts 2 bugs of different kinds with a visible one and a feature', () => {
    expect(designIssues(design)).toEqual([]);
  });

  it('rejects same-kind bugs, more than 2 bugs, no visible bug', () => {
    const same = { ...design, bugs: design.bugs.map((b) => ({ ...b, kind: 'logic' as const })) };
    expect(designIssues(same).join()).toMatch(/different kind/);
    const three = {
      ...design,
      bugs: [...design.bugs, { ...design.bugs[0]!, id: 'third', kind: 'state' as const }],
    };
    expect(designIssues(three).join()).toMatch(/1–2 bugs \(got 3\)/);
    expect(designIssues({ ...design, bugs: [design.bugs[0]!] })).toEqual([]);
    const hiddenOnly = {
      ...design,
      bugs: design.bugs.map((b) => ({ ...b, caught_by_visible_test: false })),
    };
    expect(designIssues(hiddenOnly).join()).toMatch(/visible test/);
  });

  it('counts source + test files and non-blank code lines', () => {
    const ws = new Map([
      ['src/a.ts', 'a\n\nb\n'],
      ['README.md', 'x\ny\n'],
      ['.gitignore', 'node_modules\n'],
    ]);
    const c = calibrate(ws, ['.ts'], design, sizeTarget('mid', 60));
    expect(c).toMatchObject({
      files: 1,
      totalFiles: 3,
      loc: 2,
      filesInRange: false,
      locInRange: false,
      bugsOk: true,
      featureOk: true,
    });
  });
});

describe('solution patch', () => {
  it('is a git-apply-able diff from the starting workspace to the reference', async () => {
    const start = new Map([
      ['src/a.ts', 'export const a = 1;\n'],
      ['src/gone.ts', 'x\n'],
    ]);
    const solved = new Map([
      ['src/a.ts', 'export const a = 2;\n'],
      ['src/new.ts', 'export const n = 1;\n'],
    ]);
    const patch = await buildSolutionPatch(start, solved);
    const dir = await mkdtemp(path.join(tmpdir(), 'gen-patch-test-'));
    try {
      for (const [rel, c] of start) {
        await execFileAsync('mkdir', ['-p', path.dirname(path.join(dir, rel))]);
        await writeFile(path.join(dir, rel), c);
      }
      await writeFile(path.join(dir, 'fix.patch'), patch);
      await execFileAsync('git', ['apply', 'fix.patch'], {
        cwd: dir,
        env: { ...process.env, GIT_CEILING_DIRECTORIES: path.dirname(dir) },
      });
      expect(await readFile(path.join(dir, 'src/a.ts'), 'utf8')).toBe('export const a = 2;\n');
      expect(await readFile(path.join(dir, 'src/new.ts'), 'utf8')).toBe('export const n = 1;\n');
      expect((await readdir(path.join(dir, 'src'))).sort()).toEqual(['a.ts', 'new.ts']);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('generateProblem (fake provider, fake validator)', () => {
  let root: string;
  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'gen-pipeline-test-'));
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  const report = (valid: boolean): ValidationReport => ({
    problemDir: '',
    valid,
    steps: [
      { name: 'package', ok: true, detail: 'ok' },
      {
        name: 'pristine visible tests fail',
        ok: valid,
        detail: valid ? 'exit 1, 1 failed' : 'all pass',
        output: `test output mentioning ${CANARY.hiddenTest}`,
      },
    ],
  });

  it('validates, repairs once, saves the package and only emits spoiler-free events', async () => {
    const provider = new FakeProvider();
    const events: GenerateEventInput[] = [];
    let validations = 0;
    const validatedDirs: string[] = [];
    const result = await generateProblem({
      offer: { text: OFFER_TEXT },
      research: false,
      lockfile: fakeLockfile,
      provider,
      root,
      durationMinutes: 60, // 2 bugs, like DESIGN
      reservedIds: new Set(['invoice-reminders-ts']), // collides with a "seed"
      emit: (e) => events.push(e),
      validate: async (dir) => {
        validatedDirs.push(dir);
        return report(++validations >= 2);
      },
    });

    expect(result).toMatchObject({
      valid: true,
      rounds: 2,
      problemId: 'invoice-reminders-ts-2',
      language: 'typescript',
    });
    expect(provider.calls).toEqual([
      'analyze',
      'design',
      'reference',
      'hidden',
      'workspace',
      'docs',
      'repair',
    ]);

    // Every event is a valid strict GenerateEvent and carries no hidden data.
    for (const e of events) GenerateEvent.parse({ ...e, at: new Date().toISOString() });
    const serialized = JSON.stringify(events);
    for (const canary of Object.values(CANARY)) expect(serialized).not.toContain(canary);
    expect(serialized).not.toContain('second-bug');
    expect(
      events.filter((e) => e.type === 'validation').map((e) => e.type === 'validation' && e.valid),
    ).toEqual([false, true]);

    // Staging under data/generator, final copy under data/problems/<id>.
    expect(validatedDirs[0]).toContain(path.join(root, 'data', 'generator'));
    const dir = path.join(root, 'data', 'problems', 'invoice-reminders-ts-2');
    const manifest = ProblemManifest.parse(
      parseYaml(await readFile(path.join(dir, 'problem.yaml'), 'utf8')),
    );
    expect(manifest.id).toBe('invoice-reminders-ts-2');
    expect(manifest.bugs.map((b) => b.kind)).toEqual(['logic', 'async']);
    expect(manifest.runtime).toMatchObject({ dockerfile: 'Dockerfile', network: 'none' });
    const dockerfile = await readFile(path.join(dir, 'Dockerfile'), 'utf8');
    expect(dockerfile).toContain('FROM node:24-bookworm-slim');
    // Reproducible installs: the resolved lockfile ships in the workspace, the image uses npm ci.
    expect(dockerfile).toContain('COPY package.json package-lock.json /');
    expect(dockerfile).toMatch(/RUN npm ci\b/);
    expect(await readFile(path.join(dir, 'workspace', 'package-lock.json'), 'utf8')).toBe(
      FAKE_LOCKFILE,
    );
    // The docs step computes ticket examples from the starting code (bug planted).
    const docs = provider.prompts.find((p) => p.startsWith('Write the candidate brief'))!;
    expect(docs).toMatch(/<starting_code>[\s\S]*a \+ b \+ 1[\s\S]*<\/starting_code>/);

    // Template owns package.json; ../escape.ts was dropped; bug planted; feature file removed.
    const ws = path.join(dir, 'workspace');
    expect(JSON.parse(await readFile(path.join(ws, 'package.json'), 'utf8')).name).toBe(
      'invoice-reminders-ts',
    );
    expect(await readFile(path.join(ws, 'src/money.ts'), 'utf8')).toContain('a + b + 1');
    expect((await readdir(path.join(ws, 'src'))).sort()).toEqual(['main.ts', 'money.ts']);
    await expect(readFile(path.join(root, 'data', 'escape.ts'))).rejects.toThrow();
    // Repair applied to the reference (= solution).
    const patch = await readFile(path.join(dir, 'hidden', 'solution.patch'), 'utf8');
    expect(patch).toContain(CANARY.fix);
    expect(patch).toContain('src/reminders.ts');
    expect(await readFile(path.join(ws, 'src/main.ts'), 'utf8')).toContain('repaired');
    // Hidden content stays under hidden/, never in the workspace.
    expect(
      await readFile(path.join(dir, 'hidden', 'tests', 'hidden-money.test.ts'), 'utf8'),
    ).toContain(CANARY.hiddenTest);
    expect(await readFile(path.join(dir, 'hidden', 'notes.md'), 'utf8')).toContain(CANARY.notes);
    const brief = await readFile(path.join(dir, 'brief.md'), 'utf8');
    for (const canary of Object.values(CANARY)) expect(brief).not.toContain(canary);
  });

  it('regenerates a brief that leaks hidden data instead of saving it', async () => {
    class LeakyFirstDocs extends FakeProvider {
      docsCalls = 0;
      override async complete(req: CompletionRequest): Promise<string> {
        if (req.prompt.startsWith('Write the candidate brief')) {
          this.docsCalls += 1;
          if (this.docsCalls === 1)
            return `<<<FILE brief.md>>>
# Invoice reminders
Bug ${CANARY.bugId} breaks addCents.
<<<END FILE>>>
<<<FILE notes.md>>>
interviewer notes
<<<END FILE>>>`;
          return `<<<FILE brief.md>>>\n${BRIEF}\n<<<END FILE>>>\n<<<FILE notes.md>>>\ninterviewer notes\n<<<END FILE>>>`;
        }
        return super.complete(req);
      }
    }

    const provider = new LeakyFirstDocs();
    const result = await generateProblem({
      offer: { text: OFFER_TEXT },
      research: false,
      lockfile: fakeLockfile,
      provider,
      root,
      emit: () => undefined,
      validate: async () => report(true),
    });

    expect(result).toMatchObject({ valid: true, problemId: 'invoice-reminders-ts' });
    expect(provider.docsCalls).toBe(2);
    const brief = await readFile(
      path.join(root, 'data', 'problems', 'invoice-reminders-ts', 'brief.md'),
      'utf8',
    );
    expect(brief).not.toContain(CANARY.bugId);
    expect(brief).toContain('wrong totals');
  });

  it('regenerates a brief that misses required sections, with the reasons as feedback', async () => {
    class SloppyDocs extends FakeProvider {
      docsPrompts: string[] = [];
      override async complete(req: CompletionRequest): Promise<string> {
        if (req.prompt.startsWith('Write the candidate brief')) {
          this.docsPrompts.push(req.prompt);
          const brief =
            this.docsPrompts.length === 1
              ? '# Invoice reminders\nFix the bugs and add a schedule.\n'
              : BRIEF;
          return `<<<FILE brief.md>>>\n${brief}\n<<<END FILE>>>\n<<<FILE notes.md>>>\nnotes\n<<<END FILE>>>`;
        }
        return super.complete(req);
      }
    }
    const provider = new SloppyDocs();
    const result = await generateProblem({
      offer: { text: OFFER_TEXT },
      research: false,
      lockfile: fakeLockfile,
      provider,
      root,
      emit: () => undefined,
      validate: async () => report(true),
    });
    expect(result.valid).toBe(true);
    expect(provider.docsPrompts).toHaveLength(2);
    expect(provider.docsPrompts[1]).toMatch(/does not follow the required skeleton/);
    expect(provider.docsPrompts[1]).toContain('missing the "## Your tasks" section');
  });

  it('normalises the brief and regenerates one that uses the real company name', async () => {
    class RealNameDocs extends FakeProvider {
      docsPrompts: string[] = [];
      override async complete(req: CompletionRequest): Promise<string> {
        if (req.prompt.startsWith('Write the candidate brief')) {
          this.docsPrompts.push(req.prompt);
          const brief =
            this.docsPrompts.length === 1
              ? BRIEF.replace('at Ledgerly.', 'at Acme Pay.')
              : BRIEF.replace('at Ledgerly.\n\n**Time', 'at Ledgerly.\n**Time');
          return `<<<FILE brief.md>>>\n${brief}\n<<<END FILE>>>\n<<<FILE notes.md>>>\nnotes\n<<<END FILE>>>`;
        }
        return super.complete(req);
      }
    }
    const provider = new RealNameDocs();
    const result = await generateProblem({
      offer: { text: OFFER_TEXT },
      research: false,
      lockfile: fakeLockfile,
      provider,
      root,
      emit: () => undefined,
      validate: async () => report(true),
    });
    expect(result.valid).toBe(true);
    expect(provider.docsPrompts).toHaveLength(2);
    expect(provider.docsPrompts[1]).toContain('real company name (Acme Pay, Acme)');
    expect(provider.docsPrompts[1]).toContain('"Ledgerly"');
    const brief = await readFile(
      path.join(root, 'data', 'problems', 'invoice-reminders-ts', 'brief.md'),
      'utf8',
    );
    expect(brief).toContain('at Ledgerly.\n\n**Time: 50 minutes.**');
  });

  it('sends a README with the real company name to repair', async () => {
    class RealNameReadme extends FakeProvider {
      repairPrompts: string[] = [];
      override async complete(req: CompletionRequest): Promise<string> {
        if (req.prompt.startsWith('Write the REFERENCE')) {
          const ref = await super.complete(req);
          return `${ref}\n<<<FILE README.md>>>\n# Acme Pay reminders\n<<<END FILE>>>`;
        }
        if (req.prompt.startsWith('The generated exercise failed')) {
          this.repairPrompts.push(req.prompt);
          return '<<<FILE reference/README.md>>>\n# Ledgerly reminders\n<<<END FILE>>>';
        }
        return super.complete(req);
      }
    }
    const provider = new RealNameReadme();
    const result = await generateProblem({
      offer: { text: OFFER_TEXT },
      research: false,
      lockfile: fakeLockfile,
      provider,
      root,
      emit: () => undefined,
      validate: async () => report(true),
    });
    expect(result).toMatchObject({ valid: true, rounds: 2 });
    expect(provider.repairPrompts[0]).toContain('README.md uses the real company name');
  });

  it('retries a design whose bug count does not fit the duration, then accepts it', async () => {
    const provider = new FakeProvider();
    const result = await generateProblem({
      offer: { text: OFFER_TEXT },
      research: false,
      lockfile: fakeLockfile,
      provider,
      root,
      durationMinutes: 45, // 1 bug expected, DESIGN has 2
      difficulty: 'hard',
      emit: () => undefined,
      validate: async () => report(true),
    });
    expect(result.valid).toBe(true);
    expect(provider.calls.filter((c) => c === 'design')).toHaveLength(2);
    const designs = provider.prompts.filter((p) => p.startsWith('Design a live-coding'));
    expect(designs[0]).toContain('Exactly 1 bug ');
    expect(designs[1]).toContain('plan exactly 1 bug for 45 minutes (got 2)');
  });

  it('fails with a public message when the lockfile cannot be resolved', async () => {
    await expect(
      generateProblem({
        offer: { text: OFFER_TEXT },
        research: false,
        lockfile: async () => {
          throw new Error('npm ERR! network');
        },
        provider: new FakeProvider(),
        root,
        emit: () => undefined,
        validate: async () => report(true),
      }),
    ).rejects.toThrow(/could not resolve the typescript dependencies into package-lock\.json/);
  });

  it('fails without saving when the brief never follows the structure', async () => {
    class BadDocs extends FakeProvider {
      docsCalls = 0;
      override async complete(req: CompletionRequest): Promise<string> {
        if (req.prompt.startsWith('Write the candidate brief')) {
          this.docsCalls += 1;
          return '<<<FILE brief.md>>>\n# Title\nDo stuff.\n<<<END FILE>>>\n<<<FILE notes.md>>>\nn\n<<<END FILE>>>';
        }
        return super.complete(req);
      }
    }
    const provider = new BadDocs();
    await expect(
      generateProblem({
        offer: { text: OFFER_TEXT },
        research: false,
        lockfile: fakeLockfile,
        provider,
        root,
        emit: () => undefined,
        validate: async () => report(true),
      }),
    ).rejects.toThrow(/required structure after 3 attempts/);
    expect(provider.docsCalls).toBe(3);
    await expect(readdir(path.join(root, 'data', 'problems'))).rejects.toThrow();
  });

  it('gives up after maxRounds without saving', async () => {
    const events: GenerateEventInput[] = [];
    const result = await generateProblem({
      offer: { text: OFFER_TEXT },
      research: false,
      lockfile: fakeLockfile,
      provider: new FakeProvider(),
      root,
      maxRounds: 2,
      emit: (e) => events.push(e),
      validate: async () => report(false),
    });
    expect(result).toMatchObject({ valid: false, rounds: 2 });
    expect(result.problemId).toBeUndefined();
    await expect(readdir(path.join(root, 'data', 'problems'))).rejects.toThrow();
  });

  it('fails with a public message when the offer is too short', async () => {
    await expect(
      generateProblem({
        offer: { text: 'too short' },
        provider: new FakeProvider(),
        root,
        emit: () => undefined,
        validate: async () => report(true),
      }),
    ).rejects.toThrow(/could not extract enough text/);
  });
});

describe('brief checks', () => {
  const design = ProblemDesign.parse(DESIGN);
  const opts = { minTasks: 3, testCommand: 'npm test' };

  it('accepts the canonical skeleton', () => {
    expect(briefStructureIssues(BRIEF, opts)).toEqual([]);
    expect(briefLeaks(BRIEF, design, ['hidden-money.test.ts'])).toEqual([]);
  });

  it('asks the docs prompt for every required section', () => {
    const prompt = docsPrompt(design, TEMPLATES.typescript!, 'src/money.ts', {});
    for (const s of BRIEF_SECTIONS) {
      expect(prompt).toContain(`## ${s.heading}`);
      expect(briefStructureIssues(BRIEF, opts).join()).not.toContain(s.heading);
    }
    expect(prompt).toContain('### Task 3');
  });

  it('rejects missing or reordered sections, missing tasks, Done when and test command', () => {
    const noConstraints = BRIEF.replace('## Constraints and AI usage', '## Rules');
    expect(briefStructureIssues(noConstraints, opts).join()).toMatch(
      /missing the "## Constraints and AI usage"/,
    );
    const swapped = BRIEF.replace('## Context', '## Tmp')
      .replace("## What you're working on", '## Context')
      .replace('## Tmp', "## What you're working on");
    expect(briefStructureIssues(swapped, opts).join()).toMatch(/out of order/);
    const twoTasks = BRIEF.replace(/### Task 3[\s\S]*?(?=## Open)/, '');
    expect(briefStructureIssues(twoTasks, opts).join()).toMatch(/at least 3 numbered/);
    const noDone = BRIEF.replace('**Done when:** each reminder is sent once.', '');
    expect(briefStructureIssues(noDone, opts)).toEqual(['Task 2 has no "**Done when:**" line']);
    const misnumbered = BRIEF.replace('### Task 3', '### Task 4');
    expect(briefStructureIssues(misnumbered, opts).join()).toMatch(/numbered 1, 2, 3/);
    expect(briefStructureIssues(BRIEF, { ...opts, testCommand: 'pytest' }).join()).toMatch(
      /test command `pytest`/,
    );
    expect(briefStructureIssues(BRIEF.replace('# Invoice reminders\n', ''), opts)).toContain(
      'missing the "# <title>" heading',
    );
  });

  it('ignores headings inside code fences', () => {
    const fenced = BRIEF.replace('## Your tasks', '```md\n## Your tasks\n```');
    expect(briefStructureIssues(fenced, opts).join()).toMatch(/missing the "## Your tasks"/);
  });

  it('flags hidden data but allows deliberate ambiguity wording', () => {
    const leak = (extra: string) =>
      briefLeaks(`${BRIEF}\n${extra}\n`, design, ['hidden-money.test.ts']);
    expect(leak(`See ${CANARY.bugId}.`).join()).toContain('bug id');
    expect(leak(`Tip: ${CANARY.hint}`).join()).toContain('hint ladder');
    expect(leak(`Cause: ${CANARY.mechanism} in money`).join()).toContain('mechanism');
    expect(leak('The grader runs hidden-money.test.ts.').join()).toContain('hidden test file');
    expect(leak('Two bugs were deliberately introduced.').join()).toContain('giveaway');
    expect(leak('We planted a few issues.').join()).toContain('giveaway');
    expect(leak('This rule is intentionally left open: ask questions.')).toEqual([]);
  });

  it('puts the time budget and "Done when" lines in their own paragraph', () => {
    const glued = [
      '## Context',
      'You just joined the team.',
      '**Time: 60 minutes.** Work in order.',
      '',
      '### Task 1 — Wrong totals (~10 min)',
      '> Totals are off by one cent.',
      '**Done when:** totals are right.',
      '',
      '```md',
      'text',
      '**Done when:** inside a fence, untouched',
      '```',
    ].join('\n');
    const out = normalizeBrief(glued);
    expect(out).toContain('You just joined the team.\n\n**Time: 60 minutes.**');
    expect(out).toContain('> Totals are off by one cent.\n\n**Done when:** totals are right.');
    expect(out).toContain('text\n**Done when:** inside a fence, untouched');
    expect(normalizeBrief(out)).toBe(out); // idempotent
    expect(normalizeBrief(BRIEF)).toBe(BRIEF);
  });

  it('asks for the time budget on its own line in the brief skeleton', () => {
    const prompt = docsPrompt(ProblemDesign.parse(DESIGN), TEMPLATES.typescript!, 'x', {
      durationMinutes: 60,
    });
    expect(prompt).toMatch(/does and for whom\.>\n\n\*\*Time: 60 minutes\.\*\*/);
    expect(prompt).toContain('"Ledgerly" (fictional)');
  });
});

describe('bug count (research doc §5: never more than 2 in an AI round)', () => {
  const analysis = OfferAnalysis.parse(ANALYSIS);
  const target = sizeTarget('mid', 60);
  const prompt = (durationMinutes: number, difficulty?: 'easy' | 'medium' | 'hard') =>
    designPrompt(
      OFFER_TEXT,
      analysis,
      TEMPLATES.typescript!,
      { durationMinutes, difficulty },
      target,
    );

  it('scales with the duration, never with the difficulty', () => {
    expect([45, 50, 52, 60, 67, 90].map(bugTarget)).toEqual([1, 1, 1, 2, 2, 2]);
    for (const difficulty of ['easy', 'medium', 'hard'] as const) {
      expect(prompt(60, difficulty)).toContain('Exactly 2 bugs');
      expect(prompt(45, difficulty)).toContain('Exactly 1 bug ');
      expect(prompt(60, difficulty)).not.toMatch(/pick [234]|2 to 4 bugs/);
    }
  });
});

describe('fictional names', () => {
  const design = ProblemDesign.parse(DESIGN);

  it('derives the distinctive tokens of the real company name', () => {
    expect(companyNameTokens('Acme Pay')).toEqual(['Acme Pay', 'Acme']);
    expect(companyNameTokens('Qonto SAS')).toEqual(['Qonto SAS', 'Qonto']);
    expect(companyNameTokens('Unknown')).toEqual([]);
    expect(companyNameTokens('')).toEqual([]);
  });

  it('matches whole words, case-sensitively', () => {
    const tokens = companyNameTokens('Ramp');
    expect(realNamesIn('Welcome to Ramp.', tokens)).toEqual(['Ramp']);
    expect(realNamesIn('the ramp-up period, Rampart', tokens)).toEqual([]);
  });

  it('rejects the real company or an "X-like" competitor in the design', () => {
    expect(designNameIssues(design, 'Acme Pay')).toEqual([]);
    expect(designNameIssues({ ...design, title: 'Acme reminders' }, 'Acme Pay').join()).toMatch(
      /real company name \(Acme\)/,
    );
    expect(
      designNameIssues({ ...design, company_context: 'Stripe-like payments' }, 'Acme Pay').join(),
    ).toMatch(/X-like/);
    expect(
      designNameIssues({ ...design, company_context: 'B2B SaaS, invoicing' }, 'Unknown'),
    ).toEqual([]);
  });

  it('asks every step for a fictional company', () => {
    const analysis = OfferAnalysis.parse(ANALYSIS);
    const p = designPrompt(OFFER_TEXT, analysis, TEMPLATES.python!, {}, sizeTarget('mid', 60));
    expect(p).toContain('Never\n  use the name of the company in the offer (Acme Pay)');
    expect(p).toContain('"company_name"');
    expect(referencePrompt(design, TEMPLATES.typescript!)).toContain('never a real company name');
  });
});

describe('run command and lockfile templates', () => {
  it('asks for a run command that works without arguments', () => {
    const design = ProblemDesign.parse(DESIGN);
    for (const t of [TEMPLATES.typescript!, TEMPLATES.python!]) {
      expect(t.conventions('pkg')).toMatch(/NO arguments\) is the session's Run button/);
      expect(referencePrompt(design, t)).toContain(`Run command: \`${t.commands('app').run}\``);
    }
  });

  it('pins TypeScript dependencies with a template-owned lockfile', () => {
    const ts = TEMPLATES.typescript!;
    expect(ts.lockfile?.file).toBe('package-lock.json');
    expect(ts.lockfile?.command).toContain('--package-lock-only');
    expect(templatePaths(ts, 'x-ts', 'app').has('package-lock.json')).toBe(true);
    expect(ts.dockerfile).toContain('COPY package.json package-lock.json /');
    expect(ts.dockerfile).not.toMatch(/npm install/);
  });
});
