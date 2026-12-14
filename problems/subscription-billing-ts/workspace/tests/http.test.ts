import { readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FixedClock } from '../src/domain.ts';
import { createServer } from '../src/http.ts';
import { InMemoryStore } from '../src/store.ts';

const fixture: unknown = JSON.parse(readFileSync(new URL('../data/fixtures.json', import.meta.url), 'utf8'));

let server: Server;
let base: string;

beforeEach(async () => {
  server = createServer(InMemoryStore.fromFixture(fixture), new FixedClock('2025-02-28'));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

const post = (path: string, body?: unknown) =>
  fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

describe('HTTP API', () => {
  it('returns a subscription and 404 for unknown ids', async () => {
    const res = await fetch(`${base}/subscriptions/sub_acme_starter`);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      id: 'sub_acme_starter',
      currentPeriod: { start: '2025-01-31', end: '2025-02-28' },
    });
    expect((await fetch(`${base}/subscriptions/sub_nope`)).status).toBe(404);
  });

  it('redeems a coupon onto a subscription', async () => {
    const res = await post('/subscriptions/sub_acme_starter/coupon', { couponId: 'FOUNDERS30' });
    expect(res.status).toBe(200);
    expect((await res.json()).discount).toEqual({ couponId: 'FOUNDERS30', redeemedOn: '2025-02-28' });
  });

  it('rejects ineligible, unknown and missing coupons', async () => {
    await post('/subscriptions/sub_acme_starter/coupon', { couponId: 'FOUNDERS30' });
    expect((await post('/subscriptions/sub_globex_growth/coupon', { couponId: 'FOUNDERS30' })).status).toBe(422);
    expect((await post('/subscriptions/sub_globex_growth/coupon', { couponId: 'HOLIDAY24' })).status).toBe(422);
    expect((await post('/subscriptions/sub_globex_growth/coupon', { couponId: 'NOPE' })).status).toBe(404);
    expect((await post('/subscriptions/sub_globex_growth/coupon', {})).status).toBe(400);
  });

  it('runs renewals and lists the resulting invoices', async () => {
    const run = await post('/renewals/run');
    expect(run.status).toBe(200);
    expect(await run.json()).toMatchObject({ runOn: '2025-02-28', renewed: 1 });

    const list = await fetch(`${base}/subscriptions/sub_acme_starter/invoices`);
    const body = (await list.json()) as { invoices: Array<{ totalCents: number; period: unknown }> };
    expect(body.invoices).toHaveLength(1);
    expect(body.invoices[0]).toMatchObject({ totalCents: 4999, period: { start: '2025-02-28', end: '2025-03-31' } });
  });
});
