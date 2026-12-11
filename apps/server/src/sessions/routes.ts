import {
  ClientEventBody,
  CreateSessionRequest,
  BaselineResponse,
  FileContentResponse,
  FileTreeResponse,
  FileWriteRequest,
  FileWriteResponse,
  RunRequest,
  SearchQuery,
  SearchResponse,
  SessionListResponse,
  SessionResponse,
  TerminalClientMessage,
  type RunStreamMessage,
  type SessionWsMessage,
  type TerminalServerMessage,
} from '@mock-coding/shared';
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { WebSocket } from 'ws';
import { allowedOriginHosts, isAllowedOrigin } from './origin.js';
import { PathError, listWorkspace, readBaselineFile, readWorkspaceFile } from './paths.js';
import { SessionError, type SessionManager } from './manager.js';
import { SearchError } from './search.js';

export interface SessionRoutesOptions {
  manager: SessionManager;
  /** Browser origins allowed to call the session API (default: loopback + the lab hostname). */
  allowedOriginHosts?: string[];
}

function sendError(reply: FastifyReply, err: unknown) {
  if (err instanceof SessionError || err instanceof PathError || err instanceof SearchError) {
    return reply.code(err.statusCode).send({ error: err.message });
  }
  throw err;
}

function wsSend(socket: WebSocket, msg: SessionWsMessage | TerminalServerMessage) {
  if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(msg));
}

/**
 * Session runner API (SPEC §4). Responses never carry host paths, container ids or hidden
 * problem data: sessions are projected to `SessionInfo` (with a `PublicProblem`).
 */
