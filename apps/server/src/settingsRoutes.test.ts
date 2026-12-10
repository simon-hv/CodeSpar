import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  OpenRouterModelsResponse,
  SettingsStatus,
  SettingsTestResult,
  SettingsView,
} from '@mock-coding/shared';
import { buildApp } from './app.js';
import { prepareGeneration } from './generator/setup.js';
import { clearModelsCache } from './llm/openrouter.js';
import { fakeBackend } from './sessions/testFixtures.js';
import { settingsPath } from './settings.js';

const ANTHROPIC_KEY = 'sk-ant-api03-ROUTE-TEST-KEY-abcdefghijklmnop';
const OPENROUTER_KEY = 'sk-or-v1-ROUTE-TEST-KEY-0123456789abcdef';

let tmp: string;
let dataDir: string;
let app: Awaited<ReturnType<typeof buildApp>>;
/** Scripted responses for the mocked fetch (OpenRouter / Anthropic). */
let responses: ((url: string, init?: RequestInit) => Response)[] = [];
let fetched: { url: string; init?: RequestInit }[] = [];

const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input);
  fetched.push({ url, init });
  const next = responses.shift();
  if (!next) throw new Error(`unexpected fetch ${url}`);
  return next(url, init);
}) as typeof fetch;

beforeAll(async () => {
  tmp = await mkdtemp(path.join(tmpdir(), 'mock-coding-settings-routes-'));
  dataDir = path.join(tmp, 'data');
  app = await buildApp(
    {},
    {
      problemRoots: [],
      sessions: { dataDir, backend: fakeBackend() },
      settings: { fetch: mockFetch },
    },
  );
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await rm(tmp, { recursive: true, force: true });
});

beforeEach(() => {
  responses = [];
  fetched = [];
  clearModelsCache();
});

function put(body: unknown) {
  return app.inject({ method: 'PUT', url: '/api/settings', payload: body as object });
}

function expectNoKey(payload: string) {
  expect(payload).not.toContain(ANTHROPIC_KEY);
  expect(payload).not.toContain(OPENROUTER_KEY);
  expect(payload).not.toContain(OPENROUTER_KEY.slice(-8));
}

describe('settings API', () => {
  it('PUT stores both keys but GET/PUT/status only return booleans', async () => {
    const saved = await put({
      provider: 'openrouter',
      model: 'vendor/model',
      anthropicApiKey: ANTHROPIC_KEY,
      openrouterApiKey: OPENROUTER_KEY,
    });
    expect(saved.statusCode).toBe(200);
    expectNoKey(saved.payload);
    expect(SettingsView.parse(saved.json())).toMatchObject({
      provider: 'openrouter',
      model: 'vendor/model',
      hasAnthropicApiKey: true,
      hasOpenrouterApiKey: true,
    });

    const file = JSON.parse(await readFile(settingsPath(dataDir), 'utf8')) as Record<
      string,
      string
    >;
    expect(file.openrouterApiKey).toBe(OPENROUTER_KEY);

    const view = await app.inject({ method: 'GET', url: '/api/settings' });
    expectNoKey(view.payload);

    const status = await app.inject({ method: 'GET', url: '/api/settings/status' });
    expectNoKey(status.payload);
    expect(SettingsStatus.parse(status.json())).toEqual({
      provider: 'openrouter',
      model: 'vendor/model',
      ready: true,
    });
  });

  it('omitting a key keeps it, "" removes it', async () => {
    await put({ provider: 'anthropic-api', model: 'default', openrouterApiKey: OPENROUTER_KEY });
    const kept = SettingsView.parse(
      (await put({ provider: 'openrouter', model: 'default' })).json(),
    );
    expect(kept.hasOpenrouterApiKey).toBe(true);
    const removed = SettingsView.parse(
      (await put({ provider: 'openrouter', model: 'default', openrouterApiKey: '' })).json(),
    );
    expect(removed.hasOpenrouterApiKey).toBe(false);
  });

  it('status explains why an API provider is not ready', async () => {
    await put({ provider: 'openrouter', model: 'default', openrouterApiKey: '' });
    const status = SettingsStatus.parse(
      (await app.inject({ method: 'GET', url: '/api/settings/status' })).json(),
    );
    expect(status.ready).toBe(false);
    expect(status.model).toBe('anthropic/claude-sonnet-5.5');
    expect(status.reason).toMatch(/OpenRouter API key/);
  });

  it('rejects invalid bodies without echoing them', async () => {
    const res = await put({ provider: 'nope', model: 'x', openrouterApiKey: OPENROUTER_KEY });
    expect(res.statusCode).toBe(400);
    expectNoKey(res.payload);
  });

  it('refuses foreign origins', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/settings',
      headers: { origin: 'https://evil.example' },
    });
    expect(res.statusCode).toBe(403);
  });
});

