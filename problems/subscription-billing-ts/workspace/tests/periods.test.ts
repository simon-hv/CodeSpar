import { describe, expect, it } from 'vitest';
import type { Period, Subscription } from '../src/domain.ts';
import { addInterval, isPeriodDue, nextPeriod, parseDate } from '../src/periods.ts';

function subscription(anchorDate: string, end: string): Subscription {
  return {
    id: 'sub_test',
    customerId: 'cus_test',
    planId: 'starter',
    anchorDate,
    currentPeriod: { start: anchorDate, end },
    status: 'active',
  };
}

function renew(start: Subscription, times: number): Period[] {
  const periods: Period[] = [];
  let current = start;
  for (let i = 0; i < times; i++) {
    const period = nextPeriod(current);
    periods.push(period);
    current = { ...current, currentPeriod: period };
  }
  return periods;
}

describe('addInterval', () => {
  it('clamps to the last day of a shorter month', () => {
    expect(addInterval('2025-01-31', 'month', 1)).toBe('2025-02-28');
    expect(addInterval('2024-01-31', 'month', 1)).toBe('2024-02-29');
    expect(addInterval('2025-03-31', 'month', 1)).toBe('2025-04-30');
  });

  it('rolls over year boundaries', () => {
    expect(addInterval('2025-11-15', 'month', 3)).toBe('2026-02-15');
    expect(addInterval('2025-12-31', 'month', 1)).toBe('2026-01-31');
  });

  it('adds whole years and clamps Feb 29', () => {
    expect(addInterval('2024-02-29', 'year', 1)).toBe('2025-02-28');
    expect(addInterval('2024-02-29', 'year', 4)).toBe('2028-02-29');
  });

  it('rejects malformed dates', () => {
    expect(() => addInterval('2025-02-30', 'month', 1)).toThrow(RangeError);
    expect(() => parseDate('2025/01/01')).toThrow(RangeError);
  });
});

describe('isPeriodDue', () => {
  const period = { start: '2025-03-01', end: '2025-04-01' };

  it('is not due on any day inside the period', () => {
    expect(isPeriodDue(period, '2025-03-01')).toBe(false);
    expect(isPeriodDue(period, '2025-03-31')).toBe(false);
  });

  it('is due from the exclusive end date onwards', () => {
    expect(isPeriodDue(period, '2025-04-01')).toBe(true);
    expect(isPeriodDue(period, '2025-05-10')).toBe(true);
  });
});

describe('nextPeriod', () => {
  it('starts the next period where the current one ends', () => {
    expect(nextPeriod(subscription('2025-03-15', '2025-04-15'))).toEqual({ start: '2025-04-15', end: '2025-05-15' });
  });

  it('keeps the month-end anchor across renewals', () => {
    expect(renew(subscription('2025-01-31', '2025-02-28'), 4)).toEqual([
      { start: '2025-02-28', end: '2025-03-31' },
      { start: '2025-03-31', end: '2025-04-30' },
      { start: '2025-04-30', end: '2025-05-31' },
      { start: '2025-05-31', end: '2025-06-30' },
    ]);
  });

  it('returns yearly contracts anchored on Feb 29 to the leap day', () => {
    expect(renew(subscription('2024-02-29', '2025-02-28'), 3)).toEqual([
      { start: '2025-02-28', end: '2026-02-28' },
      { start: '2026-02-28', end: '2027-02-28' },
      { start: '2027-02-28', end: '2028-02-29' },
    ]);
  });
});
