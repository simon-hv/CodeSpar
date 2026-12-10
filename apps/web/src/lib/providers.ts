import type { LlmProviderKind, SettingsStatus } from '@mock-coding/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';
import { api } from './api';

export interface ProviderInfo {
  id: LlmProviderKind;
  title: string;
  hint: string;
}

export const PROVIDERS: ProviderInfo[] = [
  {
    id: 'claude-subscription',
    title: 'Claude subscription',
    hint: 'Uses the `claude` CLI login on the server (no key). Our tools run through an in-process MCP server.',
  },
  {
    id: 'anthropic-api',
    title: 'Anthropic API key',
    hint: 'Your own key, sent only to the Anthropic Messages API.',
  },
  {
    id: 'openrouter',
    title: 'OpenRouter',
    hint: 'One key for many vendors (OpenAI-compatible API). Only models with tool calling are listed.',
  },
];

/** Suggestions for the free-text model field (`default` = provider default). */
export const MODEL_PRESETS: Record<Exclude<LlmProviderKind, 'openrouter'>, string[]> = {
  // Aliases understood by the `claude` CLI.
  'claude-subscription': ['default', 'sonnet', 'opus', 'haiku'],
  'anthropic-api': [
    'default',
    'claude-sonnet-5',
    'claude-opus-4-5',
    'claude-sonnet-4-5',
    'claude-haiku-4-5',
  ],
};

/** `claude-subscription · sonnet` */
export function providerLabel(status: Pick<SettingsStatus, 'provider' | 'model'>): string {
  return `${status.provider} · ${status.model}`;
}

export const STATUS_KEY = ['settings-status'] as const;
export const SETTINGS_KEY = ['settings'] as const;

/** Active provider + readiness (shared by the status bar, Generate and the agent panel). */
export function useProviderStatus() {
  return useQuery({ queryKey: STATUS_KEY, queryFn: () => api.settingsStatus(), staleTime: 30_000 });
}

/** Call after saving settings so every status display refreshes. */
export function useInvalidateSettings() {
  const queryClient = useQueryClient();
  return useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: STATUS_KEY });
    void queryClient.invalidateQueries({ queryKey: SETTINGS_KEY });
  }, [queryClient]);
}
