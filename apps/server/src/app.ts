import websocket from '@fastify/websocket';
import { HealthResponse } from '@mock-coding/shared';
import Fastify, { type FastifyServerOptions } from 'fastify';
import { GeneratorJobs } from './generator/jobs.js';
import { generatorRoutes } from './generator/routes.js';
import { prepareFromRequest } from './generator/setup.js';
import type { ProblemRoot } from './problems/loader.js';
import { problemRoutes } from './problems/routes.js';
import { agentRoutes } from './agent/routes.js';
import type { AgentServiceOptions } from './agent/service.js';
import { CoachService, coachRoutes, type CoachServiceOptions } from './coach/index.js';
import { DebriefService } from './debrief/service.js';
import { debriefRoutes } from './debrief/routes.js';
import { SessionManager, type SessionManagerOptions } from './sessions/manager.js';
import { sessionRoutes } from './sessions/routes.js';
import { settingsRoutes, type SettingsRoutesOptions } from './settingsRoutes.js';
import { startWsHeartbeat } from './wsHeartbeat.js';

const VERSION = '0.0.0';

declare module 'fastify' {
  interface FastifyInstance {
    /** Session runner + event log: other modules call `app.sessions.logEvent(id, event)`. */
    sessions: SessionManager;
    /** SPEC §7 coach: on-demand hints + silent observer. */
    coach: CoachService;
  }
}

export interface AppOptions {
  /** Problem folders to scan; defaults to `problems/` + `data/problems/` at the repo root. */
  problemRoots?: ProblemRoot[];
  /** Session manager options (data dir, container backend, TTLs). */
  sessions?: Omit<SessionManagerOptions, 'problemRoots'>;
  /** Inject a provider (tests); defaults to reading `data/settings.json`. */
  agent?: {
    createProvider?: AgentServiceOptions['createProvider'];
    /** How long a turn survives without a connected socket (tests shorten it). */
    detachGraceMs?: number;
  };
  /** WebSocket ping-frame interval (default 25 s). */
  wsHeartbeatMs?: number;
  /** Coach (SPEC §7): provider override and observer cadence (tests). */
  coach?: {
    createProvider?: CoachServiceOptions['createProvider'];
    observer?: CoachServiceOptions['observer'];
  };
  /** Settings API: mock fetch for the OpenRouter/Anthropic checks (tests). */
  settings?: Pick<SettingsRoutesOptions, 'fetch' | 'listSubscriptionModels'>;
  /** Problem generator jobs (tests inject a fake pipeline). */
  generatorJobs?: GeneratorJobs;
  /** SPEC §7 debrief tuning (provider/timings). */
  debrief?: {
    timeoutMs?: number;
    maxRepairs?: number;
    gradingTimeoutMs?: number;
  };
}

/** Builds the Fastify app without listening, so tests can use `inject`. */
export async function buildApp(opts: FastifyServerOptions = {}, appOpts: AppOptions = {}) {
  const app = Fastify(opts);
  await app.register(websocket);
  // Keeps every WebSocket alive through idle-timeout proxies (NPM closes after 90 s).
  const stopHeartbeat = startWsHeartbeat(app.websocketServer, appOpts.wsHeartbeatMs);
  app.addHook('onClose', async () => stopHeartbeat());
  await app.register(problemRoutes, { roots: appOpts.problemRoots });

  const manager = new SessionManager({
    ...appOpts.sessions,
    problemRoots: appOpts.problemRoots,
    log: appOpts.sessions?.log ?? {
      warn: (obj, msg) => app.log.warn(obj, msg),
      info: (obj, msg) => app.log.info(obj, msg),
    },
  });
  app.decorate('sessions', manager);
  app.addHook('onClose', async () => manager.close());
  await app.register(sessionRoutes, { manager });
  const coach = new CoachService({
    manager,
    dataDir: manager.dataDir,
    createProvider: appOpts.coach?.createProvider,
    observer: appOpts.coach?.observer,
    logger: {
      warn: (obj, msg) => app.log.warn(obj, msg),
      info: (obj, msg) => app.log.info(obj, msg),
      error: (obj, msg) => app.log.error(obj, msg),
    },
  });
  app.decorate('coach', coach);
  app.addHook('onClose', async () => {
    await coach.stop();
  });
  await app.register(coachRoutes, { coach });
  await app.register(agentRoutes, {
    manager,
    dataDir: manager.dataDir,
    createProvider: appOpts.agent?.createProvider,
    // Same container backend as the sessions (tests: the fake one).
    backend: appOpts.sessions?.backend,
    detachGraceMs: appOpts.agent?.detachGraceMs,
  });
  await app.register(settingsRoutes, { ...appOpts.settings, dataDir: manager.dataDir });

  // SPEC §7 debrief: grades + writes report.json before the session container is stopped.
  const debrief = new DebriefService({
    manager,
    dataDir: manager.dataDir,
    createProvider: appOpts.coach?.createProvider,
    timeoutMs: appOpts.debrief?.timeoutMs,
    maxRepairs: appOpts.debrief?.maxRepairs,
    gradingTimeoutMs: appOpts.debrief?.gradingTimeoutMs,
    logger: {
      warn: (obj, msg) => app.log.warn(obj, msg),
      info: (obj, msg) => app.log.info(obj, msg),
      error: (obj, msg) => app.log.error(obj, msg),
    },
  });
  manager.setDebrief(debrief);
  await app.register(debriefRoutes, { service: debrief });

  const generatorJobs =
    appOpts.generatorJobs ??
    new GeneratorJobs({
      prepare: (req) => prepareFromRequest(req, undefined, manager.dataDir),
      log: { error: (obj, msg) => app.log.error(obj, msg) },
    });
  app.addHook('onClose', async () => generatorJobs.close());
  await app.register(generatorRoutes, { jobs: generatorJobs });

  app.get('/api/health', async (): Promise<HealthResponse> => {
    return HealthResponse.parse({
      status: 'ok',
      version: VERSION,
      uptimeSeconds: process.uptime(),
    });
  });

  // Smoke-test socket for the Vite /ws proxy.
  app.get('/ws/ping', { websocket: true }, (socket) => {
    socket.on('message', () => socket.send('pong'));
  });

  return app;
}
