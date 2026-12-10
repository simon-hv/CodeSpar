import { describe, expect, it } from 'vitest';
import { addDays, addMonths, daysBetween, daysInMonthUTC, parseIsoDate } from '../src/dates.ts';

const d = (iso: string) => new Date(iso);

describe('dates', () => {
  it('adds days and measures day spans', () => {
    expect(addDays(d('2024-02-28T00:00:00Z'), 2).toISOString()).toBe('2024-03-01T00:00:00.000Z');
    expect(daysBetween(d('2024-03-01T00:00:00Z'), d('2024-04-01T00:00:00Z'))).toBe(31);
  });

  it('knows month lengths', () => {
    expect(daysInMonthUTC(2024, 1)).toBe(29);
    expect(daysInMonthUTC(2023, 1)).toBe(28);
    expect(daysInMonthUTC(2024, 11)).toBe(31);
  });

  it('adds months keeping the day of month and the time', () => {
    expect(addMonths(d('2024-03-15T09:30:00Z'), 1).toISOString()).toBe('2024-04-15T09:30:00.000Z');
    expect(addMonths(d('2024-12-05T00:00:00Z'), 1).toISOString()).toBe('2025-01-05T00:00:00.000Z');
  });

  it('clamps to the end of shorter months', () => {
    expect(addMonths(d('2024-01-31T12:00:00Z'), 1).toISOString()).toBe('2024-02-29T12:00:00.000Z');
    expect(addMonths(d('2024-05-31T00:00:00Z'), 1).toISOString()).toBe('2024-06-30T00:00:00.000Z');
  });

  it('parses strict ISO dates', () => {
    expect(parseIsoDate('2024-02-29')?.toISOString()).toBe('2024-02-29T00:00:00.000Z');
    expect(parseIsoDate('2023-02-29')).toBeNull();
    expect(parseIsoDate('2024-2-1')).toBeNull();
  });
});
