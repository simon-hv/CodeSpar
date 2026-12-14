import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ValidationReport } from '../problems/validate.js';
import { briefStructureIssues, tourFiles } from './brief.js';
import { generateProblem, type GenerateEventInput } from './pipeline.js';
import {
  calibrate,
  calibrationAdvice,
  designSizeIssues,
  durationBand,
  fileKind,
  seniorityLevel,
  sizeTarget,
} from './calibration.js';
import { ProblemDesign } from './design.js';
import { designPrompt, system } from './prompts.js';
import { TEMPLATES } from './templates.js';
import { ANALYSIS, BRIEF, DESIGN, FakeProvider, fakeLockfile, OFFER_TEXT } from './testFixtures.js';

const TS = ['.ts', '.js', '.mjs'];
const PY = ['.py'];
const design = ProblemDesign.parse(DESIGN);

/** n lines of trivial code. */
const code = (n: number) => Array.from({ length: n }, (_, i) => `const v${i} = ${i};`).join('\n');

describe('size target (seniority × duration, research §5)', () => {
  it('maps the offer seniority text to a level', () => {
    expect(seniorityLevel('junior (0-2 years)')).toBe('junior');
    expect(seniorityLevel('New grad / entry level')).toBe('junior');
    expect(seniorityLevel('mid (3+ years)')).toBe('mid');
    expect(seniorityLevel('unknown')).toBe('mid');
    expect(seniorityLevel('Senior (5+ years)')).toBe('senior');
    expect(seniorityLevel('Sr. Backend Engineer')).toBe('senior');
    expect(seniorityLevel('staff/lead')).toBe('staff');
    expect(seniorityLevel('Principal engineer')).toBe('staff');
  });

  it('buckets durations into the 45 / 60 / 75–90 columns', () => {
    expect([30, 45, 50, 52].map(durationBand)).toEqual([45, 45, 45, 45]);
    expect([55, 60, 67].map(durationBand)).toEqual([60, 60, 60]);
    expect([75, 90, 120].map(durationBand)).toEqual([75, 75, 75]);
  });

  it('follows the §5 table', () => {
    const t = (s: Parameters<typeof sizeTarget>[0], d: number) => {
      const x = sizeTarget(s, d);
      return [...x.files, ...x.loc];
    };
    expect(t('junior', 45)).toEqual([5, 8, 250, 450]);
    expect(t('junior', 60)).toEqual([6, 10, 300, 550]);
    expect(t('junior', 90)).toEqual([8, 12, 400, 700]);
    expect(t('mid', 45)).toEqual([6, 10, 350, 600]);
    expect(t('mid', 60)).toEqual([8, 12, 450, 800]);
    expect(t('mid', 75)).toEqual([10, 15, 600, 1000]);
    expect(t('senior', 45)).toEqual([8, 12, 450, 750]);
    expect(t('senior', 60)).toEqual([10, 15, 600, 1000]);
    expect(t('senior', 75)).toEqual([12, 18, 800, 1300]);
    // Staff/lead: same codebase size as senior.
    expect(sizeTarget('staff', 60)).toEqual(sizeTarget('senior', 60));
  });

  it('grows with seniority and duration, and never reaches the old 25-file / 1500-LOC ceiling', () => {
    const levels = ['junior', 'mid', 'senior'] as const;
    for (const d of [45, 60, 75]) {
      for (let i = 1; i < levels.length; i++) {
        expect(sizeTarget(levels[i]!, d).loc[1]).toBeGreaterThan(
          sizeTarget(levels[i - 1]!, d).loc[1],
        );
      }
    }
    for (const s of levels) {
      expect(sizeTarget(s, 60).files[1]).toBeGreaterThan(sizeTarget(s, 45).files[1]);
      expect(sizeTarget(s, 90).files[1]).toBeLessThan(25);
      expect(sizeTarget(s, 90).loc[1]).toBeLessThan(1500);
    }
    const t = sizeTarget('mid', 60);
    expect(t.maxTotalFiles).toBeGreaterThan(t.files[1]);
    expect(t.maxTotalFiles).toBeLessThanOrEqual(t.files[1] + 10);
  });
});

