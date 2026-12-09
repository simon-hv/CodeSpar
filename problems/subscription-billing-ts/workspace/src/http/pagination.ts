import { BadRequestError } from '../errors.ts';

export interface Page<T> {
  data: T[];
  /** Opaque cursor for the next page, null on the last page. */
  nextCursor: string | null;
}

interface CursorPayload {
  createdAt: number;
}

export function encodeCursor(item: { createdAt: Date }): string {
  const payload: CursorPayload = { createdAt: item.createdAt.getTime() };
  return Buffer.from(JSON.stringify(payload)).toString('base64url');
}

export function decodeCursor(cursor: string): CursorPayload {
  try {
    const payload = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as unknown;
    if (
      typeof payload === 'object' &&
      payload !== null &&
      typeof (payload as CursorPayload).createdAt === 'number'
    ) {
      return payload as CursorPayload;
    }
  } catch {
    // fall through
  }
  throw new BadRequestError('invalid cursor');
}

export const MAX_PAGE_SIZE = 100;

export function parseLimit(raw: string | null, fallback = 20): number {
  if (raw === null) return fallback;
  const limit = Number(raw);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE_SIZE) {
    throw new BadRequestError(`limit must be an integer between 1 and ${MAX_PAGE_SIZE}`);
  }
  return limit;
}

/** Keyset pagination over items already sorted oldest first. */
export function paginate<T extends { id: string; createdAt: Date }>(
  items: T[],
  limit: number,
  cursor: string | null,
): Page<T> {
  let rest = items;
  if (cursor !== null) {
    const after = decodeCursor(cursor);
    rest = items.filter((item) => item.createdAt.getTime() > after.createdAt);
  }
  const data = rest.slice(0, limit);
  const last = data.at(-1);
  return {
    data,
    nextCursor: rest.length > limit && last ? encodeCursor(last) : null,
  };
}
