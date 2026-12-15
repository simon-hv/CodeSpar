import { randomBytes } from 'node:crypto';
import { PassThrough, type Duplex } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';
import Docker from 'dockerode';
import { toHostPath } from '../hostPaths.js';
import { DEV_LABEL } from '../problems/docker.js';

/**
 * Session containers (SPEC §4) through the Docker Engine API (dockerode): one long-lived
 * container per session; the terminal and the Run/Test buttons are `docker exec`s inside it.
 */

export const SESSION_LABEL = 'codespar.session';
/** Scopes orphan reaping to one data dir, so a worktree dev server never reaps main's sessions. */
export const INSTANCE_LABEL = 'codespar.instance';
/**
 * Labels used before the CodeSpar rename. Orphan reaping still looks for them so containers left
 * by an older server on the same data dir are cleaned up too (the instance hash is unchanged).
 */
export const LEGACY_SESSION_LABEL = 'mock-coding.session';
export const LEGACY_INSTANCE_LABEL = 'mock-coding.instance';

export const LIMITS = {
  memoryBytes: 1536 * 1024 * 1024,
  nanoCpus: 2_000_000_000,
  pids: 256,
  tmpfs: 'rw,exec,nosuid,nodev,size=512m',
} as const;

/**
 * Writable scratch mounts on top of the read-only rootfs. Node problem images install their
 * deps in /node_modules (root-owned, outside the bind-mounted /workspace), and vite/vitest write
 * their bundled config (`.vite-temp`) and cache (`.vite`) next to the nearest node_modules:
 * without these, `vitest` dies at startup. Mode 1777 because the container runs as the host uid.
 * Mounted for every image (docker creates the mountpoints when missing; harmless elsewhere).
 */
export const SCRATCH_TMPFS: Record<string, string> = {
  '/tmp': LIMITS.tmpfs,
  '/node_modules/.vite-temp': 'rw,exec,nosuid,nodev,mode=1777,size=64m',
  '/node_modules/.vite': 'rw,noexec,nosuid,nodev,mode=1777,size=128m',
};

let client: Docker | undefined;
export function dockerClient(): Docker {
  client ??= new Docker();
  return client;
}

export interface StartContainerOptions {
  sessionId: string;
  instance: string;
  image: string;
  /** Host path of the session workspace (bind-mounted at /workspace). Nothing else is mounted. */
  workspaceDir: string;
  network: 'none' | 'bridge';
}

export function containerName(sessionId: string): string {
  return `codespar-session-${sessionId}`;
}

/** Creates and starts the session container. Returns its id. */
export async function startSessionContainer(opts: StartContainerOptions): Promise<string> {
  const [devKey, devValue] = DEV_LABEL.split('=') as [string, string];
  const uid = process.getuid?.() ?? 1000;
  const gid = process.getgid?.() ?? 1000;
  const container = await dockerClient().createContainer({
    name: containerName(opts.sessionId),
    Image: opts.image,
    Cmd: ['sleep', 'infinity'],
    // Host uid (non-root): files created in the container stay editable/removable by the server.
    User: `${uid}:${gid}`,
    WorkingDir: '/workspace',
    // No .pyc in the workspace: Python validates them by mtime (1 s) + size, so a same-size edit
    // saved within the second of the last run would be ignored.
    Env: ['HOME=/tmp', 'PYTHONDONTWRITEBYTECODE=1'],
    Labels: {
      [devKey]: devValue,
      [SESSION_LABEL]: opts.sessionId,
      [INSTANCE_LABEL]: opts.instance,
    },
    NetworkDisabled: opts.network === 'none',
    HostConfig: {
      // Resolved by the daemon on the host: translated when the server itself runs in Docker.
      Binds: [`${toHostPath(opts.workspaceDir)}:/workspace:rw`],
      NetworkMode: opts.network,
      Memory: LIMITS.memoryBytes,
      MemorySwap: LIMITS.memoryBytes,
      NanoCpus: LIMITS.nanoCpus,
      PidsLimit: LIMITS.pids,
      CapDrop: ['ALL'],
      SecurityOpt: ['no-new-privileges'],
      ReadonlyRootfs: true,
      Tmpfs: SCRATCH_TMPFS,
      Init: true,
      AutoRemove: false,
    },
  });
  try {
    await container.start();
  } catch (err) {
    await container.remove({ force: true }).catch(() => undefined);
    throw err;
  }
  return container.id;
}

