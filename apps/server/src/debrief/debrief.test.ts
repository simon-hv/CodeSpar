import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  DebriefReport,
  PublicDebriefReport,
  SessionListResponse,
  SessionResponse,
  resolveDebriefWeights,
} from '@mock-coding/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { fakeBackend } from '../sessions/testFixtures.js';
import type { ContainerBackend } from '../sessions/backend.js';
import type { StartContainerOptions } from '../sessions/container.js';
import { readEvents } from '../sessions/eventLog.js';
import type { CoachProvider } from '../coach/provider.js';

const CANARY = 'CANARY_DEBRIEF_7x';

const DEBRIEF_JSON = {
  bugs: [
    {
      id: `${CANARY}-bug-a`,
      status: 'fixed',
      evidence: 'Fixed the addition and checked it with the visible test.',
    },
    {
      id: `${CANARY}-bug-b`,
      status: 'not_fixed',
      evidence: 'No change to the policy file in the final diff.',
    },
  ],
  feature: { status: 'implemented', summary: 'Added the summary command.' },
  timeline: ['First edit came before any test run.', 'Visible tests went green after the fix.'],
  scores: [
    { axis: 'understanding', score: 4, justification: 'Read the brief and explored the code.' },
    { axis: 'debugging', score: 3, justification: 'Fixed one bug without reproducing it.' },
    { axis: 'agent_usage', score: 5, justification: 'Precise prompts and reviewed every diff.' },
    { axis: 'verification', score: 4, justification: 'Ran the tests and checked edge cases.' },
    { axis: 'code_quality', score: 4, justification: 'Small, focused diff.' },
    { axis: 'time_management', score: 3, justification: 'Finished with time to spare.' },
  ],
  improvements: ['Reproduce before editing', 'Check edge cases yourself', 'Keep the diff focused'],
};

async function writeFixture(root: string): Promise<string> {
  const dir = path.join(root, 'debrief-fixture');
  await mkdir(path.join(dir, 'workspace/src'), { recursive: true });
  await mkdir(path.join(dir, 'workspace/tests'), { recursive: true });
  await mkdir(path.join(dir, 'hidden/tests'), { recursive: true });
  await writeFile(
    path.join(dir, 'problem.yaml'),
    `
id: debrief-fixture
title: Debrief fixture
language: python
difficulty: medium
duration_minutes: 50
runtime:
  image: python:3.13-slim
commands:
  test: python -m unittest discover -s tests -v
  run: python -m src.main
agent:
  mode: edit
bugs:
  - id: ${CANARY}-bug-a
    location: src/calc.py (add)
    symptom: "${CANARY} symptom a: addition subtracts"
    hints:
      - "${CANARY} hint a"
      - "second rung"
  - id: ${CANARY}-bug-b
    location: src/policy.py (apply)
    symptom: "${CANARY} symptom b: policy cap"
    hints:
      - "${CANARY} hint b"
feature:
  summary: Add a summary command
  acceptance:
    - "${CANARY} acceptance one"
    - "acceptance two"
rubric:
  agent_usage: 0.3
grading:
  hidden_tests_dest: tests/hidden
`,
  );
  await writeFile(
    path.join(dir, 'brief.md'),
    `# Debrief fixture\n\nFix the bugs and add the summary command.\n`,
  );
  await writeFile(
    path.join(dir, 'hidden/notes.md'),
    `# Interviewer notes\n\n${CANARY} notes: reproduce first, then verify.\n`,
  );
  await writeFile(
    path.join(dir, 'hidden/solution.patch'),
    `--- a/src/calc.py\n+++ b/src/calc.py\n@@ -1 +1 @@\n-return a - b\n+return a + b\n# ${CANARY} solution line\n`,
  );
  await writeFile(path.join(dir, 'workspace/src/calc.py'), 'def add(a, b):\n    return a - b\n');
  await writeFile(
    path.join(dir, 'workspace/src/policy.py'),
    'def apply(amount, cap):\n    return min(amount, cap)\n',
  );
  await writeFile(
    path.join(dir, 'workspace/src/main.py'),
    'from src.calc import add\n\nprint(add(2, 3))\n',
  );
  await writeFile(
    path.join(dir, 'workspace/tests/test_calc.py'),
    'from src.calc import add\n\ndef test_add():\n    assert add(2, 3) == 5\n',
  );
  await writeFile(
    path.join(dir, 'hidden/tests/test_hidden.py'),
    `# ${CANARY} hidden test
def test_hidden():
    assert True
`,
  );
  return dir;
}

