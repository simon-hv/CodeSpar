import { useState } from 'react';
import { BOTTOM_TABS, type BottomTab } from './bottomTabs';

const PLACEHOLDERS: Record<BottomTab, string> = {
  Terminal: 'Terminal (xterm) will attach to the session container here.',
  Output: 'Run / Test output will stream here.',
  Brief: 'The problem brief will be shown here.',
  Coach: 'Coach hints will appear here.',
};

export function BottomPanel() {
  const [tab, setTab] = useState<BottomTab>('Terminal');

  return (
    <section className="flex h-full flex-col bg-ide-bg" aria-label="Bottom panel">
      <div className="flex h-8 shrink-0 items-center gap-1 border-b border-ide-border bg-ide-panel px-2">
        <div role="tablist" className="flex gap-1">
          {BOTTOM_TABS.map((t) => (
            <button
              key={t}
              type="button"
              role="tab"
              aria-selected={tab === t}
              onClick={() => setTab(t)}
              className={`px-2 py-1 text-[11px] font-semibold uppercase tracking-wider ${
                tab === t
                  ? 'border-b border-white text-white'
                  : 'text-ide-muted hover:text-ide-text'
              }`}
            >
              {t}
            </button>
          ))}
        </div>
        <div className="flex-1" />
        <button type="button" className="rounded bg-ide-accent px-2 py-0.5 text-xs text-white">
          ▶ Run
        </button>
        <button type="button" className="rounded bg-ide-border px-2 py-0.5 text-xs text-white">
          Test
        </button>
      </div>
      <div role="tabpanel" className="flex-1 overflow-auto p-3 font-mono text-xs text-ide-muted">
        {PLACEHOLDERS[tab]}
      </div>
    </section>
  );
}
