import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  OpenRouterModelsResponse,
  ProviderModelsResponse,
  SettingsStatus,
  SettingsTestResult,
  SettingsView,
} from '@mock-coding/shared';
import { buildApp } from './app.js';
import { prepareGeneration } from './generator/setup.js';
import { clearProviderModelsCache, type SubscriptionModelLister } from './llm/anthropicModels.js';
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
/** Stands in for the Agent SDK `supportedModels()` call. */
let subscriptionModels: SubscriptionModelLister;
let subscriptionCalls = 0;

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
      settings: { fetch: mockFetch, listSubscriptionModels: () => subscriptionModels() },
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
  clearProviderModelsCache();
  subscriptionCalls = 0;
  subscriptionModels = () => {
    subscriptionCalls++;
    return Promise.resolve([
      {
        value: 'default',
        resolvedModel: 'claude-opus-9',
        displayName: 'Default (recommended)',
        description: 'Opus 9',
      },
      {
        value: 'opus',
        resolvedModel: 'claude-opus-9',
        displayName: 'Opus 9',
        description: 'Complex work',
      },
      { value: 'claude-sonnet-8', displayName: 'Sonnet 8', description: 'Routine' },
    ]);
  };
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

describe('GET /api/settings/models', () => {
  const get = (query: string) => app.inject({ method: 'GET', url: `/api/settings/models${query}` });

  it('400 on a missing or unsupported provider', async () => {
    expect((await get('')).statusCode).toBe(400);
    expect((await get('?provider=openrouter')).statusCode).toBe(400);
  });

  it('subscription: lists the SDK models without `default`, cached', async () => {
    const res = await get('?provider=claude-subscription');
    expect(res.statusCode).toBe(200);
    const body = ProviderModelsResponse.parse(res.json());
    expect(body).toMatchObject({ provider: 'claude-subscription', source: 'live' });
    expect(body.defaultLabel).toBe('Opus 9');
    expect(body.models.map((m) => m.id)).toEqual(['opus', 'claude-sonnet-8']);
    expect(body.models[0]).toEqual({
      id: 'opus',
      displayName: 'Opus 9',
      description: '→ claude-opus-9 · Complex work',
    });
    await get('?provider=claude-subscription');
    expect(subscriptionCalls).toBe(1);
    await get('?provider=claude-subscription&refresh=1');
    expect(subscriptionCalls).toBe(2);
  });

  it('subscription: falls back to the static list when the CLI fails', async () => {
    subscriptionModels = () => Promise.reject(new Error('claude: not logged in'));
    const body = ProviderModelsResponse.parse((await get('?provider=claude-subscription')).json());
    expect(body.source).toBe('fallback');
    expect(body.models.map((m) => m.id)).toEqual(['opus', 'sonnet', 'haiku']);
    expect(body.error).toContain('not logged in');
  });

  it('API key: lists /v1/models with the stored key (header only), paginated', async () => {
    await put({ provider: 'anthropic-api', model: 'default', anthropicApiKey: ANTHROPIC_KEY });
    responses = [
      () =>
        Response.json({
          data: [{ id: 'claude-new-1', display_name: 'Claude New 1' }],
          has_more: true,
          last_id: 'claude-new-1',
        }),
      () => Response.json({ data: [{ id: 'claude-old-0' }], has_more: false }),
    ];
    const res = await get('?provider=anthropic-api');
    expectNoKey(res.payload);
    const body = ProviderModelsResponse.parse(res.json());
    expect(body).toMatchObject({ source: 'live', defaultLabel: 'claude-sonnet-5' });
    expect(body.models).toEqual([
      { id: 'claude-new-1', displayName: 'Claude New 1' },
      { id: 'claude-old-0', displayName: 'claude-old-0' },
    ]);
    expect(fetched).toHaveLength(2);
    expect(fetched[0]!.url).toMatch(/^https:\/\/api\.anthropic\.com\/v1\/models\?/);
    expect(fetched[0]!.url).not.toContain(ANTHROPIC_KEY);
    expect(fetched[1]!.url).toContain('after_id=claude-new-1');
    expect((fetched[0]!.init?.headers as Record<string, string>)['x-api-key']).toBe(ANTHROPIC_KEY);
    // Cached for the same key.
    await get('?provider=anthropic-api');
    expect(fetched).toHaveLength(2);
  });

  it('API key: an error echoing the key falls back with the key scrubbed', async () => {
    await put({ provider: 'anthropic-api', model: 'default', anthropicApiKey: ANTHROPIC_KEY });
    responses = [
      () =>
        Response.json(
          {
            error: { type: 'authentication_error', message: `invalid x-api-key ${ANTHROPIC_KEY}` },
          },
          { status: 401 },
        ),
    ];
    const res = await get('?provider=anthropic-api');
    expect(res.statusCode).toBe(200);
    expectNoKey(res.payload);
    const body = ProviderModelsResponse.parse(res.json());
    expect(body.source).toBe('fallback');
    expect(body.error).toContain('401');
    expect(body.error).toContain('[redacted]');
    expect(body.models.map((m) => m.id)).toContain('claude-sonnet-5');
  });

  it('API key: a network error echoing the key is scrubbed too', async () => {
    await put({ provider: 'anthropic-api', model: 'default', anthropicApiKey: ANTHROPIC_KEY });
    responses = [
      () => {
        throw new Error(`connect ECONNREFUSED (key ${ANTHROPIC_KEY})`);
      },
    ];
    const res = await get('?provider=anthropic-api');
    expectNoKey(res.payload);
    expect(ProviderModelsResponse.parse(res.json()).source).toBe('fallback');
  });

  it('API key: no stored key → static list, no request', async () => {
    await put({ provider: 'anthropic-api', model: 'default', anthropicApiKey: '' });
    const body = ProviderModelsResponse.parse((await get('?provider=anthropic-api')).json());
    expect(body.source).toBe('fallback');
    expect(body.error).toMatch(/No Anthropic API key stored/);
    expect(fetched).toHaveLength(0);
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
