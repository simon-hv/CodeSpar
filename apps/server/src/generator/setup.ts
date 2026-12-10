import type { GenerateRequest } from '@mock-coding/shared';
import { createProvider } from '../llm/provider.js';
import { loadProblems, REPO_ROOT } from '../problems/loader.js';
import { loadSettings } from '../settings.js';
import type { GenerateOptions } from './pipeline.js';

export type PreparedGeneration = Omit<GenerateOptions, 'emit' | 'signal'>;

/** Pipeline options: configured provider, repo root, ids already taken. */
export async function prepareGeneration(
  input: Pick<GenerateOptions, 'offer' | 'language' | 'difficulty' | 'durationMinutes'>,
  root = REPO_ROOT,
): Promise<PreparedGeneration> {
  const provider = await createProvider(await loadSettings());
  const { problems } = await loadProblems();
  return { ...input, provider, root, reservedIds: new Set(problems.keys()) };
}

/** `POST /api/generate` body → pipeline options. */
export function prepareFromRequest(
  req: GenerateRequest,
  root = REPO_ROOT,
): Promise<PreparedGeneration> {
  return prepareGeneration(
    {
      offer: { url: req.offerUrl, text: req.offerText },
      language: req.language,
      difficulty: req.difficulty,
      durationMinutes: req.durationMinutes,
    },
    root,
  );
}
