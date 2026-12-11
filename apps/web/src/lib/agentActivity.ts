/**
 * What the agent is doing right now, for the panel's working indicator (SPEC §6). Derived from
 * the chat items of the current turn: nothing yet → thinking, a running tool → its label, a
 * proposal waiting for the candidate → approval, text arriving → responding.
 */
export type ActivityItem =
  | { kind: 'user' }
  | { kind: 'assistant' }
  | { kind: 'error' }
  | { kind: 'tool'; tool: string; state: 'running' | 'awaiting_approval' | 'done' | 'error' }
  | { kind: 'proposal'; decision?: 'approved' | 'rejected'; autoAccepted?: boolean };

export interface AgentActivity {
  label: string;
  /** False while the agent waits on the candidate (no point animating). */
  animate: boolean;
}

const TOOL_LABELS: Record<string, string> = {
  list_files: 'Listing files…',
  read_file: 'Reading files…',
  grep: 'Searching the code…',
  propose_edit: 'Preparing an edit…',
  run_command: 'Running command…',
};

/** `mcp__workspace__read_file` → `read_file`. */
export const baseToolName = (tool: string) => tool.replace(/^mcp__[^_]+__/, '');

export function toolActivityLabel(tool: string): string {
  return TOOL_LABELS[baseToolName(tool)] ?? 'Using a tool…';
}

export function agentActivity(items: readonly ActivityItem[], busy: boolean): AgentActivity | null {
  if (!busy) return null;
  let start = items.length;
  while (start > 0 && items[start - 1]!.kind !== 'user') start -= 1;
  const turn = items.slice(start);

  const waiting = turn.some(
    (item) =>
      (item.kind === 'proposal' && !item.decision && !item.autoAccepted) ||
      (item.kind === 'tool' && item.state === 'awaiting_approval'),
  );
  if (waiting) return { label: 'Waiting for your approval', animate: false };

  const running = [...turn]
    .reverse()
    .find(
      (item): item is Extract<ActivityItem, { kind: 'tool' }> =>
        item.kind === 'tool' && item.state === 'running',
    );
  if (running) return { label: toolActivityLabel(running.tool), animate: true };

  const last = turn[turn.length - 1];
  if (last?.kind === 'assistant') return { label: 'Responding…', animate: true };
  return { label: 'Thinking…', animate: true };
}
