/**
 * Pure helpers to turn a raw terminal stream into `terminal_command` events.
 *
 * With bash, the shell's PROMPT_COMMAND prints an invisible OSC marker before every prompt:
 *   ESC ] 6973 ; <exit code> ; <HISTCMD> ; <base64 of the last history line> BEL
 * The bridge strips these markers from the stream sent to xterm and logs the exact command line,
 * its exit code and the output tail. Without bash (plain sh), `KeystrokeLineTracker` rebuilds the
 * typed lines from the input keystrokes (best effort: no history/tab-completion awareness).
 */

export const MARKER_PREFIX = '\x1b]6973;';
const BEL = '\x07';
const MAX_MARKER_LEN = 16 * 1024;

/** bash PROMPT_COMMAND emitting the marker; `$?` must be captured first. */
export const BASH_PROMPT_COMMAND =
  '__mc_s=$?; printf \'\\033]6973;%s;%s;%s\\007\' "$__mc_s" "$HISTCMD" "$(fc -ln -1 2>/dev/null | base64 -w0 2>/dev/null)"';

export interface PromptMarker {
  exitCode: number;
  histCmd: number;
  line: string;
}

export type TerminalSegment =
  { kind: 'text'; data: string } | { kind: 'marker'; marker: PromptMarker };

export function parseMarker(body: string): PromptMarker | null {
  const [exit, hist, b64 = ''] = body.split(';');
  const exitCode = Number(exit);
  const histCmd = Number(hist);
  if (!Number.isInteger(exitCode) || !Number.isInteger(histCmd)) return null;
  const line = Buffer.from(b64, 'base64').toString('utf8').replace(/^\s+/, '').replace(/\s+$/, '');
  return { exitCode, histCmd, line };
}

/** Splits a stream into text and prompt markers, handling markers split across chunks. */
export class PromptMarkerParser {
  private carry = '';

  feed(chunk: string): TerminalSegment[] {
    let buf = this.carry + chunk;
    this.carry = '';
    const out: TerminalSegment[] = [];
    const pushText = (s: string) => {
      if (s) out.push({ kind: 'text', data: s });
    };
    for (;;) {
      const start = buf.indexOf(MARKER_PREFIX);
      if (start === -1) {
        const keep = partialPrefixLength(buf);
        pushText(buf.slice(0, buf.length - keep));
        this.carry = buf.slice(buf.length - keep);
        return out;
      }
      pushText(buf.slice(0, start));
      const end = buf.indexOf(BEL, start + MARKER_PREFIX.length);
      if (end === -1) {
        const rest = buf.slice(start);
        if (rest.length > MAX_MARKER_LEN) pushText(rest);
        else this.carry = rest;
        return out;
      }
      const marker = parseMarker(buf.slice(start + MARKER_PREFIX.length, end));
      if (marker) out.push({ kind: 'marker', marker });
      buf = buf.slice(end + 1);
    }
  }
}

/** Length of the longest suffix of `s` that is a proper prefix of MARKER_PREFIX. */
function partialPrefixLength(s: string): number {
  for (let n = Math.min(MARKER_PREFIX.length - 1, s.length); n > 0; n--) {
    if (MARKER_PREFIX.startsWith(s.slice(s.length - n))) return n;
  }
  return 0;
}

// eslint-disable-next-line no-control-regex
const ANSI_RE = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]|\r/g;

export function stripAnsi(s: string): string {
  return s.replace(ANSI_RE, '');
}

/** Keeps the last `max` characters of a stream. */
export class TailBuffer {
  private buf = '';
  constructor(private readonly max = 4000) {}
  push(s: string): void {
    this.buf += s;
    if (this.buf.length > this.max * 2) this.buf = this.buf.slice(-this.max);
  }
  value(): string {
    return this.buf.slice(-this.max);
  }
  clear(): void {
    this.buf = '';
  }
}

/** Plain-text tail of terminal output (ANSI stripped), at most `max` chars. */
export function outputTail(raw: string, max = 2000): string {
  const clean = stripAnsi(raw).trim();
  return clean.length > max ? `…${clean.slice(-max)}` : clean;
}

/**
 * Tracks prompt markers for one terminal: the first marker is the initial prompt; afterwards a
 * marker with a new HISTCMD means a command finished. Returns the command to log, if any.
 */
export class CommandTracker {
  private lastHist: number | null = null;
  private readonly output = new TailBuffer(8000);

  text(data: string): void {
    this.output.push(data);
  }

  marker(m: PromptMarker): { line: string; exitCode: number; outputTail: string } | null {
    const prev = this.lastHist;
    this.lastHist = m.histCmd;
    const raw = this.output.value();
    this.output.clear();
    if (prev === null || m.histCmd === prev || !m.line) return null;
    // Drop the echoed command line (first line of the captured output).
    const nl = raw.indexOf('\n');
    return {
      line: m.line,
      exitCode: m.exitCode,
      outputTail: outputTail(nl === -1 ? '' : raw.slice(nl + 1)),
    };
  }
}

/** Fallback for shells without the marker: rebuild typed lines from keystrokes. */
export class KeystrokeLineTracker {
  private line = '';

  feed(input: string): string[] {
    const lines: string[] = [];
    for (let i = 0; i < input.length; i++) {
      const c = input[i]!;
      if (c === '\r' || c === '\n') {
        if (this.line.trim()) lines.push(this.line.trim());
        this.line = '';
      } else if (c === '\x7f' || c === '\b') {
        this.line = this.line.slice(0, -1);
      } else if (c === '\x03' || c === '\x15') {
        this.line = ''; // Ctrl-C, Ctrl-U
      } else if (c === '\x1b') {
        // skip an escape sequence (arrows, etc.): ESC [ params final
        if (input[i + 1] === '[' || input[i + 1] === 'O') {
          i += 2;
          while (i < input.length && !/[@-~]/.test(input[i]!)) i++;
        } else i++;
      } else if (c >= ' ') {
        this.line += c;
      }
    }
    return lines;
  }
}
