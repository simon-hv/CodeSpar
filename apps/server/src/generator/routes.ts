import {
  GenerateJobId,
  GenerateJobList,
  GenerateJobResponse,
  GenerateRequest,
} from '@mock-coding/shared';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { JobBusyError, type GeneratorJobs } from './jobs.js';

/** SSE `ping` period; the page treats ~2.5× this without any event as a dead stream. */
const PING_MS = 15_000;

export interface GeneratorRoutesOptions {
  jobs: GeneratorJobs;
}

/**
 * Generator API (SPEC §8). Job state and progress only ever contain strict `GenerateEvent`s
 * (spoiler-free); the generated package stays on disk under data/.
 *
 *   POST /api/generate                    → 202 { job }
 *   GET  /api/generate/jobs               → { jobs } running + recently finished, no events
 *   GET  /api/generate/jobs/:id           → { job }
 *   GET  /api/generate/jobs/:id/events    → text/event-stream (replay + live), ends with `end`.
 *        Each event carries `id: <index>`; a reconnect with `Last-Event-ID` resumes after it.
 *   POST /api/generate/jobs/:id/cancel    → 202 { job }
 */
export async function generatorRoutes(app: FastifyInstance, opts: GeneratorRoutesOptions) {
  const { jobs } = opts;
  // Open event streams: ended on shutdown, or `close()` would wait for them forever.
  const streams = new Set<() => void>();
  app.addHook('preClose', async () => {
    for (const close of [...streams]) close();
  });

  const findJob = (id: string, reply: FastifyReply) => {
    const parsed = GenerateJobId.safeParse(id);
    const job = parsed.success ? jobs.get(parsed.data) : undefined;
    if (!job) void reply.code(404).send({ error: 'job not found' });
    return job;
  };

  app.post('/api/generate', async (req, reply) => {
    const parsed = GenerateRequest.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues.map((i) => i.message).join('; ') });
    }
    try {
      const job = jobs.start(parsed.data);
      return reply.code(202).send(GenerateJobResponse.parse({ job: jobs.view(job) }));
    } catch (err) {
      if (err instanceof JobBusyError) return reply.code(409).send({ error: err.message });
      throw err;
    }
  });

  app.get('/api/generate/jobs', async () => GenerateJobList.parse({ jobs: jobs.list() }));

  app.get<{ Params: { id: string } }>('/api/generate/jobs/:id', async (req, reply) => {
    const job = findJob(req.params.id, reply);
    if (!job) return reply;
    return GenerateJobResponse.parse({ job: jobs.view(job) });
  });

  app.post<{ Params: { id: string } }>('/api/generate/jobs/:id/cancel', async (req, reply) => {
    const job = findJob(req.params.id, reply);
    if (!job) return reply;
    jobs.cancel(job);
    return reply.code(202).send(GenerateJobResponse.parse({ job: jobs.view(job) }));
  });

  app.get<{ Params: { id: string } }>('/api/generate/jobs/:id/events', (req, reply) => {
    const job = findJob(req.params.id, reply);
    if (!job) return reply;
    const lastId = Number(req.headers['last-event-id']);
    const from = Number.isInteger(lastId) && lastId >= 0 ? lastId + 1 : 0;
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    // A named event (not a comment) so the page can tell a silent dead connection (e.g. the
    // dev proxy keeping the browser side open after a server restart) from a quiet step.
    const keepAlive = setInterval(() => res.write('event: ping\ndata: {}\n\n'), PING_MS);
    let unsubscribe = () => undefined as unknown;
    const close = () => {
      clearInterval(keepAlive);
      unsubscribe();
      streams.delete(close);
      if (!res.writableEnded) res.end();
    };
    streams.add(close);
    req.raw.on('close', close);
    unsubscribe = jobs.subscribe(
      job,
      (event, index) => {
        if (event === null) {
          res.write(`event: end\ndata: ${JSON.stringify({ status: job.status })}\n\n`);
          close();
        } else {
          res.write(`id: ${index}\ndata: ${JSON.stringify(event)}\n\n`);
        }
      },
      from,
    );
    return reply;
  });
}
