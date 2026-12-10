import type { LineItem, Plan } from '../domain.ts';
import { daysBetween, startOfDayUTC } from '../dates.ts';
import { prorateAmount } from '../money.ts';

export interface ProrationInput {
  oldPlan: Plan;
  newPlan: Plan;
  periodStart: Date;
  periodEnd: Date;
  changeAt: Date;
}

/**
 * Mid-period plan change, day granularity: credit the unused days of the old plan and charge
 * the remaining days of the new one. The change day counts as a day on the new plan.
 */
export function prorationLines(input: ProrationInput): LineItem[] {
  const totalDays = daysBetween(startOfDayUTC(input.periodStart), startOfDayUTC(input.periodEnd));
  const remainingDays = daysBetween(startOfDayUTC(input.changeAt), startOfDayUTC(input.periodEnd));
  if (remainingDays <= 0 || totalDays <= 0) return [];

  return [
    {
      kind: 'proration',
      description: `Unused time on ${input.oldPlan.name} (${remainingDays}/${totalDays} days)`,
      amountCents: -prorateAmount(input.oldPlan.monthlyPriceCents, remainingDays, totalDays),
    },
    {
      kind: 'proration',
      description: `Remaining time on ${input.newPlan.name} (${remainingDays}/${totalDays} days)`,
      amountCents: prorateAmount(input.newPlan.monthlyPriceCents, remainingDays, totalDays),
    },
  ];
}
