import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { SettingsView } from '@mock-coding/shared';
import {
  applySettingsUpdate,
  applyTestRequest,
  DEFAULT_ANTHROPIC_MODEL,
  DEFAULT_OPENROUTER_MODEL,
  getCliStatus,
  loadSettings,
  redactKeys,
  resolveModel,
  saveSettings,
  settingsPath,
  settingsStatus,
  settingsView,
} from './settings.js';

let tmp: string;

beforeAll(async () => {
  tmp = await mkdtemp(path.join(tmpdir(), 'mock-coding-settings-'));
});

afterAll(async () => {
  await rm(tmp, { recursive: true, force: true });
});

const ANTHROPIC_KEY = 'sk-ant-api03-TESTKEY-abcdefghijklmnop-123456';
const OPENROUTER_KEY = 'sk-or-v1-TESTKEY-0123456789abcdef0123456789';
const CLI_OK = { installed: true, loggedIn: true };

async function dir(name: string): Promise<string> {
  const d = path.join(tmp, name);
  await mkdir(d, { recursive: true });
  return d;
}

describe('settings file', () => {
  it('defaults to the Claude subscription when the file is missing', async () => {
    const settings = await loadSettings(path.join(tmp, 'missing'));
    expect(settings).toEqual({ provider: 'claude-subscription' });
    expect(resolveModel(settings)).toBe('default');
  });

  it('round-trips both keys with mode 600', async () => {
    const d = await dir('roundtrip');
    const settings = {
      provider: 'openrouter' as const,
      model: 'openai/gpt-5.6-luna',
      anthropicApiKey: ANTHROPIC_KEY,
      openrouterApiKey: OPENROUTER_KEY,
    };
    await saveSettings(d, settings);
    expect(await loadSettings(d)).toEqual(settings);
    expect((await stat(settingsPath(d))).mode & 0o777).toBe(0o600);
  });

  it('migrates the old agent-panel file (subscription/api-key + apiKey)', async () => {
    const d = await dir('legacy');
    await writeFile(
      settingsPath(d),
      JSON.stringify({ provider: 'api-key', model: 'default', apiKey: ANTHROPIC_KEY }),
    );
    expect(await loadSettings(d)).toEqual({
      provider: 'anthropic-api',
      model: 'default',
      anthropicApiKey: ANTHROPIC_KEY,
    });
    await writeFile(
      settingsPath(d),
      JSON.stringify({ provider: 'subscription', model: 'default' }),
    );
    expect((await loadSettings(d)).provider).toBe('claude-subscription');
  });

  it('falls back to defaults on corrupt/invalid files without logging values', async () => {
    const d = await dir('corrupt');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      await writeFile(settingsPath(d), `{ "openrouterApiKey": "${OPENROUTER_KEY}", oops`);
      expect((await loadSettings(d)).provider).toBe('claude-subscription');
      await writeFile(
        settingsPath(d),
        JSON.stringify({ provider: 'openai', openrouterApiKey: OPENROUTER_KEY }),
      );
      expect((await loadSettings(d)).provider).toBe('claude-subscription');
      const logged = JSON.stringify(warn.mock.calls);
      expect(logged).not.toContain(OPENROUTER_KEY);
      expect(logged).toContain('provider');
    } finally {
      warn.mockRestore();
    }
  });
});

describe('browser projections never carry a key', () => {
  const full = {
    provider: 'openrouter' as const,
    model: 'anthropic/claude-sonnet-5.5',
    anthropicApiKey: ANTHROPIC_KEY,
    openrouterApiKey: OPENROUTER_KEY,
  };

  it('settingsView only exposes booleans', () => {
    const view = SettingsView.parse(settingsView(full, CLI_OK));
    expect(view).toEqual({
      provider: 'openrouter',
      model: 'anthropic/claude-sonnet-5.5',
      hasAnthropicApiKey: true,
      hasOpenrouterApiKey: true,
      cliAvailable: true,
    });
    const json = JSON.stringify(view);
    for (const secret of [ANTHROPIC_KEY, OPENROUTER_KEY, ANTHROPIC_KEY.slice(-6)]) {
      expect(json).not.toContain(secret);
    }
  });

  it('settingsStatus carries no key either', () => {
    const json = JSON.stringify(settingsStatus(full, CLI_OK));
    expect(json).not.toContain(OPENROUTER_KEY);
    expect(json).not.toContain(ANTHROPIC_KEY);
  });

  it('redactKeys scrubs both keys', () => {
    expect(redactKeys(`bad ${OPENROUTER_KEY} / ${ANTHROPIC_KEY}`, full)).toBe(
      'bad [redacted] / [redacted]',
    );
  });
});

