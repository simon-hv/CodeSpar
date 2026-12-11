import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  PathError,
  listWorkspace,
  readWorkspaceFile,
  resolveInWorkspace,
  writeWorkspaceFile,
} from './paths.js';

let tmp: string;
let root: string;
let outside: string;

beforeEach(async () => {
  tmp = await mkdtemp(path.join(tmpdir(), 'mock-coding-paths-'));
  root = path.join(tmp, 'workspace');
  outside = path.join(tmp, 'secret');
  await mkdir(path.join(root, 'src'), { recursive: true });
  await mkdir(outside);
  await writeFile(path.join(root, 'src', 'a.ts'), 'export const a = 1;\n');
  await writeFile(path.join(outside, 'secret.txt'), 'TOP SECRET');
});

afterEach(async () => {
  await rm(tmp, { recursive: true, force: true });
});

async function expectPathError(p: Promise<unknown>, status: number) {
  await expect(p).rejects.toBeInstanceOf(PathError);
  await expect(p).rejects.toMatchObject({ statusCode: status });
}

describe('workspace path safety', () => {
  const badShapes: unknown[] = [
    '',
    '/etc/passwd',
    '../secret/secret.txt',
    'src/../../secret/secret.txt',
    'src/..',
    '..',
    './src/a.ts',
    'src//a.ts',
    'src/',
    'src\\..\\..\\secret',
    'src/a.ts\0.png',
    'a'.repeat(2000),
    42,
    null,
    undefined,
    ['src', 'a.ts'],
  ];

  it.each(badShapes.map((p) => [JSON.stringify(p)?.slice(0, 40), p]))(
    'rejects %s',
    async (_label, p) => {
      await expectPathError(readWorkspaceFile(root, p), 400);
      await expectPathError(writeWorkspaceFile(root, p, 'x'), 400);
    },
  );

  it('reads and writes normal files', async () => {
    expect((await readWorkspaceFile(root, 'src/a.ts')).content).toBe('export const a = 1;\n');
    const res = await writeWorkspaceFile(root, 'src/deep/new/b.ts', 'b');
    expect(res).toEqual({ rel: 'src/deep/new/b.ts', size: 1, created: true });
    expect(await readFile(path.join(root, 'src/deep/new/b.ts'), 'utf8')).toBe('b');
    expect((await writeWorkspaceFile(root, 'src/a.ts', 'x')).created).toBe(false);
  });

  it('refuses a symlinked file pointing outside (read and write)', async () => {
    await symlink(path.join(outside, 'secret.txt'), path.join(root, 'link.txt'));
    await expectPathError(readWorkspaceFile(root, 'link.txt'), 403);
    await expectPathError(writeWorkspaceFile(root, 'link.txt', 'pwned'), 403);
    expect(await readFile(path.join(outside, 'secret.txt'), 'utf8')).toBe('TOP SECRET');
  });

  it('refuses a relative symlinked directory escaping the workspace', async () => {
    await symlink('../secret', path.join(root, 'escape'));
    await expectPathError(readWorkspaceFile(root, 'escape/secret.txt'), 403);
    await expectPathError(writeWorkspaceFile(root, 'escape/new.txt', 'pwned'), 403);
    await expectPathError(writeWorkspaceFile(root, 'escape/sub/new.txt', 'pwned'), 403);
    await expect(readFile(path.join(outside, 'new.txt'))).rejects.toThrow();
  });

  it('refuses a dangling symlink (no write-through to create files outside)', async () => {
    await symlink(path.join(outside, 'created-by-attacker.txt'), path.join(root, 'dangling'));
    await expectPathError(writeWorkspaceFile(root, 'dangling', 'pwned'), 403);
    await expect(readFile(path.join(outside, 'created-by-attacker.txt'))).rejects.toThrow();
  });

  it('refuses symlinks even when they point inside the workspace', async () => {
    await symlink(path.join(root, 'src'), path.join(root, 'src-link'));
    await expectPathError(readWorkspaceFile(root, 'src-link/a.ts'), 403);
  });

  it('works when the workspace root itself is reached through a symlink', async () => {
    const alias = path.join(tmp, 'alias');
    await symlink(root, alias);
    expect((await readWorkspaceFile(alias, 'src/a.ts')).rel).toBe('src/a.ts');
  });

  it('refuses directories, binaries and missing files with distinct statuses', async () => {
    await writeFile(path.join(root, 'bin.dat'), Buffer.from([1, 0, 2]));
    await expectPathError(readWorkspaceFile(root, 'src'), 409);
    await expectPathError(readWorkspaceFile(root, 'bin.dat'), 415);
    await expectPathError(readWorkspaceFile(root, 'nope.ts'), 404);
    await expectPathError(readWorkspaceFile(root, 'src/a.ts/x'), 404);
    await expectPathError(writeWorkspaceFile(root, 'src', 'x'), 409);
    await expectPathError(writeWorkspaceFile(root, 'src/a.ts/x', 'x'), 409);
  });

  it('refuses oversized writes', async () => {
    await expectPathError(
      writeWorkspaceFile(root, 'big.txt', 'x'.repeat(2 * 1024 * 1024 + 1)),
      413,
    );
  });

  it('refuses anything inside .git (baseline repo): read, write, resolve', async () => {
    await mkdir(path.join(root, '.git', 'info'), { recursive: true });
    await writeFile(path.join(root, '.git', 'config'), '[core]\n');
    await mkdir(path.join(root, 'src', '.git'));
    for (const p of ['.git', '.git/config', '.git/info/exclude', 'src/.git/x', '.GIT/config']) {
      await expectPathError(readWorkspaceFile(root, p), 403);
      await expectPathError(writeWorkspaceFile(root, p, 'pwned'), 403);
      await expectPathError(resolveInWorkspace(root, p), 403);
    }
    expect(await readFile(path.join(root, '.git', 'config'), 'utf8')).toBe('[core]\n');
    await expect(readFile(path.join(root, '.git', 'info', 'exclude'))).rejects.toThrow();
    // A file merely named like it is fine.
    await writeWorkspaceFile(root, '.gitignore', 'node_modules/\n');
    expect((await readWorkspaceFile(root, '.gitignore')).content).toBe('node_modules/\n');
  });

  it('resolveInWorkspace keeps paths inside the real root', async () => {
    const r = await resolveInWorkspace(root, 'src/a.ts');
    expect(r.abs.startsWith(path.join(tmp, 'workspace') + path.sep)).toBe(true);
  });
});

describe('listWorkspace', () => {
  it('lists files and dirs, skipping symlinks and ignored dirs', async () => {
    await mkdir(path.join(root, 'node_modules', 'x'), { recursive: true });
    await writeFile(path.join(root, 'node_modules', 'x', 'i.js'), '');
    await mkdir(path.join(root, 'src', '__pycache__'));
    await mkdir(path.join(root, '.git', 'objects'), { recursive: true });
    await writeFile(path.join(root, '.git', 'HEAD'), 'ref: refs/heads/main\n');
    await symlink(outside, path.join(root, 'escape'));
    await writeFile(path.join(root, 'README.md'), '# hi');
    const { entries, truncated } = await listWorkspace(root);
    expect(truncated).toBe(false);
    expect(entries).toEqual([
      { path: 'README.md', type: 'file', size: 4 },
      { path: 'src', type: 'dir' },
      { path: 'src/a.ts', type: 'file', size: 20 },
    ]);
  });
});
