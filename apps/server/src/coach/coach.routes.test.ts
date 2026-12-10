import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  CoachHistoryResponse,
  CoachReply,
  SessionResponse,
  type SessionEvent,
} from '@mock-coding/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { saveSettings } from '../settings.js';
import { readEvents } from '../sessions/eventLog.js';
import { fakeBackend } from '../sessions/testFixtures.js';
import { guardReply } from './guard.js';
import type { CoachProvider } from './provider.js';

const SOLUTION_PATCH = `--- a/src/paginate.py
+++ b/src/paginate.py
@@ -1,4 +1,4 @@
 def paginate(items, page, size):
     start = (page - 1) * size
-    end = start + size
+    end = start + size - 1
     return items[start:end]
`;

async function writeCoachProblem(root: string): Promise<string> {
  const dir = path.join(root, 'coach-fixture');
  await mkdir(path.join(dir, 'workspace/src'), { recursive: true });
  await mkdir(path.join(dir, 'workspace/tests'), { recursive: true });
  await mkdir(path.join(dir, 'hidden/tests'), { recursive: true });
  await writeFile(
    path.join(dir, 'problem.yaml'),
    `
id: coach-fixture
title: Coach fixture
language: python
difficulty: medium
duration_minutes: 30
runtime:
  image: python:3.13-slim
commands:
  test: python -m unittest discover -s tests -v
  run: python -m src.main
agent:
  mode: edit
bugs:
  - id: off-by-one-pagination
    location: src/paginate.py (paginate)
    symptom: "The last page drops one entry when the list length is a multiple of the page size."
    hints:
      - "Look at what happens at the boundaries of the list."
      - "The pagination tests only fail on the last page."
      - "Check the slice end index in paginate.py."
  - id: idempotency-race
    location: src/charges.py (payInvoice)
    symptom: "Two concurrent requests with the same key charge the card twice."
    hints:
      - "Check for concurrent duplicate charges."
      - "Look at the check-then-act gap in payInvoice."
      - "Reserve the idempotency key before charging."
feature:
  summary: Add a report command
  acceptance:
    - "hidden acceptance criterion that must never be hinted at live"
grading:
  hidden_tests_dest: tests/hidden
`,
  );
  await writeFile(
    path.join(dir, 'brief.md'),
    '# Coach fixture\n\nFix the bug and add the report command.\n',
  );
  await writeFile(
    path.join(dir, 'hidden/notes.md'),
    '# Interviewer notes\n\nThe pagination bug is a slice end off-by-one. Good candidates reproduce first.\n',
  );
  await writeFile(path.join(dir, 'hidden/solution.patch'), SOLUTION_PATCH);
  await writeFile(
    path.join(dir, 'workspace/src/paginate.py'),
    'def paginate(items, page, size):\n    start = (page - 1) * size\n    end = start + size\n    return items[start:end]\n',
  );
  await writeFile(path.join(dir, 'workspace/src/calc.py'), 'def add(a, b):\n    return a - b\n');
  await writeFile(
    path.join(dir, 'workspace/tests/test_paginate.py'),
    'from src.paginate import paginate\n\ndef test_last_page():\n    assert paginate([1, 2, 3], 2, 2) == [3]\n',
  );
  return dir;
}