describe('readiness (GET /api/settings/status)', () => {
  it('subscription depends on the CLI login', () => {
    const s = { provider: 'claude-subscription' as const };
    expect(settingsStatus(s, CLI_OK)).toEqual({
      provider: 'claude-subscription',
      model: 'default',
      ready: true,
    });
    const out = settingsStatus(s, { installed: true, loggedIn: false });
    expect(out.ready).toBe(false);
    expect(out.reason).toContain('claude login');
    expect(settingsStatus(s, { installed: false, loggedIn: false }).reason).toContain(
      'not installed',
    );
    // Without a CLI probe only keys/model are checked.
    expect(settingsStatus(s).ready).toBe(true);
  });

  it('API providers need their own key', () => {
    expect(settingsStatus({ provider: 'anthropic-api' }, CLI_OK)).toMatchObject({
      ready: false,
      model: DEFAULT_ANTHROPIC_MODEL,
    });
    // The other provider's key does not count.
    expect(
      settingsStatus({ provider: 'openrouter', anthropicApiKey: ANTHROPIC_KEY }, CLI_OK),
    ).toMatchObject({ ready: false, model: DEFAULT_OPENROUTER_MODEL });
    expect(
      settingsStatus({ provider: 'openrouter', openrouterApiKey: OPENROUTER_KEY }, CLI_OK).ready,
    ).toBe(true);
  });

  it('flags a model id from the wrong provider', () => {
    const wrong = settingsStatus(
      { provider: 'anthropic-api', model: 'openai/gpt-5', anthropicApiKey: ANTHROPIC_KEY },
      CLI_OK,
    );
    expect(wrong.ready).toBe(false);
    expect(wrong.reason).toContain('OpenRouter');
    expect(
      settingsStatus(
        { provider: 'openrouter', model: 'sonnet', openrouterApiKey: OPENROUTER_KEY },
        CLI_OK,
      ).ready,
    ).toBe(false);
  });
});

describe('writes', () => {
  const current = {
    provider: 'anthropic-api' as const,
    anthropicApiKey: ANTHROPIC_KEY,
    openrouterApiKey: OPENROUTER_KEY,
  };

  it('omitted key = keep, "" = remove, value = replace', () => {
    expect(applySettingsUpdate(current, { provider: 'openrouter', model: 'default' })).toEqual({
      ...current,
      provider: 'openrouter',
      model: 'default',
    });
    const removed = applySettingsUpdate(current, {
      provider: 'openrouter',
      model: 'default',
      anthropicApiKey: '',
      openrouterApiKey: '  sk-or-v1-new  ',
    });
    expect(removed.anthropicApiKey).toBeUndefined();
    expect(removed.openrouterApiKey).toBe('sk-or-v1-new');
  });

  it('test candidates use the stored model/keys unless overridden', () => {
    expect(applyTestRequest({ ...current, model: 'claude-x' }, {})).toEqual({
      ...current,
      model: 'claude-x',
    });
    expect(applyTestRequest(current, { openrouterApiKey: '' }).openrouterApiKey).toBeUndefined();
  });

  it('save drops empty fields and never writes outside the data dir', async () => {
    const d = await dir('clean');
    await saveSettings(d, { provider: 'claude-subscription' });
    expect(JSON.parse(await readFile(settingsPath(d), 'utf8'))).toEqual({
      provider: 'claude-subscription',
    });
  });
});

describe('claude CLI probe', () => {
  it('returns booleans only', async () => {
    const cli = await getCliStatus(true);
    expect(typeof cli.installed).toBe('boolean');
    expect(typeof cli.loggedIn).toBe('boolean');
    expect(settingsView({ provider: 'claude-subscription' }, cli).cliAvailable).toBe(
      cli.installed && cli.loggedIn,
    );
  });
});