describe('calibration gate', () => {
  it('classifies files: source, test, config/boilerplate, data', () => {
    expect(fileKind('src/billing.ts', TS)).toBe('source');
    expect(fileKind('tests/billing.test.ts', TS)).toBe('test');
    for (const f of [
      'package.json',
      'package-lock.json',
      'tsconfig.json',
      'tsconfig.build.json',
      'vitest.config.ts',
      '.gitignore',
      'README.md',
    ])
      expect(fileKind(f, TS)).toBe('config');
    expect(fileKind('expenses/policy.py', PY)).toBe('source');
    expect(fileKind('tests/test_policy.py', PY)).toBe('test');
    for (const f of [
      'pyproject.toml',
      'requirements.txt',
      'tests/conftest.py',
      'expenses/__init__.py',
    ])
      expect(fileKind(f, PY)).toBe('config');
    expect(fileKind('data/claims.json', PY)).toBe('data');
  });

  it('counts only what the candidate reads, and caps the total separately', () => {
    const ws = new Map<string, string>([
      ['package.json', '{}\n'],
      ['tsconfig.json', '{}\n'],
      ['vitest.config.ts', code(8)],
      ['.gitignore', 'node_modules\n'],
      ['README.md', 'hello\n'.repeat(40)],
      ['data/orders.json', '[]\n'],
      ['src/main.ts', code(40)],
      ['src/model.ts', code(120)],
      ['src/orders.ts', code(200)],
      ['src/store.ts', code(90)],
      ['tests/orders.test.ts', code(80)],
      ['tests/store.test.ts', code(40)],
      ['tests/model.test.ts', code(30)],
      ['src/routes.ts', code(60)],
    ]);
    const c = calibrate(ws, TS, design, sizeTarget('mid', 60));
    expect(c).toMatchObject({
      files: 8,
      sourceFiles: 5,
      testFiles: 3,
      totalFiles: 14,
      loc: 660, // config (vitest.config.ts) excluded
      filesInRange: true,
      locInRange: true,
      totalFilesOk: true,
      target: { files: [8, 12], loc: [450, 800], maxTotalFiles: 20 },
    });
    expect(calibrationAdvice(c, ws, TS)).toEqual([]);
  });

  it('flags too many tiny files, too many files in total, deep folders and barrels', () => {
    const ws = new Map<string, string>();
    for (let i = 0; i < 22; i++) ws.set(`src/domain/billing/rules/r${i}.ts`, code(10));
    ws.set('src/index.ts', "export * from './a.ts';\nexport { b } from './b.ts';\n");
    const target = sizeTarget('mid', 45);
    const c = calibrate(ws, TS, design, target);
    expect(c.filesInRange).toBe(false);
    expect(c.locInRange).toBe(false);
    expect(c.totalFilesOk).toBe(false);
    const advice = calibrationAdvice(c, ws, TS).join('\n');
    expect(advice).toMatch(/23 source \+ test files .*target 6–10: merge small modules/);
    expect(advice).toMatch(/23 files in total; at most 18/);
    expect(advice).toMatch(/nested too deep/);
    expect(advice).toMatch(/barrel.*src\/index\.ts/);
  });

  it('checks the design file plan against the target (soft gate)', () => {
    const target = sizeTarget('mid', 60);
    expect(designSizeIssues(design, TS, target)).toEqual([]);
    const big = {
      ...design,
      files: [
        { path: 'README.md', purpose: 'docs' },
        ...Array.from({ length: 16 }, (_, i) => ({ path: `src/m${i}.ts`, purpose: 'x' })),
        { path: 'src/billing/index.ts', purpose: 'barrel' },
        { path: 'src/a/b/c/deep.ts', purpose: 'deep' },
        { path: 'tests/hidden/hidden-x.test.ts', purpose: 'not in the workspace' },
      ],
    };
    const issues = designSizeIssues(big, TS, target).join('\n');
    expect(issues).toMatch(/18 source \+ test files; plan 8–12/);
    expect(issues).toMatch(/barrel.*src\/billing\/index\.ts/);
    expect(issues).toMatch(/nested too deep.*src\/a\/b\/c\/deep\.ts/);
  });
});

