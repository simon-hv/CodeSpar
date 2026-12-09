import { appendFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import { SessionEvent, SessionEventBody } from '@mock-coding/shared';
import { createTwoFilesPatch } from 'diff';

export const EVENTS_FILE = 'events.jsonl';

/** Max size of a diff stored in a `file_saved` event. */
export const MAX_DIFF_CHARS = 20_000;

/**
 * Append-only JSONL event log for one session (SPEC §5). Appends are serialized so lines never
 * interleave; every event is validated against the shared zod union before it is written.
 */
export class EventLog {
  private chain: Promise<unknown> = Promise.resolve();
  readonly file: string;

  constructor(sessionDir: string) {
    this.file = path.join(sessionDir, EVENTS_FILE);
  }

  /** Validates, timestamps and appends an event. Resolves once it is on disk. */
  append(body: SessionEventBody): Promise<SessionEvent> {
    const parsed = SessionEventBody.parse(body);
    const event = { ts: new Date().toISOString(), ...parsed } as SessionEvent;
    const line = `${JSON.stringify(event)}\n`;
    const p = this.chain.then(() => appendFile(this.file, line, { encoding: 'utf8', mode: 0o600 }));
    this.chain = p.catch(() => undefined);
    return p.then(() => event);
  }

  /** Waits for pending appends. */
  async flush(): Promise<void> {
    await this.chain;
  }
}

/** Reads and validates every event of a session log (invalid lines are skipped). */
export async function readEvents(sessionDir: string): Promise<SessionEvent[]> {
  let raw: string;
  try {
    raw = await readFile(path.join(sessionDir, EVENTS_FILE), 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw err;
  }
  const events: SessionEvent[] = [];
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    try {
      const parsed = SessionEvent.safeParse(JSON.parse(line));
      if (parsed.success) events.push(parsed.data as SessionEvent);
    } catch {
      // torn line (crash mid-write): skip
    }
  }
  return events;
}

/** Unified diff of a file save, truncated to keep the log readable. */
export function fileDiff(
  rel: string,
  before: string | null,
  after: string,
): { diff: string; diffTruncated: boolean } {
  const diff = createTwoFilesPatch(
    before === null ? '/dev/null' : `a/${rel}`,
    `b/${rel}`,
    before ?? '',
    after,
    undefined,
    undefined,
    { context: 3 },
  );
  if (diff.length <= MAX_DIFF_CHARS) return { diff, diffTruncated: false };
  return { diff: `${diff.slice(0, MAX_DIFF_CHARS)}\n… (truncated)\n`, diffTruncated: true };
}
