import { runRenewals } from '../billing/renewals.ts';
import { cancelSubscription, changePlan, createSubscription } from '../billing/subscriptions.ts';
import type { Clock } from '../clock.ts';
import { BadRequestError, NotFoundError } from '../errors.ts';
import type { IdGenerator } from '../ids.ts';
import { payInvoice } from '../payments/charges.ts';
import type { PaymentGateway } from '../payments/gateway.ts';
import { isPlanId } from '../plans.ts';
import type { Store } from '../store.ts';
import { paginate, parseLimit } from './pagination.ts';
import { Router } from './router.ts';
import { chargeView, invoiceView, subscriptionView } from './serialize.ts';

export interface AppDeps {
  store: Store;
  gateway: PaymentGateway;
  clock: Clock;
  ids: IdGenerator;
}

function field(body: unknown, name: string): unknown {
  return typeof body === 'object' && body !== null
    ? (body as Record<string, unknown>)[name]
    : undefined;
}

export function buildRouter(deps: AppDeps): Router {
  const router = new Router();

  router.add('GET', '/health', async () => ({ body: { status: 'ok' } }));

  router.add('POST', '/subscriptions', async ({ body }) => {
    const customerId = field(body, 'customerId');
    const planId = field(body, 'planId');
    if (typeof customerId !== 'string') throw new BadRequestError('customerId is required');
    if (!isPlanId(planId)) throw new BadRequestError('planId must be starter, team or business');
    const { subscription, invoice } = await createSubscription(deps, customerId, planId);
    return {
      status: 201,
      body: { subscription: subscriptionView(subscription), invoice: invoiceView(invoice) },
    };
  });

  router.add('GET', '/subscriptions/:id', async ({ params }) => {
    const subscription = await deps.store.getSubscription(params.id ?? '');
    if (!subscription) throw new NotFoundError(`subscription ${params.id} not found`);
    return { body: subscriptionView(subscription) };
  });

  router.add('POST', '/subscriptions/:id/change-plan', async ({ params, body }) => {
    const planId = field(body, 'planId');
    if (!isPlanId(planId)) throw new BadRequestError('planId must be starter, team or business');
    const { subscription, invoice } = await changePlan(deps, params.id ?? '', planId);
    return {
      body: {
        subscription: subscriptionView(subscription),
        invoice: invoice ? invoiceView(invoice) : null,
      },
    };
  });

  router.add('POST', '/subscriptions/:id/cancel', async ({ params }) => {
    return { body: subscriptionView(await cancelSubscription(deps, params.id ?? '')) };
  });

  router.add('GET', '/invoices', async ({ query }) => {
    const limit = parseLimit(query.get('limit'));
    const subscriptionId = query.get('subscriptionId');
    let invoices = await deps.store.listInvoices();
    if (subscriptionId) invoices = invoices.filter((i) => i.subscriptionId === subscriptionId);
    const page = paginate(invoices, limit, query.get('cursor'));
    return { body: { data: page.data.map(invoiceView), nextCursor: page.nextCursor } };
  });

  router.add('GET', '/invoices/:id', async ({ params }) => {
    const invoice = await deps.store.getInvoice(params.id ?? '');
    if (!invoice) throw new NotFoundError(`invoice ${params.id} not found`);
    return { body: invoiceView(invoice) };
  });

  router.add('POST', '/invoices/:id/pay', async ({ params, headers }) => {
    const key = headers['idempotency-key'];
    if (typeof key !== 'string' || key.length === 0) {
      throw new BadRequestError('Idempotency-Key header is required');
    }
    const charge = await payInvoice(deps, params.id ?? '', key);
    return { status: 201, body: chargeView(charge) };
  });

  // Called by the scheduler (cron) in production.
  router.add('POST', '/admin/run-renewals', async () => {
    const invoices = await runRenewals(deps);
    return { body: { renewed: invoices.length, invoiceIds: invoices.map((i) => i.id) } };
  });

  return router;
}
