import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { AgentClientMessage, AgentServerMessage } from '@mock-coding/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentPanel } from './AgentPanel';

const socket = vi.hoisted(() => ({
  onMessage: null as ((msg: AgentServerMessage) => void) | null,
  sent: [] as AgentClientMessage[],
}));

vi.mock('../lib/useAgentSocket', () => ({
  useAgentSocket: (
    _id: string,
    _enabled: boolean,
    onMessage: (msg: AgentServerMessage) => void,
  ) => {
    socket.onMessage = onMessage;
    return {
      connected: true,
      lastError: null,
      send: (msg: AgentClientMessage) => {
        socket.sent.push(msg);
        return true;
      },
    };
  },
}));
vi.mock('../lib/providers', () => ({ useProviderStatus: () => ({ data: undefined }) }));
vi.mock('@monaco-editor/react', () => ({ DiffEditor: () => null }));

const server = (msg: AgentServerMessage) => act(() => socket.onMessage?.(msg));

const ready: AgentServerMessage = {
  type: 'ready',
  provider: 'anthropic-api',
  model: 'claude-sonnet-5',
  mode: 'edit',
  maxMode: 'edit',
  autoAccept: { edits: false, commands: false },
  providerReady: true,
  busy: false,
  stream: 's1',
  resumeFrom: 0,
};

const renderPanel = () =>
  render(
    <AgentPanel
      sessionId="0123456789abcdef"
      live
      activeFile={null}
      onOpenSettings={() => undefined}
    />,
  );

const ask = (text: string) => {
  fireEvent.change(screen.getByRole('textbox'), { target: { value: text } });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
};

beforeEach(() => {
  socket.sent = [];
  socket.onMessage = null;
});
afterEach(cleanup);

describe('AgentPanel', () => {
  it('shows what the agent is doing until the turn ends', () => {
    renderPanel();
    server(ready);
    ask('Why does the test fail?');
    expect(screen.getByRole('status').textContent).toContain('Thinking…');

    server({
      type: 'tool_call',
      callId: 'c1',
      tool: 'run_command',
      input: {},
      state: 'running',
      seq: 1,
    });
    expect(screen.getByRole('status').textContent).toContain('Running command…');

    server({ type: 'tool_result', callId: 'c1', output: 'ok', isError: false, seq: 2 });
    server({ type: 'text', delta: 'The test fails because', seq: 3 });
    expect(screen.getByRole('status').textContent).toContain('Responding…');

    server({ type: 'turn_end', stopReason: 'end_turn', ok: true, seq: 4 });
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('hides the indicator on an error', () => {
    renderPanel();
    server(ready);
    ask('Hello');
    server({ type: 'error', message: 'Agent error: boom', retryable: true, seq: 1 });
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('New conversation is disabled mid-turn, sends reset, and clears the chat on conversation_reset', () => {
    renderPanel();
    server(ready);
    const button = screen.getByRole('button', { name: 'New conversation' }) as HTMLButtonElement;
    expect(button.disabled).toBe(false);

    ask('First question');
    expect(button.disabled).toBe(true);
    server({ type: 'text', delta: 'First answer', seq: 1 });
    server({ type: 'turn_end', stopReason: 'end_turn', ok: true, seq: 2 });
    expect(button.disabled).toBe(false);
    expect(screen.getByText('First answer')).toBeTruthy();

    fireEvent.click(button);
    expect(socket.sent.at(-1)).toEqual({ type: 'reset' });
    server({ type: 'conversation_reset', seq: 3 });
    expect(screen.queryByText('First question')).toBeNull();
    expect(screen.queryByText('First answer')).toBeNull();
    // Mode is untouched: the empty-state still describes Agent mode.
    expect(screen.getByRole('radio', { name: 'Agent' }).getAttribute('aria-checked')).toBe('true');
  });

  // Regression: text streamed after a tool block was appended to the assistant bubble that
  // preceded the block, so it rendered above the command and the chat seemed to stop there.
  const COMMAND = 'cd /workspace && python -m pytest tests/test_routing.py -q 2>&1 | tail -20';
  const approvedCommandTurn = (): AgentServerMessage[] => [
    { type: 'text', delta: 'Let me run the tests.', seq: 1 },
    {
      type: 'tool_call',
      callId: 'c1',
      tool: 'run_command',
      input: { command: COMMAND },
      state: 'running',
      seq: 2,
    },
    { type: 'proposal', proposalId: 'p1', kind: 'command', command: COMMAND, seq: 3 },
    { type: 'approval_resolved', proposalId: 'p1', decision: 'approved', decisionMs: 900, seq: 4 },
    { type: 'tool_output', callId: 'c1', chunk: '5 passed', seq: 5 },
    { type: 'tool_result', callId: 'c1', output: '5 passed', isError: false, seq: 6 },
    { type: 'text', delta: 'All tests ', seq: 7 },
    { type: 'text', delta: 'pass now.', seq: 8 },
  ];

  const expectAfterCommand = () => {
    const before = screen.getByText('Let me run the tests.');
    const after = screen.getByText('All tests pass now.');
    expect(before.textContent).toBe('Let me run the tests.');
    const command = screen.getAllByText(COMMAND).at(-1)!;
    const follows = (a: Node, b: Node) =>
      Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(follows(before, command)).toBe(true);
    expect(follows(command, after)).toBe(true);
  };

  it('renders text produced after an approved command below the command block', () => {
    renderPanel();
    server(ready);
    ask('Run the routing tests');
    for (const msg of approvedCommandTurn()) server(msg);
    expectAfterCommand();
  });

  it('keeps that order when a reloaded tab gets the running turn replayed', () => {
    renderPanel();
    // A fresh tab joining a running turn: `ready` (busy) then the turn's messages replayed.
    server({ ...ready, busy: true });
    for (const msg of approvedCommandTurn()) server(msg);
    expectAfterCommand();
  });
});
