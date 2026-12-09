/**
 * Coupon catalog, maintained by the growth team. Not wired into billing yet (see the brief).
 */

export type CouponDuration = 'once' | 'forever';

export interface Coupon {
  code: string;
  /** Exactly one of percentOff / amountOffCents is set. */
  percentOff?: number;
  amountOffCents?: number;
  /** `once`: next renewal invoice only. `forever`: every renewal invoice. */
  duration: CouponDuration;
  /** The coupon can no longer be applied from this instant on. */
  expiresAt?: Date;
}

export const COUPONS: readonly Coupon[] = [
  { code: 'WELCOME10', percentOff: 10, duration: 'once' },
  { code: 'LOYAL15', percentOff: 15, duration: 'forever' },
  { code: 'FLAT50', amountOffCents: 5_000, duration: 'once' },
  { code: 'PARTNER5', amountOffCents: 500, duration: 'forever' },
  { code: 'SUMMER25', percentOff: 25, duration: 'once', expiresAt: new Date('2024-09-01T00:00:00Z') },
];

/** Case-insensitive lookup. */
export function findCoupon(code: string): Coupon | undefined {
  const wanted = code.trim().toUpperCase();
  return COUPONS.find((c) => c.code === wanted);
}
