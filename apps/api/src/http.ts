import type { FastifyReply, FastifyRequest } from 'fastify';
import type { ZodType, ZodTypeDef } from 'zod';
import type { Role } from './db/repo';
import type { Policy } from './infra/ratelimit';

export class HttpError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly details?: unknown) { super(message); }
}
export const badRequest = (msg: string, details?: unknown) => new HttpError(400, 'VALIDATION', msg, details);
export const unauthorized = (msg = 'Sign in required') => new HttpError(401, 'UNAUTHORIZED', msg);
export const forbidden = (msg = 'You do not have access to this') => new HttpError(403, 'FORBIDDEN', msg);
export const notFound = (what = 'Resource') => new HttpError(404, 'NOT_FOUND', `${what} not found`);

export const parse = <T>(schema: ZodType<T, ZodTypeDef, unknown>, value: unknown, what = 'request'): T => {
  const r = schema.safeParse(value);
  if (!r.success) {
    const issues = r.error.issues.slice(0, 10).map((i) => ({ path: i.path.join('.'), message: i.message }));
    throw badRequest(`Invalid ${what}: ${issues[0]?.path ? `${issues[0].path}: ` : ''}${issues[0]?.message ?? ''}`, { ...r.error.flatten(), issues });
  }
  return r.data;
};

export interface AuthUser { id: string; tier: 'free' | 'pro' }

declare module 'fastify' {
  interface FastifyRequest { user?: AuthUser }
  interface FastifyContextConfig { rateLimit?: Policy }
}

export const requireUser = (req: FastifyRequest): AuthUser => {
  if (!req.user) throw unauthorized();
  return req.user;
};

export const sendError = (reply: FastifyReply, e: HttpError) =>
  reply.code(e.status).send({ error: { code: e.code, message: e.message, ...(e.details !== undefined && { details: e.details }) } });

export type { Role };

/** Strip control characters and trim — names show up in UIs, filenames and PDFs. */
export const cleanText = (s: string) => s.replace(/[\u0000-\u001f\u007f-\u009f‪-‮⁦-⁩]/g, '').trim();
