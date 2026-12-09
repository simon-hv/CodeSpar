import { useEffect, useRef, useState } from 'react';
import { formatRemaining, remainingUntil, timerPhase, type TimerPhase } from '../lib/timer';

export interface SessionTimerProps {
  /** Absolute end of the current window (manifest deadline or the overtime deadline). */
  deadline: string;
  /** Length of the current window, for the tooltip. */
  durationMinutes: number;
  /** Frozen display once the session has ended. */
  endedAt?: string;
  /** Called once per phase change (`warning` at 10 min left, `over` at 0). */
  onPhase?: (phase: TimerPhase) => void;
}

const PHASE_CLASS: Record<TimerPhase, string> = {
  normal: 'bg-ide-bg text-ide-text',
  warning: 'bg-amber-900 text-amber-100',
  over: 'bg-red-800 text-white',
};

export function SessionTimer({ deadline, durationMinutes, endedAt, onPhase }: SessionTimerProps) {
  const [now, setNow] = useState(() => Date.now());
  const frozenAt = endedAt ? Date.parse(endedAt) : undefined;

  useEffect(() => {
    if (frozenAt !== undefined) return;
    const id = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(id);
  }, [frozenAt]);

  const remaining = remainingUntil(deadline, frozenAt ?? now);
  const phase = timerPhase(remaining);

  const lastPhase = useRef<TimerPhase | null>(null);
  const onPhaseRef = useRef(onPhase);
  useEffect(() => {
    onPhaseRef.current = onPhase;
  });
  useEffect(() => {
    if (frozenAt !== undefined || lastPhase.current === phase) return;
    lastPhase.current = phase;
    onPhaseRef.current?.(phase);
  }, [phase, frozenAt]);

  return (
    <span
      className={`rounded px-2 py-0.5 font-mono text-sm tabular-nums ${PHASE_CLASS[phase]}`}
      title={
        phase === 'over'
          ? 'Time is up (overtime shown with +)'
          : `Time left (${durationMinutes} min session)`
      }
      data-testid="timer"
      data-phase={phase}
    >
      {formatRemaining(remaining)}
    </span>
  );
}
