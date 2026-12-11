import { BillingError } from './domain.ts';
import type { AppliedDiscount, Coupon, Invoice, LineItem, Period, Plan, Subscription } from './domain.ts';

const DURATIONS = ['once', 'forever'] as const;

const isPositiveInteger = (value: unknown): value is number => Number.isInteger(value) && (value as number) > 0;

export function assertValidCoupon(coupon: Coupon): void {
  const fail = (reason: string): never => {
    throw new BillingError('invalid', `Coupon ${coupon.id}: ${reason}`);
  };
  if ((coupon.percentOff === undefined) === (coupon.amountOffCents === undefined)) {
    fail('set exactly one of percentOff or amountOffCents');
  }
  if (coupon.percentOff !== undefined && !(isPositiveInteger(coupon.percentOff) && coupon.percentOff <= 100)) {
    fail('percentOff must be a whole number between 1 and 100');
  }
  if (coupon.amountOffCents !== undefined && !isPositiveInteger(coupon.amountOffCents)) {
    fail('amountOffCents must be a positive integer');
  }
  if (!DURATIONS.includes(coupon.duration)) fail(`unknown duration "${String(coupon.duration)}"`);
  if (coupon.maxRedemptions !== undefined && !isPositiveInteger(coupon.maxRedemptions)) {
    fail('maxRedemptions must be a positive integer');
  }
}

export function assertCouponRedeemable(coupon: Coupon, today: string): void {
  assertValidCoupon(coupon);
  if (coupon.expiresAt !== undefined && today >= coupon.expiresAt) {
    throw new BillingError('ineligible', `Coupon ${coupon.id} expired on ${coupon.expiresAt}`);
  }
  if (coupon.maxRedemptions !== undefined && coupon.timesRedeemed >= coupon.maxRedemptions) {
    throw new BillingError('ineligible', `Coupon ${coupon.id} has reached its redemption limit`);
  }
}

/** The discount attached to a subscription when a coupon is redeemed. */
export function startDiscount(coupon: Coupon, redeemedOn: string): AppliedDiscount {
  return { couponId: coupon.id, redeemedOn };
}

export function isDiscountActive(discount: AppliedDiscount | undefined, coupon: Coupon | undefined): boolean {
  return Boolean(discount && coupon && discount.couponId === coupon.id);
}

// Bookkeeping after a renewal invoice applied the discount. Returns undefined
// once the discount is used up and should be removed from the subscription.
export function consumeDiscount(discount: AppliedDiscount, coupon: Coupon): AppliedDiscount | undefined {
  switch (coupon.duration) {
    case 'forever':
      return discount;
    case 'once':
      return undefined;
  }
}

export function computeDiscountCents(subtotalCents: number, coupon: Coupon): number {
  if (subtotalCents <= 0) return 0;
  const raw =
    coupon.percentOff !== undefined
      ? Math.floor((subtotalCents * coupon.percentOff) / 100)
      : (coupon.amountOffCents ?? 0);
  // A discount can wipe out an invoice but never turn it into a credit.
  return Math.min(raw, subtotalCents);
}

export function formatInvoiceNumber(issuedOn: string, sequence: number): string {
  return `TG-${issuedOn.slice(0, 4)}-${String(sequence).padStart(6, '0')}`;
}

function describeCoupon(coupon: Coupon): string {
  const amount =
    coupon.percentOff !== undefined ? `${coupon.percentOff}% off` : `${((coupon.amountOffCents ?? 0) / 100).toFixed(2)} off`;
  return `${coupon.name} (${amount})`;
}

export interface RenewalInvoiceInput {
  subscription: Subscription;
  plan: Plan;
  /** The coupon to apply on this invoice, if any. */
  coupon?: Coupon;
  period: Period;
  issuedOn: string;
  sequence?: number;
}

export function buildRenewalInvoice(input: RenewalInvoiceInput): Invoice {
  const { subscription, plan, coupon, period, issuedOn, sequence = 1 } = input;
  const lines: LineItem[] = [
    {
      kind: 'plan',
      description: `${plan.name} plan, ${period.start} to ${period.end}`,
      quantity: 1,
      unitAmountCents: plan.priceCents,
      amountCents: plan.priceCents,
    },
  ];
  for (const addOn of subscription.addOns ?? []) {
    if (addOn.quantity <= 0) continue;
    lines.push({
      kind: 'add_on',
      description: addOn.description,
      quantity: addOn.quantity,
      unitAmountCents: addOn.unitPriceCents,
      amountCents: addOn.unitPriceCents * addOn.quantity,
    });
  }
  const subtotalCents = lines.reduce((sum, line) => sum + line.amountCents, 0);

  let discountCents = 0;
  if (coupon) {
    discountCents = computeDiscountCents(subtotalCents, coupon);
    lines.push({
      kind: 'discount',
      description: describeCoupon(coupon),
      quantity: 1,
      unitAmountCents: -discountCents,
      amountCents: -discountCents,
    });
  }

  return {
    id: `inv_${subscription.id}_${period.start.replaceAll('-', '')}`,
    number: formatInvoiceNumber(issuedOn, sequence),
    subscriptionId: subscription.id,
    customerId: subscription.customerId,
    currency: plan.currency,
    period: { ...period },
    issuedOn,
    lines,
    subtotalCents,
    discountCents,
    totalCents: subtotalCents - discountCents,
  };
}
