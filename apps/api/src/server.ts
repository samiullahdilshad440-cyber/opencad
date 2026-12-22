import { CreateProjectSchema } from '@opencad/protocol';
import Fastify from 'fastify';

/**
 * Phase 1 skeleton. Phase 5 adds: auth (JWT rotation + Google OIDC), RBAC,
 * Redis rate limiting / caching, S3 snapshots, BullMQ export jobs.
 */
export const buildServer = () => {
  const app = Fastify({ logger: process.env.NODE_ENV !== 'test', bodyLimit: 5 * 1024 * 1024 });

  app.get('/healthz', async () => ({ status: 'ok' }));

  // Contract placeholder: validates with the shared Zod schema so web & api cannot drift.
  app.post('/v1/projects', async (req, reply) => {
    const parsed = CreateProjectSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: { code: 'VALIDATION', message: 'Invalid body', details: parsed.error.flatten() } });
    return reply.code(501).send({ error: { code: 'NOT_IMPLEMENTED', message: 'Persistence arrives in Phase 5' } });
  });

  return app;
};
