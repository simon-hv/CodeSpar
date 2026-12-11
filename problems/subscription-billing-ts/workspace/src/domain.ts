export type Interval = 'month' | 'year';

/** A billing period on UTC calendar dates ('YYYY-MM-DD'). `start` is inclusive, `end` is exclusive. */
export interface Period {
  start: string;
  end: string;
}

export interface Plan {
  id: string;
  name: string;
  priceCents: number;
  interval: Interval;
  currency: string;
}

export interface AddOn {
  code: string;
  description: string;
  unitPriceCents: number;
  quantity: number;
}

export type CouponDuration = 'once' | 'forever';

export interface Coupon {
  id: string;
  name: string;
  /** Exactly one of percentOff (whole percent, 1–100) or amountOffCents is set. */
  percentOff?: number;
  amountOffCents?: number;
  duration: CouponDuration;
  /** First day on which the coupon can no longer be redeemed. */
  expiresAt?: string;
  maxRedemptions?: number;
  timesRedeemed: number;
}

/** A coupon attached to a subscription. */
export interface AppliedDiscount {
  couponId: string;
  redeemedOn: string;
}

export type SubscriptionStatus = 'active' | 'past_due' | 'canceled';

export interface Subscription {
  id: string;
  customerId: string;
  planId: string;
  /** The day billing started. */
  anchorDate: string;
  currentPeriod: Period;
  status: SubscriptionStatus;
  addOns?: AddOn[];
  discount?: AppliedDiscount;
}

export interface LineItem {
  kind: 'plan' | 'add_on' | 'discount';
  description: string;
  quantity: number;
  unitAmountCents: number;
  amountCents: number;
}

export interface Invoice {
  id: string;
  number: string;
  subscriptionId: string;
  customerId: string;
  currency: string;
  period: Period;
  issuedOn: string;
  lines: LineItem[];
  subtotalCents: number;
  discountCents: number;
  totalCents: number;
}

export interface Clock {
  /** Today's UTC calendar date as 'YYYY-MM-DD'. */
  today(): string;
}

export class FixedClock implements Clock {
  #today: string;

  constructor(today: string) {
    this.#today = today;
  }

  set(today: string): void {
    this.#today = today;
  }

  today(): string {
    return this.#today;
  }
}

export const systemClock: Clock = {
  today: () => new Date().toISOString().slice(0, 10),
};

export type BillingErrorCode = 'not_found' | 'invalid' | 'ineligible';

export class BillingError extends Error {
  readonly code: BillingErrorCode;

  constructor(code: BillingErrorCode, message: string) {
    super(message);
    this.name = 'BillingError';
    this.code = code;
  }
}
