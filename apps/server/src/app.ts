import websocket from '@fastify/websocket';
import { HealthResponse } from '@mock-coding/shared';
import Fastify, { type FastifyServerOptions } from 'fastify';

const VERSION = '0.0.0';

/** Builds the Fastify app without listening, so tests can use `inject`. */
export async function buildApp(opts: FastifyServerOptions = {}) {
  const app = Fastify(opts);
  await app.register(websocket);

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
