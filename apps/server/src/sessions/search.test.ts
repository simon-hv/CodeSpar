import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  DEFAULT_SEARCH_LIMITS,
  SearchError,
  buildSearchRegex,
  searchWorkspace,
  type SearchOptions,
} from './search.js';

let tmp: string;
let root: string;

const opts = (query: string, o: Partial<SearchOptions> = {}): SearchOptions => ({
  query,
  regex: false,
  caseSensitive: false,
  wholeWord: false,
  ...o,
});

beforeAll(async () => {
  tmp = await mkdtemp(path.join(tmpdir(), 'mock-coding-search-'));
  root = path.join(tmp, 'ws');
  await mkdir(path.join(root, 'src'), { recursive: true });
  await writeFile(
    path.join(root, 'src', 'a.ts'),
    'const total = 1;\r\nlet subtotal = total + 2;\r\n',
  );
  await writeFile(
    path.join(root, 'src', 'long.txt'),
    `${'x'.repeat(500)}NEEDLE${'y'.repeat(500)}\n`,
  );
  await writeFile(path.join(root, 'outside.txt'), 'total');
  await symlink(path.join(root, 'outside.txt'), path.join(root, 'src', 'link.ts'));
});

afterAll(async () => {
  await rm(tmp, { recursive: true, force: true });
});

describe('searchWorkspace', () => {
  it('reports 1-based line/column per match, CRLF stripped, symlinks skipped', async () => {
    const res = await searchWorkspace(root, opts('total'));
    const a = res.files.find((f) => f.path === 'src/a.ts')!;
    expect(a.matches).toEqual([
      { line: 1, column: 7, length: 5, preview: 'const total = 1;', previewStart: 6 },
      { line: 2, column: 8, length: 5, preview: 'let subtotal = total + 2;', previewStart: 7 },
      { line: 2, column: 16, length: 5, preview: 'let subtotal = total + 2;', previewStart: 15 },
    ]);
    expect(res.files.map((f) => f.path)).toEqual(['outside.txt', 'src/a.ts']);
  });

  it('whole word and case options', async () => {
    const word = await searchWorkspace(root, opts('total', { wholeWord: true }));
    expect(word.files.find((f) => f.path === 'src/a.ts')!.matches.map((m) => m.column)).toEqual([
      7, 16,
    ]);
    expect((await searchWorkspace(root, opts('TOTAL', { caseSensitive: true }))).totalMatches).toBe(
      0,
    );
    // Whole word also works when the query starts with punctuation.
    expect(buildSearchRegex(opts('+ 2', { wholeWord: true })).test('total + 2;')).toBe(true);
  });

  it('cuts long lines into a preview window around the match', async () => {
    const res = await searchWorkspace(root, opts('needle'));
    const m = res.files[0]!.matches[0]!;
    expect(m).toMatchObject({ line: 1, column: 501, length: 6 });
    expect(m.preview.length).toBeLessThan(260);
    expect(m.preview.startsWith('…')).toBe(true);
    expect(m.preview.slice(m.previewStart, m.previewStart + 6)).toBe('NEEDLE');
  });

  it('ignores zero-length regex matches and rejects invalid regexes', async () => {
    expect((await searchWorkspace(root, opts('^', { regex: true }))).totalMatches).toBe(0);
    expect(() => buildSearchRegex(opts('(', { regex: true }))).toThrow(SearchError);
    expect(buildSearchRegex(opts('(')).test('f(x)')).toBe(true);
  });

  it('caps matches, files and time', async () => {
    const many = path.join(tmp, 'many');
    await mkdir(many);
    for (let i = 0; i < 30; i++) await writeFile(path.join(many, `f${i}.txt`), 'hit\nhit\nhit\n');
    const cap = await searchWorkspace(many, opts('hit'), {
      ...DEFAULT_SEARCH_LIMITS,
      maxMatches: 10,
    });
    expect(cap.totalMatches).toBe(10);
    expect(cap.truncated).toBe(true);

    const files = await searchWorkspace(many, opts('hit'), {
      ...DEFAULT_SEARCH_LIMITS,
      maxFiles: 5,
    });
    expect(files.files).toHaveLength(5);
    expect(files.truncated).toBe(true);

    const time = await searchWorkspace(many, opts('hit'), {
      ...DEFAULT_SEARCH_LIMITS,
      timeBudgetMs: -1,
    });
    expect(time.totalMatches).toBe(0);
    expect(time.truncated).toBe(true);

    const all = await searchWorkspace(many, opts('hit'));
    expect(all).toMatchObject({ totalMatches: 90, truncated: false });
  });
});
