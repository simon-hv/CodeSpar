import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { FixedClock } from '../../src/domain.ts';
import type { Coupon, Plan, Subscription } from '../../src/domain.ts';
import { buildRenewalInvoice, computeDiscountCents } from '../../src/invoicing.ts';
import { RenewalService } from '../../src/renewals.ts';
import { InMemoryStore } from '../../src/store.ts';

const fixture: unknown = JSON.parse(readFileSync(new URL('../../data/fixtures.json', import.meta.url), 'utf8'));

const percent = (percentOff: number): Coupon => ({
  id: 'PCT',
  name: 'Percent coupon',
  percentOff,
  duration: 'once',
  timesRedeemed: 0,
});

const starter: Plan = { id: 'starter', name: 'Starter', priceCents: 4999, interval: 'month', currency: 'USD' };
const baseSub: Subscription = {
  id: 'sub_round',
  customerId: 'cus_round',
  planId: 'starter',
  anchorDate: '2025-03-10',
  currentPeriod: { start: '2025-03-10', end: '2025-04-10' },
  status: 'active',
};
const period = { start: '2025-04-10', end: '2025-05-10' };

describe('percent-off rounding (hidden)', () => {
  it('rounds 15% of 4999 up to 750 cents', () => {
    expect(computeDiscountCents(4999, percent(15))).toBe(750);
  });

  it('rounds fractional cents half up', () => {
    expect(computeDiscountCents(1999, percent(15))).toBe(300); // 299.85
    expect(computeDiscountCents(4999, percent(10))).toBe(500); // 499.9
    expect(computeDiscountCents(4999, percent(25))).toBe(1250); // 1249.75
    expect(computeDiscountCents(4990, percent(15))).toBe(749); // 748.5
    expect(computeDiscountCents(10, percent(15))).toBe(2); // 1.5
    expect(computeDiscountCents(1234, percent(15))).toBe(185); // 185.1
    expect(computeDiscountCents(14900, percent(20))).toBe(2980);
  });

  it('builds a Starter invoice with LAUNCH15 totalling 4249', () => {
    const invoice = buildRenewalInvoice({ subscription: baseSub, plan: starter, coupon: percent(15), period, issuedOn: '2025-04-10' });
    expect(invoice).toMatchObject({ subtotalCents: 4999, discountCents: 750, totalCents: 4249 });
    expect(invoice.lines.find((l) => l.kind === 'discount')?.amountCents).toBe(-750);
  });

  it('rounds on the full subtotal including add-ons', () => {
    const invoice = buildRenewalInvoice({
      subscription: {
        ...baseSub,
        addOns: [{ code: 'extra_seat', description: 'Additional seat', unitPriceCents: 1200, quantity: 1 }],
      },
      plan: starter,
      coupon: percent(15),
      period,
      issuedOn: '2025-04-10',
    });
    expect(invoice).toMatchObject({ subtotalCents: 6199, discountCents: 930, totalCents: 5269 });
  });

  it('renews the fixture Starter subscription with LAUNCH15 at 4249', async () => {
    const store = InMemoryStore.fromFixture(fixture);
    const invoices = await new RenewalService(store, new FixedClock('2025-03-10')).renewDue();
    expect(invoices.find((i) => i.subscriptionId === 'sub_umbrella_starter')).toMatchObject({
      subtotalCents: 4999,
      discountCents: 750,
      totalCents: 4249,
    });
  });

  it('applies the same rounding after redeeming LAUNCH15 through the store', async () => {
    const store = InMemoryStore.fromFixture(fixture);
    store.redeemCoupon('sub_acme_starter', 'LAUNCH15', '2025-02-20');
    const invoices = await new RenewalService(store, new FixedClock('2025-02-28')).renewDue();
    expect(invoices.find((i) => i.subscriptionId === 'sub_acme_starter')).toMatchObject({
      discountCents: 750,
      totalCents: 4249,
    });
  });
});
