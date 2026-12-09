import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { GenerateEvent } from '@mock-coding/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { fakeBackend } from '../sessions/testFixtures.js';
import { GeneratorJobs, type GeneratorJobsOptions } from './jobs.js';
import { GeneratorError, type GenerateOptions } from './pipeline.js';
import { CANARY, FakeProvider, OFFER_TEXT } from './testFixtures.js';

type App = Awaited<ReturnType<typeof buildApp>>;
let app: App | undefined;

afterEach(async () => {
  await app?.close();
  app = undefined;
});

/** A pipeline that tries hard to leak hidden data through every channel it has. */
function leakyRun(gate?: Promise<void>) {
  return async (opts: GenerateOptions) => {
    opts.emit({ type: 'step', step: 'design', status: 'started' });
    // A leaked hidden field in an event must be rejected by the strict schema…
    expect(() =>
      opts.emit({ type: 'step', step: 'design', status: 'done', bugs: [CANARY.bugId] } as never),
    ).toThrow();
    opts.emit({ type: 'step', step: 'design', status: 'done', message: '5 files planned' });
    await gate;
    return {
      valid: true,
      rounds: 1,
      title: 'Invoice reminders',
      language: 'typescript' as const,
      problemId: 'invoice-reminders-ts',
      runDir: '/tmp/x',
    };
  };
}

async function makeApp(run: GeneratorJobsOptions['run']) {
  const jobs = new GeneratorJobs({
    prepare: async (req) => ({
      offer: { text: req.offerText, url: req.offerUrl },
      provider: new FakeProvider(),
    }),
    run,
  });
  const dataDir = await mkdtemp(path.join(tmpdir(), 'gen-routes-test-'));
  const built = await buildApp(
    {},
    { problemRoots: [], sessions: { dataDir, backend: fakeBackend() }, generatorJobs: jobs },
  );
  built.addHook('onClose', () => rm(dataDir, { recursive: true, force: true }));
  await built.ready();
  app ??= built;
  return { app: built, jobs };
}

describe('generator routes', () => {
  it('rejects bad requests', async () => {
    const { app } = await makeApp(leakyRun());
    for (const payload of [
      {},
      { offerText: OFFER_TEXT, offerUrl: 'https://example.com/job' },
      { offerUrl: 'file:///etc/passwd' },
      { offerText: 'short' },
      { offerText: OFFER_TEXT, language: 'cobol' },
      { offerText: OFFER_TEXT, extra: 1 },
    ]) {
      const res = await app.inject({ method: 'POST', url: '/api/generate', payload });
      expect(res.statusCode, JSON.stringify(payload)).toBe(400);
    }
    expect((await app.inject({ method: 'GET', url: '/api/generate/jobs/nothex' })).statusCode).toBe(
      404,
    );
    expect(
      (await app.inject({ method: 'GET', url: '/api/generate/jobs/0123456789abcdef' })).statusCode,
    ).toBe(404);
  });

  it('runs a job, streams spoiler-free events over SSE and refuses a second job meanwhile', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const { app, jobs } = await makeApp(leakyRun(gate));
    const res = await app.inject({
      method: 'POST',
      url: '/api/generate',
      payload: { offerText: OFFER_TEXT },
    });
    expect(res.statusCode).toBe(202);
    const jobId = (res.json() as { job: { id: string } }).job.id;

    const busy = await app.inject({
      method: 'POST',
      url: '/api/generate',
      payload: { offerText: OFFER_TEXT },
    });
    expect(busy.statusCode).toBe(409);

    release();
    await jobs.get(jobId)?.done;

    const sse = await app.inject({ method: 'GET', url: `/api/generate/jobs/${jobId}/events` });
    expect(sse.headers['content-type']).toMatch(/text\/event-stream/);
    const events = sse.body
      .split('\n\n')
      .filter((b) => b.startsWith('data: '))
      .map((b) => GenerateEvent.parse(JSON.parse(b.slice(6))));
    expect(events.map((e) => e.type)).toEqual(['step', 'step', 'done']);
    expect(events.at(-1)).toMatchObject({
      type: 'done',
      valid: true,
      problemId: 'invoice-reminders-ts',
    });
    expect(sse.body).toContain('event: end');

    const view = await app.inject({ method: 'GET', url: `/api/generate/jobs/${jobId}` });
    expect(view.json()).toMatchObject({ job: { id: jobId, status: 'done' } });
    for (const body of [sse.body, view.body]) {
      for (const canary of Object.values(CANARY)) expect(body).not.toContain(canary);
    }
  });

  it('only shows generator-authored error messages', async () => {
    const { app, jobs } = await makeApp(async () => {
      throw new Error(`model said: ${CANARY.mechanism}`);
    });
    const id = (
      (
        await app.inject({
          method: 'POST',
          url: '/api/generate',
          payload: { offerText: OFFER_TEXT },
        })
      ).json() as {
        job: { id: string };
      }
    ).job.id;
    await jobs.get(id)?.done;
    const view = await app.inject({ method: 'GET', url: `/api/generate/jobs/${id}` });
    expect(view.json()).toMatchObject({ job: { status: 'failed' } });
    expect(view.body).not.toContain(CANARY.mechanism);
    expect(view.body).toContain('generation failed');

    const { app: app2, jobs: jobs2 } = await makeApp(async () => {
      throw new GeneratorError('could not extract enough text from the job offer');
    });
    const id2 = (
      (
        await app2.inject({
          method: 'POST',
          url: '/api/generate',
          payload: { offerText: OFFER_TEXT },
        })
      ).json() as {
        job: { id: string };
      }
    ).job.id;
    await jobs2.get(id2)?.done;
    const view2 = await app2.inject({ method: 'GET', url: `/api/generate/jobs/${id2}` });
    expect(view2.body).toContain('could not extract enough text');
    await app2.close();
  });

  it('cancels a running job', async () => {
    const { app, jobs } = await makeApp(
      (opts) =>
        new Promise((_, reject) => {
          opts.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    );
    const id = (
      (
        await app.inject({
          method: 'POST',
          url: '/api/generate',
          payload: { offerText: OFFER_TEXT },
        })
      ).json() as {
        job: { id: string };
      }
    ).job.id;
    expect(
      (await app.inject({ method: 'POST', url: `/api/generate/jobs/${id}/cancel` })).statusCode,
    ).toBe(202);
    await jobs.get(id)?.done;
    const view = await app.inject({ method: 'GET', url: `/api/generate/jobs/${id}` });
    expect(view.json()).toMatchObject({ job: { status: 'cancelled' } });
  });
});
