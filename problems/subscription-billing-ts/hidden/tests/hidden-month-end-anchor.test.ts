import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { FixedClock } from '../../src/domain.ts';
import type { Period, Subscription } from '../../src/domain.ts';
import { nextPeriod } from '../../src/periods.ts';
import { RenewalService } from '../../src/renewals.ts';
import { InMemoryStore } from '../../src/store.ts';

const fixture: unknown = JSON.parse(readFileSync(new URL('../../data/fixtures.json', import.meta.url), 'utf8'));

function sub(anchorDate: string, currentPeriod: Period, planId = 'starter'): Subscription {
  return {
    id: 'sub_hidden',
    customerId: 'cus_hidden',
    planId,
    anchorDate,
    currentPeriod,
    status: 'active',
  };
}

function chain(start: Subscription, times: number): Period[] {
  const out: Period[] = [];
  let current = start;
  for (let i = 0; i < times; i++) {
    const period = nextPeriod(current);
    out.push(period);
    current = { ...current, currentPeriod: period };
  }
  return out;
}

describe('month-end anchoring (hidden)', () => {
  it('returns to the 31st after a clamped February in a leap year', () => {
    expect(chain(sub('2024-01-31', { start: '2024-01-31', end: '2024-02-29' }), 3)).toEqual([
      { start: '2024-02-29', end: '2024-03-31' },
      { start: '2024-03-31', end: '2024-04-30' },
      { start: '2024-04-30', end: '2024-05-31' },
    ]);
  });

  it('returns to the 30th after a clamped February', () => {
    expect(chain(sub('2025-01-30', { start: '2025-01-30', end: '2025-02-28' }), 3)).toEqual([
      { start: '2025-02-28', end: '2025-03-30' },
      { start: '2025-03-30', end: '2025-04-30' },
      { start: '2025-04-30', end: '2025-05-30' },
    ]);
  });

  it('keeps the 31st across a year boundary', () => {
    expect(chain(sub('2025-08-31', { start: '2025-08-31', end: '2025-09-30' }), 6)).toEqual([
      { start: '2025-09-30', end: '2025-10-31' },
      { start: '2025-10-31', end: '2025-11-30' },
      { start: '2025-11-30', end: '2025-12-31' },
      { start: '2025-12-31', end: '2026-01-31' },
      { start: '2026-01-31', end: '2026-02-28' },
      { start: '2026-02-28', end: '2026-03-31' },
    ]);
  });

  it('restores the anchor day from a period in the middle of the chain', () => {
    expect(nextPeriod(sub('2025-01-31', { start: '2025-03-31', end: '2025-04-30' }))).toEqual({
      start: '2025-04-30',
      end: '2025-05-31',
    });
    expect(nextPeriod(sub('2025-01-31', { start: '2025-01-31', end: '2025-02-28' }))).toEqual({
      start: '2025-02-28',
      end: '2025-03-31',
    });
  });

  it('restores a Feb 29 yearly anchor from a mid-chain period', () => {
    expect(nextPeriod(sub('2024-02-29', { start: '2026-02-28', end: '2027-02-28' }, 'enterprise'))).toEqual({
      start: '2027-02-28',
      end: '2028-02-29',
    });
  });

  it('leaves ordinary anchors unchanged', () => {
    expect(chain(sub('2025-01-15', { start: '2025-01-15', end: '2025-02-15' }), 2)).toEqual([
      { start: '2025-02-15', end: '2025-03-15' },
      { start: '2025-03-15', end: '2025-04-15' },
    ]);
  });

  it('renews the Jan 31 fixture subscription on the right day, run by run', async () => {
    const store = InMemoryStore.fromFixture(fixture);
    const clock = new FixedClock('2025-02-28');
    const service = new RenewalService(store, clock);
    const expected: Period[] = [
      { start: '2025-02-28', end: '2025-03-31' },
      { start: '2025-03-31', end: '2025-04-30' },
      { start: '2025-04-30', end: '2025-05-31' },
      { start: '2025-05-31', end: '2025-06-30' },
    ];
    for (const period of expected) {
      clock.set(period.start);
      const issued = (await service.renewDue()).filter((i) => i.subscriptionId === 'sub_acme_starter');
      expect(issued.map((i) => i.period)).toEqual([period]);
      expect(store.getSubscription('sub_acme_starter')?.currentPeriod).toEqual(period);
    }
  });

  it('is not due one day before the restored anchor day', async () => {
    const store = InMemoryStore.fromFixture(fixture);
    const clock = new FixedClock('2025-02-28');
    const service = new RenewalService(store, clock);
    await service.renewDue();
    clock.set('2025-03-28');
    expect((await service.renewDue()).filter((i) => i.subscriptionId === 'sub_acme_starter')).toEqual([]);
    clock.set('2025-03-30');
    expect((await service.renewDue()).filter((i) => i.subscriptionId === 'sub_acme_starter')).toEqual([]);
  });

  it('catches up a leap-year month-end subscription', async () => {
    const store = InMemoryStore.fromFixture({
      plans: [{ id: 'starter', name: 'Starter', priceCents: 4999, interval: 'month', currency: 'USD' }],
      coupons: [],
      subscriptions: [
        {
          id: 'sub_leap',
          customerId: 'cus_leap',
          planId: 'starter',
          anchorDate: '2024-01-31',
          currentPeriod: { start: '2024-01-31', end: '2024-02-29' },
          status: 'active',
        },
      ],
    });
    await new RenewalService(store, new FixedClock('2024-05-01')).renewDue();
    expect(store.listInvoices('sub_leap').map((i) => i.period)).toEqual([
      { start: '2024-02-29', end: '2024-03-31' },
      { start: '2024-03-31', end: '2024-04-30' },
      { start: '2024-04-30', end: '2024-05-31' },
    ]);
  });
});
