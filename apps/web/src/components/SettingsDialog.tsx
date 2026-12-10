import type { AgentProviderId, AgentSettingsUpdate, AgentSettingsView } from '@mock-coding/shared';
import { useState } from 'react';
import { Dialog } from './Dialog';
import { api } from '../lib/api';

const PROVIDERS: { id: AgentProviderId; title: string; hint: string }[] = [
  {
    id: 'api-key',
    title: 'Anthropic API key',
    hint: 'Your own key, sent straight to the Messages API. Stored server-side, masked in the UI.',
  },
  {
    id: 'subscription',
    title: 'Claude subscription',
    hint: 'Uses the `claude` CLI login already present on this machine (no key). Runs the Agent SDK with our tools as an in-process MCP server.',
  },
];

const MODELS = [
  'default',
  'claude-sonnet-5',
  'claude-opus-4-5',
  'claude-sonnet-4-5',
  'claude-haiku-4-5',
];

interface Draft {
  provider: AgentProviderId;
  model: string;
  /** What the user typed; empty means "keep the stored key" (or no key). */
  apiKey: string;
  hasApiKey: boolean;
  masked?: string;
  cliAvailable: boolean;
}

function toDraft(view: AgentSettingsView): Draft {
  return {
    provider: view.provider,
    model: view.model,
    apiKey: '',
    hasApiKey: view.hasApiKey,
    masked: view.apiKeyMasked,
    cliAvailable: view.cliAvailable,
  };
}

interface SettingsDialogProps {
  settings: AgentSettingsView | null;
  /** Error from loading the settings (e.g. the server is unreachable). */
  error: string | null;
  onSaved: (view: AgentSettingsView) => void;
  onClose: () => void;
}

