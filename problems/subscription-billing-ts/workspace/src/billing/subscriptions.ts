import type { Clock } from '../clock.ts';
import type { Invoice, PlanId, Subscription } from '../domain.ts';
import { addMonths } from '../dates.ts';
import { ConflictError, NotFoundError } from '../errors.ts';
import type { IdGenerator } from '../ids.ts';
import { getPlan } from '../plans.ts';
import type { Store } from '../store.ts';
import { buildInvoice, subscriptionLine } from './invoices.ts';
import { prorationLines } from './proration.ts';

export interface BillingDeps {
  store: Store;
  clock: Clock;
  ids: IdGenerator;
}

/** Starts a monthly subscription now and issues its first invoice (billed in advance). */
export async function createSubscription(
  deps: BillingDeps,
  customerId: string,
  planId: PlanId,
): Promise<{ subscription: Subscription; invoice: Invoice }> {
  const { store, clock, ids } = deps;
  const customer = await store.getCustomer(customerId);
  if (!customer) throw new NotFoundError(`customer ${customerId} not found`);

  const now = clock.now();
  const subscription: Subscription = {
    id: ids.next('sub'),
    customerId,
    planId,
    status: 'active',
    currentPeriodStart: now,
    currentPeriodEnd: addMonths(now, 1),
    createdAt: now,
  };
  const plan = getPlan(planId);
  const invoice = buildInvoice({
    id: ids.next('inv'),
    customer,
    subscription,
    periodStart: subscription.currentPeriodStart,
    periodEnd: subscription.currentPeriodEnd,
    lines: [subscriptionLine(plan, subscription.currentPeriodStart, subscription.currentPeriodEnd)],
    now,
  });
  await store.saveSubscription(subscription);
  await store.saveInvoice(invoice);
  return { subscription, invoice };
}

/** Switches plan immediately and invoices the prorated difference. */
export async function changePlan(
  deps: BillingDeps,
  subscriptionId: string,
  newPlanId: PlanId,
): Promise<{ subscription: Subscription; invoice: Invoice | null }> {
  const { store, clock, ids } = deps;
  const subscription = await requireActive(store, subscriptionId);
  if (subscription.planId === newPlanId) return { subscription, invoice: null };

  const customer = await store.getCustomer(subscription.customerId);
  if (!customer) throw new NotFoundError(`customer ${subscription.customerId} not found`);

  const now = clock.now();
  const lines = prorationLines({
    oldPlan: getPlan(subscription.planId),
    newPlan: getPlan(newPlanId),
    periodStart: subscription.currentPeriodStart,
    periodEnd: subscription.currentPeriodEnd,
    changeAt: now,
  });
  const updated: Subscription = { ...subscription, planId: newPlanId };
  await store.saveSubscription(updated);
  if (lines.length === 0) return { subscription: updated, invoice: null };

  const invoice = buildInvoice({
    id: ids.next('inv'),
    customer,
    subscription: updated,
    periodStart: now,
    periodEnd: subscription.currentPeriodEnd,
    lines,
    now,
  });
  await store.saveInvoice(invoice);
  return { subscription: updated, invoice };
}

export async function cancelSubscription(
  deps: BillingDeps,
  subscriptionId: string,
): Promise<Subscription> {
  const subscription = await requireActive(deps.store, subscriptionId);
  const canceled: Subscription = {
    ...subscription,
    status: 'canceled',
    canceledAt: deps.clock.now(),
  };
  await deps.store.saveSubscription(canceled);
  return canceled;
}

export async function requireActive(store: Store, id: string): Promise<Subscription> {
  const subscription = await store.getSubscription(id);
  if (!subscription) throw new NotFoundError(`subscription ${id} not found`);
  if (subscription.status !== 'active') {
    throw new ConflictError(`subscription ${id} is ${subscription.status}`);
  }
  return subscription;
}
