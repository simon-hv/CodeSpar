/** Text colour of a 0–5 score in the VS Code palette (green ≥ 4, amber 3, red below). */
export function scoreTone(score: number): string {
  if (score >= 4) return 'text-ide-ok';
  if (score >= 3) return 'text-ide-warn';
  return 'text-ide-error';
}

export const DIFFICULTY_TONE: Record<'easy' | 'medium' | 'hard', string> = {
  easy: 'text-ide-ok',
  medium: 'text-ide-level',
  hard: 'text-ide-error',
};
