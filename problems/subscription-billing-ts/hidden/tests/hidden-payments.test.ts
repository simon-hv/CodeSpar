import { describe, expect, it } from 'vitest';
import { createSubscription } from '../../src/billing/subscriptions.ts';
import { payInvoice } from '../../src/payments/charges.ts';
import { gradingDeps, gradingServer } from './grading-server.ts';

describe('[hidden] idempotent payments under concurrency', () => {
  it('concurrent requests with the same key charge the card once', async () => {
    const deps = await gradingDeps();
    const { invoice } = await createSubscription(deps, 'cus_fr', 'team');
    const results = await Promise.all([
      payInvoice(deps, invoice.id, 'dup'),
      payInvoice(deps, invoice.id, 'dup'),
      payInvoice(deps, invoice.id, 'dup'),
    ]);
    expect(deps.gateway.calls).toHaveLength(1);
    expect(new Set(results.map((c) => c.id)).size).toBe(1);
    expect(await deps.store.listChargesForInvoice(invoice.id)).toHaveLength(1);
    expect((await deps.store.getInvoice(invoice.id))?.status).toBe('paid');
  });

  it('double click on Pay through the API charges once', async () => {
    const server = await gradingServer();
    try {
      const created = await server.call('POST', '/subscriptions', { customerId: 'cus_de', planId: 'business' });
      const path = `/invoices/${created.body.invoice.id}/pay`;
      const [a, b] = await Promise.all([
        server.call('POST', path, undefined, { 'idempotency-key': 'click-1' }),
        server.call('POST', path, undefined, { 'idempotency-key': 'click-1' }),
      ]);
      expect(a.body.id).toBeDefined();
      expect(b.body.id).toBe(a.body.id);
      expect(server.gateway.calls).toHaveLength(1);
    } finally {
      await server.close();
    }
  });

  it('still replays sequential retries and rejects key reuse on another invoice', async () => {
    const deps = await gradingDeps();
    const first = await createSubscription(deps, 'cus_fr', 'starter');
    const second = await createSubscription(deps, 'cus_de', 'starter');
    const charge = await payInvoice(deps, first.invoice.id, 'k');
    expect((await payInvoice(deps, first.invoice.id, 'k')).id).toBe(charge.id);
    await expect(payInvoice(deps, second.invoice.id, 'k')).rejects.toThrow();
    expect(deps.gateway.calls).toHaveLength(1);
  });
});
