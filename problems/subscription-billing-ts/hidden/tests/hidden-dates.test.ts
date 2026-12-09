import { describe, expect, it } from 'vitest';
import { addMonths } from '../../src/dates.ts';
import { gradingServer } from './grading-server.ts';

const iso = (s: string, n: number) => addMonths(new Date(s), n).toISOString();

describe('[hidden] addMonths', () => {
  it('clamps to the last day of shorter months', () => {
    expect(iso('2023-01-31T00:00:00Z', 1)).toBe('2023-02-28T00:00:00.000Z');
    expect(iso('2024-01-31T08:15:00Z', 1)).toBe('2024-02-29T08:15:00.000Z');
    expect(iso('2024-03-31T00:00:00Z', 1)).toBe('2024-04-30T00:00:00.000Z');
    expect(iso('2024-08-31T00:00:00Z', 6)).toBe('2025-02-28T00:00:00.000Z');
    expect(iso('2024-12-31T23:59:59Z', 2)).toBe('2025-02-28T23:59:59.000Z');
  });

  it('keeps the day when it exists', () => {
    expect(iso('2024-01-31T00:00:00Z', 2)).toBe('2024-03-31T00:00:00.000Z');
    expect(iso('2024-01-30T00:00:00Z', 1)).toBe('2024-02-29T00:00:00.000Z');
    expect(iso('2024-02-29T00:00:00Z', 12)).toBe('2025-02-28T00:00:00.000Z');
    expect(iso('2024-11-15T12:00:00Z', 3)).toBe('2025-02-15T12:00:00.000Z');
  });

  it('subscriptions started on the 31st get a one-month period', async () => {
    const server = await gradingServer(new Date('2024-01-31T10:00:00Z'));
    try {
      const res = await server.call('POST', '/subscriptions', { customerId: 'cus_fr', planId: 'team' });
      expect(res.body.subscription.currentPeriodEnd).toBe('2024-02-29T10:00:00.000Z');
    } finally {
      await server.close();
    }
  });
});
