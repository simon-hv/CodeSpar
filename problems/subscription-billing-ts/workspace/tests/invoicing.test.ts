import { describe, expect, it } from 'vitest';
import type { Coupon, Plan, Subscription } from '../src/domain.ts';
import {
  assertCouponRedeemable,
  assertValidCoupon,
  buildRenewalInvoice,
  computeDiscountCents,
  consumeDiscount,
} from '../src/invoicing.ts';

const growth: Plan = { id: 'growth', name: 'Growth', priceCents: 14900, interval: 'month', currency: 'USD' };
const starter: Plan = { id: 'starter', name: 'Starter', priceCents: 4999, interval: 'month', currency: 'USD' };
const period = { start: '2025-03-15', end: '2025-04-15' };
const subscription: Subscription = {
  id: 'sub_globex_growth',
  customerId: 'cus_globex',
  planId: 'growth',
  anchorDate: '2025-01-15',
  currentPeriod: { start: '2025-02-15', end: '2025-03-15' },
  status: 'active',
  addOns: [{ code: 'extra_seat', description: 'Additional seat', unitPriceCents: 1200, quantity: 3 }],
};
const coupon = (overrides: Partial<Coupon>): Coupon => ({
  id: 'TEST',
  name: 'Test coupon',
  duration: 'once',
  timesRedeemed: 0,
  ...overrides,
});

describe('buildRenewalInvoice', () => {
  it('itemises the plan and add-ons in integer cents', () => {
    const invoice = buildRenewalInvoice({ subscription, plan: growth, period, issuedOn: '2025-03-15' });
    expect(invoice.lines.map((l) => [l.kind, l.quantity, l.unitAmountCents, l.amountCents])).toEqual([
      ['plan', 1, 14900, 14900],
      ['add_on', 3, 1200, 3600],
    ]);
    expect(invoice).toMatchObject({ period, currency: 'USD', subtotalCents: 18500, discountCents: 0, totalCents: 18500 });
  });

  it('adds a negative discount line for a percent-off coupon', () => {
    const invoice = buildRenewalInvoice({
      subscription,
      plan: growth,
      coupon: coupon({ percentOff: 20, duration: 'forever' }),
      period,
      issuedOn: '2025-03-15',
    });
    expect(invoice).toMatchObject({ subtotalCents: 18500, discountCents: 3700, totalCents: 14800 });
    expect(invoice.lines.at(-1)).toMatchObject({ kind: 'discount', amountCents: -3700 });
  });

  it('never takes the total below zero with an amount-off coupon', () => {
    const invoice = buildRenewalInvoice({
      subscription: { ...subscription, addOns: [] },
      plan: starter,
      coupon: coupon({ amountOffCents: 5000 }),
      period,
      issuedOn: '2025-03-15',
    });
    expect(invoice).toMatchObject({ subtotalCents: 4999, discountCents: 4999, totalCents: 0 });
  });

  it('derives the invoice id from the period and numbers it by year', () => {
    const invoice = buildRenewalInvoice({ subscription, plan: growth, period, issuedOn: '2025-03-15', sequence: 42 });
    expect(invoice.id).toBe('inv_sub_globex_growth_20250315');
    expect(invoice.number).toBe('TG-2025-000042');
  });
});

describe('computeDiscountCents', () => {
  it('computes percent-off discounts', () => {
    expect(computeDiscountCents(14900, coupon({ percentOff: 25 }))).toBe(3725);
    expect(computeDiscountCents(18500, coupon({ percentOff: 100 }))).toBe(18500);
    expect(computeDiscountCents(0, coupon({ percentOff: 10 }))).toBe(0);
  });

  it('caps amount-off discounts at the subtotal', () => {
    expect(computeDiscountCents(18500, coupon({ amountOffCents: 5000 }))).toBe(5000);
    expect(computeDiscountCents(1200, coupon({ amountOffCents: 5000 }))).toBe(1200);
  });
});

describe('coupon rules', () => {
  it('rejects coupons on or after their expiry date', () => {
    const expiring = coupon({ percentOff: 25, expiresAt: '2025-01-01' });
    expect(() => assertCouponRedeemable(expiring, '2024-12-31')).not.toThrow();
    expect(() => assertCouponRedeemable(expiring, '2025-01-01')).toThrow(/expired/);
  });

  it('rejects coupons that reached their redemption limit', () => {
    expect(() => assertCouponRedeemable(coupon({ percentOff: 30, maxRedemptions: 1, timesRedeemed: 0 }), '2025-03-01')).not.toThrow();
    expect(() => assertCouponRedeemable(coupon({ percentOff: 30, maxRedemptions: 1, timesRedeemed: 1 }), '2025-03-01')).toThrow(
      /redemption limit/,
    );
  });

  it('requires exactly one discount kind', () => {
    expect(() => assertValidCoupon(coupon({ percentOff: 10, amountOffCents: 100 }))).toThrow(/exactly one/);
    expect(() => assertValidCoupon(coupon({}))).toThrow(/exactly one/);
  });

  it('uses up a once discount and keeps a forever discount', () => {
    const applied = { couponId: 'TEST', redeemedOn: '2025-02-01' };
    expect(consumeDiscount(applied, coupon({ percentOff: 10, duration: 'once' }))).toBeUndefined();
    expect(consumeDiscount(applied, coupon({ percentOff: 10, duration: 'forever' }))).toEqual(applied);
  });
});