/** Backend that passes the graded run only when the hidden tests were copied in. */
function gradingBackend(visibleExit = 1, gradedExit = 0): ContainerBackend {
  const base = fakeBackend();
  let workspace: string | undefined;
  return {
    ...base,
    start: async (options: StartContainerOptions) => {
      workspace = options.workspaceDir;
      return base.start(options);
    },
    execStream: async (_containerId, _cmd, env, onOutput) => {
      const command = env.find((line) => line.startsWith('MC_CMD='))?.slice(7) ?? '';
      const graded = workspace
        ? await access(path.join(workspace, 'tests/hidden/test_hidden.py')).then(
            () => true,
            () => false,
          )
        : false;
      onOutput(`running ${command}\n`);
      onOutput(graded ? 'hidden ok\n' : 'visible failing\n');
      return { done: Promise.resolve(graded ? gradedExit : visibleExit) };
    },
  };
}

function fakeCoach(replies: string[]): CoachProvider {
  let index = 0;
  return {
    id: 'api-key',
    async stream() {
      const reply = replies[index++];
      if (reply === undefined) throw new Error('no fake coach reply queued');
      return reply;
    },
  };
}

const DEBIFF_APP_OPTS = {
  coach: {
    observer: { everyNEvents: 1e9, everyMMinutes: 1e9, pollIntervalMs: 1e9 },
  },
};

