import { BillingError } from './domain.ts';
import type { AddOn, AppliedDiscount, Coupon, CouponDuration, Invoice, Plan, Subscription, SubscriptionStatus } from './domain.ts';
import { assertCouponRedeemable, assertValidCoupon, startDiscount } from './invoicing.ts';
import { parseDate } from './periods.ts';

type Fields = Record<string, unknown>;
type Reader<T> = (fields: Fields, key: string, where: string) => T;

const STATUSES: readonly string[] = ['active', 'past_due', 'canceled'];

const invalid = (message: string) => new BillingError('invalid', message);

function isFields(value: unknown): value is Fields {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function list(value: unknown, where: string): Fields[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || !value.every(isFields)) throw invalid(`${where} must be an array of objects`);
  return value;
}

const text: Reader<string> = (fields, key, where) => {
  const value = fields[key];
  if (typeof value !== 'string' || value === '') throw invalid(`${where}.${key} must be a non-empty string`);
  return value;
};

const num: Reader<number> = (fields, key, where) => {
  const value = fields[key];
  if (typeof value !== 'number' || !Number.isFinite(value)) throw invalid(`${where}.${key} must be a number`);
  return value;
};

const date: Reader<string> = (fields, key, where) => {
  const value = text(fields, key, where);
  try {
    parseDate(value);
  } catch {
    throw invalid(`${where}.${key} must be a YYYY-MM-DD date`);
  }
  return value;
};

function optional<T>(fields: Fields, key: string, read: Reader<T>, where: string): T | undefined {
  return fields[key] === undefined ? undefined : read(fields, key, where);
}

function parsePlan(f: Fields, where: string): Plan {
  const interval = text(f, 'interval', where);
  const priceCents = num(f, 'priceCents', where);
  if (interval !== 'month' && interval !== 'year') throw invalid(`${where}.interval must be "month" or "year"`);
  if (!Number.isInteger(priceCents) || priceCents < 0) throw invalid(`${where}.priceCents must be a non-negative integer`);
  return { id: text(f, 'id', where), name: text(f, 'name', where), priceCents, interval, currency: text(f, 'currency', where) };
}

function parseCoupon(f: Fields, where: string): Coupon {
  return {
    id: text(f, 'id', where),
    name: text(f, 'name', where),
    percentOff: optional(f, 'percentOff', num, where),
    amountOffCents: optional(f, 'amountOffCents', num, where),
    duration: text(f, 'duration', where) as CouponDuration,
    expiresAt: optional(f, 'expiresAt', date, where),
    maxRedemptions: optional(f, 'maxRedemptions', num, where),
    timesRedeemed: optional(f, 'timesRedeemed', num, where) ?? 0,
  };
}

function parseSubscription(f: Fields, where: string): Subscription {
  const status = text(f, 'status', where);
  if (!STATUSES.includes(status)) throw invalid(`${where}.status must be one of ${STATUSES.join(', ')}`);
  if (!isFields(f.currentPeriod)) throw invalid(`${where}.currentPeriod must be an object`);
  const addOns: AddOn[] = list(f.addOns, `${where}.addOns`).map((a, i) => ({
    code: text(a, 'code', `${where}.addOns[${i}]`),
    description: text(a, 'description', `${where}.addOns[${i}]`),
    unitPriceCents: num(a, 'unitPriceCents', `${where}.addOns[${i}]`),
    quantity: num(a, 'quantity', `${where}.addOns[${i}]`),
  }));
  const d = f.discount;
  if (d !== undefined && !isFields(d)) throw invalid(`${where}.discount must be an object`);
  return {
    id: text(f, 'id', where),
    customerId: text(f, 'customerId', where),
    planId: text(f, 'planId', where),
    anchorDate: date(f, 'anchorDate', where),
    currentPeriod: {
      start: date(f.currentPeriod, 'start', `${where}.currentPeriod`),
      end: date(f.currentPeriod, 'end', `${where}.currentPeriod`),
    },
    status: status as SubscriptionStatus,
    addOns,
    discount: d && {
      couponId: text(d, 'couponId', `${where}.discount`),
      redeemedOn: date(d, 'redeemedOn', `${where}.discount`),
    },
  };
}

function withoutEmptyDiscount(subscription: Subscription): Subscription {
  const { discount, ...rest } = subscription;
  return structuredClone(discount ? { ...rest, discount } : rest);
}

export class InMemoryStore {
  readonly #plans = new Map<string, Plan>();
  readonly #coupons = new Map<string, Coupon>();
  readonly #subscriptions = new Map<string, Subscription>();
  readonly #invoices = new Map<string, Invoice>();
  #invoiceSequence = 0;

