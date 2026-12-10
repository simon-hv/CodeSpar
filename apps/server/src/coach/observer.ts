import { mkdir, open, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { SessionEvent, type SessionEvent as SessionEventValue } from '@mock-coding/shared';
import type { ProblemManifest } from '@mock-coding/shared';
import type { SessionManager } from '../sessions/manager.js';
import { readEvents } from '../sessions/eventLog.js';
import { buildObserverNote, buildProcessSnapshot, type ProcessSnapshot } from './context.js';

const NOTES_FILE = 'coach-notes.jsonl';

/**
 * SPEC §7 silent observer: every N events or M minutes it appends a private note to
 * `coach-notes.jsonl` (never served to the browser). The notes feed the end-of-session debrief.
 *
 * Reads the event log incrementally (byte offset), so a long session stays cheap.
 */

export interface ObserverOptions {
  /** New events between two notes (default 25). */
  everyNEvents?: number;
  /** Minutes between notes regardless of volume (default 5). */
  everyMMinutes?: number;
  /** Poll interval (default 5 s). */
  pollIntervalMs?: number;
}

export interface SilentObserverOptions {
  manager: SessionManager;
  dataDir: string;
  options?: ObserverOptions;
  logger?: { warn: (obj: object, msg: string) => void; info: (obj: object, msg: string) => void };
}

interface Track {
  sessionId: string;
  dir: string;
  manifest: ProblemManifest;
  offset: number;
  pending: SessionEventValue[];
  lastNoteAt: number;
}

async function readNewEvents(
  file: string,
  offset: number,
): Promise<{ events: SessionEventValue[]; offset: number }> {
  let handle;
  try {
    handle = await open(file, 'r');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { events: [], offset };
    throw err;
  }
  try {
    const info = await handle.stat();
    if (info.size <= offset) return { events: [], offset };
    const buffer = Buffer.alloc(info.size - offset);
    await handle.read(buffer, 0, buffer.length, offset);
    const text = buffer.toString('utf8');
    const lastNewline = text.lastIndexOf('\n');
    if (lastNewline === -1) return { events: [], offset }; // a partial line: wait for the next poll
    const complete = text.slice(0, lastNewline + 1);
    const nextOffset = offset + Buffer.byteLength(complete, 'utf8');
    const events: SessionEventValue[] = [];
    for (const line of complete.split('\n')) {
      if (!line.trim()) continue;
      try {
        const parsed = SessionEvent.safeParse(JSON.parse(line));
        if (parsed.success) events.push(parsed.data);
      } catch {
        // torn line: skip (the next poll re-reads from the last complete newline)
      }
    }
    return { events, offset: nextOffset };
  } finally {
    await handle.close();
  }
}

export class SilentObserver {
  private readonly tracks = new Map<string, Track>();
  private readonly options: Required<ObserverOptions>;
  private readonly logger: SilentObserverOptions['logger'];
  private readonly manager: SessionManager;
  private readonly dataDir: string;
  private readonly timer: NodeJS.Timeout;
  private closed = false;

  constructor(opts: SilentObserverOptions) {
    this.manager = opts.manager;
    this.dataDir = opts.dataDir;
    this.logger = opts.logger;
    this.options = {
      everyNEvents: opts.options?.everyNEvents ?? 25,
      everyMMinutes: opts.options?.everyMMinutes ?? 5,
      pollIntervalMs: opts.options?.pollIntervalMs ?? 5_000,
    };
    this.timer = setInterval(
      () =>
        void this.poll().catch((err) => this.logger?.warn({ err }, 'coach observer poll failed')),
      this.options.pollIntervalMs,
    );
    this.timer.unref();
  }

  /** Poll once: notes any due session, flushes ended ones. Returns the number of notes written. */
  async poll(): Promise<number> {
    if (this.closed) return 0;
    const liveIds = this.manager.liveIds();
    let notes = 0;

    for (const sessionId of liveIds) {
      let track = this.tracks.get(sessionId);
      if (!track) {
        track = {
          sessionId,
          dir: path.join(this.dataDir, 'sessions', sessionId),
          manifest: this.manager.problemOf(sessionId).manifest,
          offset: 0,
          pending: [],
          lastNoteAt: Date.now(),
        };
        this.tracks.set(sessionId, track);
      }
      const { events, offset } = await readNewEvents(
        path.join(track.dir, 'events.jsonl'),
        track.offset,
      );
      track.offset = offset;
      track.pending.push(...events);

      const byEvents = track.pending.length >= this.options.everyNEvents;
      const byMinutes = Date.now() - track.lastNoteAt >= this.options.everyMMinutes * 60_000;
      if (!byEvents && !byMinutes) continue;

      const all = await readEvents(track.dir);
      const snapshot = buildProcessSnapshot(all, track.manifest);
      const trigger = byEvents ? 'events' : 'minutes';
      await this.appendNote(track, trigger, track.pending, snapshot);
      track.pending = [];
      track.lastNoteAt = Date.now();
      notes++;
    }

    // Sessions that ended since the last poll: flush their tail, drop the track.
    for (const [sessionId, track] of [...this.tracks]) {
      if (liveIds.includes(sessionId)) continue;
      if (track.pending.length > 0) {
        const all = await readEvents(track.dir);
        await this.appendNote(
          track,
          'ended',
          track.pending,
          buildProcessSnapshot(all, track.manifest),
        );
      }
      this.tracks.delete(sessionId);
    }
    return notes;
  }

  /** Flush pending notes and stop (server shutdown, tests). */
  async stop(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.timer);
    for (const track of [...this.tracks.values()]) {
      if (track.pending.length === 0) continue;
      const all = await readEvents(track.dir);
      await this.appendNote(
        track,
        'shutdown',
        track.pending,
        buildProcessSnapshot(all, track.manifest),
      );
      track.pending = [];
    }
    this.tracks.clear();
  }

  private async appendNote(
    track: Track,
    trigger: string,
    newEvents: SessionEventValue[],
    snapshot: ProcessSnapshot,
  ): Promise<void> {
    await mkdir(track.dir, { recursive: true, mode: 0o700 });
    const record = {
      ts: new Date().toISOString(),
      kind: 'observer',
      trigger,
      eventsSinceLastNote: newEvents.length,
      note: buildObserverNote(newEvents, snapshot),
      totals: snapshot.totals,
    };
    await writeFile(path.join(track.dir, NOTES_FILE), `${JSON.stringify(record)}\n`, {
      mode: 0o600,
      flag: 'a',
    });
    this.logger?.info(
      { sessionId: track.sessionId, trigger, note: record.note },
      'coach observer note',
    );
  }
}
