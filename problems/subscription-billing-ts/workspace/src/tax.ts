/** VAT rates (percent) for the countries we sell to. Others: no VAT collected (export). */
const VAT_RATES: Record<string, number> = {
  FR: 20,
  DE: 19,
  ES: 21,
  IT: 22,
  NL: 21,
  BE: 21,
};

export function taxRateFor(country: string): number {
  return VAT_RATES[country.toUpperCase()] ?? 0;
}
