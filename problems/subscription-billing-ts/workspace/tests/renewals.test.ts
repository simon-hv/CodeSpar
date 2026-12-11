import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { FixedClock } from '../src/domain.ts';
import { RenewalService } from '../src/renewals.ts';
import { InMemoryStore } from '../src/store.ts';

const fixture: unknown = JSON.parse(readFileSync(new URL('../data/fixtures.json', import.meta.url), 'utf8'));

function setup(today: string) {
  const store = InMemoryStore.fromFixture(fixture);
  const clock = new FixedClock(today);
  return { store, clock, service: new RenewalService(store, clock) };
}

describe('RenewalService.renewDue', () => {
  it('renews only subscriptions whose period has ended', async () => {
    const { store, service } = setup('2025-02-28');
    const invoices = await service.renewDue();
    expect(invoices.map((i) => i.subscriptionId)).toEqual(['sub_acme_starter']);
    expect(invoices[0]).toMatchObject({
      period: { start: '2025-02-28', end: '2025-03-31' },
      issuedOn: '2025-02-28',
      totalCents: 4999,
    });
    expect(store.getSubscription('sub_acme_starter')?.currentPeriod).toEqual({ start: '2025-02-28', end: '2025-03-31' });
    expect(store.getSubscription('sub_globex_growth')?.currentPeriod.end).toBe('2025-03-15');
  });

  it('is a no-op when run twice on the same day', async () => {
    const { store, service } = setup('2025-02-28');
    await service.renewDue();
    expect(await service.renewDue()).toEqual([]);
    expect(store.listInvoices('sub_acme_starter')).toHaveLength(1);
  });

  it('skips canceled and past-due subscriptions', async () => {
    const { service } = setup('2025-03-20');
    const ids = (await service.renewDue()).map((i) => i.subscriptionId);
    expect(ids).toEqual(['sub_acme_starter', 'sub_globex_growth', 'sub_umbrella_starter']);
  });

  it('keeps forever discounts and drops once discounts after one invoice', async () => {
    const { store, clock, service } = setup('2025-03-15');
    const first = await service.renewDue();
    expect(first.find((i) => i.subscriptionId === 'sub_globex_growth')).toMatchObject({
      subtotalCents: 18500,
      discountCents: 3700,
      totalCents: 14800,
    });
    expect(store.getSubscription('sub_globex_growth')?.discount?.couponId).toBe('PARTNER20');
    const umbrella = first.find((i) => i.subscriptionId === 'sub_umbrella_starter');
    expect(umbrella?.lines.some((l) => l.kind === 'discount')).toBe(true);
    expect(store.getSubscription('sub_umbrella_starter')?.discount).toBeUndefined();

    clock.set('2025-04-15');
    const second = await service.renewDue();
    expect(second.find((i) => i.subscriptionId === 'sub_umbrella_starter')).toMatchObject({
      discountCents: 0,
      totalCents: 4999,
    });
    expect(second.find((i) => i.subscriptionId === 'sub_globex_growth')?.discountCents).toBe(3700);
  });

  it('catches up missed periods on the original billing day', async () => {
    const { store, service } = setup('2025-05-01');
    await service.renewDue();
    const invoices = store.listInvoices('sub_acme_starter');
    expect(invoices.map((i) => i.period)).toEqual([
      { start: '2025-02-28', end: '2025-03-31' },
      { start: '2025-03-31', end: '2025-04-30' },
      { start: '2025-04-30', end: '2025-05-31' },
    ]);
    expect(invoices.map((i) => i.number)).toEqual(['TG-2025-000001', 'TG-2025-000002', 'TG-2025-000003']);
  });
});
