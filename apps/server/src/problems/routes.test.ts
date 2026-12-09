import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ProblemDetailResponse, ProblemListResponse } from '@mock-coding/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { defaultProblemRoots, loadProblems } from './loader.js';

// Every hidden value carries this marker: if it ever shows up in a response body, we leak.
const CANARY = 'CANARY_HIDDEN_7f3a';

const manifest = (id: string) => `
id: ${id}
title: Fixture problem
language: typescript
difficulty: medium
duration_minutes: 50
company_context: "Generic SaaS"
runtime:
  image: node:22-bookworm-slim
  setup: npm ci
commands:
  test: npm test
  run: npm start
agent:
  mode: chat
bugs:
  - id: ${CANARY}-bug-id
    location: src/${CANARY}.ts
    symptom: "${CANARY} symptom"
    hints: ["${CANARY} hint 1", "${CANARY} hint 2"]
feature:
  summary: Add a public feature
  acceptance: ["${CANARY} acceptance"]
rubric:
  agent_usage: 0.3
grading:
  hidden_tests_dest: tests/${CANARY}
`;

async function writeFixture(root: string, slug: string, yaml: string) {
  const dir = path.join(root, slug);
  await mkdir(path.join(dir, 'workspace', 'src'), { recursive: true });
  await mkdir(path.join(dir, 'hidden', 'tests'), { recursive: true });
  await writeFile(path.join(dir, 'problem.yaml'), yaml);
  await writeFile(path.join(dir, 'brief.md'), '# Brief\n\nFix the service and add the feature.\n');
  await writeFile(path.join(dir, 'workspace', 'src', 'index.ts'), 'export {};\n');
  await writeFile(path.join(dir, 'hidden', 'notes.md'), `${CANARY} interviewer notes`);
  await writeFile(path.join(dir, 'hidden', 'solution.patch'), `${CANARY} patch`);
  await writeFile(path.join(dir, 'hidden', 'tests', 'x.test.ts'), `// ${CANARY} hidden test`);
}

describe('problem API', () => {
  let tmp: string;
  let app: Awaited<ReturnType<typeof buildApp>>;

  beforeAll(async () => {
    tmp = await mkdtemp(path.join(tmpdir(), 'mock-coding-problems-'));
    const seeds = path.join(tmp, 'problems');
    const generated = path.join(tmp, 'data', 'problems');
    await writeFixture(seeds, 'fixture-one', manifest('fixture-one'));
    await writeFixture(generated, 'fixture-two', manifest('fixture-two'));
    await writeFixture(generated, 'broken', 'id: Not A Slug\n');
    app = await buildApp({}, { problemRoots: defaultProblemRoots(tmp) });
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
    await rm(tmp, { recursive: true, force: true });
  });

  it('lists seed + generated problems as PublicProblem only', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/problems' });
    expect(res.statusCode).toBe(200);
    expect(res.body).not.toContain(CANARY);
    const body = ProblemListResponse.parse(res.json());
    expect(body.problems.map((p) => [p.id, p.source])).toEqual([
      ['fixture-one', 'seed'],
      ['fixture-two', 'generated'],
    ]);
    expect(Object.keys(body.problems[0]!).sort()).toEqual(
      [
        'agent',
        'commands',
        'companyContext',
        'difficulty',
        'durationMinutes',
        'feature',
        'id',
        'language',
        'source',
        'title',
      ].sort(),
    );
    expect(body.problems[0]!.feature).toEqual({ summary: 'Add a public feature' });
  });

  it('returns one problem + its brief without hidden fields or files', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/problems/fixture-one' });
    expect(res.statusCode).toBe(200);
    expect(res.body).not.toContain(CANARY);
    for (const hiddenKey of ['bugs', 'rubric', 'grading', 'acceptance', 'hints', 'runtime']) {
      expect(res.body).not.toContain(`"${hiddenKey}"`);
    }
    const body = ProblemDetailResponse.parse(res.json());
    expect(body.brief).toContain('Fix the service');
    expect(body.problem.agent.mode).toBe('chat');
  });

  it('404s on unknown ids and path tricks', async () => {
    for (const url of [
      '/api/problems/nope',
      '/api/problems/..%2Ffixture-one%2Fhidden',
      '/api/problems/fixture-one%2Fhidden%2Fnotes.md',
      '/api/problems/broken',
    ]) {
      const res = await app.inject({ method: 'GET', url });
      expect(res.statusCode, url).toBe(404);
      expect(res.body).not.toContain(CANARY);
    }
  });

  it('reports invalid packages instead of throwing', async () => {
    const { problems, issues } = await loadProblems(defaultProblemRoots(tmp));
    expect([...problems.keys()]).toEqual(['fixture-one', 'fixture-two']);
    expect(issues).toHaveLength(1);
    expect(issues[0]!.dir).toMatch(/broken$/);
  });
});

describe('committed seed problems', () => {
  it('all parse and load', async () => {
    const { problems, issues } = await loadProblems(defaultProblemRoots().slice(0, 1));
    expect(issues).toEqual([]);
    expect(problems.size).toBeGreaterThanOrEqual(2);
    const languages = new Set([...problems.values()].map((p) => p.manifest.language));
    expect(languages).toEqual(new Set(['typescript', 'python']));
    for (const p of problems.values()) expect(p.manifest.bugs.length).toBeGreaterThanOrEqual(2);
  });
});
