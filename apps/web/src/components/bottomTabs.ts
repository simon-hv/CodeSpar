export const BOTTOM_TABS = ['Terminal', 'Output', 'Brief', 'Coach'] as const;
export type BottomTab = (typeof BOTTOM_TABS)[number];
