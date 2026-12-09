import websocket from '@fastify/websocket';
import { HealthResponse } from '@mock-coding/shared';
import Fastify, { type FastifyServerOptions } from 'fastify';
import type { ProblemRoot } from './problems/loader.js';
import { problemRoutes } from './problems/routes.js';

const VERSION = '0.0.0';

export interface AppOptions {
  /** Problem folders to scan; defaults to `problems/` + `data/problems/` at the repo root. */
  problemRoots?: ProblemRoot[];
}

/** Builds the Fastify app without listening, so tests can use `inject`. */
export async function buildApp(opts: FastifyServerOptions = {}, appOpts: AppOptions = {}) {
  const app = Fastify(opts);
  await app.register(websocket);
  await app.register(problemRoutes, { roots: appOpts.problemRoots });

  app.get('/api/health', async (): Promise<HealthResponse> => {
    return HealthResponse.parse({
      status: 'ok',
      version: VERSION,
      uptimeSeconds: process.uptime(),
    });
  });

  // Smoke-test socket for the Vite /ws proxy; real channels (terminal, agent) come later.
  app.get('/ws/ping', { websocket: true }, (socket) => {
    socket.on('message', () => socket.send('pong'));
  });

  return app;
}
