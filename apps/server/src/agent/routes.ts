import { AgentClientMessage, type AgentServerMessage } from '@mock-coding/shared';
import type { FastifyInstance } from 'fastify';
import { SessionError, type SessionManager } from '../sessions/manager.js';
import { allowedOriginHosts, isAllowedOrigin } from '../sessions/origin.js';
import { AgentService, type AgentServiceOptions } from './service.js';

export interface AgentRoutesOptions {
  manager: SessionManager;
  /** `data/` (holds settings.json and sessions/). */
  dataDir: string;
  /** Overrides the provider factory (tests inject a fake). */
  createProvider?: AgentServiceOptions['createProvider'];
  /** Container backend for `run_command` (defaults to Docker). */
  backend?: AgentServiceOptions['backend'];
  /** Browser origins allowed to call the agent API/WS (default: loopback + lab host). */
  allowedOriginHosts?: string[];
}

/**
 * SPEC §6 WebSocket surface (settings live in settingsRoutes.ts):
 *  - `/ws/sessions/:id/agent` streams chat/tool/proposal events and accepts approvals.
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
  });
  const originHosts = opts.allowedOriginHosts ?? allowedOriginHosts();

  app.addHook('onRequest', async (req, reply) => {
    if (!isAllowedOrigin(req.headers.origin, originHosts)) {
      return reply.code(403).send({ error: 'origin not allowed' });
    }
  });

  // ---------------------------------------------------------------- agent WebSocket

  app.get<{ Params: { id: string } }>(
    '/ws/sessions/:id/agent',
    { websocket: true },
    async (socket, req) => {
      const send = (msg: AgentServerMessage) => {
        if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(msg));
      };
      try {
        opts.manager.agentRuntime(req.params.id);
      } catch (err) {
        // 409: an end/debrief is in flight and the container is sealed (hidden tests are in it).
        socket.close(
          err instanceof SessionError && err.statusCode === 409 ? 4409 : 4404,
          'session not available',
        );
        return;
      }
      const detach = service.attach(req.params.id, send);
      void service
        .ready(req.params.id)
        .then(send)
        .catch(() => socket.close(1011, 'agent unavailable'));

      socket.on('message', (raw: Buffer) => {
        let parsed;
        try {
          parsed = AgentClientMessage.safeParse(JSON.parse(raw.toString()));
        } catch {
          return;
        }
        if (!parsed.success) return;
        const msg = parsed.data;
        if (msg.type === 'prompt') void service.handlePrompt(req.params.id, msg.text, msg.openFile);
        else if (msg.type === 'approval')
          service.decideApproval(req.params.id, msg.proposalId, msg.decision);
        else if (msg.type === 'stop') service.stopTurn(req.params.id);
        else if (msg.type === 'set_mode')
          void service.setMode(req.params.id, msg.mode).catch(() => undefined);
        else if (msg.type === 'set_auto_accept')
          void service
            .setAutoAccept(req.params.id, { edits: msg.edits, commands: msg.commands })
            .catch(() => undefined);
        else if (msg.type === 'revert')
          void service.revertEdit(req.params.id, msg.proposalId).catch(() => undefined);
      });

      socket.on('close', () => {
        detach();
        service.detach(req.params.id);
      });
    },
  );
}
