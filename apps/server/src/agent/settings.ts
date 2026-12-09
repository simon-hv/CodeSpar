import { execFile } from 'node:child_process';
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { AgentSettings, AgentSettingsView, type AgentProviderId } from '@mock-coding/shared';

const execFileAsync = promisify(execFile);

export const DEFAULT_SETTINGS: AgentSettings = {
  provider: 'subscription',
  model: 'default',
};

export function settingsPath(dataDir: string): string {
  return path.join(dataDir, 'settings.json');
}

/**
 * Load `data/settings.json` (mode 600). A missing file means "use the Claude subscription and
 * the CLI default model"; a corrupt file is reported and replaced by the defaults on the next
 * save rather than crashing the server.
 */
export async function loadSettings(dataDir: string): Promise<AgentSettings> {
  const file = settingsPath(dataDir);
  let raw: string;
  try {
    raw = await readFile(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { ...DEFAULT_SETTINGS };
    throw err;
  }
  try {
    const parsed = AgentSettings.safeParse(JSON.parse(raw));
    if (!parsed.success) {
      console.warn(
        '[settings] data/settings.json is invalid, using defaults:',
        parsed.error.issues,
      );
      return { ...DEFAULT_SETTINGS };
    }
    return parsed.data;
  } catch {
    console.warn('[settings] data/settings.json is not valid JSON, using defaults');
    return { ...DEFAULT_SETTINGS };
  }
}

/** Atomic write with mode 600: temp file in the same directory, fsync-ish rename. */
export async function saveSettings(dataDir: string, settings: AgentSettings): Promise<void> {
  const parsed = AgentSettings.safeParse(settings);
  if (!parsed.success)
    throw new Error(`invalid settings: ${parsed.error.issues[0]?.message ?? 'unknown'}`);
  const clean: AgentSettings = {
    provider: parsed.data.provider,
    model: parsed.data.model,
    ...(parsed.data.apiKey ? { apiKey: parsed.data.apiKey } : {}),
  };
  await mkdir(dataDir, { recursive: true, mode: 0o700 });
  const file = settingsPath(dataDir);
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tmp, `${JSON.stringify(clean, null, 2)}\n`, { mode: 0o600 });
  await chmod(tmp, 0o600);
  await rename(tmp, file);
  await chmod(file, 0o600).catch(() => undefined);
}

/** `sk-ant-api03-••••…wxyz` — enough to recognise the key, never to reuse it. */
export function maskApiKey(key: string | undefined): string | undefined {
  if (!key) return undefined;
  if (key.length <= 12) return '•'.repeat(4);
  const head = key.slice(0, 12);
  const tail = key.slice(-4);
  return `${head}${'•'.repeat(Math.max(4, Math.min(16, key.length - 16)))}${tail}`;
}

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
      const parsed = JSON.parse(auth) as { loggedIn?: unknown };
      loggedIn = parsed.loggedIn === true;
    } catch {
      // `auth status` unavailable/older CLI: the version existing is the best we have.
      loggedIn = false;
    }
    return { installed: true, loggedIn, version };
  } catch {
    return { installed: false, loggedIn: false };
  }
}

/** The shape of `GET /api/settings`: the key is reduced to a mask, never sent back. */
export function settingsView(settings: AgentSettings, cli: CliStatus): AgentSettingsView {
  return AgentSettingsView.parse({
    provider: settings.provider,
    model: settings.model,
    hasApiKey: Boolean(settings.apiKey),
    apiKeyMasked: maskApiKey(settings.apiKey),
    cliAvailable: cli.installed && cli.loggedIn,
  });
}

export function isApiKeyProvider(provider: AgentProviderId): boolean {
  return provider === 'api-key';
}
