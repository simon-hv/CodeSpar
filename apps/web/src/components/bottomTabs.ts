export const BOTTOM_TABS = ['Terminal', 'Output', 'Brief', 'Coach'] as const;
export type BottomTab = (typeof BOTTOM_TABS)[number];

/** A session opens on the brief: it is what the candidate reads first. */
export const DEFAULT_BOTTOM_TAB: BottomTab = 'Brief';
