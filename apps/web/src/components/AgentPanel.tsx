import { DiffEditor } from '@monaco-editor/react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { AgentAutoAccept, AgentServerMessage, LlmProviderKind } from '@codespar/shared';
import { useProviderStatus } from '../lib/providers';
import { useCallback, useRef, useState } from 'react';
import { agentActivity } from '../lib/agentActivity';
import { languageForPath } from '../lib/language';
import { useAgentSocket } from '../lib/useAgentSocket';
import { useStickToBottom } from '../lib/useStickToBottom';
import { JumpToLatest, WorkingIndicator } from './ChatWidgets';
import { PaneHeader } from './PaneHeader';
import { StableLabel } from './StableLabel';

type Mode = 'chat' | 'edit';

interface ToolItem {
  kind: 'tool';
  id: string;
  callId: string;
  tool: string;
  input: unknown;
  output: string;
  isError: boolean;
  state: 'running' | 'awaiting_approval' | 'done' | 'error';
}

interface ProposalItem {
  kind: 'proposal';
  id: string;
  proposalId: string;
  proposalType: 'diff' | 'command';
  path?: string;
  command?: string;
  oldContent?: string;
  newContent?: string;
  decision?: 'approved' | 'rejected';
  decisionMs?: number;
  timedOut?: boolean;
  /** Applied/run by the auto-accept toggle, without the candidate's review. */
  autoAccepted?: boolean;
  /** Revert of an applied diff: in flight, done, or refused (with the server's reason). */
  revert?: { state: 'pending' } | { state: 'done' } | { state: 'failed'; message: string };
}

type Item =
  | { kind: 'user'; id: string; text: string; mode?: Mode }
  | { kind: 'assistant'; id: string; text: string }
  | ToolItem
  | ProposalItem
  | { kind: 'error'; id: string; text: string };

const newId = () =>
  globalThis.crypto?.randomUUID?.() ?? `id-${Date.now()}-${Math.random().toString(16).slice(2)}`;

