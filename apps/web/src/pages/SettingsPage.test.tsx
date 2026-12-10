import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type {
  AnthropicProviderKind,
  OpenRouterModelsResponse,
  ProviderModelsResponse,
  SessionListResponse,
  SettingsStatus,
  SettingsTestRequest,
  SettingsTestResult,
  SettingsUpdate,
  SettingsView,
} from '@mock-coding/shared';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GeneratePage } from '../generate/GeneratePage';
import { SettingsPage } from './SettingsPage';

const mocks = vi.hoisted(() => ({
  sessions: vi.fn<() => Promise<SessionListResponse>>(),
  settings: vi.fn<() => Promise<SettingsView>>(),
  saveSettings: vi.fn<(input: SettingsUpdate) => Promise<SettingsView>>(),
  testSettings: vi.fn<(input: SettingsTestRequest) => Promise<SettingsTestResult>>(),
  settingsStatus: vi.fn<() => Promise<SettingsStatus>>(),
  openrouterModels: vi.fn<() => Promise<OpenRouterModelsResponse>>(),
  providerModels:
    vi.fn<
      (provider: AnthropicProviderKind, refresh?: boolean) => Promise<ProviderModelsResponse>
    >(),
}));

vi.mock('../lib/api', () => ({ api: mocks }));

const renderWithClient = (ui: ReactElement) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
};

const view = (over: Partial<SettingsView> = {}): SettingsView => ({
  provider: 'claude-subscription',
  model: 'default',
  hasAnthropicApiKey: false,
  hasOpenrouterApiKey: false,
  cliAvailable: true,
  ...over,
});

