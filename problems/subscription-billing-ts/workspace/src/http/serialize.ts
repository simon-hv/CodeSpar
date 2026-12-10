import type { Charge, Invoice, Subscription } from '../domain.ts';

/** JSON views: dates as ISO strings. */

export function subscriptionView(s: Subscription) {
  return {
    id: s.id,
    customerId: s.customerId,
    planId: s.planId,
    status: s.status,
    currentPeriodStart: s.currentPeriodStart.toISOString(),
    currentPeriodEnd: s.currentPeriodEnd.toISOString(),
    createdAt: s.createdAt.toISOString(),
    canceledAt: s.canceledAt?.toISOString() ?? null,
  };
}

export function invoiceView(i: Invoice) {
  return {
    id: i.id,
    customerId: i.customerId,
    subscriptionId: i.subscriptionId,
    status: i.status,
    lines: i.lines,
    subtotalCents: i.subtotalCents,
    taxRatePercent: i.taxRatePercent,
    taxCents: i.taxCents,
    totalCents: i.totalCents,
    periodStart: i.periodStart.toISOString(),
    periodEnd: i.periodEnd.toISOString(),
    createdAt: i.createdAt.toISOString(),
  };
}

export function chargeView(c: Charge) {
  return {
    id: c.id,
    invoiceId: c.invoiceId,
    amountCents: c.amountCents,
    status: c.status,
    gatewayReference: c.gatewayReference,
    createdAt: c.createdAt.toISOString(),
  };
}
