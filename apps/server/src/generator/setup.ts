import type { GenerateRequest } from '@mock-coding/shared';
import { createProvider } from '../llm/provider.js';
import { loadProblems, REPO_ROOT } from '../problems/loader.js';
import { defaultDataDir, loadSettings, requireReady } from '../settings.js';
import type { GenerateOptions } from './pipeline.js';

export type PreparedGeneration = Omit<GenerateOptions, 'emit' | 'signal'>;

/**
 * Pipeline options: configured provider, repo root, ids already taken. Fails fast (before any
 * model call) when the provider is not usable, with the same reason as `/api/settings/status`.
 */
export async function prepareGeneration(
  input: Pick<GenerateOptions, 'offer' | 'language' | 'difficulty' | 'durationMinutes'>,
  root = REPO_ROOT,
  dataDir = defaultDataDir(),
): Promise<PreparedGeneration> {
  const settings = await loadSettings(dataDir);
  await requireReady(settings);
  const provider = await createProvider(settings);
  const { problems } = await loadProblems();
  return { ...input, provider, root, reservedIds: new Set(problems.keys()) };
}

/** `POST /api/generate` body → pipeline options. */
export function prepareFromRequest(
  req: GenerateRequest,
  root = REPO_ROOT,
  dataDir = defaultDataDir(),
): Promise<PreparedGeneration> {
  return prepareGeneration(
    {
      offer: { url: req.offerUrl, text: req.offerText },
      language: req.language,
      difficulty: req.difficulty,
      durationMinutes: req.durationMinutes,
    },
    root,
    dataDir,
  );
}