/**
 * Limits the daemon cannot enforce. On Raspberry Pi OS the kernel boots with
 * `cgroup_disable=memory` unless `cgroup_enable=memory` is added to cmdline.txt: Docker then
 * silently drops `Memory`.
 */
export async function unsupportedLimits(): Promise<string[]> {
  const info = (await dockerClient().info()) as {
    MemoryLimit?: boolean;
    PidsLimit?: boolean;
    CpuCfsQuota?: boolean;
  };
  const missing: string[] = [];
  if (info.MemoryLimit === false) missing.push('memory');
  if (info.PidsLimit === false) missing.push('pids');
  if (info.CpuCfsQuota === false) missing.push('cpu');
  return missing;
}

export async function removeContainer(id: string): Promise<void> {
  try {
    await dockerClient().getContainer(id).remove({ force: true });
  } catch (err) {
    if ((err as { statusCode?: number }).statusCode !== 404) throw err;
  }
}

export async function listSessionContainers(
  instance?: string,
): Promise<{ id: string; sessionId: string; running: boolean }[]> {
  const result: { id: string; sessionId: string; running: boolean }[] = [];
  const seen = new Set<string>();
  for (const [sessionLabel, instanceLabel] of [
    [SESSION_LABEL, INSTANCE_LABEL],
    [LEGACY_SESSION_LABEL, LEGACY_INSTANCE_LABEL],
  ] as const) {
    const filters: string[] = [sessionLabel];
    if (instance) filters.push(`${instanceLabel}=${instance}`);
    const list = await dockerClient().listContainers({ all: true, filters: { label: filters } });
    for (const c of list) {
      if (seen.has(c.Id)) continue;
      seen.add(c.Id);
      result.push({
        id: c.Id,
        sessionId: c.Labels[sessionLabel] ?? '',
        running: c.State === 'running',
      });
    }
  }
  return result;
}

export async function isContainerRunning(id: string): Promise<boolean> {
  try {
    return (await dockerClient().getContainer(id).inspect()).State.Running;
  } catch {
    return false;
  }
}

/** Runs a short command and returns its output (non-TTY). */
export async function execCapture(
  containerId: string,
  cmd: string[],
  env: string[] = [],
): Promise<{ exitCode: number | null; output: string }> {
  let output = '';
  const handle = await execStream(containerId, cmd, env, (s) => (output += s));
  const exitCode = await handle.done;
  return { exitCode, output };
}

export interface ExecStreamHandle {
  done: Promise<number | null>;
}

/** Non-TTY exec; stdout + stderr are merged and decoded as UTF-8. */
export async function execStream(
  containerId: string,
  cmd: string[],
  env: string[],
  onOutput: (chunk: string) => void,
): Promise<ExecStreamHandle> {
  const exec = await dockerClient()
    .getContainer(containerId)
    .exec({ Cmd: cmd, Env: env, AttachStdout: true, AttachStderr: true, WorkingDir: '/workspace' });
  const stream = await exec.start({ hijack: true, stdin: false });
  const out = new PassThrough();
  const decoder = new StringDecoder('utf8');
  out.on('data', (b: Buffer) => onOutput(decoder.write(b)));
  dockerClient().modem.demuxStream(stream, out, out);
  const done = new Promise<number | null>((resolve) => {
    const finish = () => {
      const rest = decoder.end();
      if (rest) onOutput(rest);
      exec
        .inspect()
        .then((info) => resolve(info.ExitCode ?? null))
        .catch(() => resolve(null));
    };
    stream.on('end', finish);
    stream.on('close', finish);
    stream.on('error', finish);
  }).then((code) => code);
  // `finish` may fire twice (end + close); the promise only settles once.
  return { done };
}

