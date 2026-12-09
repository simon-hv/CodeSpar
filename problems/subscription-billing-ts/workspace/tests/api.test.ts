import { afterEach, describe, expect, it } from 'vitest';
import { startServer } from './helpers.ts';

let server: Awaited<ReturnType<typeof startServer>> | undefined;

afterEach(async () => {
  await server?.close();
  server = undefined;
});

describe('HTTP API', () => {
  it('creates a subscription with its first invoice', async () => {
    server = await startServer();
    const res = await server.call('POST', '/subscriptions', { customerId: 'cus_fr', planId: 'team' });
    expect(res.status).toBe(201);
    expect(res.body.subscription.currentPeriodEnd).toBe('2024-04-10T09:00:00.000Z');
    expect(res.body.invoice.totalCents).toBe(11_880);
  });

  it('validates input', async () => {
    server = await startServer();
    const bad = await server.call('POST', '/subscriptions', { customerId: 'cus_fr', planId: 'gold' });
    expect(bad.status).toBe(400);
    const unknown = await server.call('POST', '/subscriptions', { customerId: 'nope', planId: 'team' });
    expect(unknown.status).toBe(404);
    expect((await server.call('GET', '/invoices?limit=0')).status).toBe(400);
    expect((await server.call('POST', '/invoices/inv_000001/pay')).status).toBe(400);
  });

  it('renews due subscriptions', async () => {
    server = await startServer();
    const created = await server.call('POST', '/subscriptions', { customerId: 'cus_de', planId: 'starter' });
    server.clock.advanceDays(31);
    const run = await server.call('POST', '/admin/run-renewals');
    expect(run.body.renewed).toBe(1);
    const sub = await server.call('GET', `/subscriptions/${created.body.subscription.id}`);
    expect(sub.body.currentPeriodStart).toBe('2024-04-10T09:00:00.000Z');
    expect(sub.body.currentPeriodEnd).toBe('2024-05-10T09:00:00.000Z');
  });

  it('pays an invoice once per idempotency key', async () => {
    server = await startServer();
    const created = await server.call('POST', '/subscriptions', { customerId: 'cus_fr', planId: 'team' });
    const path = `/invoices/${created.body.invoice.id}/pay`;
    const first = await server.call('POST', path, undefined, { 'idempotency-key': 'abc' });
    const again = await server.call('POST', path, undefined, { 'idempotency-key': 'abc' });
    expect(first.status).toBe(201);
    expect(again.body.id).toBe(first.body.id);
    expect(server.gateway.calls).toHaveLength(1);
  });

  it('pages through every invoice exactly once', async () => {
    server = await startServer();
    for (const customerId of ['cus_fr', 'cus_de', 'cus_us']) {
      await server.call('POST', '/subscriptions', { customerId, planId: 'team' });
      server.clock.advanceDays(1);
    }
    server.clock.advanceDays(40);
    await server.call('POST', '/admin/run-renewals');

    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const query: string = cursor ? `?limit=2&cursor=${cursor}` : '?limit=2';
      const page = await server.call('GET', `/invoices${query}`);
      expect(page.status).toBe(200);
      seen.push(...page.body.data.map((i: { id: string }) => i.id));
      cursor = page.body.nextCursor;
    } while (cursor);

    expect(seen).toHaveLength(6);
    expect(new Set(seen).size).toBe(6);
  });
});
