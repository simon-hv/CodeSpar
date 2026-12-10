import { describe, expect, it } from 'vitest';
import { initialTabs, isDirty, tabsReducer, type TabsAction, type TabsState } from './editorTabs';
import { languageForPath } from './language';
import { createLineSplitter } from './ndjson';
import { parseRoute } from './router';
import { formatRemaining, remainingMs, timerPhase } from './timer';
import { ancestors, buildTree } from './tree';

const run = (actions: TabsAction[], state: TabsState = initialTabs) =>
  actions.reduce(tabsReducer, state);

const tab = (s: TabsState, path: string) => {
  const t = s.tabs.find((x) => x.path === path);
  if (!t) throw new Error(`no tab ${path}`);
  return t;
};

describe('languageForPath', () => {
  it.each([
    ['src/a.ts', 'typescript'],
    ['App.TSX', 'typescript'],
    ['expenses/models.py', 'python'],
    ['package.json', 'json'],
    ['README.md', 'markdown'],
    ['pyproject.toml', 'ini'],
    ['Dockerfile', 'dockerfile'],
    ['.gitignore', 'plaintext'],
    ['LICENSE', 'plaintext'],
    ['a.unknownext', 'plaintext'],
  ])('%s → %s', (path, lang) => expect(languageForPath(path)).toBe(lang));
});

describe('buildTree', () => {
  it('nests entries, dirs first, alphabetical', () => {
    const tree = buildTree([
      { path: 'README.md', type: 'file', size: 1 },
      { path: 'src', type: 'dir' },
      { path: 'src/z.ts', type: 'file', size: 1 },
      { path: 'src/a.ts', type: 'file', size: 1 },
      { path: 'src/http', type: 'dir' },
      { path: 'src/http/router.ts', type: 'file', size: 1 },
      { path: 'deep/missing/parent.ts', type: 'file', size: 1 },
    ]);
    expect(tree.map((n) => n.name)).toEqual(['deep', 'src', 'README.md']);
    const src = tree[1]!;
    expect(src.children.map((n) => n.name)).toEqual(['http', 'a.ts', 'z.ts']);
    expect(src.children[0]!.children[0]!.path).toBe('src/http/router.ts');
    expect(tree[0]!.children[0]!.path).toBe('deep/missing');
  });

  it('lists ancestors', () => {
    expect(ancestors('a/b/c.ts')).toEqual(['a', 'a/b']);
    expect(ancestors('c.ts')).toEqual([]);
  });
});

