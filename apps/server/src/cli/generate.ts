/**
 * `pnpm generate --offer <url|file> [--language typescript|python] [--difficulty easy|medium|hard]
 *                [--duration 50] [--rounds 4]`
 *
 * Generates a problem package from a job offer (SPEC §8) into data/problems/<slug>/.
 * Prints spoiler-free progress only; the detailed log stays in data/generator/<run>/.
 */
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { Difficulty, GeneratorLanguage, type GenerateEvent } from '@codespar/shared';
import { initHostPaths } from '../hostPaths.js';
import { dockerAvailable } from '../problems/docker.js';
import { generateProblem, GeneratorError, type GenerateEventInput } from '../generator/pipeline.js';
import { prepareGeneration } from '../generator/setup.js';

const USAGE =
  'usage: pnpm generate --offer <url|file> [--language typescript|python] [--difficulty easy|medium|hard] [--duration <min>] [--rounds <n>]';

/** One human line per event (same spoiler-free data as the UI). */
export function formatEvent(e: GenerateEventInput | GenerateEvent): string | null {
  switch (e.type) {
    case 'step': {
      const icon = e.status === 'started' ? '…' : e.status === 'done' ? '✔' : '✘';
      const round = e.round ? ` (round ${e.round})` : '';
      return `${icon} ${e.step}${round}${e.message ? `: ${e.message}` : ''}`;
    }
    case 'offer':
      return `  company: ${e.offer.company} · product: ${e.offer.product}\n  stack: ${e.offer.stack.join(', ')} · seniority: ${e.offer.seniority}\n  domain: ${e.offer.domain} · language: ${e.offer.language}`;
    case 'company': {
      const p = e.profile;
      return [
        `  profile: ${p.summary}`,
        p.entities.length ? `  entities: ${p.entities.join(', ')}` : '',
        p.stack.length ? `  stack: ${p.stack.join(', ')}` : '',
        `  scale: ${p.scale} · interview format: ${p.interviewFormat}`,
        `  sources: ${p.sources.join(' ')}`,
      ]
        .filter(Boolean)
        .join('\n');
    }
    case 'validation': {
      const checks = e.checks.map((c) => `${c.ok ? '✔' : '✘'} ${c.name}`).join(' · ');
      const c = e.calibration;
      const t = c.target;
      const off = (ok: boolean) => (ok ? '' : ' (off target)');
      return `  round ${e.round}/${e.maxRounds}: ${e.valid ? 'VALID' : 'invalid'} — ${checks}\n  calibration: ${c.files} source+test files (${c.sourceFiles} src, ${c.testFiles} test; target ${t.files.join('–')})${off(c.filesInRange)}, ${c.totalFiles} files in total (max ${t.maxTotalFiles})${off(c.totalFilesOk)}, ${c.loc} LOC (target ${t.loc.join('–')})${off(c.locInRange)}, bugs ${c.bugsOk ? 'ok' : 'KO'}, feature ${c.featureOk ? 'ok' : 'KO'}`;
    }
    case 'done':
      return `${e.valid ? '✅' : '❌'} ${e.title} (${e.language}) — ${e.valid ? `valid, saved as ${e.problemId}` : 'not valid'} after ${e.rounds} round(s)`;
    case 'error':
      return `✘ ${e.message}`;
  }
}

async function main(): Promise<number> {
  // In Docker: validation containers bind-mount host paths (SPEC §4 "Running in Docker").
  await initHostPaths();
  const { values } = parseArgs({
    options: {
      offer: { type: 'string' },
      language: { type: 'string' },
      difficulty: { type: 'string' },
      duration: { type: 'string' },
      rounds: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help || !values.offer) {
    console.log(USAGE);
    return values.help ? 0 : 2;
  }
  const language = values.language ? GeneratorLanguage.parse(values.language) : undefined;
  const difficulty = values.difficulty ? Difficulty.parse(values.difficulty) : undefined;
  const durationMinutes = values.duration ? Number(values.duration) : undefined;
  const maxRounds = values.rounds ? Number(values.rounds) : 4;

  if (!(await dockerAvailable())) {
    console.error('✘ Docker daemon not reachable (validation runs in Docker)');
    return 1;
  }

  const cwd = process.env.INIT_CWD ?? process.cwd();
  let offer: { url?: string; file?: string };
  if (/^https?:\/\//.test(values.offer)) offer = { url: values.offer };
  else {
    const file = path.resolve(cwd, values.offer);
    await stat(file).catch(() => {
      throw new Error(`offer file not found: ${values.offer}`);
    });
    offer = { file };
  }

  const base = await prepareGeneration({ offer, language, difficulty, durationMinutes });
  const abort = new AbortController();
  process.once('SIGINT', () => abort.abort());
  console.log(
    `▶ generating with ${base.provider.name} (this takes a while: several model calls + Docker validation)`,
  );
  const started = Date.now();
  try {
    const result = await generateProblem({
      ...base,
      maxRounds,
      signal: abort.signal,
      emit: (e) => {
        const line = formatEvent(e);
        if (line) console.log(line);
      },
    });
    const line = formatEvent({
      type: 'done',
      valid: result.valid,
      rounds: result.rounds,
      title: result.title,
      language: result.language,
      ...(result.problemId ? { problemId: result.problemId } : {}),
    });
    console.log(`${line} in ${Math.round((Date.now() - started) / 60_000)} min`);
    console.log(
      `  run log (contains spoilers): ${path.relative(cwd, result.runDir) || result.runDir}`,
    );
    return result.valid ? 0 : 1;
  } catch (err) {
    if (abort.signal.aborted) console.error('✘ cancelled');
    else
      console.error(
        `✘ ${err instanceof GeneratorError ? err.message : err instanceof Error ? err.message : String(err)}`,
      );
    return 1;
  }
}

main().then(
  (code) => process.exit(code),
  (err: unknown) => {
    console.error(`✘ ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  },
);
