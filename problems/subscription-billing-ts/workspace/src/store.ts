import type { Charge, Customer, Invoice, Subscription } from './domain.ts';

/**
 * Persistence boundary. The production implementation talks to Postgres; this in-memory one
 * keeps the same async contract (every call yields to the event loop, like a real query).
 */
export interface Store {
  getCustomer(id: string): Promise<Customer | undefined>;
  saveCustomer(customer: Customer): Promise<void>;

  getSubscription(id: string): Promise<Subscription | undefined>;
  saveSubscription(subscription: Subscription): Promise<void>;
  /** Active subscriptions whose current period has ended at `now`. */
  listSubscriptionsDue(now: Date): Promise<Subscription[]>;

  getInvoice(id: string): Promise<Invoice | undefined>;
  saveInvoice(invoice: Invoice): Promise<void>;
  /** All invoices ordered by creation time (oldest first). */
  listInvoices(): Promise<Invoice[]>;

  findChargeByIdempotencyKey(key: string): Promise<Charge | undefined>;
  saveCharge(charge: Charge): Promise<void>;
  listChargesForInvoice(invoiceId: string): Promise<Charge[]>;
}

const io = () => new Promise<void>((resolve) => setImmediate(resolve));
const clone = <T>(value: T): T => structuredClone(value);

export class InMemoryStore implements Store {
  readonly #customers = new Map<string, Customer>();
  readonly #subscriptions = new Map<string, Subscription>();
  readonly #invoices = new Map<string, Invoice>();
  readonly #charges = new Map<string, Charge>();

  async getCustomer(id: string) {
    await io();
    const c = this.#customers.get(id);
    return c && clone(c);
  }

  async saveCustomer(customer: Customer) {
    await io();
    this.#customers.set(customer.id, clone(customer));
  }

  async getSubscription(id: string) {
    await io();
    const s = this.#subscriptions.get(id);
    return s && clone(s);
  }

  async saveSubscription(subscription: Subscription) {
    await io();
    this.#subscriptions.set(subscription.id, clone(subscription));
  }

  async listSubscriptionsDue(now: Date) {
    await io();
    return [...this.#subscriptions.values()]
      .filter((s) => s.status === 'active' && s.currentPeriodEnd.getTime() <= now.getTime())
      .map(clone);
  }

  async getInvoice(id: string) {
    await io();
    const i = this.#invoices.get(id);
    return i && clone(i);
  }

  async saveInvoice(invoice: Invoice) {
    await io();
    this.#invoices.set(invoice.id, clone(invoice));
  }

  async listInvoices() {
    await io();
    return [...this.#invoices.values()]
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
      .map(clone);
  }

  async findChargeByIdempotencyKey(key: string) {
    await io();
    const c = [...this.#charges.values()].find((charge) => charge.idempotencyKey === key);
    return c && clone(c);
  }

  async saveCharge(charge: Charge) {
    await io();
    this.#charges.set(charge.id, clone(charge));
  }

  async listChargesForInvoice(invoiceId: string) {
    await io();
    return [...this.#charges.values()].filter((c) => c.invoiceId === invoiceId).map(clone);
  }
}
