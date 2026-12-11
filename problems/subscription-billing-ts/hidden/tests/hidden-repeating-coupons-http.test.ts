import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FixedClock } from '../../src/domain.ts';
import { createServer } from '../../src/http.ts';
import { InMemoryStore } from '../../src/store.ts';

const fixture = {
  plans: [{ id: 'starter', name: 'Starter', priceCents: 4999, interval: 'month', currency: 'USD' }],
  coupons: [
    { id: 'REPEAT2', name: 'Two months', percentOff: 15, duration: 'repeating', durationInPeriods: 2, timesRedeemed: 0 },
  ],
  subscriptions: [
    {
      id: 'sub_http',
      customerId: 'cus_http',
      planId: 'starter',
      anchorDate: '2025-03-10',
      currentPeriod: { start: '2025-03-10', end: '2025-04-10' },
      status: 'active',
    },
  ],
};

let server: Server;
let base: string;
let clock: FixedClock;

beforeEach(async () => {
  clock = new FixedClock('2025-03-12');
  server = createServer(InMemoryStore.fromFixture(fixture), clock);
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

interface SubBody {
  discount?: { couponId: string; periodsRemaining?: number };
}

const getSub = async (): Promise<SubBody> => (await (await fetch(`${base}/subscriptions/sub_http`)).json()) as SubBody;

describe('repeating coupons over HTTP (hidden)', () => {
  it('redeems a repeating coupon and counts it down through renewal runs', async () => {
    const redeem = await post('/subscriptions/sub_http/coupon', { couponId: 'REPEAT2' });
    expect(redeem.status).toBe(200);
    expect(((await redeem.json()) as SubBody).discount).toMatchObject({ couponId: 'REPEAT2', periodsRemaining: 2 });
    expect((await getSub()).discount?.periodsRemaining).toBe(2);

    clock.set('2025-04-10');
    expect(await (await post('/renewals/run')).json()).toMatchObject({ renewed: 1 });
    expect((await getSub()).discount?.periodsRemaining).toBe(1);

    expect(await (await post('/renewals/run')).json()).toMatchObject({ renewed: 0 });
    expect((await getSub()).discount?.periodsRemaining).toBe(1);

    clock.set('2025-05-10');
    await post('/renewals/run');
    expect((await getSub()).discount).toBeUndefined();

    clock.set('2025-06-10');
    await post('/renewals/run');

    const list = (await (await fetch(`${base}/subscriptions/sub_http/invoices`)).json()) as {
      invoices: Array<{ totalCents: number; discountCents: number; lines: Array<{ kind: string }> }>;
    };
    expect(list.invoices.map((i) => i.totalCents)).toEqual([4249, 4249, 4999]);
    expect(list.invoices.map((i) => i.lines.some((l) => l.kind === 'discount'))).toEqual([true, true, false]);
  });
});
