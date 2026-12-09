const buttonBase = 'rounded px-3 py-1 text-xs font-medium transition-colors';

export function TopBar() {
  return (
    <header className="flex h-10 shrink-0 items-center gap-4 border-b border-ide-border bg-ide-bar px-4">
      <span className="text-sm font-semibold text-white">mock-coding</span>
      <span className="text-ide-muted">·</span>
      <h1 className="truncate text-sm text-ide-text" data-testid="problem-title">
        No problem loaded
      </h1>
      <div className="flex-1" />
      <span
        className="rounded bg-ide-bg px-2 py-0.5 font-mono text-sm tabular-nums text-ide-text"
        title="Session timer"
        data-testid="timer"
      >
        45:00
      </span>
      <button type="button" className={`${buttonBase} bg-ide-panel hover:bg-ide-border`}>
        Brief
      </button>
      <button type="button" className={`${buttonBase} bg-ide-panel hover:bg-ide-border`}>
        Coach
      </button>
      <button type="button" className={`${buttonBase} bg-red-700 text-white hover:bg-red-600`}>
        End
      </button>
    </header>
  );
}
