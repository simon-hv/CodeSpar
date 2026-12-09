import { PaneHeader } from './PaneHeader';

export function AgentPanel() {
  return (
    <aside className="flex h-full flex-col bg-ide-panel" aria-label="Agent panel">
      <PaneHeader>Agent</PaneHeader>
      <div className="flex-1 space-y-3 overflow-auto p-3 text-sm">
        <div className="rounded bg-ide-bg p-2 text-ide-muted">
          Your AI assistant will live here: chat with streaming replies, tool calls and diffs to
          accept or reject.
        </div>
      </div>
      <form className="border-t border-ide-border p-2" onSubmit={(e) => e.preventDefault()}>
        <textarea
          rows={3}
          disabled
          placeholder="Ask the agent… (not connected yet)"
          className="w-full resize-none rounded border border-ide-border bg-ide-bg p-2 text-sm text-ide-text placeholder:text-ide-muted focus:outline-none"
        />
      </form>
    </aside>
  );
}
