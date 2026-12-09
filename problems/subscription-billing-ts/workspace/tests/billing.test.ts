import { describe, expect, it } from 'vitest';
import { buildInvoice, subscriptionLine } from '../src/billing/invoices.ts';
import { prorationLines } from '../src/billing/proration.ts';
import type { Subscription } from '../src/domain.ts';
import { PLANS } from '../src/plans.ts';
import { customers } from './helpers.ts';

const sub: Subscription = {
  id: 'sub_1',
  customerId: 'cus_fr',
  planId: 'team',
  status: 'active',
  currentPeriodStart: new Date('2024-04-01T00:00:00Z'),
  currentPeriodEnd: new Date('2024-05-01T00:00:00Z'),
  createdAt: new Date('2024-04-01T00:00:00Z'),
};

function invoiceFor(customerIndex: number, plan = PLANS.team) {
  return buildInvoice({
    id: 'inv_1',
    customer: customers[customerIndex]!,
    subscription: sub,
    periodStart: sub.currentPeriodStart,
    periodEnd: sub.currentPeriodEnd,
    lines: [subscriptionLine(plan, sub.currentPeriodStart, sub.currentPeriodEnd)],
    now: sub.createdAt,
  });
}

describe('invoices', () => {
  it('applies the customer VAT rate', () => {
    const invoice = invoiceFor(0);
    expect(invoice.subtotalCents).toBe(9_900);
    expect(invoice.taxCents).toBe(1_980);
    expect(invoice.totalCents).toBe(11_880);
    expect(invoice.lines[0]?.description).toBe('Team plan (2024-04-01 to 2024-05-01)');
  });

  it('rounds VAT to the cent', () => {
    expect(invoiceFor(1, PLANS.starter).taxCents).toBe(551); // 19% of 29.00 = 5.51
  });

  it('collects no VAT outside the EU', () => {
    const invoice = invoiceFor(2, PLANS.business);
    expect(invoice.taxCents).toBe(0);
    expect(invoice.totalCents).toBe(29_900);
  });
});

describe('proration', () => {
  it('credits the old plan and charges the new one for the remaining days', () => {
    const lines = prorationLines({
      oldPlan: PLANS.starter,
      newPlan: PLANS.team,
      periodStart: sub.currentPeriodStart,
      periodEnd: sub.currentPeriodEnd,
      changeAt: new Date('2024-04-21T15:00:00Z'),
    });
    // 10 of 30 days left
    expect(lines.map((l) => l.amountCents)).toEqual([-967, 3_300]);
  });

  it('is empty once the period is over', () => {
    expect(
      prorationLines({
        oldPlan: PLANS.starter,
        newPlan: PLANS.team,
        periodStart: sub.currentPeriodStart,
        periodEnd: sub.currentPeriodEnd,
        changeAt: new Date('2024-05-01T00:00:00Z'),
      }),
    ).toEqual([]);
  });
});
