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
});
