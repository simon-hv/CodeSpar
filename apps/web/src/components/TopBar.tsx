import type { ReactNode } from 'react';
import { navigate } from '../lib/router';

const buttonBase =
  'rounded px-3 py-1 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40';

export interface TopBarProps {
  title: string;
  timer?: ReactNode;
  onBrief?: () => void;
  onCoach?: () => void;
  onEnd?: () => void;
  onSettings?: () => void;
  ending?: boolean;
  ended?: boolean;
}

export function TopBar({
  title,
  timer,
  onBrief,
  onCoach,
  onEnd,
  onSettings,
  ending,
  ended,
}: TopBarProps) {
  return (
    <header className="flex h-10 shrink-0 items-center gap-4 border-b border-ide-border bg-ide-bar px-4">
      <a
        href="/"
        onClick={(e) => {
          e.preventDefault();
          navigate('/');
        }}
        className="text-sm font-semibold text-white hover:underline"
      >
        mock-coding
      </a>
      <span className="text-ide-muted">·</span>
      <h1 className="truncate text-sm text-ide-text" data-testid="problem-title">
        {title}
      </h1>
      <div className="flex-1" />
      <a
        href="/generate"
        className="text-xs text-ide-muted hover:text-ide-text hover:underline"
      >
        Generate problem
      </a>
      {timer}
      {onBrief && (
        <button
          type="button"
          onClick={onBrief}
          className={`${buttonBase} bg-ide-panel hover:bg-ide-border`}
        >
          Brief
        </button>
      )}
      {onCoach && (
        <button
          type="button"
          onClick={onCoach}
          className={`${buttonBase} bg-ide-panel hover:bg-ide-border`}
        >
          Coach
        </button>
      )}
      {onSettings && (
        <button
          type="button"
          onClick={onSettings}
          className={`${buttonBase} bg-ide-panel hover:bg-ide-border`}
          title="Agent provider settings"
        >
          Settings
        </button>
      )}
      {onEnd && (
        <button
          type="button"
          onClick={onEnd}
          disabled={ending || ended}
          className={`${buttonBase} bg-red-700 text-white hover:bg-red-600`}
        >
          {ended ? 'Ended' : ending ? 'Ending…' : 'End'}
        </button>
      )}
    </header>
  );
}
