import type * as Monaco from 'monaco-editor';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CHANGE_COLORS,
  attachChangeMarkers,
  changeDecorations,
  computeLineChanges,
} from './changeMarkers';

const lines = (...l: string[]) => `${l.join('\n')}\n`;
const BASE = lines('a', 'b', 'c', 'd', 'e');

describe('computeLineChanges', () => {
  it('reports nothing for an unchanged file', () => {
    expect(computeLineChanges(BASE, BASE)).toEqual([]);
  });

  it('marks inserted lines as added', () => {
    expect(computeLineChanges(BASE, lines('a', 'b', 'x', 'y', 'c', 'd', 'e'))).toEqual([
      { kind: 'added', startLine: 3, endLine: 4 },
    ]);
    expect(computeLineChanges(BASE, lines('a', 'b', 'c', 'd', 'e', 'f'))).toEqual([
      { kind: 'added', startLine: 6, endLine: 6 },
    ]);
  });

  it('marks changed lines as modified (the whole hunk, like VS Code)', () => {
    expect(computeLineChanges(BASE, lines('a', 'B', 'c', 'd', 'e'))).toEqual([
      { kind: 'modified', startLine: 2, endLine: 2 },
    ]);
    // 1 line replaced by 3: all 3 are "modified".
    expect(computeLineChanges(BASE, lines('a', 'b', 'C1', 'C2', 'C3', 'd', 'e'))).toEqual([
      { kind: 'modified', startLine: 3, endLine: 5 },
    ]);
  });

  it('marks deletions after the previous line, or at the top', () => {
    expect(computeLineChanges(BASE, lines('a', 'b', 'e'))).toEqual([
      { kind: 'deleted', afterLine: 2 },
    ]);
    expect(computeLineChanges(BASE, lines('c', 'd', 'e'))).toEqual([
      { kind: 'deleted', afterLine: 0 },
    ]);
  });

  it('handles several hunks and CRLF', () => {
    const base = 'a\r\nb\r\nc\r\nd\r\ne\r\n';
    expect(computeLineChanges(base, lines('new', 'a', 'B', 'c', 'e'))).toEqual([
      { kind: 'added', startLine: 1, endLine: 1 },
      { kind: 'modified', startLine: 3, endLine: 3 },
      { kind: 'deleted', afterLine: 4 },
    ]);
  });

  it('marks every line of a file that is not in the baseline as added', () => {
    expect(computeLineChanges(null, 'x = 1\ny = 2')).toEqual([
      { kind: 'added', startLine: 1, endLine: 2 },
    ]);
  });

  it('stays fast on a few hundred lines', () => {
    const base = Array.from({ length: 800 }, (_, i) => `line ${i}`);
    const cur = base.map((l, i) => (i % 40 === 0 ? `${l} // edited` : l));
    const t = performance.now();
    const changes = computeLineChanges(base.join('\n'), cur.join('\n'));
    expect(performance.now() - t).toBeLessThan(200);
    expect(changes).toHaveLength(20);
    expect(changes?.every((c) => c.kind === 'modified')).toBe(true);
  });
});

describe('changeDecorations', () => {
  it('maps changes to gutter classes and overview ruler colours', () => {
    const decos = changeDecorations([
      { kind: 'added', startLine: 1, endLine: 2 },
      { kind: 'modified', startLine: 4, endLine: 4 },
      { kind: 'deleted', afterLine: 6 },
      { kind: 'deleted', afterLine: 0 },
    ]);
    expect(
      decos.map((d) => [
        d.range.startLineNumber,
        d.range.endLineNumber,
        d.options.linesDecorationsClassName,
        d.options.overviewRuler?.color,
      ]),
    ).toEqual([
      [1, 2, 'dirty-diff-glyph dirty-diff-added', CHANGE_COLORS.added],
      [4, 4, 'dirty-diff-glyph dirty-diff-modified', CHANGE_COLORS.modified],
      [6, 6, 'dirty-diff-glyph dirty-diff-deleted', CHANGE_COLORS.deleted],
      [1, 1, 'dirty-diff-glyph dirty-diff-deleted-top', CHANGE_COLORS.deleted],
    ]);
    expect(decos.every((d) => d.options.isWholeLine)).toBe(true);
  });
});

/** Just enough of a Monaco editor for attachChangeMarkers. */
function fakeEditor(path: string, value: string) {
  let content = value;
  let model = {
    uri: { path: `/workspace/${path}` },
    isDisposed: () => false,
    getValue: () => content,
  };
  const listeners = { model: [] as (() => void)[], content: [] as (() => void)[] };
  const sets: Monaco.editor.IModelDeltaDecoration[][] = [];
  const editor = {
    getModel: () => model,
    createDecorationsCollection: () => ({
      set: (d: Monaco.editor.IModelDeltaDecoration[]) => sets.push(d),
      clear: () => sets.push([]),
    }),
    onDidChangeModel: (fn: () => void) => {
      listeners.model.push(fn);
      return { dispose: () => undefined };
    },
    onDidChangeModelContent: (fn: () => void) => {
      listeners.content.push(fn);
      return { dispose: () => undefined };
    },
  };
  return {
    editor: editor as unknown as Monaco.editor.ICodeEditor,
    sets,
    type(next: string) {
      content = next;
      for (const fn of listeners.content) fn();
    },
    open(nextPath: string, next: string) {
      content = next;
      model = { ...model, uri: { path: `/workspace/${nextPath}` } };
      for (const fn of listeners.model) fn();
    },
  };
}

const classes = (d: Monaco.editor.IModelDeltaDecoration[] | undefined) =>
  d?.map((x) => x.options.linesDecorationsClassName);

describe('attachChangeMarkers', () => {
  afterEach(() => vi.useRealTimers());

  it('decorates on attach, debounces typing and follows file switches', async () => {
    vi.useFakeTimers();
    const baselines: Record<string, string | null> = { 'a.py': BASE, 'new.py': null };
    const load = vi.fn(async (p: string) => baselines[p] ?? null);
    const f = fakeEditor('a.py', lines('a', 'b', 'c', 'd', 'e', 'f'));
    attachChangeMarkers(f.editor, () => load, 200);
    await vi.waitFor(() => expect(f.sets).toHaveLength(1));
    expect(classes(f.sets[0])).toEqual(['dirty-diff-glyph dirty-diff-added']);

    f.type(lines('a', 'X', 'c', 'd', 'e', 'f'));
    f.type(lines('a', 'XY', 'c', 'd', 'e', 'f'));
    await vi.advanceTimersByTimeAsync(100);
    expect(f.sets).toHaveLength(1); // still debouncing
    await vi.advanceTimersByTimeAsync(150);
    expect(classes(f.sets.at(-1))).toEqual([
      'dirty-diff-glyph dirty-diff-modified',
      'dirty-diff-glyph dirty-diff-added',
    ]);
    expect(f.sets).toHaveLength(2);

    f.open('new.py', 'x = 1\n');
    await vi.advanceTimersByTimeAsync(0);
    expect(f.sets.at(-1)?.[0]?.range).toMatchObject({ startLineNumber: 1, endLineNumber: 2 });
    expect(load).toHaveBeenCalledWith('new.py');
  });

  it('clears the markers when the baseline cannot be loaded or there is no loader', async () => {
    const f = fakeEditor('a.py', 'x');
    attachChangeMarkers(f.editor, () => () => Promise.reject(new Error('409')));
    await vi.waitFor(() => expect(f.sets).toEqual([[]]));
    const g = fakeEditor('a.py', 'x');
    attachChangeMarkers(g.editor, () => undefined);
    expect(g.sets).toEqual([[]]);
  });
});
