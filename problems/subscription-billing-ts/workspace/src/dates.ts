/** Date helpers. Everything in the billing domain is UTC. */

export const DAY_MS = 86_400_000;

export function startOfDayUTC(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

export function addDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * DAY_MS);
}

/** Whole days between two instants (b - a), rounded to the nearest day. */
export function daysBetween(a: Date, b: Date): number {
  return Math.round((b.getTime() - a.getTime()) / DAY_MS);
}

/** Number of days in a month; `monthIndex` is 0-based like `Date#getUTCMonth`. */
export function daysInMonthUTC(year: number, monthIndex: number): number {
  return new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
}

/**
 * Same day of month, `months` later (time of day preserved). When the target month is
 * shorter, the result is clamped to its last day: Jan 31 + 1 month = Feb 28 (or 29).
 */
export function addMonths(date: Date, months: number): Date {
  const result = new Date(date.getTime());
  result.setUTCMonth(result.getUTCMonth() + months);
  return result;
}

/** `YYYY-MM-DD` */
export function isoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** Strict `YYYY-MM-DD` parser (UTC midnight). Returns null on invalid input. */
export function parseIsoDate(value: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
  if (m < 1 || m > 12 || d < 1 || d > daysInMonthUTC(y, m - 1)) return null;
  return new Date(Date.UTC(y, m - 1, d));
}
