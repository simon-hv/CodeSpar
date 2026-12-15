import { buildApp } from './app.js';
import { initHostPaths } from './hostPaths.js';
import { dockerClient, unsupportedLimits } from './sessions/container.js';

const port = Number(process.env.SERVER_PORT ?? 31412);
// Loopback only: the browser reaches the API through the Vite proxy (one origin).
const host = process.env.SERVER_HOST ?? '127.0.0.1';

// In Docker (`docker compose up`): learn the host paths behind our mounts before anything
// bind-mounts a session workspace (SPEC §4 "Running in Docker"). Fatal when it fails: sessions
// would otherwise get empty workspaces.
try {
  await initHostPaths(dockerClient());
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
}

const app = await buildApp({ logger: { level: process.env.LOG_LEVEL ?? 'info' } });

// Containers of a previous run of this server (same data dir) lost their state: remove them.
try {
  await app.sessions.reapOrphans();
  const missing = await unsupportedLimits();
  if (missing.length) {
    app.log.warn(
      { missing },
      'Docker cannot enforce some session container limits on this host (on Raspberry Pi OS, add `cgroup_enable=memory` to /boot/firmware/cmdline.txt and reboot)',
    );
  }
} catch (err) {
  app.log.warn({ err }, 'orphan reaping failed (is Docker running?)');
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    void app.close().then(() => process.exit(0));
  });
}

try {
  await app.listen({ port, host });
} catch (err) {
  app.log.error(err);
  process.exit(1);
}
