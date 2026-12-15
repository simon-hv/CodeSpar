import { readFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import path from 'node:path';
import Docker from 'dockerode';

/**
 * Host paths for Docker bind mounts (SPEC §4 "Running in Docker").
 *
 * Bind-mount sources (`-v src:/workspace`, `HostConfig.Binds`) are resolved by the Docker
 * daemon on the HOST, not by the process that asks for them. From source that's the same
 * filesystem. When the CodeSpar server itself runs in a container (`docker compose up`, with the
 * host's Docker socket mounted), a path like `/app/data/sessions/<id>/workspace` only exists
 * inside that container: the daemon would bind an empty, root-owned host directory instead.
 *
 * So, in Docker (`CODESPAR_IN_DOCKER=1`, set by the image), the server inspects its own
 * container once at startup and translates every path it bind-mounts into a sibling container
 * through the mount that holds it (`/app/data` → the host's `<clone>/data`). A path that is not
 * on a mount can't be shared with a sibling container: that is an error, never a silent empty
 * mount.
 */

export interface HostMount {
  /** Path inside this container. */
  destination: string;
  /** Path the Docker daemon knows (host path for binds, `/var/lib/docker/volumes/…` for volumes). */
  source: string;
}

/** `undefined`: not in a container, paths are host paths already. */
let mounts: HostMount[] | undefined;

export const IN_DOCKER_ENV = 'CODESPAR_IN_DOCKER';

/** How to log the Claude subscription in when CodeSpar runs with `docker compose up`. */
export const DOCKER_CLAUDE_LOGIN = '`docker compose exec codespar claude auth login`';

export function runningInDocker(env: NodeJS.ProcessEnv = process.env): boolean {
  return env[IN_DOCKER_ENV] === '1';
}

/** Test hook (and the result of `initHostPaths`). `undefined` restores the identity mapping. */
export function setHostMounts(next: HostMount[] | undefined): void {
  mounts = next?.map((m) => ({
    destination: path.posix.resolve(m.destination),
    source: m.source.replace(/\/+$/, '') || '/',
  }));
}

/** Container id from `/proc/self/mountinfo` (`/var/lib/docker/containers/<id>/hostname`). */
export function containerIdFromMountinfo(mountinfo: string): string | undefined {
  return /\/containers\/([0-9a-f]{64})\//.exec(mountinfo)?.[1];
}

/**
 * Reads this container's mounts from the Docker daemon. No-op outside Docker. Throws (startup
 * failure) when it can't: sessions would otherwise start with empty workspaces.
 */
export async function initHostPaths(
  docker: Docker = new Docker(),
): Promise<HostMount[] | undefined> {
  if (!runningInDocker()) {
    setHostMounts(undefined);
    return undefined;
  }
  const candidates: string[] = [];
  try {
    const id = containerIdFromMountinfo(await readFile('/proc/self/mountinfo', 'utf8'));
    if (id) candidates.push(id);
  } catch {
    // not Linux procfs: fall back to the hostname
  }
  candidates.push(hostname());
  let lastErr: unknown;
  for (const id of candidates) {
    try {
      const info = await docker.getContainer(id).inspect();
      const found = (info.Mounts ?? [])
        .filter((m) => (m.Type === 'bind' || m.Type === 'volume') && m.Source && m.Destination)
        .map((m) => ({ destination: m.Destination, source: m.Source }));
      setHostMounts(found);
      return mounts;
    } catch (err) {
      lastErr = err;
    }
  }
  throw new Error(
    `${IN_DOCKER_ENV}=1 but this container could not be inspected through the Docker socket ` +
      `(is /var/run/docker.sock mounted?): ${lastErr instanceof Error ? lastErr.message : String(lastErr)}`,
  );
}

/**
 * The path the Docker daemon must use to bind-mount `p` (absolute, inside this process's
 * filesystem). Identity outside Docker.
 */
export function toHostPath(p: string): string {
  if (!mounts) return p;
  const abs = path.posix.resolve(p);
  let best: HostMount | undefined;
  for (const m of mounts) {
    const inside =
      abs === m.destination || abs.startsWith(`${m.destination === '/' ? '' : m.destination}/`);
    if (inside && (!best || m.destination.length > best.destination.length)) best = m;
  }
  if (!best) {
    throw new Error(
      `${abs} is not on a volume shared with the Docker host, so it can't be mounted into a ` +
        'sibling container (keep MOCK_CODING_DATA_DIR and TMPDIR under the mounted data dir)',
    );
  }
  const rel = path.posix.relative(best.destination, abs);
  return rel ? path.posix.join(best.source, rel) : best.source;
}

/** The data dir as the host sees it (session container labels); itself when not on a mount. */
export function instanceDataDir(dataDir: string): string {
  try {
    return toHostPath(dataDir);
  } catch {
    return dataDir;
  }
}
