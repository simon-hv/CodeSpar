import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { SettingsTestResult, type Settings } from '@codespar/shared';
import { createSubscriptionProvider } from './agent/subscription.js';
import { DOCKER_CLAUDE_LOGIN, runningInDocker } from './hostPaths.js';
import { ApprovalHub, type ToolHost } from './agent/tools.js';
import { checkOpenRouterKey, listToolModels } from './llm/openrouter.js';
import type { ContainerBackend } from './sessions/backend.js';
import { getCliStatus, modelMismatch, redactKeys, resolveModel } from './settings.js';

const ANTHROPIC_API_URL = 'https://api.anthropic.com/v1/messages';

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function shortErrorBody(text: string): string {
  return text.length > 400 ? `${text.slice(0, 400)}…` : text;
}

/** Minimal backend for the connectivity check: the check prompt never runs a command. */
const fakeBackend: ContainerBackend = {
  buildImage: async () => 'fake',
  start: async () => 'fake',
  remove: async () => undefined,
  isRunning: async () => true,
  listSessionContainers: async () => [],
  execStream: async (_containerId, _cmd, _env, onOutput) => {
    onOutput('ok\n');
    return { done: Promise.resolve(0) };
  },
  execTty: async () => {
    throw new Error('not used');
  },
  killRun: async () => undefined,
};

async function testAnthropic(settings: Settings, fetchFn: typeof fetch) {
  if (!settings.anthropicApiKey) {
    return { ok: false, message: 'No Anthropic API key stored. Paste one first.' };
  }
  const model = resolveModel(settings);
  try {
    const res = await fetchFn(ANTHROPIC_API_URL, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': settings.anthropicApiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({ model, max_tokens: 1, messages: [{ role: 'user', content: 'OK' }] }),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      return {
        ok: false,
        message: `Anthropic API returned ${res.status}: ${shortErrorBody(body) || res.statusText}`,
      };
    }
    return { ok: true, message: `API key works with model ${model}.` };
  } catch (err) {
    return { ok: false, message: `Could not reach the Anthropic API: ${errorMessage(err)}` };
  }
}

/** Key via `GET /key` (no tokens spent) + model present in the tool-calling catalog. */
async function testOpenRouter(settings: Settings, fetchFn: typeof fetch) {
  if (!settings.openrouterApiKey) {
    return { ok: false, message: 'No OpenRouter API key stored. Paste one first.' };
  }
  const key = await checkOpenRouterKey(settings.openrouterApiKey, { fetch: fetchFn });
  if (!key.ok) return key;
  const model = resolveModel(settings);
  try {
    const models = await listToolModels({ fetch: fetchFn });
    if (!models.some((m) => m.id === model)) {
      return {
        ok: false,
        message: `The key works, but "${model}" is not an OpenRouter model with tool calling. Pick one from the list.`,
      };
    }
  } catch (err) {
    return { ok: true, message: `Key works (model list unavailable: ${errorMessage(err)}).` };
  }
  return { ok: true, message: `Key works; ${model} supports tool calling.` };
}

async function testSubscription(settings: Settings) {
  const cli = await getCliStatus(true);
  if (!cli.installed) {
    return {
      ok: false,
      message: 'The `claude` CLI was not found on the server PATH (needed for the subscription).',
    };
  }
  if (!cli.loggedIn) {
    return {
      ok: false,
      message: runningInDocker()
        ? `The \`claude\` CLI is not logged in. Run ${DOCKER_CLAUDE_LOGIN} on the host and try again.`
        : 'The `claude` CLI is not logged in on the server. Run `claude login` and try again.',
    };
  }

  const tmp = await mkdtemp(path.join(os.tmpdir(), 'codespar-settings-'));
  try {
    const host: ToolHost = {
      sessionId: 'settings-test',
      workspaceDir: path.join(tmp, 'workspace'),
      containerId: 'fake',
      backend: fakeBackend,
      mode: 'edit',
      emit: () => undefined,
      logEvent: async () => ({}),
      writeFile: async () => ({ size: 0 }),
      approvals: new ApprovalHub(),
    };
    const model = resolveModel(settings);
    const provider = createSubscriptionProvider({
      model: model === 'default' ? undefined : model,
      sessionDir: path.join(tmp, 'sessions'),
      cwd: tmp,
    });
    const result = await provider.streamTurn({
      prompt: 'Reply with exactly OK and nothing else.',
      system: 'Connectivity check. Do not use tools. Reply with exactly "OK".',
      model,
      host,
      signal: AbortSignal.timeout(60_000),
    });
    const reply = result.text.trim().slice(0, 200);
    return {
      ok: true,
      message: `Claude subscription works${reply ? ` (reply: ${JSON.stringify(reply)})` : '.'}`,
    };
  } catch (err) {
    return { ok: false, message: `Subscription check failed: ${errorMessage(err)}` };
  } finally {
    await rm(tmp, { recursive: true, force: true }).catch(() => undefined);
  }
}

/**
 * `POST /api/settings/test`: really exercises the candidate configuration. Every message is
 * scrubbed of the keys before it leaves the server.
 */
export async function testSettings(
  settings: Settings,
  opts: { fetch?: typeof fetch } = {},
): Promise<SettingsTestResult> {
  const fetchFn = opts.fetch ?? globalThis.fetch;
  const mismatch = modelMismatch(settings.provider, resolveModel(settings));
  const result = mismatch
    ? { ok: false, message: mismatch }
    : settings.provider === 'anthropic-api'
      ? await testAnthropic(settings, fetchFn)
      : settings.provider === 'openrouter'
        ? await testOpenRouter(settings, fetchFn)
        : await testSubscription(settings);
  return SettingsTestResult.parse({ ok: result.ok, message: redactKeys(result.message, settings) });
}
