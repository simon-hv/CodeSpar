import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { toHostPath } from '../hostPaths.js';
import { DEV_LABEL, docker, tail } from '../problems/docker.js';
import type { LanguageTemplate } from './templates.js';

/** Generous: a cold npm resolution of vitest + typescript on a small host. */
const LOCKFILE_TIMEOUT_MS = 5 * 60_000;

/**
 * Resolves the template's fixed manifest (e.g. package.json) into a lockfile
 * (`template.lockfile`), in a throwaway official-image container WITH network: the problem
 * image then installs from it (`npm ci`), so every build of the package gets the same versions.
 * Only the manifest files are mounted; no model-written code runs (`--ignore-scripts`).
 */
export async function generateLockfile(
  t: LanguageTemplate,
  manifestFiles: Record<string, string>,
  signal?: AbortSignal,
): Promise<string> {
  const spec = t.lockfile;
  if (!spec) throw new Error(`${t.language} has no lockfile`);
  const dir = await mkdtemp(path.join(tmpdir(), 'codespar-lockfile-'));
  const name = `codespar-lockfile-${randomBytes(6).toString('hex')}`;
  const remove = async () => {
    await docker(['rm', '-f', name]).catch(() => undefined);
  };
  const onAbort = () => void remove();
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    for (const [rel, content] of Object.entries(manifestFiles)) {
      if (rel.includes('/')) continue; // root manifests only (package.json, tsconfig…)
      await writeFile(path.join(dir, rel), content);
    }
    const uid = process.getuid?.() ?? 1000;
    const gid = process.getgid?.() ?? 1000;
    const r = await docker(
      [
        'run',
        '--rm',
        '--name',
        name,
        '--label',
        DEV_LABEL,
        '--label',
        'codespar.lockfile=1',
        '--user',
        `${uid}:${gid}`,
        '--memory',
        '1g',
        '--security-opt',
        'no-new-privileges',
        '--cap-drop',
        'ALL',
        '-e',
        'HOME=/tmp',
        '-e',
        'npm_config_cache=/tmp/.npm',
        '-e',
        'NPM_CONFIG_UPDATE_NOTIFIER=false',
        '-v',
        `${toHostPath(dir)}:/work`,
        '-w',
        '/work',
        spec.image,
        'sh',
        '-c',
        spec.command,
      ],
      { timeoutMs: LOCKFILE_TIMEOUT_MS, onTimeout: remove },
    );
    signal?.throwIfAborted();
    if (r.timedOut || r.code !== 0)
      throw new Error(
        `lockfile generation failed (${r.timedOut ? 'timed out' : `exit ${r.code}`}):\n${tail(r.output, 20)}`,
      );
    const lock = await readFile(path.join(dir, spec.file), 'utf8');
    JSON.parse(lock); // npm lockfiles are JSON; a truncated file must not ship
    return lock;
  } finally {
    signal?.removeEventListener('abort', onAbort);
    await remove();
    await rm(dir, { recursive: true, force: true });
  }
}
