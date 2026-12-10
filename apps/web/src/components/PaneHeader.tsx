import type { ReactNode } from 'react';

export function PaneHeader({ children }: { children: ReactNode }) {
  return (
    <div className="flex h-8 shrink-0 items-center border-b border-ide-border px-3 text-[11px] font-semibold uppercase tracking-wider text-ide-muted">
      {children}
    </div>
  );
}
