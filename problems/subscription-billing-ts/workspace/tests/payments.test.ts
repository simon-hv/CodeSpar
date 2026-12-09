import { describe, expect, it } from 'vitest';
import { createSubscription } from '../src/billing/subscriptions.ts';
import { payInvoice } from '../src/payments/charges.ts';
import { setup } from './helpers.ts';

describe('payInvoice', () => {
  it('charges the invoice total and marks it paid', async () => {
    const deps = await setup();
    const { invoice } = await createSubscription(deps, 'cus_fr', 'starter');
    const charge = await payInvoice(deps, invoice.id, 'key-1');
    expect(charge.status).toBe('succeeded');
    expect(charge.amountCents).toBe(3_480);
    expect((await deps.store.getInvoice(invoice.id))?.status).toBe('paid');
  });

  it('replays a retried request instead of charging twice', async () => {
    const deps = await setup();
    const { invoice } = await createSubscription(deps, 'cus_de', 'team');
    const first = await payInvoice(deps, invoice.id, 'key-1');
    const retry = await payInvoice(deps, invoice.id, 'key-1');
    expect(retry.id).toBe(first.id);
    expect(deps.gateway.calls).toHaveLength(1);
  });

  it('keeps the invoice open when the card is declined', async () => {
    const deps = await setup();
    deps.gateway.declineCardsOf('cus_us');
    const { invoice } = await createSubscription(deps, 'cus_us', 'team');
    const charge = await payInvoice(deps, invoice.id, 'key-1');
    expect(charge.status).toBe('failed');
    expect((await deps.store.getInvoice(invoice.id))?.status).toBe('open');
  });

  it('refuses to pay an invoice twice with different keys', async () => {
    const deps = await setup();
    const { invoice } = await createSubscription(deps, 'cus_fr', 'team');
    await payInvoice(deps, invoice.id, 'key-1');
    await expect(payInvoice(deps, invoice.id, 'key-2')).rejects.toThrow(/paid/);
  });
});
