import { CoachHistoryResponse, CoachReply, CoachRequest } from '@mock-coding/shared';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { SessionError } from '../sessions/manager.js';
import { allowedOriginHosts, isAllowedOrigin } from '../sessions/origin.js';
import { CoachError, type CoachService } from './service.js';

export interface CoachRoutesOptions {
  coach: CoachService;
  /** Browser origins allowed to call the coach API (default: loopback + the lab hostname). */
  allowedOriginHosts?: string[];
}

function sendCoachError(reply: FastifyReply, err: unknown) {
  if (err instanceof CoachError || err instanceof SessionError) {
    return reply.code(err.statusCode).send({ error: err.message });
  }
  throw err;
}

/**
 * SPEC §7 coach routes (server-side only). The request body is just an optional question; all
 * hidden problem data is read server-side and never sent to the browser except the hint itself.
 */
export async function coachRoutes(app: FastifyInstance, opts: CoachRoutesOptions) {
  const { coach } = opts;
  const originHosts = opts.allowedOriginHosts ?? allowedOriginHosts();

  app.addHook('onRequest', async (req, reply) => {
    if (!isAllowedOrigin(req.headers.origin, originHosts)) {
      return reply.code(403).send({ error: 'origin not allowed' });
    }
  });

  app.post<{ Params: { id: string } }>('/api/sessions/:id/coach', async (req, reply) => {
    const body = CoachRequest.safeParse(req.body ?? {});
    if (!body.success) return reply.code(400).send({ error: 'invalid body' });
    try {
      return CoachReply.parse(await coach.requestHint(req.params.id, body.data.question));
    } catch (err) {
      return sendCoachError(reply, err);
    }
  });

  app.get<{ Params: { id: string } }>('/api/sessions/:id/coach/history', async (req, reply) => {
    try {
      return CoachHistoryResponse.parse({ entries: await coach.history(req.params.id) });
    } catch (err) {
      return sendCoachError(reply, err);
    }
  });
}
