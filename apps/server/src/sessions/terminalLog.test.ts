import { describe, expect, it } from 'vitest';
import {
  CommandTracker,
  KeystrokeLineTracker,
  PromptMarkerParser,
  stripAnsi,
  type TerminalSegment,
} from './terminalLog.js';

const marker = (exit: number, hist: number, line: string) =>
  `\x1b]6973;${exit};${hist};${Buffer.from(`\t ${line}\n`).toString('base64')}\x07`;

function feedAll(chunks: string[]): TerminalSegment[] {
  const p = new PromptMarkerParser();
  return chunks.flatMap((c) => p.feed(c));
}

const textOf = (segs: TerminalSegment[]) =>
  segs.map((s) => (s.kind === 'text' ? s.data : '')).join('');
const markersOf = (segs: TerminalSegment[]) =>
  segs.flatMap((s) => (s.kind === 'marker' ? [s.marker] : []));

describe('PromptMarkerParser', () => {
  it('strips markers and decodes them', () => {
    const segs = feedAll([
      `${marker(0, 1, '')}/ $ echo hi\r\nhi\r\n${marker(0, 2, 'echo hi')}/ $ `,
    ]);
    expect(textOf(segs)).toBe('/ $ echo hi\r\nhi\r\n/ $ ');
    expect(markersOf(segs)).toEqual([
      { exitCode: 0, histCmd: 1, line: '' },
      { exitCode: 0, histCmd: 2, line: 'echo hi' },
    ]);
  });

  it('handles markers split across chunks at every position', () => {
    const full = `out1${marker(3, 7, 'false')}/ $ `;
    for (let i = 1; i < full.length; i++) {
      const segs = feedAll([full.slice(0, i), full.slice(i)]);
      expect(textOf(segs), `split at ${i}`).toBe('out1/ $ ');
      expect(markersOf(segs), `split at ${i}`).toEqual([
        { exitCode: 3, histCmd: 7, line: 'false' },
      ]);
    }
  });

  it('passes through other escape sequences', () => {
    const segs = feedAll(['\x1b[31mred\x1b[0m \x1b]0;title\x07']);
    expect(textOf(segs)).toBe('\x1b[31mred\x1b[0m \x1b]0;title\x07');
  });
});

describe('CommandTracker', () => {
  it('logs one command per new history entry with exit code and output tail', () => {
    const t = new CommandTracker();
    expect(t.marker({ exitCode: 0, histCmd: 1, line: '' })).toBeNull(); // first prompt
    t.text('/ $ ls\r\nsrc  tests\r\n');
    expect(t.marker({ exitCode: 0, histCmd: 2, line: 'ls' })).toEqual({
      line: 'ls',
      exitCode: 0,
      outputTail: 'src  tests',
    });
    t.text('/ $ \r\n');
    expect(t.marker({ exitCode: 0, histCmd: 2, line: 'ls' })).toBeNull(); // empty enter
    t.text('/ $ npm test\r\n\x1b[31mFAIL\x1b[0m 2 tests\r\n');
    expect(t.marker({ exitCode: 1, histCmd: 3, line: 'npm test' })).toMatchObject({
      exitCode: 1,
      outputTail: 'FAIL 2 tests',
    });
  });
});

describe('KeystrokeLineTracker', () => {
  it('rebuilds typed lines (backspace, ctrl-c, arrows)', () => {
    const t = new KeystrokeLineTracker();
    expect(t.feed('ls -la\r')).toEqual(['ls -la']);
    expect(t.feed('pytesx\x7ft\r')).toEqual(['pytest']);
    expect(t.feed('rm -rf\x03')).toEqual([]);
    expect(t.feed('\x1b[Aecho\x1b[D ok\r\r')).toEqual(['echo ok']);
  });
});

describe('stripAnsi', () => {
  it('removes CSI/OSC sequences and carriage returns', () => {
    expect(stripAnsi('\x1b[1;32mPASS\x1b[0m\r\n\x1b]0;t\x07done')).toBe('PASS\ndone');
  });
});
