import { DebriefReport, ProblemManifest, PublicDebriefReport } from '@mock-coding/shared';
import { describe, expect, it } from 'vitest';
import { hiddenLiterals, publicReport, screenPublicText } from './build.js';

/** SPEC §7: spoiler-free justifications are public only when they carry no hidden data. */

const CANARY = 'CANARY_PUBLIC_JUST';

const manifest = ProblemManifest.parse({
  id: 'public-justification',
  title: 'Public justification fixture',
  language: 'python',
  difficulty: 'medium',
  duration_minutes: 45,
  runtime: { image: 'python:3.13-slim' },
  commands: { test: 'python -m pytest', run: 'python -m src.main' },
  agent: { mode: 'edit' },
  bugs: [
    {
      id: `${CANARY}-bug`,
      location: 'src/ledger.py (settle)',
      symptom: 'refunds are counted twice in the balance',
      hints: ['look at how refunds are aggregated'],
    },
    {
      id: `${CANARY}-short`,
      location: 'src/calc.py (add)',
      symptom: 'sum is off by one',
      hints: ['compare with the expected total'],
    },
  ],
  feature: {
    summary: 'Add an export command',
    acceptance: ['export writes one CSV row per entry'],
  },
  grading: { hidden_tests_dest: 'tests/hidden' },
});

const SOLUTION = '--- a/src/ledger.py\n+++ b/src/ledger.py\n+    total = sum(set(refunds))\n';
const NOTES = 'Interviewer: watch whether they reproduce the duplicate refund first.';
const HIDDEN_TESTS = ['test_refund_dedup.py'];

const literals = hiddenLiterals(manifest, SOLUTION, NOTES, HIDDEN_TESTS);

describe('screenPublicText', () => {
  it.each([
    ['bug id', `Handled ${CANARY}-bug well.`],
    ['function name, other case', 'The SETTLE step was the key.'],
    ['function-name inflection', 'Spent long on the settling path.'],
    ['file name', 'Opened ledger.py first.'],
    ['path', 'Explored src/ledger before editing.'],
    ['symptom line, re-cased', 'Saw that Refunds are counted twice in the balance.'],
    ['hint line', 'Did not look at how refunds are aggregated.'],
    ['acceptance line', 'Made sure export writes one CSV row per entry.'],
    ['solution line', 'Wrote total = sum(set(refunds)) as the fix.'],
    ['notes line', 'Interviewer: watch whether they reproduce the duplicate refund first.'],
    ['hidden test stem', 'The test_refund_dedup case stayed red.'],
    ['short identifier in code context', 'Changed the add function without a test.'],
    ['backticks', 'Called `main` twice.'],
    ['empty', '   '],
    ['too long', 'Explored carefully. '.repeat(40)],
  ])('withholds text containing a %s', (_label, text) => {
    expect(screenPublicText(text, literals)).toBeUndefined();
  });

  it.each([
    'Read the brief and explored the code before the first edit.',
    'Fixed one of the bugs without reproducing the failure first.',
    'Added a regression test before asking the agent for a change.',
    'Reviewed every agent diff and rejected one that widened the scope.',
  ])('keeps a process-only sentence: %s', (text) => {
    expect(screenPublicText(`  ${text} `, literals)).toBe(text);
  });
});

const baseReport = {
  schemaVersion: 1,
  status: 'complete',
  sessionId: '0123456789abcdef',
  problemId: 'public-justification',
  problemTitle: 'Public justification fixture',
  endReason: 'user',
  startedAt: '2026-12-10T10:00:00.000Z',
  endedAt: '2026-12-10T10:40:00.000Z',
  durationMs: 2_400_000,
  tests: {
    ran: true,
    visible: null,
    graded: {
      command: 'python -m pytest',
      exitCode: 1,
      durationMs: 10,
      passed: false,
      outputTail: `FAILED ${HIDDEN_TESTS[0]} ${CANARY}`,
      truncated: false,
    },
    hiddenTestsCopied: true,
  },
  bugs: [
    { id: `${CANARY}-bug`, location: 'src/ledger.py (settle)', status: 'fixed', evidence: 'x' },
    { id: `${CANARY}-short`, location: 'src/calc.py (add)', status: 'not_fixed', evidence: 'y' },
  ],
  feature: {
    status: 'implemented',
    summary: 'Export added.',
    acceptance: ['export writes one CSV row per entry'],
  },
  timeline: ['Coach timeline mentioning ledger.py.'],
  overallScore: 3,
  improvements: ['a', 'b', 'c'],
  generatedAt: '2026-12-10T10:41:00.000Z',
  reveal: { solution: SOLUTION, notes: NOTES },
} as const;

const axes = [
  'understanding',
  'debugging',
  'agent_usage',
  'verification',
  'code_quality',
  'time_management',
] as const;

describe('publicReport justifications', () => {
  it('exposes only screened publicJustification, never the detailed justification', () => {
    const report = DebriefReport.parse({
      ...baseReport,
      scores: axes.map((axis, index) => ({
        axis,
        weight: 1 / 6,
        score: 3,
        justification: `Detailed ${CANARY}: the settle function in src/ledger.py double-counts refunds.`,
        publicJustification:
          index === 1
            ? 'Fixed the settling logic quickly.' // leaks an inflection → withheld
            : `Process-only note number ${index}.`,
      })),
    });
    const pub = PublicDebriefReport.parse(publicReport(report, manifest, HIDDEN_TESTS));
    expect(pub.scores?.map((score) => score.justification)).toEqual([
      'Process-only note number 0.',
      undefined,
      'Process-only note number 2.',
      'Process-only note number 3.',
      'Process-only note number 4.',
      'Process-only note number 5.',
    ]);
    const wire = JSON.stringify(pub);
    for (const hidden of [
      CANARY,
      'ledger',
      'settl',
      'double-counts',
      'refund',
      'CSV row',
      'sum(set',
      'test_refund_dedup',
      'Detailed',
    ]) {
      expect(wire).not.toContain(hidden);
    }
  });

  it('keeps stored reports without publicJustification working (no justification exposed)', () => {
    const report = DebriefReport.parse({
      ...baseReport,
      scores: axes.map((axis) => ({
        axis,
        weight: 1 / 6,
        score: 4,
        justification: `Detailed ${CANARY}: mentions src/ledger.py.`,
      })),
    });
    const pub = PublicDebriefReport.parse(publicReport(report, manifest));
    expect(pub.scores).toHaveLength(6);
    expect(pub.scores?.every((score) => score.justification === undefined)).toBe(true);
    expect(JSON.stringify(pub)).not.toContain(CANARY);
    expect(JSON.stringify(pub)).not.toContain('ledger');
  });
});
