import { describe, expect, it } from 'vitest';
import { gradingServer } from './grading-server.ts';

async function collect(
  server: Awaited<ReturnType<typeof gradingServer>>,
  limit: number,
  extra = '',
): Promise<string[]> {
  const ids: string[] = [];
  let cursor: string | null = null;
  for (let guard = 0; guard < 200; guard++) {
    const query: string = `?limit=${limit}${extra}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
    const page = await server.call('GET', `/invoices${query}`);
    expect(page.status).toBe(200);
    ids.push(...page.body.data.map((i: { id: string }) => i.id));
    cursor = page.body.nextCursor;
    if (!cursor) return ids;
  }
  throw new Error('pagination never ended');
}

describe('[hidden] invoice pagination', () => {
  it('returns every invoice exactly once when many share a timestamp', async () => {
    const server = await gradingServer();
    try {
      for (let i = 0; i < 25; i++) {
        await server.call('POST', '/subscriptions', { customerId: 'cus_fr', planId: 'starter' });
      }
      for (const limit of [1, 7, 10, 25, 100]) {
        const ids = await collect(server, limit);
        expect(ids, `limit=${limit}`).toHaveLength(25);
        expect(new Set(ids).size, `limit=${limit}`).toBe(25);
      }
    } finally {
      await server.close();
    }
  });

  it('works for a renewal batch combined with the subscription filter', async () => {
    const server = await gradingServer();
    try {
      const subs: string[] = [];
      for (const customerId of ['cus_fr', 'cus_de', 'cus_us', 'cus_fr', 'cus_de']) {
        const res = await server.call('POST', '/subscriptions', { customerId, planId: 'team' });
        subs.push(res.body.subscription.id);
      }
      server.clock.advanceDays(31);
      expect((await server.call('POST', '/admin/run-renewals')).body.renewed).toBe(5);
      expect(await collect(server, 3)).toHaveLength(10);
      const mine = await collect(server, 1, `&subscriptionId=${subs[2]}`);
      expect(mine).toHaveLength(2);
    } finally {
      await server.close();
    }
  });

  it('rejects garbage cursors', async () => {
    const server = await gradingServer();
    try {
      expect((await server.call('GET', '/invoices?cursor=not-a-cursor')).status).toBe(400);
    } finally {
      await server.close();
    }
  });
});
