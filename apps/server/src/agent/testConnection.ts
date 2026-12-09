import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { AgentSettingsTestResult, type AgentSettings } from '@mock-coding/shared';
import { DEFAULT_API_MODEL } from './provider.js';
import { createSubscriptionProvider } from './subscription.js';
import { ApprovalHub, type ToolHost } from './tools.js';
import type { ContainerBackend } from '../sessions/backend.js';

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

async function testApiKey(settings: AgentSettings): Promise<AgentSettingsTestResult> {
  if (!settings.apiKey)
    return { ok: false, message: 'No API key stored. Paste one in Settings first.' };
  const model = settings.model === 'default' ? DEFAULT_API_MODEL : settings.model;
  try {
    const res = await fetch(ANTHROPIC_API_URL, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': settings.apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model,
        max_tokens: 1,
        messages: [{ role: 'user', content: 'OK' }],
      }),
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

async function testSubscription(settings: AgentSettings): Promise<AgentSettingsTestResult> {
  // Imported lazily so the CLI probe error is the only failure mode here.
  const { getCliStatus } = await import('./settings.js');
  const cli = await getCliStatus(true);
  if (!cli.installed)
    return {
      ok: false,
      message:
        'The `claude` CLI was not found on the host PATH (needed for the subscription provider).',
    };
  if (!cli.loggedIn)
    return {
      ok: false,
      message:
        'The `claude` CLI is not logged in on this machine. Run `claude login` and try again.',
    };

  const tmp = await mkdtemp(path.join(os.tmpdir(), 'mock-coding-settings-'));
  try {
    const workspace = path.join(tmp, 'workspace');
    const host: ToolHost = {
      sessionId: 'settings-test',
      workspaceDir: workspace,
      containerId: 'fake',
      backend: fakeBackend,
      mode: 'edit',
      emit: () => undefined,
      logEvent: async () => ({}),
      writeFile: async () => ({ size: 0 }),
      approvals: new ApprovalHub(),
    };
    const provider = createSubscriptionProvider({
      model: settings.model === 'default' ? undefined : settings.model,
      sessionDir: path.join(tmp, 'sessions'),
      cwd: tmp,
    });
    const result = await provider.streamTurn({
      prompt: 'Reply with exactly OK and nothing else.',
      system: 'Connectivity check. Do not use tools. Reply with exactly "OK".',
      model: settings.model,
      host,
      signal: new AbortController().signal,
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

export async function testAgentConnection(
  settings: AgentSettings,
): Promise<AgentSettingsTestResult> {
  const result =
    settings.provider === 'api-key' ? await testApiKey(settings) : await testSubscription(settings);
  return AgentSettingsTestResult.parse(result);
}
