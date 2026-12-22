import cookie from '@fastify/cookie';
import Fastify, { type FastifyInstance } from 'fastify';
import { createHash } from 'node:crypto';
import type { Deps } from './deps';
import { HttpError, sendError } from './http';
import { authRoutes } from './routes/auth';
import { jobRoutes } from './routes/jobs';
import { projectRoutes } from './routes/projects';
import { registerSecurity } from './security';

export const buildServer = async (deps: Deps): Promise<FastifyInstance> => {
  const { config } = deps;
  const app = Fastify({
    logger: config.NODE_ENV === 'test' ? false : { level: config.NODE_ENV === 'production' ? 'info' : 'debug', redact: ['req.headers.authorization', 'req.headers.cookie'] },
    bodyLimit: 1024 * 1024,
    trustProxy: config.TRUST_PROXY,
  });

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
  }));

  await authRoutes(app, deps);
  const projects = await projectRoutes(app, deps);
  await jobRoutes(app, deps, projects);
  return app;
};
