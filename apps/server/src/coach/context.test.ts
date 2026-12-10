import { describe, expect, it } from 'vitest';
import type { ProblemManifest, SessionEvent } from '@mock-coding/shared';
import { buildProcessSnapshot, compactEvent, formatProcessSnapshot } from './context.js';

const manifest = { bugs: [] } as unknown as ProblemManifest;
const at = (second: number) => `2026-12-10T10:00:${String(second).padStart(2, '0')}.000Z`;

describe('coach context: Ask/Agent modes', () => {
  const events: SessionEvent[] = [
    { ts: at(1), type: 'agent_mode_changed', from: 'edit', to: 'chat' },
    { ts: at(2), type: 'agent_prompt', text: 'Where is pagination handled?', mode: 'chat' },
    { ts: at(3), type: 'agent_mode_changed', from: 'chat', to: 'edit' },
    { ts: at(4), type: 'agent_prompt', text: 'Fix the slice end', mode: 'edit' },
    { ts: at(5), type: 'diff_proposed', proposalId: 'p1', path: 'src/a.ts', diff: '' },
  ];

  it('counts prompts per mode and whether the candidate asked before the first proposal', () => {
    const snapshot = buildProcessSnapshot(events, manifest);
    expect(snapshot.agentModes).toEqual({
      askPrompts: 1,
      agentPrompts: 1,
      switches: 2,
      askedBeforeFirstProposal: true,
    });
    expect(formatProcessSnapshot(snapshot)).toContain(
      'asked before the first proposed edit/command: yes',
    );
  });

  it('is false when the first Ask prompt comes after a proposal', () => {
    const snapshot = buildProcessSnapshot(
      [
        { ts: at(1), type: 'agent_prompt', text: 'Fix it', mode: 'edit' },
        { ts: at(2), type: 'diff_proposed', proposalId: 'p1', path: 'src/a.ts', diff: '' },
        { ts: at(3), type: 'agent_prompt', text: 'Why?', mode: 'chat' },
      ],
      manifest,
    );
    expect(snapshot.agentModes.askedBeforeFirstProposal).toBe(false);
  });

  it('shows the mode in the compact event log', () => {
    expect(compactEvent(events[0]!)).toBe('10:00:01 agent_mode agent -> ask');
    expect(compactEvent(events[1]!)).toContain('agent_prompt [ask]');
  });
});