describe('coach (SPEC §7) with a fake provider', () => {
  let tmp: string;
  let dataDir: string;
  let app: Awaited<ReturnType<typeof buildApp>>;
  let replies: string[];
  let prompts: string[];

  beforeEach(async () => {
    tmp = await mkdtemp(path.join(tmpdir(), 'mock-coding-coach-'));
    dataDir = path.join(tmp, 'data');
    await writeCoachProblem(path.join(tmp, 'problems'));
    replies = [];
    prompts = [];
    const provider: CoachProvider = {
      id: 'anthropic-api',
      async stream({ prompt }) {
        prompts.push(prompt);
        const reply = replies.shift();
        if (reply === undefined) throw new Error('no fake coach reply queued');
        return reply;
      },
    };
    const backend = fakeBackend();
    app = await buildApp(
      {},
      {
        problemRoots: [{ dir: path.join(tmp, 'problems'), source: 'seed' }],
        sessions: { dataDir, backend },
        coach: {
          createProvider: () => provider,
          observer: { everyNEvents: 3, everyMMinutes: 1e9, pollIntervalMs: 10_000 },
        },
      },
    );
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
    await rm(tmp, { recursive: true, force: true });
  });

  const createSession = async (): Promise<string> => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/sessions',
      payload: { problemId: 'coach-fixture' },
    });
    expect(res.statusCode, res.body).toBe(201);
    return SessionResponse.parse(res.json()).session.id;
  };

  const postCoach = (id: string, question?: string) =>
    app.inject({
      method: 'POST',
      url: `/api/sessions/${id}/coach`,
      payload: question === undefined ? {} : { question },
    });

  const sessionDir = (id: string) => path.join(dataDir, 'sessions', id);

  const givenHints = async (
    id: string,
  ): Promise<Extract<SessionEvent, { type: 'coach_hint_given' }>[]> =>
    (await readEvents(sessionDir(id))).filter(
      (event): event is Extract<SessionEvent, { type: 'coach_hint_given' }> =>
        event.type === 'coach_hint_given',
    );

  it('returns a short hint, logs request/answer and exposes it in history', async () => {
    const id = await createSession();
    replies.push('Start by running the failing test and reading the exact error.');
    const res = await postCoach(id, 'the last page drops an entry');
    expect(res.statusCode).toBe(200);
    const reply = CoachReply.parse(res.json());
    expect(reply.hint).toBe('Start by running the failing test and reading the exact error.');
    expect(reply.level).toBe(0);
    expect(reply.source).toBe('model');
    expect(reply.blocked).toBe(false);
    // No hidden bug id / topic key on the wire (escalation state stays server-side).
    expect('topic' in reply).toBe(false);
    expect('bugId' in reply).toBe(false);

    // The authorized rung is in the prompt; later rungs are not.
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain('Look at what happens at the boundaries of the list.');
    expect(prompts[0]).not.toContain('The pagination tests only fail on the last page.');
    // Hidden data is part of the coach's input, server-side.
    expect(prompts[0]).toContain('INTERVIEWER NOTES');
    expect(prompts[0]).toContain('The pagination bug is a slice end off-by-one');
    // But hidden ids never reach the model either: the prompt uses index/location only.
    expect(prompts[0]).not.toContain('off-by-one-pagination');
    expect(prompts[0]).not.toContain('idempotency-race');
    // Stable part first (cacheable prefix: brief + notes), then the per-request part.
    expect(prompts[0]!.startsWith('CANDIDATE-FACING BRIEF')).toBe(true);
    expect(prompts[0]!.indexOf('INTERVIEWER NOTES')).toBeLessThan(
      prompts[0]!.indexOf('The candidate asked'),
    );

    // One usage line per hint (numbers only, nothing from the prompt).
    const usageRaw = await readFile(path.join(sessionDir(id), 'usage.jsonl'), 'utf8');
    const usageLines = usageRaw
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(usageLines).toEqual([
      expect.objectContaining({
        kind: 'coach',
        ok: true,
        extra: { attempts: 1, blocked: false },
      }),
    ]);
    expect(usageRaw).not.toContain('slice end off-by-one');

    const events = await readEvents(sessionDir(id));
    const requested = events.find((event) => event.type === 'coach_hint_requested');
    if (!requested || requested.type !== 'coach_hint_requested') throw new Error('missing request');
    expect(requested.question).toBe('the last page drops an entry');
    const given = await givenHints(id);
    expect(given).toHaveLength(1);
    expect(given[0]).toMatchObject({
      requestId: requested.requestId,
      hint: reply.hint,
      topic: 'off-by-one-pagination',
      level: 0,
      bugId: 'off-by-one-pagination',
      source: 'model',
      blocked: false,
    });

    const historyRes = await app.inject({
      method: 'GET',
      url: `/api/sessions/${id}/coach/history`,
    });
    const history = CoachHistoryResponse.parse(historyRes.json());
    expect(history.entries).toHaveLength(1);
    expect(history.entries).toEqual([
      expect.objectContaining({
        question: 'the last page drops an entry',
        hint: reply.hint,
        level: 0,
      }),
    ]);
    expect(history.entries.some((entry) => 'topic' in entry || 'bugId' in entry)).toBe(false);
    expect(historyRes.body).not.toContain('off-by-one-pagination');
  });

  it('never leaks hidden manifest data in the reply or history', async () => {
    const id = await createSession();
    // Names the hidden bug id, quotes a later rung, an interviewer note and the fix line.
    replies.push(
      'The bug off-by-one-pagination is a slice end off-by-one. ' +
        'The pagination tests only fail on the last page. ' +
        'The pagination bug is a slice end off-by-one. ' +
        'The fix is end = start + size - 1.',
    );
    replies.push('Look at what happens at the boundaries of the list.');
    const res = await postCoach(id, 'the last page drops an entry');
    expect(res.statusCode).toBe(200);

    // The offending reply was regenerated; the safe one is what the browser sees.
    expect(res.body).not.toContain('off-by-one-pagination');
    expect(res.body).not.toContain('The pagination tests only fail on the last page.');
    expect(res.body).not.toContain('The pagination bug is a slice end off-by-one');
    expect(res.body).not.toContain('end = start + size - 1');
    const reply = CoachReply.parse(res.json());
    expect(reply.hint).toBe('Look at what happens at the boundaries of the list.');
    expect('bugId' in reply).toBe(false);
    expect('topic' in reply).toBe(false);
    expect(prompts).toHaveLength(2); // rejected once, then repaired

    const historyRes = await app.inject({
      method: 'GET',
      url: `/api/sessions/${id}/coach/history`,
    });
    expect(historyRes.statusCode).toBe(200);
    expect(historyRes.body).not.toContain('off-by-one-pagination');
    expect(historyRes.body).not.toContain('slice end off-by-one');
    expect(historyRes.body).not.toContain('end = start + size - 1');
    const history = CoachHistoryResponse.parse(historyRes.json());
    expect(history.entries).toHaveLength(1);
    expect(history.entries).toEqual([
      expect.objectContaining({
        hint: 'Look at what happens at the boundaries of the list.',
        level: 0,
      }),
    ]);
    expect(history.entries.some((entry) => 'topic' in entry || 'bugId' in entry)).toBe(false);
  });

  it('escalates the ladder on repeated asks about the same bug and caps at the last rung', async () => {
    const id = await createSession();
    const levels: number[] = [];
    for (let i = 0; i < 4; i++) {
      replies.push(`Hint number ${i + 1}.`);
      const res = await postCoach(id, 'the last page drops an entry');
      expect(res.statusCode).toBe(200);
      levels.push(CoachReply.parse(res.json()).level);
    }
    expect(levels).toEqual([0, 1, 2, 2]);
    expect(prompts[0]).toContain('Look at what happens at the boundaries of the list.');
    expect(prompts[1]).toContain('The pagination tests only fail on the last page.');
    expect(prompts[2]).toContain('Check the slice end index in paginate.py.');
    expect(prompts[3]).toContain('Check the slice end index in paginate.py.');
    expect(prompts[0]).not.toContain('Check the slice end index');

    expect((await givenHints(id)).map((event) => event.level)).toEqual([0, 1, 2, 2]);
  });

  it('regenerates a reply that contains a code block or a solution line', async () => {
    const id = await createSession();
    replies.push('Here is the fix:\n```python\nend = start + size - 1\n```');
    replies.push('Try adjusting the slice end so the last page keeps the extra entry.');
    const res = await postCoach(id, 'the last page drops an entry');
    expect(res.statusCode).toBe(200);
    const reply = CoachReply.parse(res.json());
    expect(reply.hint).toBe('Try adjusting the slice end so the last page keeps the extra entry.');
    expect(reply.source).toBe('model');
    expect(reply.blocked).toBe(false);
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContain('REPAIR:');
    expect(prompts[1]).not.toContain('```python');

    const given = await givenHints(id);
    expect(given).toHaveLength(1);
    expect(given[0]).toMatchObject({ source: 'model', blocked: false, hint: reply.hint });
  });

  it('falls back to a process-only hint when every attempt is a spoiler', async () => {
    const id = await createSession();
    replies.push('```python\nend = start + size - 1\n```');
    replies.push('--- a/src/paginate.py\n+++ b/src/paginate.py\n@@ -1,1 +1,1 @@');
    replies.push('You need `end = start + size - 1`.');
    const res = await postCoach(id, 'the last page drops an entry');
    expect(res.statusCode).toBe(200);
    const reply = CoachReply.parse(res.json());
    expect(reply.blocked).toBe(true);
    expect(reply.source).toBe('fallback');
    expect(reply.hint).toContain('reproduce the failure first');
    expect(reply.hint).not.toMatch(/```|diff --git/);
    expect(prompts).toHaveLength(3); // initial + 2 repairs

    const given = await givenHints(id);
    expect(given).toHaveLength(1);
    expect(given[0]).toMatchObject({ source: 'fallback', blocked: true, hint: reply.hint });
  });

  it('answers a no-question request as a general hint without a ladder', async () => {
    const id = await createSession();
    replies.push('Take a breath and look at the diff before changing more code.');
    const res = await postCoach(id);
    expect(res.statusCode).toBe(200);
    const reply = CoachReply.parse(res.json());
    expect('topic' in reply).toBe(false);
    expect('bugId' in reply).toBe(false);
    expect(reply.level).toBe(0);
    expect(prompts[0]).toContain('pressed the coach button with no question');
  });

  it('pairs history questions with answers', async () => {
    const id = await createSession();
    replies.push('First answer.');
    replies.push('Second answer.');
    await postCoach(id, 'the last page drops an entry');
    await postCoach(id, 'the idempotency race charges twice');

    const historyRes = await app.inject({
      method: 'GET',
      url: `/api/sessions/${id}/coach/history`,
    });
    const history = CoachHistoryResponse.parse(historyRes.json());
    expect(history.entries.map((entry) => entry.question)).toEqual([
      'the last page drops an entry',
      'the idempotency race charges twice',
    ]);
    // The hidden bug ids stay server-side: they are not in the history the browser reads.
    expect(historyRes.body).not.toContain('off-by-one-pagination');
    expect(historyRes.body).not.toContain('idempotency-race');
    expect(history.entries.some((entry) => 'topic' in entry || 'bugId' in entry)).toBe(false);
  });

  it('returns 409 when the configured provider has no API key, and 404/400 elsewhere', async () => {
    const id = await createSession();
    await saveSettings(dataDir, { provider: 'anthropic-api', model: 'default' });
    const blocked = await postCoach(id, 'anything');
    expect(blocked.statusCode).toBe(409);
    expect(blocked.body).toContain('No Anthropic API key configured');
    expect(
      (await readEvents(sessionDir(id))).some((event) => event.type === 'coach_hint_requested'),
    ).toBe(false);

    expect((await postCoach('0123456789abcdef', 'x')).statusCode).toBe(404);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/sessions/${id}/coach`,
          payload: { question: 42 },
        })
      ).statusCode,
    ).toBe(400);

    await app.inject({ method: 'POST', url: `/api/sessions/${id}/end` });
    expect((await postCoach(id, 'x')).statusCode).toBe(404);
    // History survives the end (the Coach tab can still show what was said).
    expect(
      (await app.inject({ method: 'GET', url: `/api/sessions/${id}/coach/history` })).statusCode,
    ).toBe(200);
  });

  it('the silent observer appends private notes every N events, mode 600, never via the API', async () => {
    const id = await createSession();
    for (let i = 0; i < 4; i++) {
      const res = await app.inject({
        method: 'PUT',
        url: `/api/sessions/${id}/files/content`,
        payload: { path: 'src/calc.py', content: `value = ${i}\n` },
      });
      expect(res.statusCode).toBe(200);
    }
    const notesFile = path.join(sessionDir(id), 'coach-notes.jsonl');
    await expect(stat(notesFile)).rejects.toThrow();

    await app.coach.observer.poll();

    const notes = (await readFile(notesFile, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    expect(notes.length).toBeGreaterThanOrEqual(1);
    expect(notes[0]).toMatchObject({ kind: 'observer', trigger: 'events' });
    expect(notes[0].note).toContain('file_saved');
    expect((await stat(notesFile)).mode & 0o777).toBe(0o600);

    // The notes are private: no endpoint serves them.
    const history = await app.inject({
      method: 'GET',
      url: `/api/sessions/${id}/coach/history`,
    });
    expect(history.body).not.toContain('silent observer');
    expect(history.body).not.toContain('coach-notes');
  });
});

