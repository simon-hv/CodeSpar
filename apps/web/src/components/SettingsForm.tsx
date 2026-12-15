import type {
  AnthropicProviderKind,
  LlmProviderKind,
  OpenRouterModel,
  SettingsTestRequest,
  SettingsUpdate,
  SettingsView,
} from '@codespar/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useMemo, useState } from 'react';
import { api } from '../lib/api';
import { PROVIDER_MODELS_KEY, PROVIDERS, useInvalidateSettings } from '../lib/providers';
import { ui } from './buttonStyles';
import { StableLabel } from './StableLabel';

const REFRESH_LABELS = ['Refresh', 'Loading…'] as const;

/** The OpenRouter default when the model is `default` (mirrors the server constant). */
export const OPENROUTER_DEFAULT_LABEL = 'anthropic/claude-sonnet-5.5';

interface Draft {
  provider: LlmProviderKind;
  /** One model per provider so switching back and forth keeps each choice. */
  models: Record<LlmProviderKind, string>;
  /** What the user typed; empty = keep the stored key (or none). Never prefilled. */
  anthropicKey: string;
  openrouterKey: string;
}

function toDraft(view: SettingsView): Draft {
  const models: Record<LlmProviderKind, string> = {
    'claude-subscription': 'default',
    'anthropic-api': 'default',
    openrouter: 'default',
  };
  models[view.provider] = view.model;
  return { provider: view.provider, models, anthropicKey: '', openrouterKey: '' };
}

function keyFields(draft: Draft): Pick<SettingsUpdate, 'anthropicApiKey' | 'openrouterApiKey'> {
  return {
    ...(draft.anthropicKey.trim() ? { anthropicApiKey: draft.anthropicKey.trim() } : {}),
    ...(draft.openrouterKey.trim() ? { openrouterApiKey: draft.openrouterKey.trim() } : {}),
  };
}

export interface SettingsFormProps {
  view: SettingsView;
  onSaved?: (view: SettingsView) => void;
  /** Narrow layout (in-session dialog). */
  compact?: boolean;
}

/**
 * Provider / model / key form shared by the Settings page and the in-session dialog. Keys are
 * write-only: the field is always empty, the server only tells us whether one is stored.
 */
