/**
 * Editor tab state (pure reducer). A tab is dirty when its buffer differs from the last content
 * known to be on disk (`saved`). External changes (terminal, agent, tests) reload clean tabs and
 * raise a conflict banner on dirty ones.
 */
export interface EditorTab {
  path: string;
  /** Current buffer. */
  content: string;
  /** Last content read from / written to disk. */
  saved: string;
  loading: boolean;
  error?: string;
  /** The file changed on disk while the buffer had unsaved edits (or it was deleted). */
  conflict?: { kind: 'changed'; disk: string } | { kind: 'deleted' };
}

export interface TabsState {
  tabs: EditorTab[];
  active: string | null;
}

export type TabsAction =
  | { type: 'open'; path: string }
  | { type: 'activate'; path: string }
  | { type: 'loaded'; path: string; content: string }
  | { type: 'loadFailed'; path: string; error: string }
  | { type: 'edit'; path: string; content: string }
  | { type: 'saved'; path: string; content: string }
  | { type: 'close'; path: string }
  | { type: 'diskChanged'; path: string; content: string }
  | { type: 'diskDeleted'; path: string }
  | { type: 'resolveConflict'; path: string; choice: 'disk' | 'mine' };

export const initialTabs: TabsState = { tabs: [], active: null };

export const isDirty = (tab: EditorTab) => !tab.loading && tab.content !== tab.saved;

function update(state: TabsState, path: string, fn: (tab: EditorTab) => EditorTab): TabsState {
  let changed = false;
  const tabs = state.tabs.map((t) => {
    if (t.path !== path) return t;
    const next = fn(t);
    if (next !== t) changed = true;
    return next;
  });
  return changed ? { ...state, tabs } : state;
}

export function tabsReducer(state: TabsState, action: TabsAction): TabsState {
  switch (action.type) {
    case 'open':
      if (state.tabs.some((t) => t.path === action.path)) {
        return state.active === action.path ? state : { ...state, active: action.path };
      }
      return {
        tabs: [...state.tabs, { path: action.path, content: '', saved: '', loading: true }],
        active: action.path,
      };
    case 'activate':
      return state.tabs.some((t) => t.path === action.path) && state.active !== action.path
        ? { ...state, active: action.path }
        : state;
    case 'loaded':
      return update(state, action.path, (t) =>
        t.loading ? { ...t, loading: false, content: action.content, saved: action.content } : t,
      );
    case 'loadFailed':
      return update(state, action.path, (t) => ({ ...t, loading: false, error: action.error }));
    case 'edit':
      return update(state, action.path, (t) =>
        t.loading || t.content === action.content ? t : { ...t, content: action.content },
      );
    case 'saved':
      return update(state, action.path, (t) => {
        const { conflict: _conflict, ...rest } = t;
        return { ...rest, saved: action.content };
      });
    case 'close': {
      const idx = state.tabs.findIndex((t) => t.path === action.path);
      if (idx === -1) return state;
      const tabs = state.tabs.filter((t) => t.path !== action.path);
      const active =
        state.active === action.path
          ? (tabs[Math.min(idx, tabs.length - 1)]?.path ?? null)
          : state.active;
      return { tabs, active };
    }
    case 'diskChanged':
      return update(state, action.path, (t) => {
        if (t.loading || action.content === t.saved) {
          // Echo of our own save, or nothing new; a pending "deleted" conflict is moot.
          if (t.conflict?.kind === 'deleted') {
            const { conflict: _c, ...rest } = t;
            return rest;
          }
          return t;
        }
        if (!isDirty(t)) {
          const { conflict: _c, ...rest } = t;
          return { ...rest, content: action.content, saved: action.content };
        }
        if (action.content === t.content) {
          // Someone wrote exactly our buffer: now clean.
          const { conflict: _c, ...rest } = t;
          return { ...rest, saved: action.content };
        }
        return { ...t, conflict: { kind: 'changed', disk: action.content } };
      });
    case 'diskDeleted':
      return update(state, action.path, (t) =>
        t.loading || t.conflict?.kind === 'deleted' ? t : { ...t, conflict: { kind: 'deleted' } },
      );
    case 'resolveConflict': {
      const tab = state.tabs.find((t) => t.path === action.path);
      if (tab?.conflict?.kind === 'deleted' && action.choice === 'disk') {
        return tabsReducer(state, { type: 'close', path: action.path });
      }
      return update(state, action.path, (t) => {
        if (!t.conflict) return t;
        const { conflict, ...rest } = t;
        if (action.choice === 'disk' && conflict.kind === 'changed') {
          return { ...rest, content: conflict.disk, saved: conflict.disk };
        }
        if (action.choice === 'mine' && conflict.kind === 'changed') {
          // Keep the buffer; it stays dirty against the new disk content until saved.
          return { ...rest, saved: conflict.disk };
        }
        // Deleted + "mine": keep the buffer as an unsaved file (saving recreates it).
        return { ...rest, saved: '\u0000deleted' };
      });
    }
  }
}