describe('guard fixtures', () => {
  it('never lets a patch line through, even when it is embedded in prose', () => {
    expect(guardReply('The answer is `end = start + size - 1`.', SOLUTION_PATCH)).toEqual({
      ok: false,
      reason: 'solution_line',
    });
    expect(guardReply('fine, run the test first', SOLUTION_PATCH)).toEqual({ ok: true });
  });

  it('blocks hidden bug ids and unauthorized rungs or interviewer notes', () => {
    const forbiddenLines = [
      'The pagination tests only fail on the last page.',
      'The pagination bug is a slice end off-by-one.',
      'Good candidates reproduce first.',
    ];
    const options = {
      hiddenIds: ['off-by-one-pagination', 'idempotency-race'],
      forbiddenLines,
    };

    // Naming the hidden bug (or another bug) is a leak, even without code.
    expect(
      guardReply(
        'The bug off-by-one-pagination is a slice end off-by-one.',
        SOLUTION_PATCH,
        options,
      ),
    ).toEqual({ ok: false, reason: 'hidden_id' });
    expect(
      guardReply('The idempotency-race may also be involved.', SOLUTION_PATCH, options),
    ).toEqual({ ok: false, reason: 'hidden_id' });

    // Later rungs and interviewer notes are forbidden; the authorized rung is not.
    expect(
      guardReply('The pagination tests only fail on the last page.', SOLUTION_PATCH, options),
    ).toEqual({ ok: false, reason: 'forbidden_text' });
    expect(
      guardReply('The pagination bug is a slice end off-by-one.', SOLUTION_PATCH, options),
    ).toEqual({ ok: false, reason: 'forbidden_text' });
    expect(
      guardReply('Look at what happens at the boundaries of the list.', SOLUTION_PATCH, options),
    ).toEqual({ ok: true });
  });
});
