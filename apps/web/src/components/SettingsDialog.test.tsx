import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { OpenRouterModelsResponse, SettingsStatus, SettingsView } from '@mock-coding/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SettingsDialog } from './SettingsDialog';

const mocks = vi.hoisted(() => ({
  settings: vi.fn<() => Promise<SettingsView>>(),
  settingsStatus: vi.fn<() => Promise<SettingsStatus>>(),
  openrouterModels: vi.fn<() => Promise<OpenRouterModelsResponse>>(),
}));

vi.mock('../lib/api', () => ({ api: mocks }));

const view: SettingsView = {
  provider: 'claude-subscription',
  model: 'default',
  hasAnthropicApiKey: false,
  hasOpenrouterApiKey: false,
  cliAvailable: true,
};

const renderDialog = (onClose = vi.fn()) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <SettingsDialog onClose={onClose} />
    </QueryClientProvider>,
  );
  return { onClose };
};

beforeEach(() => {
  // jsdom has no modal <dialog> support.
  HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) {
    this.removeAttribute('open');
  };
  mocks.settingsStatus.mockResolvedValue({
    provider: 'claude-subscription',
    model: 'default',
    ready: true,
  });
  mocks.openrouterModels.mockResolvedValue({ models: [] });
});

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

describe('SettingsDialog', () => {
  it('fetches the settings itself when opened (no preloaded data needed)', async () => {
    let resolve!: (v: SettingsView) => void;
    mocks.settings.mockReturnValue(new Promise((r) => (resolve = r)));
    renderDialog();

    expect(screen.getByText('Loading settings…')).toBeTruthy();
    expect(mocks.settings).toHaveBeenCalledTimes(1);

    resolve(view);
    await waitFor(() => expect(screen.queryByText('Loading settings…')).toBeNull());
    expect(screen.getByText('Claude subscription')).toBeTruthy();
  });

  it('shows the load error with a Retry that reloads the form', async () => {
    mocks.settings.mockRejectedValueOnce(new Error('Server unreachable'));
    mocks.settings.mockResolvedValueOnce(view);
    renderDialog();

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Server unreachable');
    expect(screen.queryByText('Loading settings…')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.getByText('Claude subscription')).toBeTruthy());
    expect(mocks.settings).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('closes from the Close button', () => {
    mocks.settings.mockReturnValue(new Promise(() => {}));
    const { onClose } = renderDialog();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalled();
  });
});
