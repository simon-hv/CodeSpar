import type { Plan, PlanId } from './domain.ts';

export const PLANS: Record<PlanId, Plan> = {
  starter: { id: 'starter', name: 'Starter', monthlyPriceCents: 2_900 },
  team: { id: 'team', name: 'Team', monthlyPriceCents: 9_900 },
  business: { id: 'business', name: 'Business', monthlyPriceCents: 29_900 },
};

export function isPlanId(value: unknown): value is PlanId {
  return typeof value === 'string' && Object.hasOwn(PLANS, value);
}

export function getPlan(id: PlanId): Plan {
  return PLANS[id];
}
