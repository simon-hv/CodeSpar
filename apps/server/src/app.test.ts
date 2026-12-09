import { HealthResponse } from '@mock-coding/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './app.js';

describe('server app', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  it('GET /api/health returns a valid HealthResponse', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/health' });
    expect(res.statusCode).toBe(200);
    const body = HealthResponse.parse(res.json());
    expect(body.status).toBe('ok');
  });

  it('/ws/ping answers pong', async () => {
    const ws = await app.injectWS('/ws/ping');
    const reply = new Promise<string>((resolve) => {
      ws.on('message', (data: Buffer) => resolve(data.toString()));
    });
    ws.send('ping');
    expect(await reply).toBe('pong');
    ws.terminate();
  });
});
