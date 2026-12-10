import { DiffEditor } from '@monaco-editor/react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { AgentServerMessage, LlmProviderKind } from '@mock-coding/shared';
import { useProviderStatus } from '../lib/providers';
import { useCallback, useEffect, useRef, useState } from 'react';
import { languageForPath } from '../lib/language';
import { useAgentSocket } from '../lib/useAgentSocket';
import { PaneHeader } from './PaneHeader';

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
    providerReady: boolean;
    reason?: string;
  } | null>(null);
  // Refreshed when the settings are saved (the socket's `ready` is only sent on connect).
  const status = useProviderStatus();
  const provider = status.data ?? (ready && { ...ready, ready: ready.providerReady });
  const notReady = provider ? !provider.ready : false;
  const assistantId = useRef<string | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: 'end' });
  }, [items]);

  const onMessage = useCallback((msg: AgentServerMessage) => {
    switch (msg.type) {
      case 'ready':
        setReady({
          provider: msg.provider,
          model: msg.model,
          mode: msg.mode,
          maxMode: msg.maxMode,
          providerReady: msg.providerReady,
          ...(msg.reason ? { reason: msg.reason } : {}),
        });
        break;
      case 'mode':
        setReady((prev) => (prev ? { ...prev, mode: msg.mode, maxMode: msg.maxMode } : prev));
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
    setDraft('');
    setBusy(true);
    assistantId.current = null;
    setItems((prev) => [...prev, { kind: 'user', id: newId(), text, mode: ready.mode }]);
    send({
      type: 'prompt',
      text,
      openFile: activeFile
        ? { path: activeFile.path, content: activeFile.content.slice(0, 500_000) }
        : undefined,
    });
  }, [activeFile, busy, draft, ready, notReady, send]);

  const decide = useCallback(
    (proposalId: string, decision: 'approved' | 'rejected') => {
      send({ type: 'approval', proposalId, decision });
    },
    [send],
  );

  const disabled = !live || !connected || !ready || notReady || busy;

  return (
    <aside className="flex h-full flex-col bg-ide-panel" aria-label="Agent panel">
      <PaneHeader>Agent</PaneHeader>
      <div className="flex shrink-0 items-center gap-1.5 border-b border-ide-border px-2 py-1">
        <span className={chip}>{provider?.provider ?? '…'}</span>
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
          onClick={onOpenSettings}
          className="ml-auto text-[11px] text-ide-muted underline hover:text-white"
        >
          Settings
        </button>
      </div>

      <div className="flex-1 space-y-2 overflow-auto p-2">
        {items.length === 0 && (
          <div className="m-1 rounded border border-ide-border bg-ide-bg p-2 text-[11px] leading-relaxed text-ide-muted">
            {ready?.maxMode === 'chat' ? (
              <>
                This problem only allows <b>Ask</b>: the agent can list/read/search files and
                answer, but cannot propose edits or run commands.
              </>
            ) : ready?.mode === 'chat' ? (
              <>
                <b>Ask</b> mode: the agent reads files and answers, it never edits or runs anything.
                Switch to <b>Agent</b> to let it propose diffs and commands.
              </>
            ) : (
              <>
                <b>Agent</b> mode: the agent can propose diffs (you accept/reject) and run commands
                (you approve). Switch to <b>Ask</b> for read-only questions.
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
                  className="ml-6 rounded bg-ide-accent px-2 py-1.5 text-xs text-white whitespace-pre-wrap"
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
                  className="markdown rounded bg-ide-bg px-2 py-1.5 text-[13px] leading-relaxed"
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
                />
              );
            case 'error':
              return (
                <div
                  key={item.id}
                  role="alert"
                  className="rounded border border-red-800 bg-red-950/40 px-2 py-1.5 text-xs text-red-300 whitespace-pre-wrap"
                >
                  {item.text}
                </div>
              );
          }
        })}
        <div ref={bottomRef} />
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
            {busy ? 'Working…' : 'Send'}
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
}: {
  item: ProposalItem;
  onDecide: (proposalId: string, decision: 'approved' | 'rejected') => void;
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

  const label = item.proposalType === 'diff' ? 'Diff proposed' : 'Command proposed';
  const decisionLabel =
    decision === 'pending'
      ? item.timedOut
        ? 'waiting (timed out)'
        : 'waiting for your decision'
      : `${decision === 'approved' ? 'accepted' : 'rejected'}${item.decisionMs !== undefined ? ` in ${item.decisionMs} ms` : ''}`;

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
          <div className="flex items-center gap-2 border-t border-ide-border px-2 py-1.5">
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
            <span className="text-[10px] text-ide-muted">
              Accept writes the file; Reject leaves it untouched.
            </span>
          </div>
        </>
      ) : (
        <>
          <pre className="max-h-40 overflow-auto border-t border-ide-border px-2 py-1.5 font-mono text-[11px] text-ide-text">
            {item.command}
          </pre>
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
        </>
      )}
    </div>
  );
}
