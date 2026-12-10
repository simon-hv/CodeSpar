import type { Invoice, Subscription } from '../domain.ts';
import { addMonths } from '../dates.ts';
import { getPlan } from '../plans.ts';
import { buildInvoice, subscriptionLine } from './invoices.ts';
import type { BillingDeps } from './subscriptions.ts';

/**
 * Nightly job: every active subscription whose period ended moves to its next period and gets
 * an invoice. A subscription more than one period late is renewed once per run (it catches up
 * on the following runs, so customers never get a burst of invoices).
 */
export async function runRenewals(deps: BillingDeps): Promise<Invoice[]> {
  const { store, clock, ids } = deps;
  const now = clock.now();
  const due = await store.listSubscriptionsDue(now);
  const issued: Invoice[] = [];

  for (const subscription of due) {
    const customer = await store.getCustomer(subscription.customerId);
    if (!customer) continue;

    const periodStart = subscription.currentPeriodEnd;
    const periodEnd = addMonths(periodStart, 1);
    const renewed: Subscription = {
      ...subscription,
      currentPeriodStart: periodStart,
      currentPeriodEnd: periodEnd,
    };
    const invoice = buildInvoice({
      id: ids.next('inv'),
      customer,
      subscription: renewed,
      periodStart,
      periodEnd,
      lines: [subscriptionLine(getPlan(subscription.planId), periodStart, periodEnd)],
      now,
    });

    await store.saveInvoice(invoice);
    await store.saveSubscription(renewed);
    issued.push(invoice);
  }
  return issued;
}
