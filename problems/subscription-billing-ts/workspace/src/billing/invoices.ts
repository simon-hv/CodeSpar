import type { Customer, Invoice, LineItem, Plan, Subscription } from '../domain.ts';
import { isoDate } from '../dates.ts';
import { percentOf, sumCents } from '../money.ts';
import { taxRateFor } from '../tax.ts';

export interface BuildInvoiceInput {
  id: string;
  customer: Customer;
  subscription: Subscription;
  periodStart: Date;
  periodEnd: Date;
  lines: LineItem[];
  now: Date;
}

/** Computes totals: VAT applies to the (non-negative) subtotal. */
export function buildInvoice(input: BuildInvoiceInput): Invoice {
  const subtotalCents = sumCents(input.lines.map((l) => l.amountCents));
  const taxRatePercent = taxRateFor(input.customer.country);
  const taxCents = percentOf(Math.max(subtotalCents, 0), taxRatePercent);
  return {
    id: input.id,
    customerId: input.customer.id,
    subscriptionId: input.subscription.id,
    lines: input.lines,
    subtotalCents,
    taxRatePercent,
    taxCents,
    totalCents: Math.max(subtotalCents + taxCents, 0),
    status: 'open',
    periodStart: input.periodStart,
    periodEnd: input.periodEnd,
    createdAt: input.now,
  };
}

export function subscriptionLine(plan: Plan, periodStart: Date, periodEnd: Date): LineItem {
  return {
    kind: 'subscription',
    description: `${plan.name} plan (${isoDate(periodStart)} to ${isoDate(periodEnd)})`,
    amountCents: plan.monthlyPriceCents,
  };
}
