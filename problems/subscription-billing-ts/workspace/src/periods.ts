import type { Interval, Period, Subscription } from './domain.ts';

export interface CalendarDate {
  year: number;
  /** 1–12 */
  month: number;
  day: number;
}

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function parseDate(value: string): CalendarDate {
  const match = DATE_PATTERN.exec(value);
  const date = match ? { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) } : undefined;
  if (!date || date.month < 1 || date.month > 12 || date.day < 1 || date.day > daysInMonth(date.year, date.month)) {
    throw new RangeError(`Invalid calendar date "${value}" (expected YYYY-MM-DD)`);
  }
  return date;
}

export function formatDate({ year, month, day }: CalendarDate): string {
  const pad = (n: number, width: number) => String(n).padStart(width, '0');
  return `${pad(year, 4)}-${pad(month, 2)}-${pad(day, 2)}`;
}

function monthIndex(date: string): number {
  const { year, month } = parseDate(date);
  return year * 12 + (month - 1);
}

// Moves a date by whole months. A day that does not exist in the target month
// is clamped to that month's last day (Jan 31 + 1 month = Feb 28 or Feb 29).
function addMonths(date: string, months: number): string {
  const { day } = parseDate(date);
  const index = monthIndex(date) + months;
  const year = Math.floor(index / 12);
  const month = index - year * 12 + 1;
  return formatDate({ year, month, day: Math.min(day, daysInMonth(year, month)) });
}

export function addInterval(date: string, interval: Interval, count: number): string {
  if (!Number.isInteger(count)) throw new RangeError(`Interval count must be an integer, got ${count}`);
  return addMonths(date, interval === 'year' ? count * 12 : count);
}

/** The period that follows the subscription's current one. */
export function nextPeriod(subscription: Subscription): Period {
  const { currentPeriod } = subscription;
  // Periods are whole months or whole years, so the current period's length is the billing step.
  const step = monthIndex(currentPeriod.end) - monthIndex(currentPeriod.start);
  if (step <= 0) throw new RangeError(`Subscription ${subscription.id} has an empty current period`);
  return { start: currentPeriod.end, end: addMonths(currentPeriod.end, step) };
}

/** A period is due for renewal from its (exclusive) end date onwards. */
export function isPeriodDue(period: Period, today: string): boolean {
  parseDate(today);
  return today >= period.end;
}
