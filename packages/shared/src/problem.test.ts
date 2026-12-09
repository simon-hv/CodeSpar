import { describe, expect, it } from 'vitest';
import { ProblemManifest, PublicProblem, toPublicProblem } from './problem.js';

const base = {
  id: 'ledger-ts',
  title: 'Ledger',
  language: 'typescript',
  difficulty: 'medium',
  duration_minutes: 50,
  runtime: { image: 'node:22-bookworm-slim', setup: 'npm ci' },
  commands: { test: 'npm test' },
  bugs: [{ id: 'b1', location: 'src/a.ts', symptom: 'secret', hints: ['h1'] }],
  feature: { summary: 'Add X', acceptance: ['secret acceptance'] },
  rubric: { agent_usage: 0.3 },
};

describe('ProblemManifest', () => {
  it('parses a manifest and applies defaults', () => {
    const m = ProblemManifest.parse(base);
    expect(m.runtime.network).toBe('none');
    expect(m.agent.mode).toBe('edit');
    expect(m.grading.hidden_tests_dest).toBe('tests/hidden');
  });

  it('requires exactly one of runtime.image / runtime.dockerfile', () => {
    expect(ProblemManifest.safeParse({ ...base, runtime: {} }).success).toBe(false);
    expect(
      ProblemManifest.safeParse({ ...base, runtime: { image: 'x', dockerfile: 'Dockerfile' } })
        .success,
    ).toBe(false);
    expect(
      ProblemManifest.safeParse({ ...base, runtime: { dockerfile: 'Dockerfile' } }).success,
    ).toBe(true);
  });

  it('rejects non-slug ids and escaping paths', () => {
    expect(ProblemManifest.safeParse({ ...base, id: '../x' }).success).toBe(false);
    expect(
      ProblemManifest.safeParse({ ...base, grading: { hidden_tests_dest: '../escape' } }).success,
    ).toBe(false);
    expect(
      ProblemManifest.safeParse({ ...base, runtime: { dockerfile: '/etc/Dockerfile' } }).success,
    ).toBe(false);
  });
});

describe('toPublicProblem', () => {
  it('keeps only the public allow-list', () => {
    const pub = toPublicProblem(ProblemManifest.parse(base), 'seed');
    expect(pub).toEqual({
      id: 'ledger-ts',
      title: 'Ledger',
      language: 'typescript',
      difficulty: 'medium',
      durationMinutes: 50,
      source: 'seed',
      commands: { test: 'npm test' },
      agent: { mode: 'edit' },
      feature: { summary: 'Add X' },
    });
    expect(JSON.stringify(pub)).not.toContain('secret');
  });

  it('PublicProblem rejects hidden keys', () => {
    const pub = toPublicProblem(ProblemManifest.parse(base), 'seed');
    expect(PublicProblem.safeParse({ ...pub, bugs: [] }).success).toBe(false);
    expect(
      PublicProblem.safeParse({ ...pub, feature: { summary: 'x', acceptance: [] } }).success,
    ).toBe(false);
  });
});
