/** Session countdown (SPEC §1 top bar). */
export const WARNING_MS = 10 * 60_000;

export type TimerPhase = 'normal' | 'warning' | 'over';

export function remainingMs(createdAt: string, durationMinutes: number, now: number): number {
  return Date.parse(createdAt) + durationMinutes * 60_000 - now;
}

/** Milliseconds until an absolute deadline (negative once it has passed: overtime). */
export function remainingUntil(deadlineIso: string, now: number): number {
  return Date.parse(deadlineIso) - now;
}

export function timerPhase(remaining: number): TimerPhase {
  if (remaining <= 0) return 'over';
  if (remaining <= WARNING_MS) return 'warning';
  return 'normal';
}

/** `mm:ss` (or `h:mm:ss`); overtime (negative) is shown with a leading `+`. */
export function formatRemaining(ms: number): string {
  const over = ms < 0;
  // Count down with ceil so the display reaches 00:00 exactly when time is up.
  const total = over ? Math.floor(-ms / 1000) : Math.ceil(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  const body = h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
  return over && total > 0 ? `+${body}` : body;
}
