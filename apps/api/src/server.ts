import cookie from '@fastify/cookie';
import websocket from '@fastify/websocket';
import Fastify, { type FastifyInstance } from 'fastify';
import { createHash } from 'node:crypto';
import type { Deps } from './deps';
import { HttpError, sendError } from './http';
import { authRoutes } from './routes/auth';
import { LiveHub } from './live/hub';
import { jobRoutes } from './routes/jobs';
import { liveRoutes } from './routes/live';
import { projectRoutes } from './routes/projects';
import { registerSecurity } from './security';

declare module 'fastify' { interface FastifyInstance { live: LiveHub } }

export const buildServer = async (deps: Deps): Promise<FastifyInstance> => {
  const { config } = deps;
  const app = Fastify({
    logger: config.NODE_ENV === 'test' ? false : { level: config.NODE_ENV === 'production' ? 'info' : 'debug', redact: ['req.headers.authorization', 'req.headers.cookie'] },
    bodyLimit: 1024 * 1024,
    trustProxy: config.TRUST_PROXY,
  });

  // Serverless hosts can't keep sockets open, so live collaboration is off there.
  const live = !config.SERVERLESS;
  if (live) await app.register(websocket, { options: { maxPayload: 32 * 1024 * 1024, perMessageDeflate: config.LIVE_WS_DEFLATE ? { threshold: 16 * 1024 } : false } });
  await app.register(cookie, { secret: createHash('sha256').update(`cookie:${config.fileUrlSecret}`).digest('base64url') });
  registerSecurity(app, deps);

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof HttpError) return sendError(reply, err);
    const status = (err as { statusCode?: number }).statusCode;
    if (status === 413) return sendError(reply, new HttpError(413, 'TOO_LARGE', 'The request body is too large'));
    if (status === 415) return sendError(reply, new HttpError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Unsupported content type'));
    if (status && status >= 400 && status < 500) return sendError(reply, new HttpError(status, 'BAD_REQUEST', (err as Error).message));
    req.log.error({ err }, 'unhandled error');
    return sendError(reply, new HttpError(500, 'INTERNAL', 'Something went wrong on our side'));
  });
  app.setNotFoundHandler((_req, reply) => sendError(reply, new HttpError(404, 'NOT_FOUND', 'No such endpoint')));

  app.get('/healthz', { config: { rateLimit: 'public' } }, async () => ({
    status: 'ok', db: deps.sql.kind, storage: deps.store.kind, queue: deps.queue.kind,
    live: { rooms: app.live.roomCount, sessions: app.live.sessionCount },
  }));

  const hub = new LiveHub(deps, { checkpointMs: config.LIVE_CHECKPOINT_MS, checkpointOps: config.LIVE_CHECKPOINT_OPS, maxCatchUp: 5000,
    onError: (err, projectId) => app.log.error({ err, projectId }, 'live ops could not be saved') });
  app.decorate('live', hub);
  app.addHook('onClose', async () => { await hub.shutdown(); });

  await authRoutes(app, deps);
  const projects = await projectRoutes(app, deps, hub);
  if (live) await liveRoutes(app, deps, hub, projects.access);
  await jobRoutes(app, deps, projects);
  if (live) await hub.recover(app.log);
  return app;
};
