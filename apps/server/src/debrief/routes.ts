import { DebriefReport, PublicDebriefReport, ReportQuery } from '@mock-coding/shared';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { allowedOriginHosts, isAllowedOrigin } from '../sessions/origin.js';
import type { DebriefService } from './service.js';

export interface DebriefRoutesOptions {
  service: DebriefService;
  /** Browser origins allowed to read a report (default: loopback + the lab hostname). */
  allowedOriginHosts?: string[];
}

function sendError(reply: FastifyReply, message: string, status = 404) {
  return reply.code(status).send({ error: message });
}

/**
 * SPEC §7 report routes. The default projection hides all hidden problem data (bug ids,
 * locations, acceptance, solution, notes and hidden-test output); `?reveal=1` is the explicit
 * "Show solution" reveal and returns the full stored report.
 */
export async function debriefRoutes(app: FastifyInstance, opts: DebriefRoutesOptions) {
  const { service } = opts;
  const originHosts = opts.allowedOriginHosts ?? allowedOriginHosts();

  app.addHook('onRequest', async (req, reply) => {
    if (!isAllowedOrigin(req.headers.origin, originHosts)) {
      return reply.code(403).send({ error: 'origin not allowed' });
    }
  });

  app.get<{ Params: { id: string }; Querystring: { reveal?: string } }>(
    '/api/sessions/:id/report',
    async (req, reply) => {
      const query = ReportQuery.safeParse({ reveal: req.query.reveal });
      if (!query.success) return sendError(reply, 'invalid query', 400);
      try {
        const full = await service.readReport(req.params.id);
        if (!full) return sendError(reply, 'report not ready or not found');
        if (query.data.reveal === '1') return reply.code(200).send(DebriefReport.parse(full));
        const publicReport = await service.publicReport(req.params.id, full);
        if (!publicReport) return sendError(reply, 'report not ready or not found');
        return reply.code(200).send(PublicDebriefReport.parse(publicReport));
      } catch (err) {
        app.log.error({ err, sessionId: req.params.id }, 'failed to read the debrief report');
        return sendError(reply, 'could not read the debrief report', 500);
      }
    },
  );
}
