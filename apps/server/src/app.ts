import websocket from '@fastify/websocket';
import { HealthResponse } from '@mock-coding/shared';
import Fastify, { type FastifyServerOptions } from 'fastify';
import type { ProblemRoot } from './problems/loader.js';
import { problemRoutes } from './problems/routes.js';
import { agentRoutes } from './agent/routes.js';
import type { AgentServiceOptions } from './agent/service.js';
import { SessionManager, type SessionManagerOptions } from './sessions/manager.js';
import { sessionRoutes } from './sessions/routes.js';

const VERSION = '0.0.0';

declare module 'fastify' {
  interface FastifyInstance {
    /** Session runner + event log: other modules call `app.sessions.logEvent(id, event)`. */
    sessions: SessionManager;
  }
}

export interface AppOptions {
  /** Problem folders to scan; defaults to `problems/` + `data/problems/` at the repo root. */
  problemRoots?: ProblemRoot[];
  /** Session manager options (data dir, container backend, TTLs). */
  sessions?: Omit<SessionManagerOptions, 'problemRoots'>;
  /** Inject a provider (tests); defaults to reading `data/settings.json`. */
  agent?: { createProvider?: AgentServiceOptions['createProvider'] };
}

/** Builds the Fastify app without listening, so tests can use `inject`. */
export async function buildApp(opts: FastifyServerOptions = {}, appOpts: AppOptions = {}) {
  const app = Fastify(opts);
  await app.register(websocket);
  await app.register(problemRoutes, { roots: appOpts.problemRoots });

  const manager = new SessionManager({
    ...appOpts.sessions,
    problemRoots: appOpts.problemRoots,
    log: appOpts.sessions?.log ?? {
      warn: (obj, msg) => app.log.warn(obj, msg),
      info: (obj, msg) => app.log.info(obj, msg),
    },
  });
  app.decorate('sessions', manager);
  app.addHook('onClose', async () => manager.close());
  await app.register(sessionRoutes, { manager });
  await app.register(agentRoutes, {
    manager,
    dataDir: manager.dataDir,
    createProvider: appOpts.agent?.createProvider,
  });

  app.get('/api/health', async (): Promise<HealthResponse> => {
    return HealthResponse.parse({
      status: 'ok',
      version: VERSION,
      uptimeSeconds: process.uptime(),
    });
  });

  // Smoke-test socket for the Vite /ws proxy.
  app.get('/ws/ping', { websocket: true }, (socket) => {
    socket.on('message', () => socket.send('pong'));
  });

  return app;
}
