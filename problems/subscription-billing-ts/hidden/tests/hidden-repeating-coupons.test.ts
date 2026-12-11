import { describe, expect, it } from 'vitest';
import { FixedClock } from '../../src/domain.ts';
import type { Invoice } from '../../src/domain.ts';
import { RenewalService } from '../../src/renewals.ts';
import { InMemoryStore } from '../../src/store.ts';

function fixture(extraCoupons: unknown[] = []) {
  return {
    plans: [
      { id: 'starter', name: 'Starter', priceCents: 4999, interval: 'month', currency: 'USD' },
      { id: 'growth', name: 'Growth', priceCents: 14900, interval: 'month', currency: 'USD' },
    ],
    coupons: [
      { id: 'REPEAT3', name: 'Three months', percentOff: 15, duration: 'repeating', durationInPeriods: 3, timesRedeemed: 0 },
      { id: 'CREDIT2', name: 'Two credits', amountOffCents: 6000, duration: 'repeating', durationInPeriods: 2, timesRedeemed: 0 },
      { id: 'SINGLE', name: 'One month', percentOff: 10, duration: 'repeating', durationInPeriods: 1, timesRedeemed: 0 },
      { id: 'ONCE10', name: 'Once', percentOff: 10, duration: 'once', timesRedeemed: 0 },
      { id: 'EVER20', name: 'Forever', percentOff: 20, duration: 'forever', timesRedeemed: 0 },
      ...extraCoupons,
    ],
    subscriptions: [
      {
        id: 'sub_a',
        customerId: 'cus_a',
        planId: 'starter',
        anchorDate: '2025-03-10',
        currentPeriod: { start: '2025-03-10', end: '2025-04-10' },
        status: 'active',
      },
      {
        id: 'sub_b',
        customerId: 'cus_b',
        planId: 'starter',
        anchorDate: '2025-03-10',
        currentPeriod: { start: '2025-03-10', end: '2025-04-10' },
        status: 'active',
      },
    ],
  };
}

function setup(today = '2025-03-12') {
  const store = InMemoryStore.fromFixture(fixture());
  const clock = new FixedClock(today);
  return { store, clock, service: new RenewalService(store, clock) };
}

const forSub = (invoices: Invoice[], id: string) => invoices.filter((i) => i.subscriptionId === id);
const hasDiscountLine = (invoice: Invoice | undefined) => invoice?.lines.some((l) => l.kind === 'discount') ?? false;

describe('repeating coupons: validation (hidden)', () => {
  it('loads repeating coupons from a fixture', () => {
    const store = InMemoryStore.fromFixture(fixture());
    expect(store.getSubscription('sub_a')).toBeDefined();
  });

  it('rejects repeating coupons without a positive integer durationInPeriods', () => {
    const base = { id: 'BAD', name: 'Bad', percentOff: 10, duration: 'repeating', timesRedeemed: 0 };
    expect(() => InMemoryStore.fromFixture(fixture([base]))).toThrow();
    expect(() => InMemoryStore.fromFixture(fixture([{ ...base, durationInPeriods: 0 }]))).toThrow();
    expect(() => InMemoryStore.fromFixture(fixture([{ ...base, durationInPeriods: -2 }]))).toThrow();
    expect(() => InMemoryStore.fromFixture(fixture([{ ...base, durationInPeriods: 1.5 }]))).toThrow();
  });
});