beforeEach(() => {
  mocks.sessions.mockResolvedValue({ sessions: [] });
  mocks.settings.mockResolvedValue(view());
  mocks.settingsStatus.mockResolvedValue({
    provider: 'claude-subscription',
    model: 'default',
    ready: true,
  });
  mocks.providerModels.mockImplementation((provider) =>
    Promise.resolve(
      provider === 'claude-subscription'
        ? {
            provider,
            source: 'live',
            defaultLabel: 'Opus 9',
            models: [
              { id: 'opus', displayName: 'Opus 9', description: '→ claude-opus-9 · Complex work' },
              { id: 'claude-sonnet-8', displayName: 'Sonnet 8' },
            ],
          }
        : {
            provider,
            source: 'fallback',
            defaultLabel: 'claude-sonnet-5',
            error: 'No Anthropic API key stored: save one to list its models.',
            models: [{ id: 'claude-sonnet-5', displayName: 'Claude Sonnet 5' }],
          },
    ),
  );
  mocks.openrouterModels.mockResolvedValue({
    models: [
      { id: 'anthropic/claude-sonnet-5.5', name: 'Anthropic: Claude Sonnet 5.5' },
      {
        id: 'openai/gpt-5.6-luna',
        name: 'OpenAI: GPT-5.6 Luna',
        contextLength: 400000,
        promptPricePerM: 1.25,
        completionPricePerM: 10,
      },
    ],
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('SettingsPage', () => {
  it('shows the active provider and a gear link in the activity bar', async () => {
    renderWithClient(<SettingsPage />);
    const gear = screen.getByRole('link', { name: 'Settings' });
    expect(gear.getAttribute('aria-current')).toBe('page');
    expect(gear.getAttribute('href')).toBe('/settings');
    expect((await screen.findByTestId('provider-label')).textContent).toBe(
      'claude-subscription · default',
    );
    expect(await screen.findByRole('radio', { name: /Claude subscription/ })).toHaveProperty(
      'checked',
      true,
    );
  });

  it('picks an OpenRouter tool model and saves the key write-only', async () => {
    mocks.saveSettings.mockResolvedValue(
      view({ provider: 'openrouter', model: 'openai/gpt-5.6-luna', hasOpenrouterApiKey: true }),
    );
    renderWithClient(<SettingsPage />);
    fireEvent.click(await screen.findByRole('radio', { name: /OpenRouter/ }));

    const list = await screen.findByRole('listbox', { name: /OpenRouter models/ });
    const option = await within(list).findByRole('option', { name: /openai\/gpt-5\.6-luna/ });
    expect(option.textContent).toContain('400k ctx');
    fireEvent.click(option);
    expect(screen.getByTestId('openrouter-selected').textContent).toBe('openai/gpt-5.6-luna');

    const key = screen.getByLabelText('OpenRouter API key');
    expect((key as HTMLInputElement).type).toBe('password');
    expect((key as HTMLInputElement).value).toBe('');
    fireEvent.change(key, { target: { value: 'sk-or-v1-typed' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(mocks.saveSettings).toHaveBeenCalled());
    expect(mocks.saveSettings.mock.calls[0]?.[0]).toEqual({
      provider: 'openrouter',
      model: 'openai/gpt-5.6-luna',
      openrouterApiKey: 'sk-or-v1-typed',
    });
    // The field is cleared after saving; only "Key stored." remains.
    await screen.findByText('Key stored.');
    expect((screen.getByLabelText('OpenRouter API key') as HTMLInputElement).value).toBe('');
  });

  it('does not send a key that was not typed', async () => {
    mocks.settings.mockResolvedValue(view({ provider: 'anthropic-api', hasAnthropicApiKey: true }));
    mocks.saveSettings.mockResolvedValue(
      view({ provider: 'anthropic-api', model: 'claude-sonnet-5', hasAnthropicApiKey: true }),
    );
    renderWithClient(<SettingsPage />);
    const model = await screen.findByLabelText('Model');
    await screen.findByRole('option', { name: /Claude Sonnet 5/ });
    expect((await screen.findByTestId('models-fallback')).textContent).toContain(
      'No Anthropic API key stored',
    );
    fireEvent.change(model, { target: { value: 'claude-sonnet-5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mocks.saveSettings).toHaveBeenCalled());
    expect(mocks.saveSettings.mock.calls[0]?.[0]).toEqual({
      provider: 'anthropic-api',
      model: 'claude-sonnet-5',
    });
  });

  it('subscription: dropdown of the CLI models, with an "Other…" free-text escape', async () => {
    mocks.saveSettings.mockResolvedValue(view({ model: 'claude-fable-1' }));
    renderWithClient(<SettingsPage />);
    const model = (await screen.findByLabelText('Model')) as HTMLSelectElement;
    expect(mocks.providerModels).toHaveBeenCalledWith('claude-subscription');
    await screen.findByRole('option', { name: 'Opus 9 — opus' });
    expect(
      within(model)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['default — Opus 9', 'Opus 9 — opus', 'Sonnet 8 — claude-sonnet-8', 'Other…']);
    expect(model.value).toBe('default');

    fireEvent.change(model, { target: { value: 'opus' } });
    expect(screen.getByTestId('model-description').textContent).toContain('claude-opus-9');
    expect(screen.queryByLabelText('Custom model id')).toBeNull();

    fireEvent.change(model, { target: { value: '__other__' } });
    const custom = screen.getByLabelText('Custom model id');
    fireEvent.change(custom, { target: { value: 'claude-fable-1' } });
    expect(model.value).toBe('__other__');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mocks.saveSettings).toHaveBeenCalled());
    expect(mocks.saveSettings.mock.calls[0]?.[0]).toEqual({
      provider: 'claude-subscription',
      model: 'claude-fable-1',
    });
  });

  it('subscription: a stored model outside the list shows under "Other…"', async () => {
    mocks.settings.mockResolvedValue(view({ model: 'claude-custom-7' }));
    renderWithClient(<SettingsPage />);
    await screen.findByRole('option', { name: 'Opus 9 — opus' });
    await waitFor(() =>
      expect((screen.getByLabelText('Model') as HTMLSelectElement).value).toBe('__other__'),
    );
    expect((screen.getByLabelText('Custom model id') as HTMLInputElement).value).toBe(
      'claude-custom-7',
    );
  });
});

describe('GeneratePage provider gate', () => {
  it('shows the provider and enables Generate when ready', async () => {
    renderWithClient(<GeneratePage />);
    expect((await screen.findByTestId('provider-label')).textContent).toBe(
      'claude-subscription · default',
    );
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Generate' })).toHaveProperty('disabled', false),
    );
  });

  it('disables Generate with the reason when the provider is not usable', async () => {
    mocks.settingsStatus.mockResolvedValue({
      provider: 'openrouter',
      model: 'anthropic/claude-sonnet-5.5',
      ready: false,
      reason: 'No OpenRouter API key configured. Add one in Settings.',
    });
    renderWithClient(<GeneratePage />);
    expect(await screen.findByText(/No OpenRouter API key configured/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Generate' })).toHaveProperty('disabled', true);
    expect(screen.getByRole('link', { name: 'Open Settings' }).getAttribute('href')).toBe(
      '/settings',
    );
  });
});