describe('size target in the prompts', () => {
  it('feeds the target into the system and design prompts, without the old fixed range', () => {
    const t = sizeTarget('senior', 60);
    const sys = system(t);
    expect(sys).toContain('10–15 source + test files, 600–1000 non-blank lines');
    expect(system()).toContain('a few hundred lines');
    const prompt = designPrompt(OFFER_TEXT, ANALYSIS as never, TEMPLATES.typescript, {}, t);
    expect(prompt).toContain('10–15 source + test files');
    expect(prompt).toMatch(/no single-function files, no index\/barrel files/);
    expect(prompt).toMatch(/one per main module/);
    expect(prompt).not.toMatch(/10–25|500–1500/);
  });
});

describe('size target through the pipeline (fake provider)', () => {
  it('uses seniority × duration in the prompts, the calibration event and the repair advice', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'gen-size-test-'));
    try {
      const provider = new FakeProvider();
      const events: GenerateEventInput[] = [];
      let n = 0;
      const report = (valid: boolean): ValidationReport => ({
        problemDir: '',
        valid,
        steps: [{ name: 'pristine visible tests fail', ok: valid, detail: 'x' }],
      });
      await generateProblem({
        offer: { text: OFFER_TEXT },
        research: false,
        lockfile: fakeLockfile,
        provider,
        root,
        durationMinutes: 60,
        emit: (e) => events.push(e),
        validate: async () => report(++n >= 2),
      });
      // ANALYSIS.seniority = 'senior' → senior/60 = 10–15 files, 600–1000 LOC.
      expect(provider.systems[0]).toContain('a few hundred lines'); // analyze: target unknown
      expect(provider.systems.at(-1)).toContain('10–15 source + test files');
      const designP = provider.prompts.find((p) => p.startsWith('Design a live-coding'))!;
      expect(designP).toContain('10–15 source + test files, 600–1000 non-blank lines');
      const v = events.find((e) => e.type === 'validation');
      expect(v?.type === 'validation' && v.calibration).toMatchObject({
        files: 3, // src/main.ts, src/money.ts, tests/money.test.ts (reminders.ts removed)
        sourceFiles: 2,
        testFiles: 1,
        target: { files: [10, 15], loc: [600, 1000] },
        filesInRange: false,
      });
      const repair = provider.prompts.find((p) => p.startsWith('The generated exercise failed'))!;
      expect(repair).toMatch(
        /calibration \(soft\): workspace has 3 source \+ test files.*target 10–15/,
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe('brief codebase tour', () => {
  const ws = ['src/main.ts', 'src/money.ts', 'tests/money.test.ts', 'README.md', 'package.json'];
  const opts = { minTasks: 3, testCommand: 'npm test', workspaceFiles: ws };

  it('finds the files and folders the tour names (README does not count)', () => {
    expect(
      tourFiles('Start with `src/main.ts`; money in money.ts, tests in `tests/`.', ws).sort(),
    ).toEqual(['src/main.ts', 'src/money.ts', 'tests/']);
    expect(tourFiles('Start with README.md.', ws)).toEqual([]);
  });

  it('accepts a short tour naming 2–4 files, rejects a vague or long one', () => {
    expect(briefStructureIssues(BRIEF, opts)).toEqual([]);
    const vague = BRIEF.replace(
      /A small TypeScript service: .*\n/,
      'A small TypeScript service. Start with README.md.\n',
    );
    expect(briefStructureIssues(vague, opts).join()).toMatch(/point at the 2–4 files/);
    const long = BRIEF.replace(
      /(## What you're working on\n)/,
      `$1${Array.from({ length: 14 }, (_, i) => `- line ${i}`).join('\n')}\n`,
    );
    expect(briefStructureIssues(long, opts).join()).toMatch(/short orientation/);
    // Without the workspace list (older callers) the tour is not checked.
    expect(briefStructureIssues(vague, { minTasks: 3, testCommand: 'npm test' })).toEqual([]);
  });
});