export function SettingsForm({ view: initialView, onSaved, compact = false }: SettingsFormProps) {
  const [view, setView] = useState(initialView);
  const [draft, setDraft] = useState(() => toDraft(initialView));
  const [busy, setBusy] = useState<null | 'save' | 'test' | 'remove'>(null);
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  const invalidate = useInvalidateSettings();
  const ids = useId();

  const model = draft.models[draft.provider];
  const setModel = (value: string) =>
    setDraft((d) => ({ ...d, models: { ...d.models, [d.provider]: value } }));
  const dirty =
    draft.provider !== view.provider ||
    model !== view.model ||
    Boolean(draft.anthropicKey.trim() || draft.openrouterKey.trim());

  const run = async (kind: 'save' | 'test' | 'remove', fn: () => Promise<void>) => {
    setBusy(kind);
    setResult(null);
    try {
      await fn();
    } catch (err) {
      setResult({ ok: false, message: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(null);
    }
  };

  const applySaved = (saved: SettingsView, message: string) => {
    setView(saved);
    setDraft((d) => ({ ...d, anthropicKey: '', openrouterKey: '' }));
    invalidate();
    onSaved?.(saved);
    setResult({ ok: true, message });
  };

  const save = () =>
    run('save', async () => {
      const payload: SettingsUpdate = {
        provider: draft.provider,
        model: model.trim() || 'default',
        ...keyFields(draft),
      };
      applySaved(await api.saveSettings(payload), 'Saved. Used by the agent, coach and generator.');
    });

  const removeKey = (which: 'anthropicApiKey' | 'openrouterApiKey') =>
    run('remove', async () => {
      const saved = await api.saveSettings({
        provider: view.provider,
        model: view.model,
        [which]: '',
      });
      applySaved(saved, 'Stored key removed.');
    });

  const test = () =>
    run('test', async () => {
      const payload: SettingsTestRequest = {
        provider: draft.provider,
        model: model.trim() || 'default',
        ...keyFields(draft),
      };
      setResult(await api.testSettings(payload));
    });

  return (
    <form
      aria-label="Model provider settings"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
      className="flex flex-col gap-5"
    >
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-2 text-white">Provider</legend>
        <div className={compact ? 'flex flex-col gap-2' : 'grid grid-cols-3 gap-2'}>
          {PROVIDERS.map((p) => {
            const active = draft.provider === p.id;
            return (
              <label
                key={p.id}
                className={`flex cursor-pointer items-start gap-2 rounded-sm border p-2.5 ${
                  active
                    ? 'border-ide-accent bg-ide-bg'
                    : 'border-ide-border hover:border-ide-control'
                }`}
              >
                <input
                  type="radio"
                  name={`${ids}-provider`}
                  value={p.id}
                  checked={active}
                  onChange={() => setDraft((d) => ({ ...d, provider: p.id }))}
                  className="mt-0.5 accent-ide-accent"
                />
                <span className="min-w-0">
                  <span className="block font-medium text-white">{p.title}</span>
                  <span className="mt-0.5 block text-xs leading-normal text-ide-muted">
                    {p.hint}
                  </span>
                </span>
              </label>
            );
          })}
        </div>
      </fieldset>

      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${ids}-model`} className="text-white">
          Model
        </label>
        {draft.provider === 'openrouter' ? (
          <OpenRouterModelPicker inputId={`${ids}-model`} value={model} onChange={setModel} />
        ) : (
          <AnthropicModelPicker
            key={draft.provider}
            provider={draft.provider}
            inputId={`${ids}-model`}
            value={model}
            onChange={setModel}
          />
        )}
        <span className="text-xs text-ide-muted">
          One model for everything: the agent, the coach, the debrief and the problem generator.
        </span>
      </div>

      {draft.provider === 'claude-subscription' && (
        <p
          className={`rounded-sm border p-2.5 text-xs leading-normal ${
            view.cliAvailable ? 'border-ide-border text-ide-muted' : 'border-ide-warn text-ide-warn'
          }`}
        >
          {view.cliAvailable
            ? 'The `claude` CLI is installed and logged in on the server.'
            : 'The `claude` CLI is not installed or not logged in on the server: run `claude login` there (with Docker: `docker compose exec codespar claude auth login`), or pick an API provider.'}
        </p>
      )}
      {draft.provider === 'anthropic-api' && (
        <KeyField
          id={`${ids}-anthropic-key`}
          label="Anthropic API key"
          placeholder="sk-ant-…"
          value={draft.anthropicKey}
          stored={view.hasAnthropicApiKey}
          busy={busy !== null}
          onChange={(v) => setDraft((d) => ({ ...d, anthropicKey: v }))}
          onRemove={() => void removeKey('anthropicApiKey')}
        />
      )}
      {draft.provider === 'openrouter' && (
        <KeyField
          id={`${ids}-openrouter-key`}
          label="OpenRouter API key"
          placeholder="sk-or-v1-…"
          value={draft.openrouterKey}
          stored={view.hasOpenrouterApiKey}
          busy={busy !== null}
          onChange={(v) => setDraft((d) => ({ ...d, openrouterKey: v }))}
          onRemove={() => void removeKey('openrouterApiKey')}
        />
      )}

      <p className="text-xs leading-normal text-ide-muted">
        Stored server-side in <span className="font-mono">data/settings.json</span> (mode 600). Keys
        are write-only: they are never sent back to the browser.
      </p>

      {result && (
        <p
          role={result.ok ? 'status' : 'alert'}
          className={`text-xs leading-normal ${result.ok ? 'text-ide-ok' : 'text-ide-error'}`}
        >
          {result.message}
        </p>
      )}

      <div className="flex items-center gap-2">
        <button type="submit" className={ui.primary} disabled={busy !== null || !dirty}>
          <StableLabel label={busy === 'save' ? 'Saving…' : 'Save'} labels={['Save', 'Saving…']} />
        </button>
        <button
          type="button"
          className={ui.secondary}
          disabled={busy !== null}
          onClick={() => void test()}
          title="Runs a tiny real request with the values above (not saved)"
        >
          <StableLabel
            label={busy === 'test' ? 'Testing…' : 'Test connection'}
            labels={['Test connection', 'Testing…']}
          />
        </button>
        {dirty && <span className="text-xs text-ide-muted">Unsaved changes</span>}
      </div>
    </form>
  );
}

function KeyField(props: {
  id: string;
  label: string;
  placeholder: string;
  value: string;
  stored: boolean;
  busy: boolean;
  onChange: (value: string) => void;
  onRemove: () => void;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={props.id} className="text-white">
        {props.label}
      </label>
      <input
        id={props.id}
        type="password"
        autoComplete="off"
        spellCheck={false}
        value={props.value}
        placeholder={props.stored ? 'A key is stored — leave empty to keep it' : props.placeholder}
        onChange={(e) => props.onChange(e.target.value)}
        className={`${ui.field} max-w-[420px] font-mono text-xs`}
      />
      <div className="flex items-center gap-3 text-xs text-ide-muted">
        <span>{props.stored ? 'Key stored.' : 'No key stored.'}</span>
        {props.stored && (
          <button
            type="button"
            className="text-ide-link hover:underline disabled:opacity-50"
            onClick={props.onRemove}
            disabled={props.busy}
          >
            Remove stored key
          </button>
        )}
      </div>
    </div>
  );
}

const OTHER = '__other__';

/**
 * Dropdown of the models the Anthropic provider can use (server: `GET /api/settings/models`):
 * `default` first, the live list (or a static fallback, with the reason), then "Other…" which
 * reveals a free-text model id.
 */
function AnthropicModelPicker({
  provider,
  inputId,
  value,
  onChange,
}: {
  provider: AnthropicProviderKind;
  inputId: string;
  value: string;
  onChange: (model: string) => void;
}) {
  const queryClient = useQueryClient();
  const queryKey = [...PROVIDER_MODELS_KEY, provider];
  const models = useQuery({
    queryKey,
    queryFn: () => api.providerModels(provider),
    staleTime: 10 * 60_000,
  });
  const [custom, setCustom] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState<string | null>(null);

  const list = models.data?.models ?? [];
  const known = value === 'default' || list.some((m) => m.id === value);
  const other = custom || (models.data !== undefined && !known);
  const selected = list.find((m) => m.id === value);
  const defaultLabel =
    models.data?.defaultLabel ??
    (provider === 'claude-subscription' ? 'the `claude` CLI default' : undefined);

  const refresh = async () => {
    setRefreshing(true);
    setRefreshError(null);
    try {
      queryClient.setQueryData(queryKey, await api.providerModels(provider, true));
    } catch (err) {
      setRefreshError(err instanceof Error ? err.message : String(err));
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <div className="flex max-w-[640px] flex-col gap-1.5">
      <div className="flex gap-2">
        <select
          id={inputId}
          value={other ? OTHER : value}
          onChange={(e) => {
            if (e.target.value === OTHER) {
              setCustom(true);
              if (value === 'default') onChange('');
            } else {
              setCustom(false);
              onChange(e.target.value);
            }
          }}
          className={`${ui.field} min-w-0 flex-1 font-mono text-xs`}
        >
          <option value="default">default{defaultLabel ? ` — ${defaultLabel}` : ''}</option>
          {/* Keeps the stored value selectable while the list loads. */}
          {!models.data && !known && <option value={value}>{value}</option>}
          {list.map((m) => (
            <option key={m.id} value={m.id}>
              {m.displayName && m.displayName !== m.id ? `${m.displayName} — ${m.id}` : m.id}
            </option>
          ))}
          <option value={OTHER}>Other…</option>
        </select>
        <button
          type="button"
          className={ui.secondary}
          onClick={() => void refresh()}
          disabled={refreshing || models.isFetching}
          title={
            provider === 'claude-subscription'
              ? 'Ask the `claude` CLI again for the models of this login'
              : 'Reload the model list from the Anthropic API (stored key)'
          }
        >
          <StableLabel
            label={refreshing || models.isFetching ? 'Loading…' : 'Refresh'}
            labels={REFRESH_LABELS}
          />
        </button>
      </div>
      {other && (
        <input
          aria-label="Custom model id"
          value={value}
          placeholder={provider === 'claude-subscription' ? 'e.g. sonnet' : 'e.g. claude-sonnet-5'}
          onChange={(e) => onChange(e.target.value)}
          className={`${ui.field} font-mono text-xs`}
          spellCheck={false}
          autoFocus={custom}
        />
      )}
      {selected?.description && (
        <span className="text-xs text-ide-muted" data-testid="model-description">
          {selected.description}
        </span>
      )}
      {models.isPending && <span className="text-xs text-ide-muted">Loading models…</span>}
      {models.isError && (
        <p role="alert" className="text-xs text-ide-error">
          Could not load the model list: {models.error.message}
        </p>
      )}
      {refreshError && (
        <p role="alert" className="text-xs text-ide-error">
          Could not refresh the model list: {refreshError}
        </p>
      )}
      {models.data?.source === 'fallback' && (
        <p className="text-xs leading-normal text-ide-warn" data-testid="models-fallback">
          Showing a built-in list. {models.data.error}
        </p>
      )}
      <span className="text-xs text-ide-muted">
        {provider === 'claude-subscription'
          ? '“default” lets the `claude` CLI pick; opus / sonnet / haiku are CLI aliases that follow the latest version.'
          : `“default” = ${models.data?.defaultLabel ?? 'claude-sonnet-5'}. “Other…” accepts any Anthropic model id.`}
      </span>
    </div>
  );
}

function formatModelMeta(m: OpenRouterModel): string {
  const parts: string[] = [];
  if (m.contextLength) parts.push(`${Math.round(m.contextLength / 1000)}k ctx`);
  if (m.promptPricePerM !== undefined && m.completionPricePerM !== undefined) {
    parts.push(`$${m.promptPricePerM} / $${m.completionPricePerM} per M`);
  }
  return parts.join(' · ');
}

const MAX_ROWS = 150;

/** Searchable list of OpenRouter tool-calling models (fetched + cached by the server). */
function OpenRouterModelPicker({
  inputId,
  value,
  onChange,
}: {
  inputId: string;
  value: string;
  onChange: (model: string) => void;
}) {
  const [filter, setFilter] = useState('');
  const models = useQuery({
    queryKey: ['openrouter-models'],
    queryFn: () => api.openrouterModels(),
    staleTime: 10 * 60_000,
  });
  const matches = useMemo(() => {
    const q = filter.trim().toLowerCase();
    const all = models.data?.models ?? [];
    return q
      ? all.filter((m) => m.id.toLowerCase().includes(q) || m.name.toLowerCase().includes(q))
      : all;
  }, [filter, models.data]);
  const known = models.data?.models.some((m) => m.id === value) ?? true;

  return (
    <div className="flex max-w-[640px] flex-col gap-1.5">
      <div className="flex items-center gap-2 text-xs">
        <span className="text-ide-muted">Selected:</span>
        <span className="font-mono text-white" data-testid="openrouter-selected">
          {value === 'default' ? `default (${OPENROUTER_DEFAULT_LABEL})` : value}
        </span>
        {!known && value !== 'default' && (
          <span className="text-ide-warn">not in the tool-calling list</span>
        )}
      </div>
      <div className="flex gap-2">
        <input
          id={inputId}
          type="search"
          value={filter}
          placeholder="Filter models (e.g. claude, gpt-5, qwen)…"
          onChange={(e) => setFilter(e.target.value)}
          className={`${ui.field} min-w-0 flex-1 font-mono text-xs`}
          aria-controls={`${inputId}-list`}
        />
        <button
          type="button"
          className={ui.secondary}
          onClick={() => void models.refetch()}
          disabled={models.isFetching}
          title="Reload the model list from OpenRouter"
        >
          <StableLabel label={models.isFetching ? 'Loading…' : 'Refresh'} labels={REFRESH_LABELS} />
        </button>
      </div>
      {models.isError ? (
        <p role="alert" className="text-xs text-ide-error">
          Could not load the OpenRouter model list: {models.error.message}
        </p>
      ) : (
        <div
          id={`${inputId}-list`}
          role="listbox"
          aria-label="OpenRouter models with tool calling"
          className="max-h-64 overflow-auto rounded-sm border border-ide-input-border bg-ide-input"
        >
          <ModelRow
            id="default"
            title={`default — ${OPENROUTER_DEFAULT_LABEL}`}
            meta="provider default"
            selected={value === 'default'}
            onSelect={onChange}
          />
          {models.isPending && (
            <p className="px-2 py-1.5 text-xs text-ide-muted">Loading models…</p>
          )}
          {matches.slice(0, MAX_ROWS).map((m) => (
            <ModelRow
              key={m.id}
              id={m.id}
              title={m.id}
              subtitle={m.name !== m.id ? m.name : undefined}
              meta={formatModelMeta(m)}
              selected={value === m.id}
              onSelect={onChange}
            />
          ))}
          {matches.length > MAX_ROWS && (
            <p className="px-2 py-1.5 text-xs text-ide-muted">
              {matches.length - MAX_ROWS} more — refine the filter.
            </p>
          )}
          {models.data && matches.length === 0 && (
            <p className="px-2 py-1.5 text-xs text-ide-muted">No tool-calling model matches.</p>
          )}
        </div>
      )}
      {models.data && (
        <span className="text-xs text-ide-muted">
          {models.data.models.length} models support tool calling (needed by the agent).
        </span>
      )}
    </div>
  );
}

function ModelRow(props: {
  id: string;
  title: string;
  subtitle?: string;
  meta: string;
  selected: boolean;
  onSelect: (id: string) => void;
}) {
  return (
    <div
      role="option"
      aria-selected={props.selected}
      tabIndex={0}
      onClick={() => props.onSelect(props.id)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          props.onSelect(props.id);
        }
      }}
      className={`flex cursor-pointer items-baseline gap-2 px-2 py-1 text-xs outline-none focus-visible:outline-1 focus-visible:outline-ide-accent ${
        props.selected ? 'bg-ide-accent/30 text-white' : 'hover:bg-ide-hover'
      }`}
    >
      <span className="truncate font-mono text-white">{props.title}</span>
      {props.subtitle && <span className="truncate text-ide-muted">{props.subtitle}</span>}
      <span className="flex-1" />
      <span className="shrink-0 text-ide-faint">{props.meta}</span>
    </div>
  );
}
