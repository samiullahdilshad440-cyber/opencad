import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Deps } from './deps';
import { forbidden, HttpError, sendError } from './http';
import { verifyAccess } from './auth/tokens';
import { bucketFor } from './infra/ratelimit';

/**
 * Cross-cutting HTTP security: response headers, CORS for the web origin,
 * bearer-token authentication, per-route rate limiting, and the CSRF guard
 * for the only cookie-authenticated endpoints (/v1/auth/refresh|logout).
 */
export const registerSecurity = (app: FastifyInstance, deps: Deps) => {
  const { config } = deps;
  const secret = new TextEncoder().encode(config.jwtSecret);
  const prod = config.NODE_ENV === 'production';

  app.addHook('onRequest', async (req, reply) => {
    // CORS (credentials only for the configured web origin).
    const origin = req.headers.origin;
    if (origin && origin === config.WEB_ORIGIN) {
      reply.header('Access-Control-Allow-Origin', origin);
      reply.header('Access-Control-Allow-Credentials', 'true');
      reply.header('Vary', 'Origin');
      if (req.method === 'OPTIONS') {
        reply.header('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE');
        reply.header('Access-Control-Allow-Headers', 'authorization,content-type,if-match,if-none-match,x-requested-with');
        reply.header('Access-Control-Expose-Headers', 'etag,retry-after,ratelimit-limit,ratelimit-remaining,location,x-live-seq');
        reply.header('Access-Control-Max-Age', '600');
        return reply.code(204).send();
      }
      reply.header('Access-Control-Expose-Headers', 'etag,retry-after,ratelimit-limit,ratelimit-remaining,location,x-live-seq');
    }

    // Bearer authentication (cookies never authenticate API calls → no CSRF surface).
    const auth = req.headers.authorization;
    if (auth?.startsWith('Bearer ')) {
      const claims = await verifyAccess(secret, auth.slice(7));
      if (!claims) return sendError(reply, new HttpError(401, 'TOKEN_INVALID', 'Access token is invalid or expired'));
      req.user = { id: claims.sub, tier: claims.tier };
    }
  });

  // Rate limiting runs after auth (per user and tier) but before the body is read.
  app.addHook('onRequest', async (req, reply) => {
    const policy = req.routeOptions.config?.rateLimit ?? 'default';
    const subject = policy === 'auth' || !req.user ? `ip:${req.ip}` : `u:${req.user.id}`;
    const d = await deps.limiter.take(`${policy}:${subject}`, bucketFor(policy, req.user?.tier, config.RATE_LIMIT_SCALE));
    reply.header('RateLimit-Limit', String(d.limit));
    reply.header('RateLimit-Remaining', String(d.remaining));
    if (!d.allowed) {
      reply.header('Retry-After', String(d.retryAfterSec));
      return sendError(reply, new HttpError(429, 'RATE_LIMITED', `Too many requests. Try again in ${d.retryAfterSec} s.`));
    }
  });

  app.addHook('onSend', async (_req, reply, payload) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Referrer-Policy', 'no-referrer');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Cross-Origin-Resource-Policy', 'same-site');
    if (!reply.hasHeader('Content-Security-Policy')) reply.header('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'; base-uri 'none'");
    if (prod) reply.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    if (!reply.hasHeader('Cache-Control')) reply.header('Cache-Control', 'no-store');
    return payload;
  });
};

/**
 * CSRF guard for cookie-authenticated endpoints: browsers cannot send a
 * custom header cross-site without a CORS preflight we would refuse, and the
 * Origin (when present) must be ours. SameSite=Strict on the cookie is the
 * second layer.
 */
export const assertCsrf = (req: FastifyRequest, allowedOrigins: string[]) => {
  if (req.headers['x-requested-with'] !== 'opencad') throw forbidden('Missing X-Requested-With header');
  const origin = req.headers.origin;
  if (origin && !allowedOrigins.includes(origin)) throw forbidden('Cross-origin request refused');
};