const pretty = (value: unknown): string => {
  try {
    return typeof value === 'string' ? value : JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
};

/** Grows with streamed text/tool output: part of the auto-scroll trigger. */
const lastItemSize = (items: Item[]): number => {
  const last = items[items.length - 1];
  if (!last) return 0;
  if (last.kind === 'tool') return last.output.length + last.state.length;
  if (last.kind === 'proposal') return (last.decision ? 1 : 0) + (last.revert ? 2 : 0);
  return last.text.length;
};

const chip = 'rounded bg-ide-bar px-1.5 py-0.5 font-mono text-[10px] text-ide-text';
const secondaryButton =
  'rounded border border-ide-border px-2 py-0.5 text-[11px] text-ide-text hover:bg-ide-panel disabled:cursor-not-allowed disabled:opacity-40';

export interface AgentPanelProps {
  sessionId: string;
  live: boolean;
  /** The active editor tab, sent to the agent as context (never hidden data). */
  activeFile: { path: string; content: string } | null;
  onOpenSettings: () => void;
}

export function AgentPanel({ sessionId, live, activeFile, onOpenSettings }: AgentPanelProps) {
  const [items, setItems] = useState<Item[]>([]);
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState('');
  const [ready, setReady] = useState<{
    provider: LlmProviderKind;
    model: string;
    mode: Mode;
    maxMode: Mode;
    autoAccept: AgentAutoAccept;
    providerReady: boolean;
    reason?: string;
  } | null>(null);
  // Refreshed when the settings are saved (the socket's `ready` is only sent on connect).
  const status = useProviderStatus();
  const provider = status.data ?? (ready && { ...ready, ready: ready.providerReady });
  const notReady = provider ? !provider.ready : false;
  const assistantId = useRef<string | null>(null);
  const activity = agentActivity(items, busy);
  // Follow new content only while the reader is at the bottom (SPEC §6).
  const scroll = useStickToBottom(`${items.length}:${lastItemSize(items)}:${activity?.label}`);
  const { jumpToLatest } = scroll;

  const onMessage = useCallback((msg: AgentServerMessage) => {
    switch (msg.type) {
      case 'conversation_reset':
        // "New conversation" from this tab or another one: the model forgot it too.
        assistantId.current = null;
        setItems([]);
        break;
      case 'ready':
        setReady({
          provider: msg.provider,
          model: msg.model,
          mode: msg.mode,
          maxMode: msg.maxMode,
          autoAccept: msg.autoAccept,
          providerReady: msg.providerReady,
          ...(msg.reason ? { reason: msg.reason } : {}),
        });
        // (Re)connected: the server says whether a turn is still running. Its missed messages
        // follow (replayed by seq), so a streaming reply continues in the same bubble.
        setBusy(msg.busy);
        if (!msg.busy) assistantId.current = null;
        if (msg.gap) {
          setItems((prev) => [
            ...prev,
            {
              kind: 'error',
              id: newId(),
              text: 'Part of the agent output was lost while disconnected.',
            },
          ]);
        }
        break;
      case 'mode':
        setReady((prev) => (prev ? { ...prev, mode: msg.mode, maxMode: msg.maxMode } : prev));
        break;
      case 'auto_accept':
        setReady((prev) => (prev ? { ...prev, autoAccept: msg.autoAccept } : prev));
        break;
      case 'reverted':
        setItems((prev) =>
          prev.map((item) =>
            item.kind === 'proposal' && item.proposalId === msg.proposalId
              ? {
                  ...item,
                  revert: msg.ok
                    ? { state: 'done' }
                    : { state: 'failed', message: msg.message ?? 'Revert failed.' },
                }
              : item,
          ),
        );
        break;
      case 'text': {
        const id = assistantId.current;
        if (id) {
          setItems((prev) =>
            prev.map((item) =>
              item.kind === 'assistant' && item.id === id
                ? { ...item, text: item.text + msg.delta }
                : item,
            ),
          );
        } else {
          const assistantIdValue = newId();
          assistantId.current = assistantIdValue;
          setItems((prev) => [
            ...prev,
            { kind: 'assistant', id: assistantIdValue, text: msg.delta },
          ]);
        }
        break;
      }
      case 'tool_call':
        // A tool/proposal block closes the streaming bubble: text after it gets a new bubble
        // below the block instead of being appended to the one above it.
        assistantId.current = null;
        setItems((prev: Item[]) => {
          const existing = prev.find(
            (item): item is ToolItem => item.kind === 'tool' && item.callId === msg.callId,
          );
          if (existing) {
            return prev.map((item) =>
              item.kind === 'tool' && item.callId === msg.callId
                ? { ...item, tool: msg.tool, input: msg.input, state: msg.state }
                : item,
            );
          }
          return [
            ...prev,
            {
              kind: 'tool',
              id: newId(),
              callId: msg.callId,
              tool: msg.tool,
              input: msg.input,
              output: '',
              isError: false,
              state: msg.state,
            },
          ];
        });
        break;
      case 'tool_output':
        setItems((prev) =>
          prev.map((item) =>
            item.kind === 'tool' && item.callId === msg.callId
              ? { ...item, output: item.output + msg.chunk }
              : item,
          ),
        );
        break;
      case 'tool_result':
        assistantId.current = null;
        setItems((prev) => {
          const existing = prev.find(
            (item): item is ToolItem => item.kind === 'tool' && item.callId === msg.callId,
          );
          if (existing) {
            return prev.map((item) =>
              item.kind === 'tool' && item.callId === msg.callId
                ? { ...item, output: msg.output, isError: msg.isError, state: 'done' }
                : item,
            );
          }
          return [
            ...prev,
            {
              kind: 'tool',
              id: newId(),
              callId: msg.callId,
              tool: 'unknown',
              input: undefined,
              output: msg.output,
              isError: msg.isError,
              state: 'done',
            },
          ];
        });
        break;
      case 'proposal':
        assistantId.current = null;
        setItems((prev) => [
          ...prev,
          {
            kind: 'proposal',
            id: newId(),
            proposalId: msg.proposalId,
            proposalType: msg.kind,
            path: msg.path,
            command: msg.command,
            oldContent: msg.oldContent,
            newContent: msg.newContent,
            ...(msg.autoAccepted ? { autoAccepted: true } : {}),
          },
        ]);
        break;
      case 'approval_resolved':
        setItems((prev) =>
          prev.map((item) =>
            item.kind === 'proposal' && item.proposalId === msg.proposalId
              ? {
                  ...item,
                  decision: msg.decision,
                  decisionMs: msg.decisionMs,
                  ...(msg.timedOut !== undefined ? { timedOut: msg.timedOut } : {}),
                }
              : item,
          ),
        );
        break;
      case 'turn_end':
        assistantId.current = null;
        setBusy(false);
        break;
      case 'error':
        assistantId.current = null;
        setBusy(false);
        setItems((prev) => [...prev, { kind: 'error', id: newId(), text: msg.message }]);
        break;
    }
  }, []);

  const { connected, lastError, send } = useAgentSocket(
    sessionId,
    live && Boolean(sessionId),
    onMessage,
  );

  const submit = useCallback(() => {
    const text = draft.trim();
    if (!text || busy || !ready || notReady) return;
    const sent = send({
      type: 'prompt',
      text,
      openFile: activeFile
        ? { path: activeFile.path, content: activeFile.content.slice(0, 500_000) }
        : undefined,
    });
    if (!sent) return; // keep the draft; the hook shows "Not connected"
    setDraft('');
    setBusy(true);
    assistantId.current = null;
    setItems((prev) => [...prev, { kind: 'user', id: newId(), text, mode: ready.mode }]);
    jumpToLatest(); // sending means "show me the answer": follow it again
  }, [activeFile, busy, draft, ready, notReady, send, jumpToLatest]);

  const decide = useCallback(
    (proposalId: string, decision: 'approved' | 'rejected') => {
      send({ type: 'approval', proposalId, decision });
    },
    [send],
  );

  const revert = useCallback(
    (proposalId: string) => {
      setItems((prev) =>
        prev.map((item) =>
          item.kind === 'proposal' && item.proposalId === proposalId
            ? { ...item, revert: { state: 'pending' } }
            : item,
        ),
      );
      send({ type: 'revert', proposalId });
    },
    [send],
  );

  const disabled = !live || !connected || !ready || notReady || busy;

  return (
    <aside className="flex h-full flex-col bg-ide-panel" aria-label="Agent panel">
      <PaneHeader>Agent</PaneHeader>
      <div className="flex shrink-0 items-center gap-1.5 border-b border-ide-border px-2 py-1">
        <span className={`${chip} shrink-0 whitespace-nowrap`}>{provider?.provider ?? '…'}</span>
        <span className="truncate font-mono text-[10px] text-ide-muted">
          {provider?.model ?? ''}
        </span>
        <ModeToggle
          mode={ready?.mode ?? null}
          maxMode={ready?.maxMode ?? null}
          disabled={!live || !connected || !ready}
          busy={busy}
          onChange={(mode) => send({ type: 'set_mode', mode })}
        />
        <button
          type="button"
          onClick={() => send({ type: 'reset' })}
          disabled={!live || !connected || !ready || busy}
          title={
            busy
              ? 'Stop the agent before starting a new conversation'
              : 'Start a new conversation: the agent forgets this one (mode and auto-accept are kept)'
          }
          aria-label="New conversation"
          className={`ml-auto shrink-0 whitespace-nowrap ${secondaryButton}`}
        >
          + New
        </button>
        <button
          type="button"
          onClick={onOpenSettings}
          className="text-[11px] text-ide-muted underline hover:text-white"
        >
          Settings
        </button>
      </div>
      {ready?.maxMode === 'edit' && (
        <AutoAcceptToggles
          value={ready.autoAccept}
          disabled={!live || !connected}
          inactive={ready.mode !== 'edit'}
          onChange={(patch) => send({ type: 'set_auto_accept', ...patch })}
        />
      )}

      <div className="relative min-h-0 flex-1">
        <div {...scroll.containerProps} data-testid="agent-scroll" className="h-full overflow-auto">
          <div className="space-y-2 p-2">
            {items.length === 0 && (
              <div className="m-1 rounded border border-ide-border bg-ide-bg p-2 text-[11px] leading-relaxed text-ide-muted">
                {ready?.maxMode === 'chat' ? (
                  <>
                    This problem only allows <b>Ask</b>: the agent can list/read/search files and
                    answer, but cannot propose edits or run commands.
                  </>
                ) : ready?.mode === 'chat' ? (
                  <>
                    <b>Ask</b> mode: the agent reads files and answers, it never edits or runs
                    anything. Switch to <b>Agent</b> to let it propose diffs and commands.
                  </>
                ) : (
                  <>
                    <b>Agent</b> mode: the agent can propose diffs (you accept/reject) and run
                    commands (you approve). Switch to <b>Ask</b> for read-only questions.
                    {(ready?.autoAccept.edits || ready?.autoAccept.commands) && (
                      <div className="mt-1 text-amber-400">
                        Auto-accept is on: {ready.autoAccept.edits ? 'edits are applied' : ''}
                        {ready.autoAccept.edits && ready.autoAccept.commands ? ' and ' : ''}
                        {ready.autoAccept.commands ? 'commands run' : ''} without asking (the coach
                        notes it).
                      </div>
                    )}
                  </>
                )}
                {notReady && (
                  <div className="mt-1 text-amber-400">
                    {provider?.reason ?? 'The model provider is not ready — open Settings.'}
                  </div>
                )}
              </div>
            )}

            {items.map((item) => {
              switch (item.kind) {
                case 'user':
                  return (
                    <div
                      key={item.id}
                      className="ml-6 rounded bg-ide-accent px-2 py-1.5 text-xs text-white whitespace-pre-wrap [overflow-wrap:anywhere]"
                    >
                      {item.mode && (
                        <span className="mr-1.5 rounded bg-black/25 px-1 py-px align-middle text-[9px] font-semibold uppercase tracking-wider">
                          {item.mode === 'edit' ? 'Agent' : 'Ask'}
                        </span>
                      )}
                      {item.text}
                    </div>
                  );
                case 'assistant':
                  return (
                    <div
                      key={item.id}
                      className="markdown min-w-0 rounded bg-ide-bg px-2 py-1.5 text-[13px] leading-relaxed"
                    >
                      <ReactMarkdown remarkPlugins={[remarkGfm]}>{item.text}</ReactMarkdown>
                    </div>
                  );
                case 'tool':
                  return <ToolCard key={item.id} item={item} />;
                case 'proposal':
                  return (
                    <ProposalCard
                      key={item.id}
                      item={item}
                      onDecide={(proposalId, decision) => decide(proposalId, decision)}
                      onRevert={live && connected ? revert : undefined}
                    />
                  );
                case 'error':
                  return (
                    <div
                      key={item.id}
                      role="alert"
                      className="rounded border border-red-800 bg-red-950/40 px-2 py-1.5 text-xs text-red-300 whitespace-pre-wrap [overflow-wrap:anywhere]"
                    >
                      {item.text}
                    </div>
                  );
              }
            })}
            {activity && <WorkingIndicator label={activity.label} animate={activity.animate} />}
          </div>
        </div>
        {scroll.hasNew && <JumpToLatest onClick={scroll.jumpToLatest} />}
      </div>

      {lastError && (
        <div className="shrink-0 bg-amber-900 px-2 py-1 text-[11px] text-amber-100">
          {lastError}
        </div>
      )}

      <form
        className="shrink-0 border-t border-ide-border p-2"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <textarea
          rows={2}
          value={draft}
          disabled={disabled}
          placeholder={
            !ready
              ? 'Connecting to agent…'
              : notReady
                ? 'Configure the model provider in Settings first…'
                : busy
                  ? 'Agent is working…'
                  : 'Ask the agent… (Enter to send, Shift+Enter for a newline)'
          }
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              submit();
            }
          }}
          className="w-full resize-y rounded border border-ide-border bg-ide-bg px-2 py-1 text-xs text-white placeholder:text-ide-muted focus:outline-none focus:border-ide-accent disabled:opacity-50"
        />
        <div className="mt-1 flex items-center gap-2">
          <button
            type="submit"
            disabled={disabled}
            className="rounded bg-ide-accent px-2 py-0.5 text-[11px] font-medium text-white hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <StableLabel label={busy ? 'Working…' : 'Send'} labels={['Send', 'Working…']} />
          </button>
          {busy && (
            <button
              type="button"
              className={secondaryButton}
              onClick={() => send({ type: 'stop' })}
            >
              Stop
            </button>
          )}
          <span className="truncate text-[10px] text-ide-muted">
            {activeFile ? `open file: ${activeFile.path}` : 'no open file'}
          </span>
        </div>
      </form>
    </aside>
  );
}

