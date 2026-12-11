import { BillingError } from './domain.ts';
import type { Clock, Invoice, Subscription } from './domain.ts';
import { buildRenewalInvoice, consumeDiscount, isDiscountActive } from './invoicing.ts';
import { isPeriodDue, nextPeriod } from './periods.ts';
import type { InMemoryStore } from './store.ts';

// Safety net: a single run never advances one subscription by more than this many periods.
const MAX_PERIODS_PER_RUN = 120;

export class RenewalService {
  readonly #store: InMemoryStore;
  readonly #clock: Clock;

  constructor(store: InMemoryStore, clock: Clock) {
    this.#store = store;
    this.#clock = clock;
  }

  /** Renews every active subscription whose current period has ended and returns the new invoices. */
  async renewDue(): Promise<Invoice[]> {
    const today = this.#clock.today();
    const issued: Invoice[] = [];
    for (const subscription of this.#store.listSubscriptions()) {
      if (subscription.status === 'active') issued.push(...this.#renew(subscription, today));
    }
    return issued;
  }

  #renew(subscription: Subscription, today: string): Invoice[] {
    const plan = this.#store.getPlan(subscription.planId);
    if (!plan) throw new BillingError('not_found', `Plan ${subscription.planId} not found for ${subscription.id}`);

    const issued: Invoice[] = [];
    let current = subscription;
    // A subscription that missed runs catches up one period at a time.
    for (let n = 0; n < MAX_PERIODS_PER_RUN && isPeriodDue(current.currentPeriod, today); n++) {
      const period = nextPeriod(current);
      const next: Subscription = { ...current, currentPeriod: period };

      // An existing invoice for the period means it was already billed: only move forward.
      if (!this.#store.findInvoice(current.id, period.start)) {
        const candidate = current.discount && this.#store.getCoupon(current.discount.couponId);
        const coupon = isDiscountActive(current.discount, candidate) ? candidate : undefined;
        const invoice = buildRenewalInvoice({
          subscription: current,
          plan,
          coupon,
          period,
          issuedOn: today,
          sequence: this.#store.nextInvoiceSequence(),
        });
        this.#store.saveInvoice(invoice);
        issued.push(invoice);
        if (coupon && current.discount) next.discount = consumeDiscount(current.discount, coupon);
      }

      this.#store.saveSubscription(next);
      current = next;
    }
    return issued;
  }
}
