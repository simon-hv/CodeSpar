import {
  AgentClientMessage,
  type AgentSettings,
  AgentSettingsTestRequest,
  AgentSettingsUpdate,
  type AgentServerMessage,
} from '@mock-coding/shared';
import type { FastifyInstance } from 'fastify';
import { SessionError, type SessionManager } from '../sessions/manager.js';
import { allowedOriginHosts, isAllowedOrigin } from '../sessions/origin.js';
import { AgentService, type AgentServiceOptions } from './service.js';
import { getCliStatus, loadSettings, saveSettings, settingsView } from './settings.js';
import { testAgentConnection } from './testConnection.js';

export interface AgentRoutesOptions {
  manager: SessionManager;
  /** `data/` (holds settings.json and sessions/). */
  dataDir: string;
  /** Overrides the provider factory (tests inject a fake). */
  createProvider?: AgentServiceOptions['createProvider'];
  /** Browser origins allowed to call the agent API/WS (default: loopback + lab host). */
  allowedOriginHosts?: string[];
}

/**
 * SPEC §6 HTTP + WebSocket surface:
 *  - `/api/settings` reads/writes `data/settings.json` (never returns the key, only a mask).
 *  - `/api/settings/test` verifies the configured provider without logging anything.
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
  });
  const originHosts = opts.allowedOriginHosts ?? allowedOriginHosts();

  app.addHook('onRequest', async (req, reply) => {
    if (!isAllowedOrigin(req.headers.origin, originHosts)) {
      return reply.code(403).send({ error: 'origin not allowed' });
    }
  });

  // ---------------------------------------------------------------- settings

  app.get('/api/settings', async () =>
    settingsView(await loadSettings(opts.dataDir), await getCliStatus()),
  );

  app.put('/api/settings', async (req, reply) => {
    const body = AgentSettingsUpdate.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'invalid body' });
    const current = await loadSettings(opts.dataDir);
    const next: AgentSettings = {
      provider: body.data.provider,
      model: body.data.model,
      // undefined = keep the stored key; "" = remove it; a value = replace it.
      ...(body.data.apiKey === undefined
        ? current.apiKey
          ? { apiKey: current.apiKey }
          : {}
        : body.data.apiKey
          ? { apiKey: body.data.apiKey }
          : {}),
    };
    await saveSettings(opts.dataDir, next);
    return settingsView(next, await getCliStatus(true));
  });

  app.post('/api/settings/test', async (req, reply) => {
    const body = AgentSettingsTestRequest.safeParse(req.body ?? {});
    if (!body.success) return reply.code(400).send({ error: 'invalid body' });
    const current = await loadSettings(opts.dataDir);
    const candidate: AgentSettings = {
      provider: body.data.provider ?? current.provider,
      model: body.data.model ?? current.model,
      // An explicit empty string means "no key" for the test; otherwise keep the stored key.
      ...(body.data.apiKey
        ? { apiKey: body.data.apiKey }
        : body.data.apiKey === ''
          ? {}
          : current.apiKey
            ? { apiKey: current.apiKey }
            : {}),
    };
    return testAgentConnection(candidate);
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
      });

      socket.on('close', () => {
        detach();
        service.detach(req.params.id);
      });
    },
  );
}