const MODE_OPTIONS: { mode: Mode; label: string; hint: string }[] = [
  { mode: 'chat', label: 'Ask', hint: 'Ask: read-only, the agent reads files and answers' },
  {
    mode: 'edit',
    label: 'Agent',
    hint: 'Agent: the agent may propose edits and commands (you approve each one)',
  },
];

/** Ask/Agent segmented toggle. The problem's mode is the maximum: Agent is disabled on chat-only problems. */
function ModeToggle({
  mode,
  maxMode,
  disabled,
  busy,
  onChange,
}: {
  mode: Mode | null;
  maxMode: Mode | null;
  disabled: boolean;
  busy: boolean;
  onChange: (mode: Mode) => void;
}) {
  return (
    <div
      role="radiogroup"
      aria-label="Agent mode"
      className="flex shrink-0 overflow-hidden rounded border border-ide-border"
    >
      {MODE_OPTIONS.map((option) => {
        const locked = option.mode === 'edit' && maxMode === 'chat';
        const selected = mode === option.mode;
        const title = locked
          ? 'This problem only allows Ask mode'
          : `${option.hint}${busy ? ' (applies from your next message)' : ''}`;
        return (
          <button
            key={option.mode}
            type="button"
            role="radio"
            aria-checked={selected}
            title={title}
            disabled={disabled || locked}
            onClick={() => {
              if (!selected) onChange(option.mode);
            }}
            className={`px-1.5 py-0.5 text-[10px] font-medium disabled:cursor-not-allowed disabled:opacity-40 ${
              selected ? 'bg-ide-accent text-white' : 'bg-ide-bar text-ide-muted hover:text-white'
            }`}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

/**
 * Auto-accept switches (Agent mode only, off by default, held by the server per session).
 * Edits are still shown as a diff with Revert; the coach/debrief see that they skipped review.
 */
function AutoAcceptToggles({
  value,
  disabled,
  inactive,
  onChange,
}: {
  value: AgentAutoAccept;
  disabled: boolean;
  /** Ask mode: the switches keep their value but have no effect. */
  inactive: boolean;
  onChange: (patch: Partial<AgentAutoAccept>) => void;
}) {
  const box = (key: keyof AgentAutoAccept, label: string, hint: string) => (
    <label
      className={`flex items-center gap-1 ${disabled ? 'cursor-not-allowed opacity-40' : 'cursor-pointer'}`}
      title={inactive ? `${hint} (only applies in Agent mode)` : hint}
    >
      <input
        type="checkbox"
        className="h-3 w-3 accent-amber-500"
        checked={value[key]}
        disabled={disabled}
        onChange={(e) => onChange({ [key]: e.target.checked })}
      />
      <span className={value[key] ? 'text-amber-300' : ''}>{label}</span>
    </label>
  );
  return (
    <div
      className={`flex shrink-0 items-center gap-3 border-b border-ide-border px-2 py-1 text-[10px] text-ide-muted ${
        inactive ? 'opacity-60' : ''
      }`}
    >
      {box(
        'edits',
        'Auto-accept edits',
        'Apply the agent’s edits immediately (shown as a diff with Revert). The coach notes unreviewed edits.',
      )}
      {box(
        'commands',
        'Auto-run commands',
        'Run the agent’s commands in the container without asking. The coach notes unapproved commands.',
      )}
    </div>
  );
}

function ToolCard({ item }: { item: ToolItem }) {
  const [open, setOpen] = useState(item.state !== 'done');
  const status =
    item.state === 'done'
      ? item.isError
        ? 'error'
        : 'done'
      : item.state === 'awaiting_approval'
        ? 'awaiting approval'
        : item.state;
  return (
    <div className="overflow-hidden rounded border border-ide-border bg-ide-bg/70">
      <button
        type="button"
        className="flex w-full items-center gap-2 px-2 py-1 text-left text-[11px]"
        onClick={() => setOpen((value) => !value)}
      >
        <span className="font-mono text-sky-300">{item.tool}</span>
        <span
          className={
            item.isError
              ? 'text-red-400'
              : item.state === 'done'
                ? 'text-emerald-400'
                : 'text-amber-400'
          }
        >
          {status}
        </span>
        <span className="ml-auto font-mono text-[10px] text-ide-muted">
          {item.callId.slice(0, 8)}
        </span>
      </button>
      {open && (
        <div className="border-t border-ide-border px-2 py-1.5">
          <div className="text-[10px] uppercase tracking-wider text-ide-muted">input</div>
          <pre className="mt-0.5 max-h-32 overflow-auto whitespace-pre-wrap break-words text-[11px] text-ide-muted">
            {pretty(item.input)}
          </pre>
          {item.output && (
            <>
              <div className="mt-1 text-[10px] uppercase tracking-wider text-ide-muted">output</div>
              <pre className="mt-0.5 max-h-40 overflow-auto whitespace-pre-wrap break-words text-[11px] text-ide-text">
                {item.output}
              </pre>
            </>
          )}
        </div>
      )}
    </div>
  );
}

function ProposalCard({
  item,
  onDecide,
  onRevert,
}: {
  item: ProposalItem;
  onDecide: (proposalId: string, decision: 'approved' | 'rejected') => void;
  /** Undefined while disconnected/ended: Revert is disabled. */
  onRevert?: (proposalId: string) => void;
}) {
  const [localDecision, setLocalDecision] = useState<{
    id: string;
    decision: 'approved' | 'rejected';
  } | null>(null);
  // The server's decision wins; while it is in flight the local click gives immediate feedback.
  const decision: 'pending' | 'approved' | 'rejected' =
    item.decision ?? (localDecision?.id === item.proposalId ? localDecision.decision : 'pending');

  const decide = (next: 'approved' | 'rejected') => {
    if (decision !== 'pending') return;
    setLocalDecision({ id: item.proposalId, decision: next });
    onDecide(item.proposalId, next);
  };

  const label =
    item.proposalType === 'diff'
      ? item.autoAccepted
        ? 'Diff auto-applied'
        : 'Diff proposed'
      : item.autoAccepted
        ? 'Command auto-run'
        : 'Command proposed';
  const decisionLabel =
    item.revert?.state === 'done'
      ? 'reverted'
      : item.autoAccepted
        ? decision === 'approved'
          ? 'auto-accepted — review it'
          : decision === 'rejected'
            ? 'failed to apply'
            : 'applying…'
        : decision === 'pending'
          ? item.timedOut
            ? 'waiting (timed out)'
            : 'waiting for your decision'
          : `${decision === 'approved' ? 'accepted' : 'rejected'}${item.decisionMs !== undefined ? ` in ${item.decisionMs} ms` : ''}`;
  const canRevert =
    item.proposalType === 'diff' &&
    decision === 'approved' &&
    item.revert?.state !== 'done' &&
    item.revert?.state !== 'pending';

  return (
    <div className="overflow-hidden rounded border border-ide-accent/60 bg-ide-bg/70">
      <div className="flex items-center gap-2 px-2 py-1 text-[11px]">
        <span className="font-mono text-amber-300">{label}</span>
        {item.path && (
          <span className="truncate font-mono text-[11px] text-ide-muted">{item.path}</span>
        )}
        <span className="ml-auto truncate text-[10px] text-ide-muted">{decisionLabel}</span>
      </div>

      {item.proposalType === 'diff' ? (
        <>
          <div className="h-72 overflow-hidden border-t border-ide-border">
            <DiffEditor
              theme="vs-dark"
              language={languageForPath(item.path ?? 'file')}
              original={item.oldContent ?? ''}
              modified={item.newContent ?? ''}
              options={{
                readOnly: true,
                renderSideBySide: true,
                minimap: { enabled: false },
                fontSize: 12,
                automaticLayout: true,
                scrollBeyondLastLine: false,
              }}
            />
          </div>
          <div className="flex flex-wrap items-center gap-2 border-t border-ide-border px-2 py-1.5">
            {!item.autoAccepted && (
              <>
                <button
                  type="button"
                  className="rounded bg-emerald-700 px-2 py-0.5 text-[11px] font-medium text-white hover:bg-emerald-600 disabled:cursor-not-allowed disabled:opacity-40"
                  disabled={decision !== 'pending'}
                  onClick={() => decide('approved')}
                >
                  Accept
                </button>
                <button
                  type="button"
                  className="rounded border border-ide-border px-2 py-0.5 text-[11px] hover:bg-ide-panel disabled:cursor-not-allowed disabled:opacity-40"
                  disabled={decision !== 'pending'}
                  onClick={() => decide('rejected')}
                >
                  Reject
                </button>
              </>
            )}
            {(item.autoAccepted || decision === 'approved') && (
              <button
                type="button"
                className="rounded border border-amber-700 px-2 py-0.5 text-[11px] text-amber-200 hover:bg-amber-950/40 disabled:cursor-not-allowed disabled:opacity-40"
                disabled={!canRevert || !onRevert}
                title="Restore the file as it was before this edit (only if it has not changed since)"
                onClick={() => onRevert?.(item.proposalId)}
              >
                <StableLabel
                  label={
                    item.revert?.state === 'pending'
                      ? 'Reverting…'
                      : item.revert?.state === 'done'
                        ? 'Reverted'
                        : 'Revert'
                  }
                  labels={['Revert', 'Reverting…', 'Reverted']}
                />
              </button>
            )}
            <span className="text-[10px] text-ide-muted">
              {item.revert?.state === 'failed' ? (
                <span className="text-red-400">{item.revert.message}</span>
              ) : item.autoAccepted ? (
                'Applied without asking (auto-accept). Revert restores the previous content.'
              ) : decision === 'approved' ? (
                'Applied. Revert restores the previous content.'
              ) : (
                'Accept writes the file; Reject leaves it untouched.'
              )}
            </span>
          </div>
        </>
      ) : (
        <>
          <pre className="max-h-40 overflow-auto border-t border-ide-border px-2 py-1.5 font-mono text-[11px] text-ide-text">
            {item.command}
          </pre>
          {item.autoAccepted ? (
            <div className="border-t border-ide-border px-2 py-1.5 text-[10px] text-ide-muted">
              Run without asking (auto-run commands is on).
            </div>
          ) : (
            <div className="flex items-center gap-2 border-t border-ide-border px-2 py-1.5">
              <button
                type="button"
                className="rounded bg-emerald-700 px-2 py-0.5 text-[11px] font-medium text-white hover:bg-emerald-600 disabled:cursor-not-allowed disabled:opacity-40"
                disabled={decision !== 'pending'}
                onClick={() => decide('approved')}
              >
                Approve
              </button>
              <button
                type="button"
                className="rounded border border-ide-border px-2 py-0.5 text-[11px] hover:bg-ide-panel disabled:cursor-not-allowed disabled:opacity-40"
                disabled={decision !== 'pending'}
                onClick={() => decide('rejected')}
              >
                Reject
              </button>
              <span className="text-[10px] text-ide-muted">
                The command runs inside the session container.
              </span>
            </div>
          )}
        </>
      )}
    </div>
  );
}
