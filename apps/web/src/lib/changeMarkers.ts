import { diffArrays } from 'diff';
import type * as Monaco from 'monaco-editor';
import { workspacePathOf } from './workspaceIndex';

/**
 * VS Code-style "dirty diff" gutter markers: the current buffer of a file compared with its
 * baseline (the problem's workspace file at session start, `GET /api/sessions/:id/baseline`).
 * Pure functions (no Monaco runtime) so the mapping is unit-tested; the editor wiring lives in
 * `attachChangeMarkers`.
 */

/** 1-based line numbers in the current buffer. `deleted` sits after `afterLine` (0 = top). */
export type LineChange =
  | { kind: 'added' | 'modified'; startLine: number; endLine: number }
  | { kind: 'deleted'; afterLine: number };

/** Tuned for the dark IDE theme (green / yellow / red, VS Code-like). */
export const CHANGE_COLORS = {
  added: '#2ea043',
  modified: '#d7ba3c',
  deleted: '#f85149',
} as const;

/** Above this the diff gives up (no markers) instead of freezing the editor. */
const DIFF_TIMEOUT_MS = 300;

export function splitLines(text: string): string[] {
  return text.split(/\r\n|\r|\n/);
}

/**
 * Line changes of `current` vs `baseline` (`null` = not in the baseline: every line is added).
 * A hunk that both removes and adds lines is "modified" over its added lines, like VS Code.
 * Returns `null` when the diff took too long.
 */
export function computeLineChanges(baseline: string | null, current: string): LineChange[] | null {
  const cur = splitLines(current);
  if (baseline === null) return [{ kind: 'added', startLine: 1, endLine: cur.length }];
  if (baseline === current) return [];
  const base = splitLines(baseline);

  // Trim the common prefix / suffix: typing touches a few lines of a long file.
  let prefix = 0;
  const maxPrefix = Math.min(base.length, cur.length);
  while (prefix < maxPrefix && base[prefix] === cur[prefix]) prefix++;
  let suffix = 0;
  const maxSuffix = maxPrefix - prefix;
  while (
    suffix < maxSuffix &&
    base[base.length - 1 - suffix] === cur[cur.length - 1 - suffix]
  )
    suffix++;

  const parts = diffArrays(
    base.slice(prefix, base.length - suffix),
    cur.slice(prefix, cur.length - suffix),
    { timeout: DIFF_TIMEOUT_MS },
  );
  if (!parts) return null;

  const changes: LineChange[] = [];
  let line = prefix + 1; // next line of `current`
  let hunkStart = line;
  let removed = 0;
  let added = 0;
  const flush = () => {
    if (added > 0) {
      changes.push({
        kind: removed > 0 ? 'modified' : 'added',
        startLine: hunkStart,
        endLine: hunkStart + added - 1,
      });
    } else if (removed > 0) {
      changes.push({ kind: 'deleted', afterLine: hunkStart - 1 });
    }
    removed = 0;
    added = 0;
  };
  for (const part of parts) {
    const n = part.value.length;
    if (part.removed) removed += n;
    else if (part.added) {
      added += n;
      line += n;
    } else {
      flush();
      line += n;
      hunkStart = line;
    }
  }
  flush();
  return changes;
}

/** Baseline of a workspace file (`null` = new file); rejects when it can't be fetched. */
export type BaselineLoader = (path: string) => Promise<string | null>;

/**
 * Keeps an editor's change markers in sync with its model: recomputed right away when the
 * model changes (file switch, tab reload) and debounced while the content changes (typing,
 * reloads after a save or an accepted agent edit, undo…). The decorations collection is
 * cleared by Monaco itself on model change. Dispose to stop.
 */
export function attachChangeMarkers(
  editor: Monaco.editor.ICodeEditor,
  getLoader: () => BaselineLoader | undefined,
  debounceMs = 200,
): { dispose(): void } {
  const collection = editor.createDecorationsCollection();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let seq = 0;
  const update = () => {
    clearTimeout(timer);
    const run = ++seq;
    const model = editor.getModel();
    const path = model ? workspacePathOf(model.uri.path) : null;
    const load = getLoader();
    if (!model || path === null || !load) return collection.clear();
    load(path).then(
      (baseline) => {
        if (run !== seq || model.isDisposed() || editor.getModel() !== model) return;
        const changes = computeLineChanges(baseline, model.getValue());
        collection.set(changes ? changeDecorations(changes) : []);
      },
      () => {
        if (run === seq) collection.clear();
      },
    );
  };
  const subs = [
    editor.onDidChangeModel(update),
    editor.onDidChangeModelContent(() => {
      clearTimeout(timer);
      timer = setTimeout(update, debounceMs);
    }),
  ];
  update();
  return {
    dispose() {
      clearTimeout(timer);
      seq++;
      for (const s of subs) s.dispose();
      collection.clear();
    },
  };
}

/** Monaco decorations for the changes: a gutter bar / triangle + the overview ruler. */
export function changeDecorations(changes: LineChange[]): Monaco.editor.IModelDeltaDecoration[] {
  return changes.map((c) => {
    const kind = c.kind;
    const start = c.kind === 'deleted' ? Math.max(1, c.afterLine) : c.startLine;
    const end = c.kind === 'deleted' ? start : c.endLine;
    const className =
      c.kind === 'deleted' && c.afterLine === 0 ? 'dirty-diff-deleted-top' : `dirty-diff-${kind}`;
    return {
      range: { startLineNumber: start, startColumn: 1, endLineNumber: end, endColumn: 1 },
      options: {
        description: `dirty-diff-${kind}`,
        isWholeLine: true,
        linesDecorationsClassName: `dirty-diff-glyph ${className}`,
        overviewRuler: {
          color: CHANGE_COLORS[kind],
          position: 1 satisfies Monaco.editor.OverviewRulerLane.Left,
        },
      },
    };
  });
}
