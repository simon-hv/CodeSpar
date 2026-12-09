import { buildApp } from './app.js';

const port = Number(process.env.SERVER_PORT ?? 31412);
// Loopback only: the browser reaches the API through the Vite proxy (one origin).
const host = process.env.SERVER_HOST ?? '127.0.0.1';

const app = await buildApp({ logger: { level: process.env.LOG_LEVEL ?? 'info' } });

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
