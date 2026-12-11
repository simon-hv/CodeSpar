import { randomBytes } from 'node:crypto';
import {
  GenerateEvent,
  type GenerateJob,
  type GenerateJobInputs,
  type GenerateJobStatus,
  type GenerateJobSummary,
  type GenerateRequest,
} from '@codespar/shared';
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
  finishedAt?: string;
  inputs: GenerateJobInputs;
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
  /** Finished jobs are forgotten after this long (default 24 h)… */
  keepFinishedMs?: number;
  /** …or once more than this many finished jobs are kept (default 10). */
  maxFinished?: number;
  now?: () => number;
}

export class JobBusyError extends Error {}

/** Public echo of the request: the pasted offer is reduced to its length. */
function inputsOf(req: GenerateRequest): GenerateJobInputs {
  return {
    ...(req.offerUrl
      ? { source: 'url' as const, offerUrl: req.offerUrl }
      : { source: 'text' as const, offerChars: req.offerText?.length ?? 0 }),
    ...(req.language ? { language: req.language } : {}),
    ...(req.difficulty ? { difficulty: req.difficulty } : {}),
    ...(req.durationMinutes ? { durationMinutes: req.durationMinutes } : {}),
  };
}

/**
 * Server-side generation jobs (one at a time: each job builds Docker images and runs tests,
 * which is heavy on small hosts).
 * Events are validated against the strict `GenerateEvent` schema before they are stored or
 * streamed, so nothing but spoiler-free progress can reach the browser. Jobs live in memory:
 * a server restart forgets them (the page reports the job as gone).
 */
export class GeneratorJobs {
  private readonly jobs = new Map<string, Job>();

  constructor(private readonly opts: GeneratorJobsOptions) {}

  private now() {
    return this.opts.now?.() ?? Date.now();
  }

  get(id: string): Job | undefined {
    return this.jobs.get(id);
  }

  /** Running + recently finished jobs, newest first. */
  list(): GenerateJobSummary[] {
    this.prune();
    return [...this.jobs.values()].reverse().map((j) => this.summary(j));
  }

  summary(job: Job): GenerateJobSummary {
    let title: string | undefined;
    let problemId: string | undefined;
    for (const e of job.events) {
      if (e.type === 'offer') title = `${e.offer.company}, ${e.offer.product}`;
      if (e.type === 'done') {
        title = e.title;
        problemId = e.problemId;
      }
    }
    return {
      id: job.id,
      status: job.status,
      createdAt: job.createdAt,
      ...(job.finishedAt ? { finishedAt: job.finishedAt } : {}),
      inputs: { ...job.inputs },
      ...(title ? { title } : {}),
      ...(problemId ? { problemId } : {}),
    };
  }

  view(job: Job): GenerateJob {
    return { ...this.summary(job), events: [...job.events] };
  }

  /** Drops finished jobs that are too old or beyond the cap (Map order = creation order). */
  private prune() {
    const keepMs = this.opts.keepFinishedMs ?? 24 * 3600_000;
    const max = this.opts.maxFinished ?? 10;
    const finished = [...this.jobs.values()].filter((j) => j.status !== 'running');
    finished.forEach((j, i) => {
      const old = j.finishedAt && this.now() - Date.parse(j.finishedAt) > keepMs;
      if (old || i < finished.length - max) this.jobs.delete(j.id);
    });
  }

  start(req: GenerateRequest): Job {
    if ([...this.jobs.values()].some((j) => j.status === 'running')) {
      throw new JobBusyError('a generation is already running');
    }
    this.prune();
    const job: Job = {
      id: randomBytes(8).toString('hex'),
      status: 'running',
      createdAt: new Date(this.now()).toISOString(),
      inputs: inputsOf(req),
      events: [],
      listeners: new Set(),
      abort: new AbortController(),
      done: Promise.resolve(),
    };
    this.jobs.set(job.id, job);
    const emit = (input: GenerateEventInput) => {
      const event = GenerateEvent.parse({ ...input, at: new Date(this.now()).toISOString() });
      job.events.push(event);
      for (const l of job.listeners) l(event);
    };
    const finish = (status: GenerateJobStatus) => {
      job.status = status;
      job.finishedAt = new Date(this.now()).toISOString();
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

  /**
   * Replays past events from index `from` (SSE `Last-Event-ID` + 1 on a reconnect, else 0),
   * then streams new ones; the listener gets each event with its index. Returns an
   * unsubscribe function.
   */
  subscribe(
    job: Job,
    listener: (e: GenerateEvent | null, index: number) => void,
    from = 0,
  ): () => void {
    job.events.slice(from).forEach((e, i) => listener(e, from + i));
    if (job.status !== 'running') {
      listener(null, job.events.length);
      return () => undefined;
    }
    const live = (e: GenerateEvent | null) => listener(e, job.events.length - (e ? 1 : 0));
    job.listeners.add(live);
    return () => job.listeners.delete(live);
  }

  cancel(job: Job) {
    job.abort.abort();
  }

  async close() {
    for (const job of this.jobs.values()) job.abort.abort();
    await Promise.allSettled([...this.jobs.values()].map((j) => j.done));
  }
}
