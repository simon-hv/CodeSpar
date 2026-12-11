import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { CoachHistoryEntry, CoachHistoryResponse, CoachReply } from '@codespar/shared';
import { useState, type FormEvent } from 'react';
import { api } from '../lib/api';
import { useStickToBottom } from '../lib/useStickToBottom';
import { JumpToLatest, WorkingIndicator } from './ChatWidgets';
import { StableLabel } from './StableLabel';

export interface CoachViewProps {
  sessionId: string;
  live: boolean;
}

/**
 * SPEC §7 Coach tab: on-demand hints (escalation and the spoiler guard live on the server) and
 * the session's hint history. The silent observer's private notes are deliberately not shown.
 */
export function CoachView({ sessionId, live }: CoachViewProps) {
  const [draft, setDraft] = useState('');
  const [notice, setNotice] = useState<string | null>(null);

  const history = useQuery({
    queryKey: ['coach-history', sessionId],
    queryFn: () => api.coachHistory(sessionId),
    staleTime: 30_000,
    retry: false,
  });
  const queryClient = useQueryClient();

  const reply = useMutation({
    mutationFn: (question: string | undefined) => api.coachReply(sessionId, question),
    onMutate: () => setNotice(null),
    onSuccess: (result: CoachReply, question: string | undefined) => {
      setDraft('');
      setNotice(
        result.blocked
          ? 'The coach was blocked from writing code/patch text and sent a safe process hint instead.'
          : null,
      );
      queryClient.setQueryData<CoachHistoryResponse>(['coach-history', sessionId], (prev) => ({
        entries: [
          ...(prev?.entries ?? []),
          {
            ts: result.ts,
            question: question?.trim() || undefined,
            hint: result.hint,
            level: result.level,
            blocked: result.blocked,
            source: result.source,
          },
        ],
      }));
    },
  });

  const entries = history.data?.entries ?? [];
  const scroll = useStickToBottom(`${entries.length}:${reply.isPending}`);
  const ask = () => {
    scroll.jumpToLatest();
    reply.mutate(draft.trim() || undefined);
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    ask();
  };

  return (
    <section className="flex h-full flex-col bg-ide-bg" aria-label="Coach">
      <div className="flex shrink-0 items-center gap-2 border-b border-ide-border px-3 py-1.5">
        <span className="text-[11px] font-semibold tracking-wider text-ide-muted">Coach</span>
        <span className="truncate text-[10px] text-ide-muted">
          on-demand hints · never the solution
        </span>
      </div>

      <div className="relative min-h-0 flex-1">
        <div {...scroll.containerProps} data-testid="coach-scroll" className="h-full overflow-auto">
          <div className="space-y-2 p-2">
            {entries.length === 0 && !reply.isPending && (
              <div className="rounded border border-ide-border bg-ide-panel p-2 text-[11px] leading-relaxed text-ide-muted">
                Ask for a hint when you are stuck. The coach reads the event log and the current
                diff, escalates its hint ladder when you ask about the same area, and never shows
                code or the exact fix.
              </div>
            )}

            {entries.map((entry: CoachHistoryEntry, index: number) => (
              <div
                key={`${index}:${entry.ts}:${entry.hint.slice(0, 24)}`}
                className="rounded border border-ide-border bg-ide-panel p-2"
              >
                <div className="mb-1 flex flex-wrap items-center gap-1.5 text-[10px]">
                  <span className="rounded bg-ide-bar px-1.5 py-0.5 font-mono text-ide-text">
                    L{entry.level === undefined ? '?' : entry.level + 1}
                  </span>
                  {entry.source === 'fallback' && <span className="text-amber-400">fallback</span>}
                  <span className="ml-auto text-ide-muted">
                    {new Date(entry.ts).toLocaleTimeString()}
                  </span>
                </div>
                {entry.question && (
                  <div className="mb-1 whitespace-pre-wrap text-[11px] text-ide-muted [overflow-wrap:anywhere]">
                    Q: {entry.question}
                  </div>
                )}
                <div className="whitespace-pre-wrap text-xs leading-relaxed text-white [overflow-wrap:anywhere]">
                  {entry.hint}
                </div>
              </div>
            ))}

            {reply.isPending && <WorkingIndicator label="Coach is thinking…" />}
          </div>
        </div>
        {scroll.hasNew && <JumpToLatest onClick={scroll.jumpToLatest} />}
      </div>

      {history.error && (
        <div role="alert" className="shrink-0 bg-red-950/40 px-2 py-1 text-[11px] text-red-300">
          {history.error instanceof Error ? history.error.message : String(history.error)}
        </div>
      )}
      {reply.error && (
        <div role="alert" className="shrink-0 bg-red-950/40 px-2 py-1 text-[11px] text-red-300">
          {reply.error instanceof Error ? reply.error.message : String(reply.error)}
        </div>
      )}
      {notice && (
        <div className="shrink-0 bg-amber-900 px-2 py-1 text-[11px] text-amber-100">{notice}</div>
      )}

      <form className="shrink-0 border-t border-ide-border p-2" onSubmit={submit}>
        <textarea
          rows={2}
          value={draft}
          disabled={!live || reply.isPending}
          placeholder="Optional: what are you stuck on? (empty = general hint)"
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              ask();
            }
          }}
          className="w-full resize-y rounded border border-ide-border bg-ide-panel px-2 py-1 text-xs text-white placeholder:text-ide-muted focus:border-ide-accent focus:outline-none disabled:opacity-50"
        />
        <div className="mt-1 flex items-center gap-2">
          <button
            type="submit"
            disabled={!live || reply.isPending}
            className="rounded bg-ide-accent px-2 py-0.5 text-[11px] font-medium text-white hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <StableLabel
              label={reply.isPending ? 'Asking…' : 'Ask coach'}
              labels={['Ask coach', 'Asking…']}
            />
          </button>
          {!live && <span className="text-[10px] text-ide-muted">Session ended</span>}
          <span className="ml-auto truncate text-[10px] text-ide-muted">
            hints are logged for the debrief
          </span>
        </div>
      </form>
    </section>
  );
}
