import { randomBytes } from 'node:crypto';
import {
  GenerateEvent,
  type GenerateJob,
  type GenerateJobStatus,
  type GenerateRequest,
} from '@mock-coding/shared';
import {
  generateProblem,
  GeneratorError,
  type GenerateEventInput,
  type GenerateOptions,
} from './pipeline.js';

type Runner = (opts: GenerateOptions) => ReturnType<typeof generateProblem>;

interface Job {
  id: string;
  status: GenerateJobStatus;
  createdAt: string;
  events: GenerateEvent[];
  /** `null` = end of stream. */
  listeners: Set<(e: GenerateEvent | null) => void>;
  abort: AbortController;
  done: Promise<void>;
}

export interface GeneratorJobsOptions {
  /** Builds the pipeline options (provider, root…) for a request. */
  prepare: (req: GenerateRequest) => Promise<Omit<GenerateOptions, 'emit' | 'signal'>>;
  run?: Runner;
  log?: { error: (obj: object, msg: string) => void };
}

export class JobBusyError extends Error {}

/**
 * Server-side generation jobs (one at a time: the Pi builds Docker images and runs tests).
 * Events are validated against the strict `GenerateEvent` schema before they are stored or
 * streamed, so nothing but spoiler-free progress can reach the browser.
 */
export class GeneratorJobs {
  private readonly jobs = new Map<string, Job>();

  constructor(private readonly opts: GeneratorJobsOptions) {}

  get(id: string): Job | undefined {
    return this.jobs.get(id);
  }

  view(job: Job): GenerateJob {
    return { id: job.id, status: job.status, createdAt: job.createdAt, events: [...job.events] };
  }

  start(req: GenerateRequest): Job {
    if ([...this.jobs.values()].some((j) => j.status === 'running')) {
      throw new JobBusyError('a generation is already running');
    }
    const job: Job = {
      id: randomBytes(8).toString('hex'),
      status: 'running',
      createdAt: new Date().toISOString(),
      events: [],
      listeners: new Set(),
      abort: new AbortController(),
      done: Promise.resolve(),
    };
    this.jobs.set(job.id, job);
    const emit = (input: GenerateEventInput) => {
      const event = GenerateEvent.parse({ ...input, at: new Date().toISOString() });
      job.events.push(event);
      for (const l of job.listeners) l(event);
    };
    const finish = (status: GenerateJobStatus) => {
      job.status = status;
      for (const l of job.listeners) l(null);
      job.listeners.clear();
    };
    job.done = (async () => {
      try {
        const base = await this.opts.prepare(req);
        const result = await (this.opts.run ?? generateProblem)({
          ...base,
          emit,
          signal: job.abort.signal,
        });
        emit({
          type: 'done',
          valid: result.valid,
          rounds: result.rounds,
          title: result.title,
          language: result.language,
          ...(result.problemId ? { problemId: result.problemId } : {}),
        });
        finish('done');
      } catch (err) {
        const cancelled = job.abort.signal.aborted;
        if (!cancelled) this.opts.log?.error({ err, jobId: job.id }, 'problem generation failed');
        // Only generator-authored messages reach the user (no model output, no hidden data).
        emit({
          type: 'error',
          message: cancelled
            ? 'cancelled'
            : err instanceof GeneratorError
              ? err.message
              : 'generation failed (details in data/generator/<run>/log.txt)',
        });
        finish(cancelled ? 'cancelled' : 'failed');
      }
    })();
    return job;
  }

  /** Replays past events then streams new ones; returns an unsubscribe function. */
  subscribe(job: Job, listener: (e: GenerateEvent | null) => void): () => void {
    for (const e of job.events) listener(e);
    if (job.status !== 'running') {
      listener(null);
      return () => undefined;
    }
    job.listeners.add(listener);
    return () => job.listeners.delete(listener);
  }

  cancel(job: Job) {
    job.abort.abort();
  }

  async close() {
    for (const job of this.jobs.values()) job.abort.abort();
    await Promise.allSettled([...this.jobs.values()].map((j) => j.done));
  }
}