describe('repeating coupons: renewals (hidden)', () => {
  it('sets periodsRemaining to N on redemption', () => {
    const { store } = setup();
    const returned = store.redeemCoupon('sub_a', 'REPEAT3', '2025-03-12');
    expect(returned.discount).toMatchObject({ couponId: 'REPEAT3', periodsRemaining: 3 });
    expect(store.getSubscription('sub_a')?.discount).toMatchObject({ couponId: 'REPEAT3', periodsRemaining: 3 });
  });

  it('discounts exactly the next N renewal invoices', async () => {
    const { store, clock, service } = setup();
    store.redeemCoupon('sub_a', 'REPEAT3', '2025-03-12');
    const remaining: Array<number | undefined> = [];
    const invoices: Invoice[] = [];
    for (const day of ['2025-04-10', '2025-05-10', '2025-06-10', '2025-07-10', '2025-08-10']) {
      clock.set(day);
      const issued = forSub(await service.renewDue(), 'sub_a');
      expect(issued).toHaveLength(1);
      invoices.push(issued[0] as Invoice);
      remaining.push(store.getSubscription('sub_a')?.discount?.periodsRemaining);
    }
    expect(invoices.map((i) => i.discountCents)).toEqual([750, 750, 750, 0, 0]);
    expect(invoices.map((i) => i.totalCents)).toEqual([4249, 4249, 4249, 4999, 4999]);
    expect(invoices.map(hasDiscountLine)).toEqual([true, true, true, false, false]);
    expect(remaining).toEqual([2, 1, undefined, undefined, undefined]);
    expect(store.getSubscription('sub_a')?.discount).toBeUndefined();
  });

  it('does not consume periods when run twice for the same due date', async () => {
    const { store, clock, service } = setup();
    store.redeemCoupon('sub_a', 'REPEAT3', '2025-03-12');
    clock.set('2025-04-10');
    await service.renewDue();
    expect(forSub(await service.renewDue(), 'sub_a')).toEqual([]);
    expect(forSub(await new RenewalService(store, clock).renewDue(), 'sub_a')).toEqual([]);
    clock.set('2025-04-20');
    await service.renewDue();
    expect(store.getSubscription('sub_a')?.discount?.periodsRemaining).toBe(2);
    expect(store.listInvoices('sub_a')).toHaveLength(1);

    clock.set('2025-05-10');
    await service.renewDue();
    await service.renewDue();
    expect(store.getSubscription('sub_a')?.discount?.periodsRemaining).toBe(1);
  });

  it('counts down correctly when missed periods are caught up in one run', async () => {
    const { store, clock, service } = setup();
    store.redeemCoupon('sub_a', 'REPEAT3', '2025-03-12');
    clock.set('2025-07-10');
    await service.renewDue();
    const invoices = store.listInvoices('sub_a');
    expect(invoices.map((i) => i.period.start)).toEqual(['2025-04-10', '2025-05-10', '2025-06-10', '2025-07-10']);
    expect(invoices.map((i) => i.totalCents)).toEqual([4249, 4249, 4249, 4999]);
    expect(store.getSubscription('sub_a')?.discount).toBeUndefined();
  });

  it('caps repeating amount-off discounts at the subtotal', async () => {
    const { store, clock, service } = setup();
    store.redeemCoupon('sub_b', 'CREDIT2', '2025-03-12');
    const totals: number[] = [];
    for (const day of ['2025-04-10', '2025-05-10', '2025-06-10']) {
      clock.set(day);
      const invoice = forSub(await service.renewDue(), 'sub_b')[0];
      totals.push(invoice?.totalCents ?? -1);
      expect(invoice?.discountCents ?? 0).toBeLessThanOrEqual(invoice?.subtotalCents ?? 0);
    }
    expect(totals).toEqual([0, 0, 4999]);
    expect(store.getSubscription('sub_b')?.discount).toBeUndefined();
  });

  it('treats durationInPeriods 1 as a single discounted renewal', async () => {
    const { store, clock, service } = setup();
    store.redeemCoupon('sub_a', 'SINGLE', '2025-03-12');
    expect(store.getSubscription('sub_a')?.discount?.periodsRemaining).toBe(1);
    clock.set('2025-04-10');
    expect(forSub(await service.renewDue(), 'sub_a')[0]).toMatchObject({ discountCents: 500, totalCents: 4499 });
    expect(store.getSubscription('sub_a')?.discount).toBeUndefined();
    clock.set('2025-05-10');
    expect(hasDiscountLine(forSub(await service.renewDue(), 'sub_a')[0])).toBe(false);
  });
});

describe('existing durations are unchanged (hidden)', () => {
  it('once applies to exactly one renewal invoice', async () => {
    const { store, clock, service } = setup();
    store.redeemCoupon('sub_a', 'ONCE10', '2025-03-12');
    clock.set('2025-04-10');
    expect(forSub(await service.renewDue(), 'sub_a')[0]).toMatchObject({ discountCents: 500, totalCents: 4499 });
    expect(store.getSubscription('sub_a')?.discount).toBeUndefined();
    clock.set('2025-05-10');
    expect(forSub(await service.renewDue(), 'sub_a')[0]).toMatchObject({ discountCents: 0, totalCents: 4999 });
  });

  it('forever applies to every renewal and never sets periodsRemaining', async () => {
    const { store, clock, service } = setup();
    expect(store.redeemCoupon('sub_a', 'EVER20', '2025-03-12').discount?.periodsRemaining).toBeUndefined();
    for (const day of ['2025-04-10', '2025-05-10', '2025-06-10', '2025-07-10', '2025-08-10']) {
      clock.set(day);
      expect(forSub(await service.renewDue(), 'sub_a')[0]).toMatchObject({ discountCents: 1000, totalCents: 3999 });
      const discount = store.getSubscription('sub_a')?.discount;
      expect(discount?.couponId).toBe('EVER20');
      expect(discount?.periodsRemaining).toBeUndefined();
    }
  });
});