describe('debrief (SPEC §7)', () => {
  let tmp: string;
  let dataDir: string;
  let app: Awaited<ReturnType<typeof buildApp>>;

  const build = async (
    opts: {
      sessionTimerMs?: number;
      replies?: string[];
      visibleExit?: number;
      gradedExit?: number;
    } = {},
  ) => {
    const queued = opts.replies ?? [JSON.stringify(DEBRIEF_JSON)];
    const backend = gradingBackend(opts.visibleExit ?? 1, opts.gradedExit ?? 0);
    app = await buildApp(
      {},
      {
        problemRoots: [{ dir: path.join(tmp, 'problems'), source: 'seed' }],
        sessions: { dataDir, backend, sessionTimerMs: opts.sessionTimerMs ?? 10 ** 9 },
        coach: {
          ...DEBIFF_APP_OPTS.coach,
          createProvider: () => fakeCoach(queued),
        },
        debrief: { timeoutMs: 5_000, maxRepairs: 1, gradingTimeoutMs: 5_000 },
      },
    );
    await app.ready();
  };

  const createSession = async (): Promise<string> => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/sessions',
      payload: { problemId: 'debrief-fixture' },
    });
    expect(res.statusCode, res.body).toBe(201);
    return SessionResponse.parse(res.json()).session.id;
  };

  const endSession = (id: string) => app.inject({ method: 'POST', url: `/api/sessions/${id}/end` });

  const reportPath = (id: string) => path.join(dataDir, 'sessions', id, 'report.json');

  beforeEach(async () => {
    tmp = await mkdtemp(path.join(tmpdir(), 'mock-coding-debrief-'));
    dataDir = path.join(tmp, 'data');
    await writeFixture(path.join(tmp, 'problems'));
  });

  afterEach(async () => {
    await app?.close();
    await rm(tmp, { recursive: true, force: true });
  });

  it('grades visible+hidden, writes a zod-validated report, and exposes a redacted public report', async () => {
    await build();
    const id = await createSession();
    // The candidate fixes the visible bug (the policy bug stays).
    await writeFile(
      path.join(dataDir, 'sessions', id, 'workspace/src/calc.py'),
      'def add(a, b):\n    return a + b\n',
    );

    const ended = await endSession(id);
    expect(ended.statusCode).toBe(200);
    const session = SessionResponse.parse(ended.json()).session;
    expect(session.status).toBe('ended');
    expect(session.debrief?.available).toBe(true);
    expect(session.debrief?.overallScore).toBeDefined();

    const report = DebriefReport.parse(JSON.parse(await readFile(reportPath(id), 'utf8')));
    expect(report.status).toBe('complete');
    if (report.status !== 'complete' || !report.scores || !report.improvements || !report.reveal) {
      throw new Error('expected a complete debrief report');
    }
    const bugA = report.bugs[0];
    const bugB = report.bugs[1];
    if (!bugA || !bugB) throw new Error('expected two bug findings');
    expect(report.problemId).toBe('debrief-fixture');
    expect(report.bugs.map((bug) => bug.id)).toEqual([`${CANARY}-bug-a`, `${CANARY}-bug-b`]);
    expect(bugA.status).toBe('fixed');
    expect(bugB.status).toBe('not_fixed');
    expect(report.feature.status).toBe('implemented');
    expect(report.feature.acceptance).toHaveLength(2);
    expect(report.scores).toHaveLength(6);
    expect(report.improvements).toHaveLength(3);
    expect(report.timeline.at(-1)).toContain('End-of-session grading');
    expect(report.reveal.solution).toContain(CANARY);
    expect(report.reveal.notes).toContain(CANARY);

    // Weighted overall uses the manifest override (agent_usage 0.3), normalized.
    const weights = resolveDebriefWeights({ agent_usage: 0.3 });
    const expected =
      Math.round(report.scores.reduce((sum, score) => sum + score.score * score.weight, 0) * 100) /
      100;
    expect(report.overallScore).toBe(expected);
    for (const score of report.scores) expect(score.weight).toBeCloseTo(weights[score.axis], 10);

    // Hidden tests were copied in only for the graded run, then removed.
    await expect(
      access(path.join(dataDir, 'sessions', id, 'workspace/tests/hidden/test_hidden.py')),
    ).rejects.toThrow();
    expect(report.tests.visible?.exitCode).toBe(1);
    expect(report.tests.graded?.exitCode).toBe(0);
    expect(report.tests.hiddenTestsCopied).toBe(true);

    // Public report: no hidden ids/locations/acceptance/solution/notes/hidden output.
    const publicRes = await app.inject({ method: 'GET', url: `/api/sessions/${id}/report` });
    expect(publicRes.statusCode).toBe(200);
    const publicReport = PublicDebriefReport.parse(publicRes.json());
    expect(publicReport.status).toBe('complete');
    expect(publicReport.bugs).toHaveLength(2);
    expect(publicReport.bugs.map((bug) => bug.status)).toEqual(['fixed', 'not_fixed']);
    expect(publicReport.scores).toHaveLength(6);
    expect(publicReport.overallScore).toBe(expected);
    expect(publicReport.tests.graded?.outputAvailable).toBe(true);
    const wire = publicRes.body;
    for (const hidden of [
      CANARY,
      'src/calc.py',
      'src/policy.py',
      'acceptance one',
      'notes: reproduce first',
      'solution line',
      'hidden test',
    ]) {
      expect(wire).not.toContain(hidden);
    }

    // The explicit reveal returns the full report (sanctioned "Show solution").
    const revealRes = await app.inject({
      method: 'GET',
      url: `/api/sessions/${id}/report?reveal=1`,
    });
    expect(revealRes.statusCode).toBe(200);
    expect(revealRes.body).toContain(CANARY);
    expect(DebriefReport.parse(revealRes.json()).reveal?.solution).toContain(CANARY);

    // The sessions list carries the public summary (scores, no hidden data).
    const listRes = await app.inject({ method: 'GET', url: '/api/sessions' });
    const list = SessionListResponse.parse(listRes.json());
    const listed = list.sessions.find((session) => session.id === id);
    expect(listed?.debrief?.available).toBe(true);
    expect(listed?.debrief?.overallScore).toBe(expected);
    expect(listRes.body).not.toContain(CANARY);
  });

  it('writes an unavailable report (no scores) when the coach cannot produce valid JSON', async () => {
    await build({ replies: ['I cannot help with that.', 'Still not json.', 'Nope.'] });
    const id = await createSession();
    const ended = await endSession(id);
    expect(ended.statusCode).toBe(200);
    expect(SessionResponse.parse(ended.json()).session.debrief?.available).toBe(false);

    const report = DebriefReport.parse(JSON.parse(await readFile(reportPath(id), 'utf8')));
    expect(report.status).toBe('unavailable');
    expect(report.error).toBeTruthy();
    expect(report.scores).toBeUndefined();
    expect(report.bugs).toEqual([]);
    // Test results are still recorded.
    expect(report.tests.ran).toBe(true);

    const publicRes = await app.inject({ method: 'GET', url: `/api/sessions/${id}/report` });
    expect(publicRes.statusCode).toBe(200);
    const publicReport = PublicDebriefReport.parse(publicRes.json());
    expect(publicReport.status).toBe('unavailable');
    expect(publicReport.scores).toBeUndefined();
    expect(publicReport.bugs).toEqual([]);
    expect(publicRes.body).not.toContain(CANARY);
  });

  it('ends with reason "timer" and debriefs when the duration expires', async () => {
    await build({ sessionTimerMs: 150 });
    const id = await createSession();
    const started = Date.now();
    let ended = await app.inject({ method: 'GET', url: `/api/sessions/${id}` });
    while (
      ended.statusCode === 200 &&
      SessionResponse.parse(ended.json()).session.status === 'running'
    ) {
      if (Date.now() - started > 5_000) throw new Error('session did not end by the timer');
      await new Promise((resolve) => setTimeout(resolve, 50));
      ended = await app.inject({ method: 'GET', url: `/api/sessions/${id}` });
    }
    const session = SessionResponse.parse(ended.json()).session;
    expect(session.endReason).toBe('timer');
    expect(session.debrief?.available).toBe(true);
    expect(JSON.parse(await readFile(reportPath(id), 'utf8')).status).toBe('complete');
  });

  it('keeps the session alive on overtime and ends it on the new deadline', async () => {
    await build({ sessionTimerMs: 300 });
    const id = await createSession();

    // The route exposes the default 15-minute overtime window.
    const extended = await app.inject({ method: 'POST', url: `/api/sessions/${id}/overtime` });
    expect(extended.statusCode).toBe(200);
    const session = SessionResponse.parse(extended.json()).session;
    expect(session.overtimeUntil).toBeDefined();
    expect(Date.parse(session.overtimeUntil!) - Date.now()).toBeGreaterThan(14 * 60_000);

    // The original 300 ms timer was cancelled: still running well past it.
    await new Promise((resolve) => setTimeout(resolve, 500));
    const still = await app.inject({ method: 'GET', url: `/api/sessions/${id}` });
    expect(still.statusCode).toBe(200);
    expect(SessionResponse.parse(still.json()).session.status).toBe('running');

    // A short window (test tuning) ends with reason 'timer' and a debrief, like any timer end.
    await app.sessions.extend(id, 0.02);
    const started = Date.now();
    let ended = still;
    while (
      ended.statusCode === 200 &&
      SessionResponse.parse(ended.json()).session.status === 'running'
    ) {
      if (Date.now() - started > 10_000) throw new Error('session did not end after overtime');
      await new Promise((resolve) => setTimeout(resolve, 50));
      ended = await app.inject({ method: 'GET', url: `/api/sessions/${id}` });
    }
    const final = SessionResponse.parse(ended.json()).session;
    expect(final.endReason).toBe('timer');
    expect(final.debrief?.available).toBe(true);
    expect(final.overtimeUntil).toBeUndefined(); // cleared once the session ended
  }, 15_000);

  it('refuses overtime after the session ended', async () => {
    await build();
    const id = await createSession();
    await endSession(id);
    const res = await app.inject({ method: 'POST', url: `/api/sessions/${id}/overtime` });
    expect(res.statusCode).toBe(404);
  });

  it('does not double-debrief when End and the timer race', async () => {
    await build({ sessionTimerMs: 10 ** 9 });
    const id = await createSession();
    const [a, b] = await Promise.all([endSession(id), endSession(id)]);
    expect(a.statusCode).toBe(200);
    expect(b.statusCode).toBe(200);
    const report = DebriefReport.parse(JSON.parse(await readFile(reportPath(id), 'utf8')));
    expect(report.status).toBe('complete');
    // One grading pass: one visible + one graded event pair.
    const events = await readEvents(path.join(dataDir, 'sessions', id));
    const gradingRuns = events.filter(
      (event) => event.type === 'debrief_tests_run' && event.phase === 'graded',
    );
    expect(gradingRuns).toHaveLength(1);
  });
});
