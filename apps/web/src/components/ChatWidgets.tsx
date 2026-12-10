/** Small pieces shared by the agent panel and the coach chat. */

/** Animated "working" line (three pulsing dots + label). Announced politely to screen readers. */
export function WorkingIndicator({ label, animate = true }: { label: string; animate?: boolean }) {
  return (
    <div
      role="status"
      aria-live="polite"
      className="flex items-center gap-2 px-1 py-1 text-[11px] text-ide-muted"
    >
      {animate && (
        <span className="flex items-center gap-0.5" aria-hidden="true">
          {[0, 1, 2].map((i) => (
            <span
              key={i}
              className="working-dot h-1 w-1 rounded-full bg-ide-link"
              style={{ animationDelay: `${i * 160}ms` }}
            />
          ))}
        </span>
      )}
      <span className={animate ? 'working-shimmer' : ''}>{label}</span>
    </div>
  );
}

/** Floating "↓ Jump to latest" shown when the reader scrolled up and new content arrived. */
export function JumpToLatest({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="absolute bottom-2 left-1/2 z-10 -translate-x-1/2 rounded-full border border-ide-border bg-ide-input px-2.5 py-0.5 text-[11px] text-white shadow-lg hover:bg-ide-control"
    >
      ↓ Jump to latest
    </button>
  );
}
