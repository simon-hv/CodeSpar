import type { CoachHistoryEntry, SessionEvent } from '@mock-coding/shared';

/**
 * Builds the Coach tab history from the event log. Requests and answers are paired by
 * `requestId`, so a failed attempt (no answer) simply has no entry.
 */
export function coachHistory(events: SessionEvent[]): CoachHistoryEntry[] {
  const questions = new Map<string, string | undefined>();
  const entries: CoachHistoryEntry[] = [];
  for (const event of events) {
    if (event.type === 'coach_hint_requested') {
      questions.set(event.requestId, event.question);
    } else if (event.type === 'coach_hint_given') {
      entries.push({
        ts: event.ts,
        question: questions.get(event.requestId),
        hint: event.hint,
        level: event.level,
        topic: event.topic,
        bugId: event.bugId,
        blocked: event.blocked,
        source: event.source,
      });
    }
  }
  return entries.sort((a, b) => a.ts.localeCompare(b.ts));
}
