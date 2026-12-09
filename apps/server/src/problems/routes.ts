import {
  ProblemDetailResponse,
  ProblemListResponse,
  toPublicProblem,
} from '@mock-coding/shared';
import type { FastifyInstance } from 'fastify';
import { defaultProblemRoots, loadProblems, readBrief, type ProblemRoot } from './loader.js';

export interface ProblemRoutesOptions {
  roots?: ProblemRoot[];
}

/**
 * Public problem API. Every response goes through `toPublicProblem` + a strict zod parse: hidden
 * manifest fields (`bugs`, `feature.acceptance`, `rubric`, `grading`) and files under `hidden/`
 * never leave the server.
 */
export async function problemRoutes(app: FastifyInstance, opts: ProblemRoutesOptions) {
  const roots = opts.roots ?? defaultProblemRoots();

  // Rescan on every request: there are only a handful of problems and the generator can add
  // new ones at any time.
  const load = async () => {
    const result = await loadProblems(roots);
    for (const issue of result.issues) app.log.warn({ dir: issue.dir }, `skipped problem: ${issue.error}`);
    return result.problems;
  };

  app.get('/api/problems', async (): Promise<ProblemListResponse> => {
    const problems = await load();
    return ProblemListResponse.parse({
      problems: [...problems.values()].map((p) => toPublicProblem(p.manifest, p.source)),
    });
  });

  app.get<{ Params: { id: string } }>('/api/problems/:id', async (req, reply) => {
    const problem = (await load()).get(req.params.id);
    if (!problem) return reply.code(404).send({ error: 'problem not found' });
    const body: ProblemDetailResponse = ProblemDetailResponse.parse({
      problem: toPublicProblem(problem.manifest, problem.source),
      brief: await readBrief(problem),
    });
    return body;
  });
}