export function SettingsDialog({ settings, error, onSaved, onClose }: SettingsDialogProps) {
  const [draft, setDraft] = useState<Draft | null>(settings ? toDraft(settings) : null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const patchDraft = (fn: (draft: Draft) => Draft) => setDraft((prev) => (prev ? fn(prev) : prev));

  const save = async () => {
    if (!draft) return;
    setBusy(true);
    setActionError(null);
    setNotice(null);
    try {
      // An empty key field keeps the stored key; Remove is explicit about deleting it.
      const payload: AgentSettingsUpdate = {
        provider: draft.provider,
        model: draft.model,
        ...(draft.apiKey ? { apiKey: draft.apiKey } : {}),
      };
      const view = await api.saveSettings(payload);
      setDraft(toDraft(view));
      onSaved(view);
      setNotice('Settings saved. The key never leaves the server except to the provider API.');
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const removeKey = async () => {
    if (!draft?.hasApiKey) return;
    setBusy(true);
    setActionError(null);
    setNotice(null);
    try {
      const view = await api.saveSettings({
        provider: draft.provider,
        model: draft.model,
        apiKey: '',
      });
      setDraft(toDraft(view));
      onSaved(view);
      setNotice('Stored API key removed.');
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const test = async () => {
    if (!draft) return;
    setBusy(true);
    setActionError(null);
    setNotice(null);
    try {
      const result = await api.testSettings({
        provider: draft.provider,
        model: draft.model,
        ...(draft.apiKey ? { apiKey: draft.apiKey } : {}),
      });
      setNotice(result.ok ? `Test: ${result.message}` : `Test failed: ${result.message}`);
      if (!result.ok) setActionError(result.message);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      title="Settings — agent provider"
      onCancel={onClose}
      actions={
        <>
          <button type="button" className={neutral} onClick={onClose} disabled={busy}>
            Close
          </button>
          <button
            type="button"
            className={neutral}
            onClick={() => void test()}
            disabled={busy || !draft}
          >
            Test connection
          </button>
          <button
            type="button"
            className={primary}
            onClick={() => void save()}
            disabled={busy || !draft}
          >
            {busy ? 'Working…' : 'Save'}
          </button>
        </>
      }
    >
      {!settings || !draft ? (
        <p role="alert" className="text-xs text-red-400">
          {error ?? 'Loading settings…'}
        </p>
      ) : (
        <div className="space-y-4">
          <fieldset className="space-y-2">
            <legend className="mb-1 text-xs font-semibold text-ide-muted">Provider</legend>
            {PROVIDERS.map((p) => (
              <label
                key={p.id}
                className={`flex cursor-pointer items-start gap-2 rounded border p-2 text-sm ${
                  draft.provider === p.id ? 'border-ide-accent bg-ide-bg' : 'border-ide-border'
                }`}
              >
                <input
                  type="radio"
                  name="provider"
                  value={p.id}
                  checked={draft.provider === p.id}
                  onChange={() => patchDraft((prev) => ({ ...prev, provider: p.id }))}
                  className="mt-1"
                />
                <span>
                  <span className="font-medium text-white">{p.title}</span>
                  <span className="mt-0.5 block text-xs text-ide-muted">{p.hint}</span>
                </span>
              </label>
            ))}
          </fieldset>

          <label className="block">
            <span className="mb-1 block text-xs font-semibold text-ide-muted">Model</span>
            <input
              value={draft.model}
              list="agent-models"
              onChange={(e) => patchDraft((prev) => ({ ...prev, model: e.target.value }))}
              className="w-full rounded border border-ide-border bg-ide-bg px-2 py-1 text-sm font-mono text-white focus:outline-none focus:border-ide-accent"
            />
            <datalist id="agent-models">
              {MODELS.map((m) => (
                <option key={m} value={m} />
              ))}
            </datalist>
            <span className="mt-1 block text-xs text-ide-muted">
              “default” uses the provider default (for the subscription: the `claude` CLI default).
            </span>
          </label>

          {draft.provider === 'api-key' ? (
            <div className="space-y-1">
              <span className="block text-xs font-semibold text-ide-muted">Anthropic API key</span>
              <input
                type="password"
                autoComplete="off"
                value={draft.apiKey}
                placeholder={
                  draft.hasApiKey
                    ? `Stored: ${draft.masked ?? '•••'} — leave empty to keep`
                    : 'sk-ant-...'
                }
                onChange={(e) => patchDraft((prev) => ({ ...prev, apiKey: e.target.value }))}
                className="w-full rounded border border-ide-border bg-ide-bg px-2 py-1 font-mono text-sm text-white focus:outline-none focus:border-ide-accent"
              />
              <div className="flex items-center gap-2 text-xs text-ide-muted">
                <span>
                  {draft.hasApiKey
                    ? `A key is stored${draft.masked ? ` (${draft.masked})` : ''}.`
                    : 'No key stored.'}
                </span>
                {draft.hasApiKey && (
                  <button
                    type="button"
                    className="underline hover:text-white"
                    onClick={() => void removeKey()}
                    disabled={busy}
                  >
                    Remove stored key
                  </button>
                )}
              </div>
            </div>
          ) : (
            <p className="rounded border border-ide-border bg-ide-bg p-2 text-xs text-ide-muted">
              {draft.cliAvailable
                ? 'The `claude` CLI is installed and logged in on this machine.'
                : 'The `claude` CLI is not installed/logged in on this machine — run `claude login` here before choosing this provider.'}
            </p>
          )}

          <p className="text-[11px] text-ide-muted">
            Settings live in <span className="font-mono">data/settings.json</span> (mode 600) on the
            server. The API key is returned only as a mask and is never sent to the browser.
          </p>

          {actionError && (
            <p role="alert" className="text-xs text-red-400">
              {actionError}
            </p>
          )}
          {notice && (
            <p role="status" className="text-xs text-emerald-400">
              {notice}
            </p>
          )}
        </div>
      )}
    </Dialog>
  );
}

const primary =
  'rounded bg-ide-accent px-3 py-1 text-xs font-medium text-white hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-40';
const neutral =
  'rounded bg-ide-border px-3 py-1 text-xs font-medium text-white hover:brightness-125 disabled:cursor-not-allowed disabled:opacity-40';