  static fromFixture(data: unknown): InMemoryStore {
    if (!isFields(data)) throw invalid('Fixture must be a JSON object');
    const store = new InMemoryStore();
    list(data.plans, 'plans').forEach((f, i) => store.addPlan(parsePlan(f, `plans[${i}]`)));
    list(data.coupons, 'coupons').forEach((f, i) => store.addCoupon(parseCoupon(f, `coupons[${i}]`)));
    list(data.subscriptions, 'subscriptions').forEach((f, i) =>
      store.addSubscription(parseSubscription(f, `subscriptions[${i}]`)),
    );
    return store;
  }

  addPlan(plan: Plan): void {
    this.#plans.set(plan.id, structuredClone(plan));
  }

  addCoupon(coupon: Coupon): void {
    assertValidCoupon(coupon);
    this.#coupons.set(coupon.id, structuredClone(coupon));
  }

  addSubscription(subscription: Subscription): void {
    const { id, planId, currentPeriod } = subscription;
    if (!this.#plans.has(planId)) throw invalid(`Subscription ${id} references unknown plan ${planId}`);
    if (currentPeriod.start >= currentPeriod.end) throw invalid(`Subscription ${id} has an empty current period`);
    const discount = subscription.discount && this.#normalizeDiscount(id, subscription.discount);
    this.#subscriptions.set(id, withoutEmptyDiscount({ ...subscription, discount }));
  }

  #normalizeDiscount(subscriptionId: string, discount: AppliedDiscount): AppliedDiscount {
    const coupon = this.#coupons.get(discount.couponId);
    if (!coupon) throw invalid(`Subscription ${subscriptionId} references unknown coupon ${discount.couponId}`);
    return { couponId: discount.couponId, redeemedOn: discount.redeemedOn };
  }

  getPlan(id: string): Plan | undefined {
    const plan = this.#plans.get(id);
    return plan && structuredClone(plan);
  }

  getCoupon(id: string): Coupon | undefined {
    const coupon = this.#coupons.get(id);
    return coupon && structuredClone(coupon);
  }

  getSubscription(id: string): Subscription | undefined {
    const subscription = this.#subscriptions.get(id);
    return subscription && structuredClone(subscription);
  }

  listSubscriptions(): Subscription[] {
    return [...this.#subscriptions.values()].map((s) => structuredClone(s));
  }

  saveSubscription(subscription: Subscription): void {
    if (!this.#subscriptions.has(subscription.id)) {
      throw new BillingError('not_found', `Subscription ${subscription.id} not found`);
    }
    this.#subscriptions.set(subscription.id, withoutEmptyDiscount(subscription));
  }

  redeemCoupon(subscriptionId: string, couponId: string, today: string): Subscription {
    const subscription = this.#subscriptions.get(subscriptionId);
    if (!subscription) throw new BillingError('not_found', `Subscription ${subscriptionId} not found`);
    const coupon = this.#coupons.get(couponId);
    if (!coupon) throw new BillingError('not_found', `Coupon ${couponId} not found`);
    if (subscription.status === 'canceled') {
      throw new BillingError('ineligible', `Subscription ${subscriptionId} is canceled`);
    }
    assertCouponRedeemable(coupon, today);
    coupon.timesRedeemed += 1;
    subscription.discount = startDiscount(coupon, today);
    return structuredClone(subscription);
  }

  findInvoice(subscriptionId: string, periodStart: string): Invoice | undefined {
    for (const invoice of this.#invoices.values()) {
      if (invoice.subscriptionId === subscriptionId && invoice.period.start === periodStart) {
        return structuredClone(invoice);
      }
    }
    return undefined;
  }

  saveInvoice(invoice: Invoice): void {
    if (this.findInvoice(invoice.subscriptionId, invoice.period.start)) {
      throw invalid(`Subscription ${invoice.subscriptionId} is already invoiced for ${invoice.period.start}`);
    }
    this.#invoices.set(invoice.id, structuredClone(invoice));
  }

  listInvoices(subscriptionId: string): Invoice[] {
    return [...this.#invoices.values()]
      .filter((invoice) => invoice.subscriptionId === subscriptionId)
      .sort((a, b) => a.period.start.localeCompare(b.period.start))
      .map((invoice) => structuredClone(invoice));
  }

  nextInvoiceSequence(): number {
    this.#invoiceSequence += 1;
    return this.#invoiceSequence;
  }
}