export interface TtyExec {
  stream: Duplex;
  resize(cols: number, rows: number): Promise<void>;
  exitCode(): Promise<number | null>;
}

/** Interactive TTY exec (the browser terminal). */
export async function execTty(
  containerId: string,
  cmd: string[],
  env: string[],
  size: { cols: number; rows: number },
): Promise<TtyExec> {
  const exec = await dockerClient().getContainer(containerId).exec({
    Cmd: cmd,
    Env: env,
    AttachStdin: true,
    AttachStdout: true,
    AttachStderr: true,
    Tty: true,
    WorkingDir: '/workspace',
  });
  const stream = await exec.start({ hijack: true, stdin: true, Tty: true });
  const resize = async (cols: number, rows: number) => {
    await exec.resize({ w: cols, h: rows }).catch(() => undefined);
  };
  await resize(size.cols, size.rows);
  return {
    stream,
    resize,
    exitCode: async () => {
      try {
        return (await exec.inspect()).ExitCode ?? null;
      } catch {
        return null;
      }
    },
  };
}

export const BASELINE_AUTHOR = { name: 'CodeSpar', email: 'baseline@codespar.local' } as const;

/** Untracked noise kept out of `git status` (same set the file tree hides, minus `.git`). */
const BASELINE_EXCLUDES = [
  'node_modules/',
  '__pycache__/',
  '.pytest_cache/',
  '.mypy_cache/',
  '.ruff_cache/',
  '.venv/',
  'venv/',
  'dist/',
  'build/',
  'coverage/',
  '.next/',
  '.vite/',
];

/**
 * Turns the freshly copied /workspace into a git repo with exactly one commit, `baseline`, of the
 * public workspace (the bind mount, i.e. a copy of the problem's `workspace/` only). Runs inside
 * the session container as the host uid, right after start. The identity is written to the repo
 * config so the candidate can commit too. On any failure the half-made `.git` is removed: the
 * session then simply has no repo.
 */
export const GIT_BASELINE_SCRIPT = [
  'command -v git >/dev/null 2>&1 || { echo "git is not installed in this image" >&2; exit 127; }',
  '[ ! -e .git ] || { echo "/workspace/.git already exists" >&2; exit 1; }',
  // `&&` chain, not `set -e`: errexit is ignored on the left of `||`.
  [
    'git -c init.defaultBranch=main init -q',
    `git config user.name '${BASELINE_AUTHOR.name}'`,
    `git config user.email '${BASELINE_AUTHOR.email}'`,
    'git config commit.gpgsign false',
    'mkdir -p .git/info',
    `printf '%s\\n' ${BASELINE_EXCLUDES.join(' ')} >> .git/info/exclude`,
    'git add -A',
    'git commit -q --no-verify --allow-empty -m baseline',
  ].join(' && ') + ' || { rm -rf .git; exit 1; }',
].join('\n');

export function newRunId(): string {
  return randomBytes(6).toString('hex');
}

/**
 * Shell wrapper for Run/Test: the command runs in its own process group (setsid) whose leader pid
 * is written to /tmp, so `killRun` can stop the whole tree (servers, watchers…).
 */
export function runWrapper(runId: string): string[] {
  const pidFile = `/tmp/.mc-run-${runId}.pid`;
  return [
    'sh',
    '-c',
    `if command -v setsid >/dev/null 2>&1; then exec setsid -w sh -c 'echo $$ > ${pidFile}; exec sh -c "$MC_CMD"'; ` +
      `else echo $$ > ${pidFile}; exec sh -c "$MC_CMD"; fi`,
  ];
}

export async function killRun(containerId: string, runId: string): Promise<void> {
  const pidFile = `/tmp/.mc-run-${runId}.pid`;
  const script =
    `[ -f ${pidFile} ] || exit 0; p=$(cat ${pidFile}); ` +
    `kill -TERM -$p 2>/dev/null || kill -TERM $p 2>/dev/null; sleep 2; ` +
    `kill -KILL -$p 2>/dev/null || kill -KILL $p 2>/dev/null; rm -f ${pidFile}; exit 0`;
  await execCapture(containerId, ['sh', '-c', script]).catch(() => undefined);
}
