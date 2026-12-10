import { AnthropicProviderKind, SettingsTestRequest, SettingsUpdate } from '@mock-coding/shared';
import type { FastifyInstance } from 'fastify';
import { listProviderModels, type SubscriptionModelLister } from './llm/anthropicModels.js';
import { listToolModels } from './llm/openrouter.js';
import { allowedOriginHosts, isAllowedOrigin } from './sessions/origin.js';
import {
  applySettingsUpdate,
  applyTestRequest,
  getCliStatus,
  loadSettings,
  saveSettings,
  settingsStatus,
  settingsView,
} from './settings.js';
import { testSettings } from './settingsTest.js';

export interface SettingsRoutesOptions {
  /** `data/` (holds settings.json). */
  dataDir: string;
  /** Browser origins allowed (default: loopback + lab host). */
  allowedOriginHosts?: string[];
  /** Tests: mock the OpenRouter/Anthropic HTTP calls. */
  fetch?: typeof fetch;
  /** Tests: replaces the Agent SDK `supportedModels()` call. */
  listSubscriptionModels?: SubscriptionModelLister;
}

/**
 * SPEC §6 settings API. Keys are write-only: every response goes through `settingsView` /
 * `settingsStatus`, which only carry `has…ApiKey` booleans. Request bodies are never echoed.
 *
 *   GET  /api/settings                    → SettingsView
 *   PUT  /api/settings                    → SettingsView (keys: omit = keep, "" = remove)
 *   GET  /api/settings/status             → SettingsStatus (cheap readiness check)
 *   POST /api/settings/test               → SettingsTestResult (real call, not persisted)
 *   GET  /api/settings/models?provider=   → Anthropic models (CLI / API list, cached; static
 *                                           fallback with a scrubbed reason, never a 5xx)
 *   GET  /api/settings/openrouter-models  → tool-calling models (server-side fetch, cached)
 */
export async function settingsRoutes(app: FastifyInstance, opts: SettingsRoutesOptions) {
  const originHosts = opts.allowedOriginHosts ?? allowedOriginHosts();

  app.addHook('onRequest', async (req, reply) => {
    if (!isAllowedOrigin(req.headers.origin, originHosts)) {
      return reply.code(403).send({ error: 'origin not allowed' });
    }
  });

  app.get('/api/settings', async () =>
    settingsView(await loadSettings(opts.dataDir), await getCliStatus()),
  );

  app.put('/api/settings', async (req, reply) => {
    const body = SettingsUpdate.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'invalid body' });
    const next = applySettingsUpdate(await loadSettings(opts.dataDir), body.data);
    await saveSettings(opts.dataDir, next);
    return settingsView(next, await getCliStatus(true));
  });

  app.get<{ Querystring: { refresh?: string } }>('/api/settings/status', async (req) =>
    settingsStatus(await loadSettings(opts.dataDir), await getCliStatus(req.query.refresh === '1')),
  );

  app.post('/api/settings/test', async (req, reply) => {
    const body = SettingsTestRequest.safeParse(req.body ?? {});
    if (!body.success) return reply.code(400).send({ error: 'invalid body' });
    const candidate = applyTestRequest(await loadSettings(opts.dataDir), body.data);
    return testSettings(candidate, { fetch: opts.fetch });
  });

  app.get<{ Querystring: { provider?: string; refresh?: string } }>(
    '/api/settings/models',
    async (req, reply) => {
      const provider = AnthropicProviderKind.safeParse(req.query.provider);
      if (!provider.success) {
        return reply.code(400).send({
          error: 'provider must be claude-subscription or anthropic-api',
        });
      }
      return listProviderModels(provider.data, await loadSettings(opts.dataDir), {
        refresh: req.query.refresh === '1',
        fetch: opts.fetch,
        listSubscriptionModels: opts.listSubscriptionModels,
      });
    },
  );

  app.get<{ Querystring: { refresh?: string } }>(
    '/api/settings/openrouter-models',
    async (req, reply) => {
      try {
        const models = await listToolModels({
          refresh: req.query.refresh === '1',
          fetch: opts.fetch,
        });
        return { models };
      } catch (err) {
        return reply.code(502).send({
          error: err instanceof Error ? err.message : 'OpenRouter model list unavailable',
        });
      }
    },
  );
}
