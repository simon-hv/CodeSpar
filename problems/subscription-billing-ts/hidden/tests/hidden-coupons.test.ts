import { afterEach, describe, expect, it } from 'vitest';
import { gradingServer } from './grading-server.ts';

type Server = Awaited<ReturnType<typeof gradingServer>>;
let server: Server | undefined;

afterEach(async () => {
  await server?.close();
  server = undefined;
});

interface Line {
  kind: string;
  description: string;
  amountCents: number;
}

async function subscribe(s: Server, customerId: string, planId: string): Promise<string> {
  const res = await s.call('POST', '/subscriptions', { customerId, planId });
  expect(res.status).toBe(201);
  return res.body.subscription.id;
}

async function renew(s: Server, subscriptionId: string) {
  s.clock.advanceDays(31);
  const run = await s.call('POST', '/admin/run-renewals');
  expect(run.status).toBe(200);
  const list = await s.call('GET', `/invoices?limit=100&subscriptionId=${subscriptionId}`);
  return list.body.data.at(-1) as {
    lines: Line[];
    subtotalCents: number;
    taxCents: number;
    totalCents: number;
  };
}

const discounts = (lines: Line[]) => lines.filter((l) => l.kind === 'discount');

describe('[hidden] coupons', () => {
  it('applies a coupon to a subscription (case-insensitive code)', async () => {
    server = await gradingServer();
    const id = await subscribe(server, 'cus_fr', 'team');
    const res = await server.call('POST', `/subscriptions/${id}/coupon`, { code: 'welcome10' });
    expect(res.status).toBe(200);
    expect(res.body.coupon.code).toBe('WELCOME10');
    expect((await server.call('GET', `/subscriptions/${id}`)).body.coupon.code).toBe('WELCOME10');
  });

  it('exposes coupon: null when there is none', async () => {
    server = await gradingServer();
    const id = await subscribe(server, 'cus_fr', 'team');
    expect((await server.call('GET', `/subscriptions/${id}`)).body.coupon).toBeNull();
  });

  it('validates requests', async () => {
    server = await gradingServer();
    const id = await subscribe(server, 'cus_fr', 'team');
    expect((await server.call('POST', `/subscriptions/${id}/coupon`, {})).status).toBe(400);
    expect((await server.call('POST', `/subscriptions/${id}/coupon`, { code: 'NOPE' })).status).toBe(422);
    expect((await server.call('POST', '/subscriptions/sub_999999/coupon', { code: 'WELCOME10' })).status).toBe(404);
    await server.call('POST', `/subscriptions/${id}/cancel`);
    expect((await server.call('POST', `/subscriptions/${id}/coupon`, { code: 'WELCOME10' })).status).toBe(409);
  });

  it('rejects expired coupons', async () => {
    server = await gradingServer(new Date('2024-10-01T00:00:00Z'));
    const id = await subscribe(server, 'cus_fr', 'team');
    expect((await server.call('POST', `/subscriptions/${id}/coupon`, { code: 'SUMMER25' })).status).toBe(422);
  });

  it('accepts a coupon before its expiry', async () => {
    server = await gradingServer(new Date('2024-08-31T23:00:00Z'));
    const id = await subscribe(server, 'cus_fr', 'team');
    expect((await server.call('POST', `/subscriptions/${id}/coupon`, { code: 'SUMMER25' })).status).toBe(200);
  });

  it('once + percent: discounts the next renewal before VAT, then disappears', async () => {
    server = await gradingServer();
    const id = await subscribe(server, 'cus_fr', 'team');
    await server.call('POST', `/subscriptions/${id}/coupon`, { code: 'WELCOME10' });

    const first = await renew(server, id);
    const [discount] = discounts(first.lines);
    expect(discount?.amountCents).toBe(-990);
    expect(discount?.description).toContain('WELCOME10');
    expect(first.subtotalCents).toBe(8_910);
    expect(first.taxCents).toBe(1_782);
    expect(first.totalCents).toBe(10_692);
    expect((await server.call('GET', `/subscriptions/${id}`)).body.coupon).toBeNull();

    const second = await renew(server, id);
    expect(discounts(second.lines)).toHaveLength(0);
    expect(second.totalCents).toBe(11_880);
  });

  it('forever + percent: every renewal is discounted, VAT on the discounted subtotal', async () => {
    server = await gradingServer();
    const id = await subscribe(server, 'cus_de', 'starter');
    await server.call('POST', `/subscriptions/${id}/coupon`, { code: 'LOYAL15' });
    for (let i = 0; i < 2; i++) {
      const invoice = await renew(server, id);
      expect(discounts(invoice.lines).map((l) => l.amountCents)).toEqual([-435]);
      expect(invoice.subtotalCents).toBe(2_465);
      expect(invoice.taxCents).toBe(468);
      expect(invoice.totalCents).toBe(2_933);
    }
    expect((await server.call('GET', `/subscriptions/${id}`)).body.coupon.code).toBe('LOYAL15');
  });

  it('fixed amounts never make an invoice negative', async () => {
    server = await gradingServer();
    const id = await subscribe(server, 'cus_us', 'starter');
    await server.call('POST', `/subscriptions/${id}/coupon`, { code: 'FLAT50' });
    const invoice = await renew(server, id);
    expect(discounts(invoice.lines).map((l) => l.amountCents)).toEqual([-2_900]);
    expect(invoice.subtotalCents).toBe(0);
    expect(invoice.totalCents).toBe(0);
  });

  it('forever + fixed amount, and a new coupon replaces the current one', async () => {
    server = await gradingServer();
    const id = await subscribe(server, 'cus_us', 'team');
    await server.call('POST', `/subscriptions/${id}/coupon`, { code: 'WELCOME10' });
    const replaced = await server.call('POST', `/subscriptions/${id}/coupon`, { code: 'PARTNER5' });
    expect(replaced.body.coupon.code).toBe('PARTNER5');
    const invoice = await renew(server, id);
    expect(discounts(invoice.lines).map((l) => l.amountCents)).toEqual([-500]);
    expect(invoice.totalCents).toBe(9_400);
  });

  it('subscriptions without a coupon renew at full price', async () => {
    server = await gradingServer();
    const id = await subscribe(server, 'cus_fr', 'business');
    const invoice = await renew(server, id);
    expect(discounts(invoice.lines)).toHaveLength(0);
    expect(invoice.totalCents).toBe(35_880);
  });
});