describe('POST /api/settings/test (mocked network)', () => {
  it('checks the OpenRouter key and that the model supports tools; never echoes the key', async () => {
    await put({ provider: 'openrouter', model: 'vendor/model', openrouterApiKey: OPENROUTER_KEY });
    responses = [
      () => new Response(JSON.stringify({ data: { label: 'x' } })),
      () =>
        new Response(
          JSON.stringify({ data: [{ id: 'vendor/model', supported_parameters: ['tools'] }] }),
        ),
    ];
    const ok = await app.inject({ method: 'POST', url: '/api/settings/test', payload: {} });
    expect(SettingsTestResult.parse(ok.json()).ok).toBe(true);
    expect(fetched[0]?.url).toBe('https://openrouter.ai/api/v1/key');

    responses = [
      () =>
        new Response(JSON.stringify({ error: { message: `No auth for ${OPENROUTER_KEY}` } }), {
          status: 401,
        }),
    ];
    const bad = await app.inject({ method: 'POST', url: '/api/settings/test', payload: {} });
    const result = SettingsTestResult.parse(bad.json());
    expect(result.ok).toBe(false);
    expect(result.message).toContain('401');
    expectNoKey(bad.payload);
  });

  it('a candidate key in the test body is used but not stored', async () => {
    await put({ provider: 'openrouter', model: 'vendor/model', openrouterApiKey: '' });
    const other = 'sk-or-v1-CANDIDATE-not-stored-123456';
    responses = [
      (_url, init) => {
        expect((init?.headers as Record<string, string>).authorization).toBe(`Bearer ${other}`);
        return new Response('{}', { status: 401 });
      },
    ];
    const res = await app.inject({
      method: 'POST',
      url: '/api/settings/test',
      payload: { openrouterApiKey: other },
    });
    expect(res.payload).not.toContain(other);
    const view = SettingsView.parse(
      (await app.inject({ method: 'GET', url: '/api/settings' })).json(),
    );
    expect(view.hasOpenrouterApiKey).toBe(false);
  });
});

describe('GET /api/settings/openrouter-models', () => {
  it('returns the filtered, cached catalog', async () => {
    responses = [
      () =>
        new Response(
          JSON.stringify({
            data: [
              { id: 'z/tools', name: 'Z', supported_parameters: ['tools'] },
              { id: 'y/plain', name: 'Y', supported_parameters: [] },
            ],
          }),
        ),
    ];
    const first = await app.inject({ method: 'GET', url: '/api/settings/openrouter-models' });
    expect(OpenRouterModelsResponse.parse(first.json()).models.map((m) => m.id)).toEqual([
      'z/tools',
    ]);
    // Cached: no second fetch.
    const second = await app.inject({ method: 'GET', url: '/api/settings/openrouter-models' });
    expect(second.statusCode).toBe(200);
    expect(fetched).toHaveLength(1);
  });

  it('502 when the catalog is unreachable and nothing is cached', async () => {
    responses = [() => new Response('down', { status: 503 })];
    const res = await app.inject({ method: 'GET', url: '/api/settings/openrouter-models' });
    expect(res.statusCode).toBe(502);
  });
});

describe('generator pre-flight', () => {
  it('refuses to start when the provider is not ready (no model call)', async () => {
    await put({ provider: 'anthropic-api', model: 'default', anthropicApiKey: '' });
    await expect(
      prepareGeneration({ offer: { text: 'offer' } }, undefined, dataDir),
    ).rejects.toThrow(/No Anthropic API key configured/);
  });
});
