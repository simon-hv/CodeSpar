import { describe, expect, it } from 'vitest';
import { MAX_OPEN_FILE_CHARS, buildSystemPrompt, buildUserPrompt } from './context.js';
import { headTail } from './tools.js';

describe('agent system prompt (SPEC §6 modes)', () => {
  it('Ask mode answers only what was asked, without volunteering the solution', () => {
    const system = buildSystemPrompt({ brief: 'Public brief.', mode: 'chat' });
    expect(system).toContain('MODE: Ask');
    expect(system).toContain('Answer exactly what was asked');
    expect(system).toContain('Do not volunteer the full solution');
    // Still an everyday assistant: an explicit request for the code is honoured.
    expect(system).toContain('explicitly asks for the code, the fix or the solution, give it');
    expect(system).not.toContain('propose_edit');
    expect(system).toContain('Public brief.');
  });

  it('Agent mode keeps its edit/command policy and none of the Ask restrictions', () => {
    const system = buildSystemPrompt({ brief: 'Public brief.', mode: 'edit' });
    expect(system).toContain('MODE: Agent');
    expect(system).toContain('propose_edit');
    expect(system).toContain('brief reasoning, then the next concrete step or tool call');
    expect(system).not.toContain('Do not volunteer the full solution');
  });
});

describe('agent user prompt', () => {
  const openFile = { path: 'src/a.ts', content: 'export const a = 1;\n' };

  it('inlines the open file', () => {
    const prompt = buildUserPrompt({ text: ' Why? ', openFile });
    expect(prompt).toContain('### src/a.ts');
    expect(prompt).toContain('export const a = 1;');
    expect(prompt.endsWith('Candidate: Why?')).toBe(true);
  });

  it('references an unchanged open file by path only', () => {
    const prompt = buildUserPrompt({ text: 'And now?', openFile, openFileUnchanged: true });
    expect(prompt).toContain('src/a.ts');
    expect(prompt).not.toContain('export const a = 1;');
  });

  it('truncates a huge open file and points to read_file', () => {
    const content = 'x'.repeat(MAX_OPEN_FILE_CHARS + 5000);
    const prompt = buildUserPrompt({ text: 'Hi', openFile: { path: 'big.txt', content } });
    expect(prompt.length).toBeLessThan(MAX_OPEN_FILE_CHARS + 1000);
    expect(prompt).toContain('use read_file for the rest');
  });
});

describe('command output cap', () => {
  it('keeps the head and the tail of a long log', () => {
    const log = `START${'.'.repeat(50_000)}END`;
    const out = headTail(log, 100, 200);
    expect(out.startsWith('START')).toBe(true);
    expect(out.endsWith('END')).toBe(true);
    expect(out).toContain('characters of output omitted');
    expect(out.length).toBeLessThan(400);
    expect(headTail('short', 100, 200)).toBe('short');
  });
});