describe('tabsReducer', () => {
  const opened = run([
    { type: 'open', path: 'a.ts' },
    { type: 'loaded', path: 'a.ts', content: 'v1' },
  ]);

  it('opens, loads and activates without duplicates', () => {
    const s = run(
      [
        { type: 'open', path: 'b.ts' },
        { type: 'open', path: 'a.ts' },
      ],
      opened,
    );
    expect(s.tabs.map((t) => t.path)).toEqual(['a.ts', 'b.ts']);
    expect(s.active).toBe('a.ts');
    expect(tab(s, 'b.ts').loading).toBe(true);
    expect(isDirty(tab(s, 'b.ts'))).toBe(false);
  });

  it('tracks dirty state through edit and save', () => {
    const edited = run([{ type: 'edit', path: 'a.ts', content: 'v2' }], opened);
    expect(isDirty(tab(edited, 'a.ts'))).toBe(true);
    const saved = run([{ type: 'saved', path: 'a.ts', content: 'v2' }], edited);
    expect(isDirty(tab(saved, 'a.ts'))).toBe(false);
    const back = run([{ type: 'edit', path: 'a.ts', content: 'v1' }], edited);
    expect(isDirty(tab(back, 'a.ts'))).toBe(false);
  });

  it('reloads a clean tab on external change', () => {
    const s = run([{ type: 'diskChanged', path: 'a.ts', content: 'ext' }], opened);
    expect(tab(s, 'a.ts')).toMatchObject({ content: 'ext', saved: 'ext' });
    expect(tab(s, 'a.ts').conflict).toBeUndefined();
  });

  it('ignores the echo of our own save', () => {
    const s = run([{ type: 'diskChanged', path: 'a.ts', content: 'v1' }], opened);
    expect(s).toBe(opened);
  });

  it('raises a conflict on a dirty tab and resolves it both ways', () => {
    const conflicted = run(
      [
        { type: 'edit', path: 'a.ts', content: 'mine' },
        { type: 'diskChanged', path: 'a.ts', content: 'theirs' },
      ],
      opened,
    );
    expect(tab(conflicted, 'a.ts').conflict).toEqual({ kind: 'changed', disk: 'theirs' });
    expect(tab(conflicted, 'a.ts').content).toBe('mine');

    const disk = run([{ type: 'resolveConflict', path: 'a.ts', choice: 'disk' }], conflicted);
    expect(tab(disk, 'a.ts')).toMatchObject({ content: 'theirs', saved: 'theirs' });
    expect(tab(disk, 'a.ts').conflict).toBeUndefined();

    const mine = run([{ type: 'resolveConflict', path: 'a.ts', choice: 'mine' }], conflicted);
    expect(tab(mine, 'a.ts')).toMatchObject({ content: 'mine', saved: 'theirs' });
    expect(isDirty(tab(mine, 'a.ts'))).toBe(true);
  });

  it('handles deletion on disk', () => {
    const deleted = run([{ type: 'diskDeleted', path: 'a.ts' }], opened);
    expect(tab(deleted, 'a.ts').conflict).toEqual({ kind: 'deleted' });
    const closed = run([{ type: 'resolveConflict', path: 'a.ts', choice: 'disk' }], deleted);
    expect(closed.tabs).toEqual([]);
    expect(closed.active).toBeNull();
    const kept = run([{ type: 'resolveConflict', path: 'a.ts', choice: 'mine' }], deleted);
    expect(isDirty(tab(kept, 'a.ts'))).toBe(true);
    const resaved = run([{ type: 'saved', path: 'a.ts', content: 'v1' }], kept);
    expect(isDirty(tab(resaved, 'a.ts'))).toBe(false);
  });

  it('activates a neighbour when closing the active tab', () => {
    const s = run(
      [
        { type: 'open', path: 'b.ts' },
        { type: 'open', path: 'c.ts' },
        { type: 'activate', path: 'b.ts' },
        { type: 'close', path: 'b.ts' },
      ],
      opened,
    );
    expect(s.tabs.map((t) => t.path)).toEqual(['a.ts', 'c.ts']);
    expect(s.active).toBe('c.ts');
  });
});

describe('timer', () => {
  const created = '2026-12-09T10:00:00.000Z';
  const at = (iso: string) => remainingMs(created, 45, Date.parse(iso));

  it('counts down and changes phase at 10 min and 0', () => {
    expect(formatRemaining(at('2026-12-09T10:00:00.000Z'))).toBe('45:00');
    expect(timerPhase(at('2026-12-09T10:34:59.000Z'))).toBe('normal');
    expect(timerPhase(at('2026-12-09T10:35:00.000Z'))).toBe('warning');
    expect(formatRemaining(at('2026-12-09T10:44:59.500Z'))).toBe('00:01');
    expect(timerPhase(at('2026-12-09T10:45:00.000Z'))).toBe('over');
    expect(formatRemaining(at('2026-12-09T10:45:00.000Z'))).toBe('00:00');
    expect(formatRemaining(at('2026-12-09T10:47:05.000Z'))).toBe('+02:05');
  });

  it('formats hours', () => {
    expect(formatRemaining(90 * 60_000)).toBe('1:30:00');
  });
});

describe('ndjson line splitter', () => {
  it('reassembles lines across chunks and skips junk', () => {
    const out: unknown[] = [];
    const s = createLineSplitter((v) => out.push(v));
    s.push('{"a":1}\n{"b"');
    s.push(':2}\n\nnot json\n{"c":3}');
    s.flush();
    expect(out).toEqual([{ a: 1 }, { b: 2 }, { c: 3 }]);
  });
});

describe('parseRoute', () => {
  it('parses session routes and falls back to home', () => {
    expect(parseRoute('/session/0123456789abcdef')).toEqual({
      name: 'session',
      id: '0123456789abcdef',
    });
    expect(parseRoute('/session/../etc')).toEqual({ name: 'home' });
    expect(parseRoute('/')).toEqual({ name: 'home' });
  });
});
