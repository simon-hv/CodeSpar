import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AgentSettingsView, type AgentSettings } from '@mock-coding/shared';
import {
  getCliStatus,
  loadSettings,
  maskApiKey,
  saveSettings,
  settingsPath,
  settingsView,
} from './settings.js';

let tmp: string;
let dataDir: string;

beforeAll(async () => {
  tmp = await mkdtemp(path.join(tmpdir(), 'mock-coding-settings-'));
  dataDir = path.join(tmp, 'data');
  await mkdir(dataDir, { recursive: true });
});

afterAll(async () => {
  await rm(tmp, { recursive: true, force: true });
});

const KEY = 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz123456';

describe('settings file', () => {
  it('defaults to the Claude subscription and creates no file', async () => {
    const settings = await loadSettings(path.join(tmp, 'empty'));
    expect(settings.provider).toBe('subscription');
    expect(settings.model).toBe('default');
    expect(settings.apiKey).toBeUndefined();
  });

  it('round-trips and writes the file with mode 600', async () => {
    const settings: AgentSettings = { provider: 'api-key', model: 'claude-sonnet-5', apiKey: KEY };
    await saveSettings(dataDir, settings);
    const raw = await loadSettings(dataDir);
    expect(raw).toEqual(settings);
    const file = settingsPath(dataDir);
    expect((await stat(file)).mode & 0o777).toBe(0o600);
  });

  it('masks the key but never returns it in the view', async () => {
    await saveSettings(dataDir, { provider: 'api-key', model: 'default', apiKey: KEY });
    const view = AgentSettingsView.parse(
      settingsView(await loadSettings(dataDir), { installed: true, loggedIn: true }),
    );
    expect(view.hasApiKey).toBe(true);
    expect(view.apiKeyMasked).toContain(KEY.slice(-4));
    expect(JSON.stringify(view)).not.toContain(KEY);
    expect('apiKey' in view).toBe(false);
  });

  it('removes the key when saving an empty one', async () => {
    await saveSettings(dataDir, { provider: 'api-key', model: 'default', apiKey: KEY });
    await saveSettings(dataDir, { provider: 'api-key', model: 'default', apiKey: '' });
    const raw = await loadSettings(dataDir);
    expect(raw.apiKey).toBeUndefined();
    expect(settingsPath(dataDir)).toBeTruthy();
  });

  it('falls back to defaults for missing/invalid files', async () => {
    const bad = path.join(tmp, 'bad');
    await mkdir(bad, { recursive: true });
    await writeFile(settingsPath(bad), '{ not json', 'utf8');
    expect(await loadSettings(bad)).toMatchObject({ provider: 'subscription', model: 'default' });

    const wrongProvider = path.join(tmp, 'wrong-provider');
    await mkdir(wrongProvider, { recursive: true });
    await writeFile(
      settingsPath(wrongProvider),
      JSON.stringify({ provider: 'openai', model: 'gpt-4' }),
      'utf8',
    );
    expect(await loadSettings(wrongProvider)).toMatchObject({ provider: 'subscription' });
  });

  it('masks short and long keys predictably', () => {
    expect(maskApiKey(undefined)).toBeUndefined();
    expect(maskApiKey('short')).toBe('••••');
    expect(maskApiKey(KEY)).toContain(KEY.slice(0, 12));
    expect(maskApiKey(KEY)).toContain(KEY.slice(-4));
    expect(maskApiKey(KEY)).not.toBe(KEY);
  });

  it('reports the CLI without leaking its output', async () => {
    const cli = await getCliStatus(true);
    expect(typeof cli.installed).toBe('boolean');
    expect(typeof cli.loggedIn).toBe('boolean');
    // The version is not a secret but is not part of the client view either.
    expect(settingsView({ provider: 'subscription', model: 'default' }, cli).cliAvailable).toBe(
      cli.installed && cli.loggedIn,
    );
  });
});