export async function sessionRoutes(app: FastifyInstance, opts: SessionRoutesOptions) {
  const { manager } = opts;
  const originHosts = opts.allowedOriginHosts ?? allowedOriginHosts();

  // Applies to every route of this plugin (HTTP + WebSocket upgrades), before any work is done.
  app.addHook('onRequest', async (req, reply) => {
    if (!isAllowedOrigin(req.headers.origin, originHosts)) {
      return reply.code(403).send({ error: 'origin not allowed' });
    }
  });

  app.post('/api/sessions', async (req, reply) => {
    const body = CreateSessionRequest.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'invalid body' });
    try {
      const session = await manager.create(body.data.problemId);
      return reply.code(201).send(SessionResponse.parse({ session }));
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.get('/api/sessions', async () =>
    SessionListResponse.parse({ sessions: await manager.list() }),
  );

  app.get<{ Params: { id: string } }>('/api/sessions/:id', async (req, reply) => {
    try {
      return SessionResponse.parse({ session: await manager.info(req.params.id) });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.post<{ Params: { id: string } }>('/api/sessions/:id/end', async (req, reply) => {
    try {
      return SessionResponse.parse({ session: await manager.end(req.params.id, 'user') });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  /**
   * SPEC §7 overtime: "Keep going" reschedules the duration timer instead of ending the
   * session. The new deadline comes back in `SessionInfo.overtimeUntil` so the client timer
   * stays in sync with the server; the session still ends (with a debrief) on that deadline.
   */
  app.post<{ Params: { id: string } }>('/api/sessions/:id/overtime', async (req, reply) => {
    try {
      return SessionResponse.parse({ session: await manager.extend(req.params.id) });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  // ---- files ----

  app.get<{ Params: { id: string } }>('/api/sessions/:id/files', async (req, reply) => {
    try {
      const session = manager.livePublic(req.params.id);
      return FileTreeResponse.parse(await listWorkspace(session.workspaceDir));
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.get<{ Params: { id: string }; Querystring: { path?: string } }>(
    '/api/sessions/:id/files/content',
    async (req, reply) => {
      try {
        const session = manager.livePublic(req.params.id);
        const file = await readWorkspaceFile(session.workspaceDir, req.query.path);
        return FileContentResponse.parse({ path: file.rel, content: file.content });
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  // Session-start content of a file (editor change markers). Only the problem's public
  // `workspace/` is read, with the file API's path rules (never `hidden/`, no symlinks).
  app.get<{ Params: { id: string }; Querystring: { path?: string } }>(
    '/api/sessions/:id/baseline',
    async (req, reply) => {
      try {
        const file = await readBaselineFile(manager.baselineDir(req.params.id), req.query.path);
        return BaselineResponse.parse({ path: file.rel, content: file.content });
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.put<{ Params: { id: string } }>(
    '/api/sessions/:id/files/content',
    { bodyLimit: 3 * 1024 * 1024 },
    async (req, reply) => {
      const body = FileWriteRequest.safeParse(req.body);
      if (!body.success) return reply.code(400).send({ error: 'invalid body' });
      try {
        const res = await manager.writeFile(
          req.params.id,
          body.data.path,
          body.data.content,
          'editor',
        );
        return FileWriteResponse.parse({ path: res.rel, size: res.size });
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  // ---- project-wide search (Search view) ----

  app.get<{ Params: { id: string } }>('/api/sessions/:id/search', async (req, reply) => {
    const query = SearchQuery.safeParse(req.query);
    if (!query.success) return reply.code(400).send({ error: 'invalid search query' });
    try {
      const { q, regex, caseSensitive, wholeWord } = query.data;
      const res = await manager.search(req.params.id, {
        query: q,
        regex,
        caseSensitive,
        wholeWord,
      });
      return SearchResponse.parse(res);
    } catch (err) {
      return sendError(reply, err);
    }
  });

  // ---- UI events (file opened, brief opened) ----

  app.post<{ Params: { id: string } }>('/api/sessions/:id/events', async (req, reply) => {
    const body = ClientEventBody.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'invalid event' });
    try {
      await manager.logEvent(req.params.id, body.data);
      return reply.code(204).send();
    } catch (err) {
      return sendError(reply, err);
    }
  });

  // ---- Run / Test (NDJSON stream) ----

  app.post<{ Params: { id: string } }>('/api/sessions/:id/run', async (req, reply) => {
    const body = RunRequest.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'invalid body' });
    try {
      manager.livePublic(req.params.id);
    } catch (err) {
      return sendError(reply, err);
    }
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      'content-type': 'application/x-ndjson; charset=utf-8',
      'cache-control': 'no-cache',
      'x-accel-buffering': 'no',
    });
    const abort = new AbortController();
    res.on('close', () => {
      if (!res.writableFinished) abort.abort();
    });
    const send = (msg: RunStreamMessage) => {
      if (!res.writableEnded) res.write(`${JSON.stringify(msg)}\n`);
    };
    try {
      await manager.run(req.params.id, body.data.command, send, abort.signal);
    } catch (err) {
      send({ type: 'error', message: err instanceof Error ? err.message : String(err) });
    }
    res.end();
  });

  // ---- WebSockets ----

  app.get<{ Params: { id: string } }>(
    '/ws/sessions/:id',
    { websocket: true },
    async (socket, req) => {
      let unsubscribe = () => {};
      socket.on('close', () => unsubscribe());
      try {
        const info = await manager.info(req.params.id);
        if (info.status !== 'running') {
          wsSend(socket, { type: 'session_ended', reason: info.endReason ?? 'user' });
          socket.close(1000, 'session ended');
          return;
        }
        unsubscribe = manager.subscribe(req.params.id, (msg) => {
          wsSend(socket, msg);
          if (msg.type === 'session_ended') socket.close(1000, 'session ended');
        });
        if (socket.readyState !== socket.OPEN) return unsubscribe();
        wsSend(socket, { type: 'hello', session: info });
      } catch {
        socket.close(4404, 'session not found');
      }
    },
  );

  app.get<{ Params: { id: string }; Querystring: { cols?: string; rows?: string } }>(
    '/ws/sessions/:id/terminal',
    { websocket: true },
    async (socket, req) => {
      // Buffer client messages until the exec is attached.
      const queue: TerminalClientMessage[] = [];
      let term: Awaited<ReturnType<SessionManager['openTerminal']>> | undefined;
      const handle = (msg: TerminalClientMessage) => {
        if (!term) return void queue.push(msg);
        if (msg.type === 'input') term.input(msg.data);
        else term.resize(msg.cols, msg.rows);
      };
      socket.on('message', (raw: Buffer) => {
        let parsed;
        try {
          parsed = TerminalClientMessage.safeParse(JSON.parse(raw.toString()));
        } catch {
          return;
        }
        if (parsed.success) handle(parsed.data);
      });
      socket.on('close', () => term?.close());
      const dim = (v: string | undefined, d: number) => {
        const n = Number(v);
        return Number.isInteger(n) && n > 0 && n <= 1000 ? n : d;
      };
      try {
        term = await manager.openTerminal(
          req.params.id,
          { cols: dim(req.query.cols, 80), rows: dim(req.query.rows, 24) },
          (msg) => {
            wsSend(socket, msg);
            if (msg.type === 'exit') socket.close(1000, 'shell exited');
          },
        );
      } catch (err) {
        const message = err instanceof SessionError ? err.message : 'failed to open terminal';
        wsSend(socket, { type: 'error', message });
        socket.close(err instanceof SessionError && err.statusCode === 404 ? 4404 : 1011, message);
        return;
      }
      if (socket.readyState !== socket.OPEN) return term.close();
      for (const msg of queue.splice(0)) handle(msg);
    },
  );
}
