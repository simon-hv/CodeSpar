/** Money is always an integer number of cents. */

/** Rounds half away from zero (2.5 -> 3, -2.5 -> -3), unlike Math.round (-2.5 -> -2). */
export function roundHalfUp(value: number): number {
  return Math.sign(value) * Math.round(Math.abs(value));
}

/** `percent`% of an amount, rounded to the cent. */
export function percentOf(amountCents: number, percent: number): number {
  return roundHalfUp((amountCents * percent) / 100);
}

/** amount * numerator / denominator, rounded to the cent. */
export function prorateAmount(amountCents: number, numerator: number, denominator: number): number {
  if (denominator <= 0) throw new RangeError('denominator must be positive');
  return roundHalfUp((amountCents * numerator) / denominator);
}

export function sumCents(values: readonly number[]): number {
  return values.reduce((total, v) => total + v, 0);
}

export function formatCents(cents: number, currency = 'EUR'): string {
  return new Intl.NumberFormat('en-IE', { style: 'currency', currency }).format(cents / 100);
}
