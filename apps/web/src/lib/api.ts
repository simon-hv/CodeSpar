import {
  type AnthropicProviderKind,
  BaselineResponse,
  CoachHistoryResponse,
  OpenRouterModelsResponse,
  ProviderModelsResponse,
  SettingsStatus,
  type SettingsTestRequest,
  SettingsTestResult,
  type SettingsUpdate,
  SettingsView,
  CoachReply,
  DebriefReport,
  FileContentResponse,
  FileTreeResponse,
  FileWriteResponse,
  ProblemDetailResponse,
  ProblemListResponse,
  PublicDebriefReport,
  ReportQuery,
  RunStreamMessage,
  SearchResponse,
  SessionListResponse,
  SessionResponse,
  type ClientEventBody,
  type RunCommandName,
} from '@mock-coding/shared';
import { readNdjson } from './ndjson';

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

interface Schema<T> {
  parse(value: unknown): T;
}

async function errorFrom(res: Response): Promise<ApiError> {
  let message = `${res.status} ${res.statusText}`;
  try {
    const body = (await res.json()) as { error?: unknown };
    if (typeof body.error === 'string') message = body.error;
  } catch {
    // not JSON
  }
  return new ApiError(message, res.status);
}

async function request<T>(schema: Schema<T>, url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: init?.body ? { 'content-type': 'application/json' } : undefined,
  });
  if (!res.ok) throw await errorFrom(res);
  return schema.parse(await res.json());
}

const enc = encodeURIComponent;

export const api = {
  problems: () => request(ProblemListResponse, '/api/problems'),
  problem: (id: string) => request(ProblemDetailResponse, `/api/problems/${enc(id)}`),
  sessions: () => request(SessionListResponse, '/api/sessions'),
  session: (id: string) => request(SessionResponse, `/api/sessions/${enc(id)}`),
  createSession: (problemId: string) =>
    request(SessionResponse, '/api/sessions', {
      method: 'POST',
      body: JSON.stringify({ problemId }),
    }),
  endSession: (id: string) =>
    request(SessionResponse, `/api/sessions/${enc(id)}/end`, { method: 'POST' }),
  /** SPEC §7 overtime: reschedules the session timer ("Keep going" after the timer). */
  overtime: (id: string) =>
    request(SessionResponse, `/api/sessions/${enc(id)}/overtime`, { method: 'POST' }),
  /** SPEC §7 public debrief (no hidden ids, acceptance, solution or notes). */
  report: (id: string) => request(PublicDebriefReport, `/api/sessions/${enc(id)}/report`),
  /** Full debrief incl. the reference solution and interviewer notes (sanctioned reveal). */
  reportWithSolution: (id: string) =>
    request(DebriefReport, `/api/sessions/${enc(id)}/report?reveal=1`),
  /** Parses the `?reveal=0|1` query (shared with the server route). */
  reportQuery: ReportQuery,
  /** Settings view: keys are write-only, only `has…ApiKey` flags come back. */
  settings: () => request(SettingsView, '/api/settings'),
  saveSettings: (input: SettingsUpdate) =>
    request(SettingsView, '/api/settings', {
      method: 'PUT',
      body: JSON.stringify(input),
    }),
  /** Tests a candidate configuration (optionally with a new key) without storing it. */
  testSettings: (input: SettingsTestRequest) =>
    request(SettingsTestResult, '/api/settings/test', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  /** Active provider + model and whether it can run (no secrets). */
  settingsStatus: (refresh = false) =>
    request(SettingsStatus, `/api/settings/status${refresh ? '?refresh=1' : ''}`),
  /** Anthropic models (CLI / API list, or a static fallback with the reason). */
  providerModels: (provider: AnthropicProviderKind, refresh = false) =>
    request(
      ProviderModelsResponse,
      `/api/settings/models?provider=${enc(provider)}${refresh ? '&refresh=1' : ''}`,
    ),
  /** OpenRouter models that support tool calling (fetched + cached by the server). */
  openrouterModels: (refresh = false) =>
    request(
      OpenRouterModelsResponse,
      `/api/settings/openrouter-models${refresh ? '?refresh=1' : ''}`,
    ),
  files: (id: string) => request(FileTreeResponse, `/api/sessions/${enc(id)}/files`),
  readFile: (id: string, path: string) =>
    request(FileContentResponse, `/api/sessions/${enc(id)}/files/content?path=${enc(path)}`),
  /** Session-start content of a file (`content: null` = new file), for the change markers. */
  baseline: (id: string, path: string) =>
    request(BaselineResponse, `/api/sessions/${enc(id)}/baseline?path=${enc(path)}`),
  writeFile: (id: string, path: string, content: string) =>
    request(FileWriteResponse, `/api/sessions/${enc(id)}/files/content`, {
      method: 'PUT',
      body: JSON.stringify({ path, content }),
    }),
  /** Project-wide search (Search view); the server logs the settled query for the coach. */
  search: (
    id: string,
    q: { query: string; regex: boolean; caseSensitive: boolean; wholeWord: boolean },
    signal?: AbortSignal,
  ) => {
    const params = new URLSearchParams({ q: q.query });
    if (q.regex) params.set('regex', '1');
    if (q.caseSensitive) params.set('caseSensitive', '1');
    if (q.wholeWord) params.set('wholeWord', '1');
    return request(SearchResponse, `/api/sessions/${enc(id)}/search?${params}`, { signal });
  },
  /** Fire-and-forget UI event (file opened, brief opened) for the coach's event log. */
  logEvent: (id: string, event: ClientEventBody) => {
    void fetch(`/api/sessions/${enc(id)}/events`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(event),
    }).catch(() => undefined);
  },
  /** One on-demand coach hint (never the solution; the server guards the reply). */
  coachReply: (id: string, question?: string) =>
    request(CoachReply, `/api/sessions/${enc(id)}/coach`, {
      method: 'POST',
      body: JSON.stringify(question ? { question } : {}),
    }),
  /** Hint history for the Coach tab (chronological). */
  coachHistory: (id: string) =>
    request(CoachHistoryResponse, `/api/sessions/${enc(id)}/coach/history`),
  /** Streams a Run/Test command (NDJSON); resolves when the stream ends, rejects on abort. */
  run: async (
    id: string,
    command: RunCommandName,
    onMessage: (msg: RunStreamMessage) => void,
    signal: AbortSignal,
  ) => {
    const res = await fetch(`/api/sessions/${enc(id)}/run`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ command }),
      signal,
    });
    if (!res.ok || !res.body) throw await errorFrom(res);
    await readNdjson(res.body, (value) => {
      const msg = RunStreamMessage.safeParse(value);
      if (msg.success) onMessage(msg.data);
    });
  },
};

export function wsUrl(path: string): string {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}${path}`;
}
