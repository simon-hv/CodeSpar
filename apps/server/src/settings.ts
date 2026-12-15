import { execFile } from 'node:child_process';
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  Settings,
  SettingsStatus,
  SettingsView,
  type LlmProviderKind,
  type SettingsTestRequest,
  type SettingsUpdate,
} from '@codespar/shared';
import { DOCKER_CLAUDE_LOGIN, runningInDocker } from './hostPaths.js';
import { REPO_ROOT } from './problems/loader.js';

/**
 * `data/settings.json` (gitignored, mode 600, SPEC §6). SERVER-SIDE ONLY: it may hold the
 * Anthropic and OpenRouter keys. The agent, the coach, the debrief and the generator all read
 * it through this module; the browser only gets `settingsView` / `settingsStatus`.
 */

const execFileAsync = promisify(execFile);

export const DEFAULT_ANTHROPIC_MODEL = 'claude-sonnet-5';
export const DEFAULT_OPENROUTER_MODEL = 'anthropic/claude-sonnet-5.5';

export function defaultDataDir(): string {
  return path.resolve(process.env.MOCK_CODING_DATA_DIR ?? path.join(REPO_ROOT, 'data'));
}

export function settingsPath(dataDir = defaultDataDir()): string {
  return path.join(dataDir, 'settings.json');
}

/**
 * The agent panel used to write `subscription` / `api-key` + `apiKey`; map that file onto the
 * shared schema (it is rewritten in the new shape on the next save).
 */
function migrateLegacy(raw: unknown): unknown {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return raw;
  const obj = { ...(raw as Record<string, unknown>) };
  if (obj.provider === 'subscription') obj.provider = 'claude-subscription';
  if (obj.provider === 'api-key') obj.provider = 'anthropic-api';
  if (typeof obj.apiKey === 'string') {
    if (obj.apiKey && obj.anthropicApiKey === undefined) obj.anthropicApiKey = obj.apiKey;
    delete obj.apiKey;
  }
  for (const key of ['anthropicApiKey', 'openrouterApiKey', 'model'] as const) {
    if (obj[key] === '') delete obj[key];
  }
  return obj;
}

/**
 * Missing file → defaults (Claude subscription, CLI default model). A corrupt or invalid file
 * also falls back to the defaults (with a warning that names fields only, never values: the
 * file may contain a key) instead of taking the whole server down.
 */
export async function loadSettings(dataDir = defaultDataDir()): Promise<Settings> {
  let raw: string;
  try {
    raw = await readFile(settingsPath(dataDir), 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return Settings.parse({});
    throw err;
  }
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    console.warn('[settings] data/settings.json is not valid JSON, using defaults');
    return Settings.parse({});
  }
  const parsed = Settings.safeParse(migrateLegacy(json));
  if (!parsed.success) {
    console.warn(
      '[settings] data/settings.json is invalid, using defaults:',
      parsed.error.issues.map((issue) => issue.path.join('.') || '(root)').join(', '),
    );
    return Settings.parse({});
  }
  return parsed.data;
}

/** Atomic write with mode 600 (temp file in the same directory, then rename). */
export async function saveSettings(dataDir: string, settings: Settings): Promise<void> {
  const parsed = Settings.safeParse(settings);
  if (!parsed.success) {
    throw new Error(
      `invalid settings: ${parsed.error.issues.map((i) => i.path.join('.')).join(', ')}`,
    );
  }
  const s = parsed.data;
  const clean: Settings = {
    provider: s.provider,
    ...(s.model ? { model: s.model } : {}),
    ...(s.anthropicApiKey ? { anthropicApiKey: s.anthropicApiKey } : {}),
    ...(s.openrouterApiKey ? { openrouterApiKey: s.openrouterApiKey } : {}),
  };
  await mkdir(dataDir, { recursive: true, mode: 0o700 });
  const file = settingsPath(dataDir);
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tmp, `${JSON.stringify(clean, null, 2)}\n`, { mode: 0o600 });
  await chmod(tmp, 0o600);
  await rename(tmp, file);
  await chmod(file, 0o600).catch(() => undefined);
}

// ---------------------------------------------------------------- models

/** The stored model, `default` when unset. */
export function storedModel(settings: Settings): string {
  return settings.model?.trim() || 'default';
}

/**
 * The model that will actually run. `default` resolves per provider; for the subscription it
 * stays `default` (the `claude` CLI picks).
 */
export function resolveModel(settings: Settings): string {
  const model = storedModel(settings);
  if (model !== 'default') return model;
  if (settings.provider === 'anthropic-api') return DEFAULT_ANTHROPIC_MODEL;
  if (settings.provider === 'openrouter') return DEFAULT_OPENROUTER_MODEL;
  return 'default';
}

/** Cheap shape check: OpenRouter ids are `vendor/model`, Anthropic ids never contain `/`. */
export function modelMismatch(provider: LlmProviderKind, model: string): string | undefined {
  if (model === 'default') return undefined;
  if (provider === 'openrouter' && !model.includes('/')) {
    return `"${model}" is not an OpenRouter model id (expected vendor/model). Pick one in Settings.`;
  }
  if (provider !== 'openrouter' && model.includes('/')) {
    return `"${model}" looks like an OpenRouter model id, not a Claude model. Pick one in Settings.`;
  }
  return undefined;
}

// ---------------------------------------------------------------- claude CLI

export interface CliStatus {
  installed: boolean;
  loggedIn: boolean;
  version?: string;
}

