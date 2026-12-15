import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { toHostPath } from '../hostPaths.js';
import type { LoadedProblem } from './loader.js';

/** Every Docker object we create carries this label (AGENTS.md). */
export const DEV_LABEL = 'codespar.dev=1';

export interface DockerResult {
  code: number;
  output: string;
  timedOut: boolean;
}

interface RunOptions {
  stdin?: string;
  timeoutMs?: number;
  onOutput?: (chunk: string) => void;
  /** Called on timeout before the docker CLI process is killed (e.g. `docker rm -f`). */
  onTimeout?: () => Promise<void>;
}

/** Runs the docker CLI (no shell). stdout + stderr are merged. */
export function docker(args: string[], opts: RunOptions = {}): Promise<DockerResult> {
  return new Promise((resolve, reject) => {
    const child = spawn('docker', args, { stdio: ['pipe', 'pipe', 'pipe'] });
    let output = '';
    let timedOut = false;
    const onData = (buf: Buffer) => {
      const s = buf.toString();
      output += s;
      opts.onOutput?.(s);
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('error', reject);
    const timer =
      opts.timeoutMs !== undefined
        ? setTimeout(() => {
            timedOut = true;
            void (opts.onTimeout?.() ?? Promise.resolve()).finally(() => child.kill('SIGKILL'));
          }, opts.timeoutMs)
        : undefined;
    child.on('close', (code) => {
      if (timer) clearTimeout(timer);
      resolve({ code: code ?? -1, output, timedOut });
    });
    child.stdin.end(opts.stdin ?? '');
  });
}

export async function dockerAvailable(): Promise<boolean> {
  try {
    return (await docker(['version', '--format', '{{.Server.Version}}'], { timeoutMs: 10_000 }))
      .code === 0;
  } catch {
    return false;
  }
}

/**
 * Installs git (session workspaces are git repos with a baseline commit, SPEC §4). Slim official
 * images ship without it; the build has network, the session container doesn't. Debian/Ubuntu
 * (apt, no recommends, lists cleaned) and Alpine (apk) bases; a no-op when git is present.
 */
export const GIT_INSTALL_STEP =
  'RUN command -v git >/dev/null 2>&1 || { ' +
  'if command -v apt-get >/dev/null 2>&1; then ' +
  'apt-get update && apt-get install -y --no-install-recommends git && rm -rf /var/lib/apt/lists/*; ' +
  'elif command -v apk >/dev/null 2>&1; then apk add --no-cache git; ' +
  'else echo "codespar: cannot install git in this image" >&2; exit 1; fi; }';

/** Dockerfile used to build the problem image. Build context is ALWAYS `workspace/`. */
export async function problemDockerfile(problem: LoadedProblem): Promise<string> {
  const { runtime } = problem.manifest;
  if (runtime.dockerfile) {
    // Appended to the final stage. USER root is only for the install: sessions and validation
    // always run as the host uid (`--user`), whatever the image's USER.
    const custom = await readFile(path.join(problem.dir, runtime.dockerfile), 'utf8');
    return `${custom.trimEnd()}\n\n# Added by CodeSpar: git for the workspace baseline.\nUSER root\n${GIT_INSTALL_STEP}\n`;
  }
  const lines = [
    `FROM ${runtime.image}`,
    GIT_INSTALL_STEP,
    'WORKDIR /workspace',
    'COPY . /workspace',
  ];
  if (runtime.setup) lines.push(`RUN ${runtime.setup}`);
  return `${lines.join('\n')}\n`;
}

async function hashTree(dir: string, hash: ReturnType<typeof createHash>, rel = '') {
  const entries = await readdir(path.join(dir, rel), { withFileTypes: true });
  for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const p = path.join(rel, e.name);
    if (e.isDirectory()) await hashTree(dir, hash, p);
    else if (e.isFile()) hash.update(`${p}\0`).update(await readFile(path.join(dir, p))).update('\0');
  }
}

/** Content-addressed tag: rebuilds only when the Dockerfile or workspace changes. */
export async function problemImageTag(problem: LoadedProblem): Promise<string> {
  const hash = createHash('sha256').update(await problemDockerfile(problem));
  await hashTree(path.join(problem.dir, 'workspace'), hash);
  return `codespar-problem/${problem.manifest.id}:${hash.digest('hex').slice(0, 16)}`;
}

/**
 * Builds (or reuses) the problem image. The build context is `workspace/` only, so nothing
 * under `hidden/` can end up in an image a candidate container runs.
 */
export async function buildProblemImage(
  problem: LoadedProblem,
  opts: { onOutput?: (chunk: string) => void; timeoutMs?: number } = {},
): Promise<{ tag: string; cached: boolean; output: string }> {
  const tag = await problemImageTag(problem);
  if ((await docker(['image', 'inspect', tag])).code === 0) return { tag, cached: true, output: '' };
  const res = await docker(
    ['build', '--label', DEV_LABEL, '-t', tag, '-f', '-', path.join(problem.dir, 'workspace')],
    { stdin: await problemDockerfile(problem), timeoutMs: opts.timeoutMs ?? 15 * 60_000, onOutput: opts.onOutput },
  );
  if (res.code !== 0) throw new Error(`docker build failed (exit ${res.code})\n${tail(res.output)}`);
  return { tag, cached: false, output: res.output };
}

export interface RunInContainerOptions {
  image: string;
  /** Host directory bind-mounted read-write at /workspace. */
  workspaceDir: string;
  command: string;
  network?: 'none' | 'bridge';
  timeoutMs?: number;
  onOutput?: (chunk: string) => void;
}

/**
 * One-shot container mirroring session conditions: /workspace bind mount, offline, limits,
 * non-root (host uid so files stay removable), labelled, always removed.
 */
export async function runInContainer(opts: RunInContainerOptions): Promise<DockerResult> {
  const name = `codespar-validate-${randomBytes(6).toString('hex')}`;
  const uid = process.getuid?.() ?? 1000;
  const gid = process.getgid?.() ?? 1000;
  const remove = async () => {
    await docker(['rm', '-f', name]).catch(() => undefined);
  };
  try {
    return await docker(
      [
        'run',
        '--rm',
        '--name',
        name,
        '--label',
        DEV_LABEL,
        '--label',
        'codespar.validate=1',
        '--network',
        opts.network ?? 'none',
        '--memory',
        '1g',
        '--cpus',
        '2',
        '--pids-limit',
        '512',
        '--security-opt',
        'no-new-privileges',
        '--cap-drop',
        'ALL',
        '--user',
        `${uid}:${gid}`,
        '-e',
        'HOME=/tmp',
        '-e',
        'CI=1',
        '-v',
        `${toHostPath(opts.workspaceDir)}:/workspace`,
        '-w',
        '/workspace',
        opts.image,
        'sh',
        '-c',
        opts.command,
      ],
      { timeoutMs: opts.timeoutMs ?? 5 * 60_000, onOutput: opts.onOutput, onTimeout: remove },
    );
  } finally {
    await remove();
  }
}

export function tail(text: string, lines = 40): string {
  return text.trimEnd().split('\n').slice(-lines).join('\n');
}
