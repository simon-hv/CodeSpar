import { AgentClientMessage, type AgentServerMessage } from '@mock-coding/shared';
import type { FastifyInstance } from 'fastify';
import { SessionError, type SessionManager } from '../sessions/manager.js';
import { allowedOriginHosts, isAllowedOrigin } from '../sessions/origin.js';
import { AgentService, type AgentServiceOptions, type ResumeRequest } from './service.js';

export interface AgentRoutesOptions {
  manager: SessionManager;
  /** `data/` (holds settings.json and sessions/). */
  dataDir: string;
  /** Overrides the provider factory (tests inject a fake). */
  createProvider?: AgentServiceOptions['createProvider'];
  /** Container backend for `run_command` (defaults to Docker). */
  backend?: AgentServiceOptions['backend'];
  /** How long a turn survives without a socket (tests shorten it). */
  detachGraceMs?: number;
  /** Browser origins allowed to call the agent API/WS (default: loopback + lab host). */
  allowedOriginHosts?: string[];
}

/** `?stream=<id>&since=<seq>` from a reconnecting client; anything malformed = fresh client. */
export function parseResume(query: { stream?: unknown; since?: unknown }): ResumeRequest {
  const stream =
    typeof query.stream === 'string' && /^[\w-]{1,64}$/.test(query.stream)
      ? query.stream
      : undefined;
  const since =
    typeof query.since === 'string' && /^\d{1,15}$/.test(query.since)
      ? Number(query.since)
      : undefined;
  return stream !== undefined && since !== undefined ? { stream, since } : {};
}

/**
 * SPEC §6 WebSocket surface (settings live in settingsRoutes.ts):
 *  - `/ws/sessions/:id/agent` streams chat/tool/proposal events and accepts approvals.
 *    Reconnects resume via `?stream=&since=` (see AgentService.connect); `ping` → `pong`.
 *
 * The origin hook matches the session routes: only the web app (same origin or the lab host)
 * may drive the agent.
 */
export async function agentRoutes(app: FastifyInstance, opts: AgentRoutesOptions) {
  const service = new AgentService({
    manager: opts.manager,
    dataDir: opts.dataDir,
    createProvider: opts.createProvider,
    backend: opts.backend,
    detachGraceMs: opts.detachGraceMs,
    logger: { info: (obj, msg) => app.log.info(obj, msg) },
  });
  app.addHook('onClose', async () => service.close());
  const originHosts = opts.allowedOriginHosts ?? allowedOriginHosts();

  app.addHook('onRequest', async (req, reply) => {
    if (!isAllowedOrigin(req.headers.origin, originHosts)) {
      return reply.code(403).send({ error: 'origin not allowed' });
    }
  });

  // ---------------------------------------------------------------- agent WebSocket

  app.get<{ Params: { id: string }; Querystring: { stream?: string; since?: string } }>(
    '/ws/sessions/:id/agent',
    { websocket: true },
    async (socket, req) => {
      const sessionId = req.params.id;
      const send = (msg: AgentServerMessage) => {
        if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(msg));
      };
      try {
        opts.manager.agentRuntime(sessionId);
      } catch (err) {
        // 409: an end/debrief is in flight and the container is sealed (hidden tests are in it).
        socket.close(
          err instanceof SessionError && err.statusCode === 409 ? 4409 : 4404,
          'session not available',
        );
        return;
      }
      const opened = Date.now();
      let closed = false;
      let detach: (() => void) | null = null;

      socket.on('message', (raw: Buffer) => {
        let parsed;
        try {
          parsed = AgentClientMessage.safeParse(JSON.parse(raw.toString()));
        } catch {
          return;
        }
        if (!parsed.success) return;
        const msg = parsed.data;
        if (msg.type === 'ping') send({ type: 'pong' });
        else if (msg.type === 'prompt')
          void service.handlePrompt(sessionId, msg.text, msg.openFile);
        else if (msg.type === 'approval')
          service.decideApproval(sessionId, msg.proposalId, msg.decision);
        else if (msg.type === 'stop') service.stopTurn(sessionId);
        else if (msg.type === 'set_mode')
          void service.setMode(sessionId, msg.mode).catch(() => undefined);
        else if (msg.type === 'set_auto_accept')
          void service
            .setAutoAccept(sessionId, { edits: msg.edits, commands: msg.commands })
            .catch(() => undefined);
        else if (msg.type === 'revert')
          void service.revertEdit(sessionId, msg.proposalId).catch(() => undefined);
        else if (msg.type === 'reset')
          void service.resetConversation(sessionId).catch(() => undefined);
      });

      socket.on('close', (code: number, reason: Buffer) => {
        closed = true;
        req.log.info(
          {
            sessionId,
            code,
            reason: reason.toString(),
            openMs: Date.now() - opened,
            busy: service.isBusy(sessionId),
          },
          'agent socket closed',
        );
        detach?.();
        service.detach(sessionId);
      });

      try {
        const off = await service.connect(sessionId, send, parseResume(req.query));
        if (closed) {
          off();
          service.detach(sessionId);
        } else detach = off;
      } catch {
        socket.close(1011, 'agent unavailable');
      }
    },
  );
}