let cliCache: { at: number; value: CliStatus } | undefined;
const CLI_CACHE_MS = 60_000;

/** Checks the `claude` CLI on the host (subscription provider). Never prints credentials. */
export async function getCliStatus(force = false): Promise<CliStatus> {
  const now = Date.now();
  if (!force && cliCache && now - cliCache.at < CLI_CACHE_MS) return cliCache.value;
  const value = await probeCli();
  cliCache = { at: now, value };
  return value;
}

async function probeCli(): Promise<CliStatus> {
  try {
    const { stdout } = await execFileAsync('claude', ['--version'], { timeout: 5_000 });
    const version = stdout.trim().split('\n')[0]?.slice(0, 120);
    let loggedIn = false;
    try {
      const { stdout: auth } = await execFileAsync('claude', ['auth', 'status'], {
        timeout: 5_000,
      });
      // Only the boolean is kept: the output also has the account email/org.
      loggedIn = (JSON.parse(auth) as { loggedIn?: unknown }).loggedIn === true;
    } catch {
      loggedIn = false;
    }
    return { installed: true, loggedIn, version };
  } catch {
    return { installed: false, loggedIn: false };
  }
}

// ---------------------------------------------------------------- browser-facing projections

/** `GET /api/settings`: keys are reduced to booleans. */
export function settingsView(settings: Settings, cli: CliStatus): SettingsView {
  return SettingsView.parse({
    provider: settings.provider,
    model: storedModel(settings),
    hasAnthropicApiKey: Boolean(settings.anthropicApiKey),
    hasOpenrouterApiKey: Boolean(settings.openrouterApiKey),
    cliAvailable: cli.installed && cli.loggedIn,
  });
}

/**
 * `GET /api/settings/status`: can the configured provider run? No model call. Without `cli`
 * the subscription's CLI login is not checked (callers that only need the key/model check).
 */
export function settingsStatus(settings: Settings, cli?: CliStatus): SettingsStatus {
  const provider = settings.provider;
  const model = resolveModel(settings);
  const notReady = (reason: string) =>
    SettingsStatus.parse({ provider, model, ready: false, reason });

  if (provider === 'claude-subscription') {
    if (cli && !cli.installed) {
      return notReady(
        'The `claude` CLI is not installed on the server. Install it and run `claude login`, or pick an API provider in Settings.',
      );
    }
    if (cli && !cli.loggedIn) {
      return notReady(
        runningInDocker()
          ? `The \`claude\` CLI is not logged in. Run ${DOCKER_CLAUDE_LOGIN} on the host, or pick an API provider in Settings.`
          : 'The `claude` CLI is not logged in on the server. Run `claude login` there, or pick an API provider in Settings.',
      );
    }
  } else if (provider === 'anthropic-api' && !settings.anthropicApiKey) {
    return notReady('No Anthropic API key configured. Add one in Settings.');
  } else if (provider === 'openrouter' && !settings.openrouterApiKey) {
    return notReady('No OpenRouter API key configured. Add one in Settings.');
  }
  const mismatch = modelMismatch(provider, model);
  if (mismatch) return notReady(mismatch);
  return SettingsStatus.parse({ provider, model, ready: true });
}

/** Throws the user-facing reason when the provider cannot run (generator pre-flight). */
export async function requireReady(settings: Settings, cli?: CliStatus): Promise<void> {
  const status = settingsStatus(settings, cli ?? (await getCliStatus()));
  if (!status.ready) throw new ProviderNotReadyError(status.reason ?? 'Provider not ready.');
}

export class ProviderNotReadyError extends Error {
  override readonly name = 'ProviderNotReadyError';
}

// ---------------------------------------------------------------- writes

function mergeKey(current: string | undefined, input: string | undefined): string | undefined {
  if (input === undefined) return current; // omitted → keep
  return input.trim() || undefined; // "" → remove, value → replace
}

/** Merge a `PUT /api/settings` body onto the stored settings (keys: keep / remove / replace). */
export function applySettingsUpdate(current: Settings, update: SettingsUpdate): Settings {
  const anthropicApiKey = mergeKey(current.anthropicApiKey, update.anthropicApiKey);
  const openrouterApiKey = mergeKey(current.openrouterApiKey, update.openrouterApiKey);
  return {
    provider: update.provider,
    model: update.model,
    ...(anthropicApiKey ? { anthropicApiKey } : {}),
    ...(openrouterApiKey ? { openrouterApiKey } : {}),
  };
}

/** The candidate configuration of `POST /api/settings/test` (never persisted). */
export function applyTestRequest(current: Settings, req: SettingsTestRequest): Settings {
  const anthropicApiKey = mergeKey(current.anthropicApiKey, req.anthropicApiKey);
  const openrouterApiKey = mergeKey(current.openrouterApiKey, req.openrouterApiKey);
  return {
    provider: req.provider ?? current.provider,
    model: req.model ?? storedModel(current),
    ...(anthropicApiKey ? { anthropicApiKey } : {}),
    ...(openrouterApiKey ? { openrouterApiKey } : {}),
  };
}

/** Removes every stored key from a message before it reaches a log or the browser. */
export function redactKeys(text: string, settings: Settings): string {
  let out = text;
  for (const key of [settings.anthropicApiKey, settings.openrouterApiKey]) {
    if (key && key.length >= 8) out = out.split(key).join('[redacted]');
  }
  return out;
}
