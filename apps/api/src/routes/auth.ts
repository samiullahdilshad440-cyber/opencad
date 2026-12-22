import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { finishGoogle, startGoogle, type GoogleConfig } from '../auth/google';
import { dummyHash, hashPassword, verifyPassword } from '../auth/passwords';
import { ACCESS_TTL_SEC, hashToken, newRefreshToken, REFRESH_TTL_SEC, signAccess } from '../auth/tokens';
import type { UserRow } from '../db/repo';
import { pgCode } from '../db/sql';
import type { Deps } from '../deps';
import { cleanText, HttpError, notFound, parse, requireUser, unauthorized } from '../http';
import { assertCsrf } from '../security';

const RT_COOKIE = 'oc_rt';
const OAUTH_COOKIE = 'oc_oauth';

const Email = z.string().trim().toLowerCase().email().max(254);
const Password = z.string().min(10, 'Use at least 10 characters').max(200);
const SignupBody = z.object({ email: Email, password: Password, displayName: z.string().max(100).transform(cleanText).pipe(z.string().min(1)) });
const LoginBody = z.object({ email: Email, password: z.string().min(1).max(200) });

export const publicUser = (u: UserRow) => ({ id: u.id, email: u.email, displayName: u.display_name, tier: u.tier, hasPassword: !!u.password_hash, google: !!u.google_sub });

export const authRoutes = async (app: FastifyInstance, deps: Deps) => {
  const { repo, config } = deps;
  const secret = new TextEncoder().encode(config.jwtSecret);
  const origins = [config.WEB_ORIGIN, new URL(config.API_PUBLIC_URL).origin];
  const cookieBase = { httpOnly: true, secure: config.secureCookies, sameSite: 'strict' as const, path: '/v1/auth' };
  const google: GoogleConfig | null = config.GOOGLE_CLIENT_ID && config.GOOGLE_CLIENT_SECRET
    ? { clientId: config.GOOGLE_CLIENT_ID, clientSecret: config.GOOGLE_CLIENT_SECRET, redirectUri: `${config.API_PUBLIC_URL}/v1/auth/google/callback` }
    : null;

  /** New session = new refresh-token family. */
  const issue = async (reply: FastifyReply, req: FastifyRequest, user: UserRow, familyId: string = randomUUID()) => {
    const token = newRefreshToken();
    await repo.insertRefresh(repo.sql, user.id, familyId, hashToken(token), new Date(Date.now() + REFRESH_TTL_SEC * 1000), req.headers['user-agent']?.slice(0, 300) ?? null);
    reply.setCookie(RT_COOKIE, token, { ...cookieBase, maxAge: REFRESH_TTL_SEC });
    return { accessToken: await signAccess(secret, { sub: user.id, tier: user.tier }), expiresIn: ACCESS_TTL_SEC, user: publicUser(user) };
  };

  app.get('/v1/auth/providers', async () => ({ password: true, google: !!google }));

  app.post('/v1/auth/signup', { config: { rateLimit: 'auth' } }, async (req, reply) => {
    const body = parse(SignupBody, req.body, 'sign-up details');
    let user: UserRow;
    try {
      user = await repo.createUser(body.email, body.displayName, await hashPassword(body.password));
    } catch (e) {
      if (pgCode(e) === '23505') throw new HttpError(409, 'EMAIL_TAKEN', 'An account with this e-mail already exists');
      throw e;
    }
    await repo.audit(user.id, 'auth.signup', null, null, req.ip);
    return reply.code(201).send(await issue(reply, req, user));
  });

  app.post('/v1/auth/login', { config: { rateLimit: 'auth' } }, async (req, reply) => {
    const body = parse(LoginBody, req.body, 'sign-in details');
    const user = await repo.userByEmail(body.email);
    const ok = await verifyPassword(body.password, user?.password_hash ?? (await dummyHash()));
    if (!user || !user.password_hash || !ok) {
      await repo.audit(user?.id ?? null, 'auth.login_failed', body.email, null, req.ip);
      throw new HttpError(401, 'BAD_CREDENTIALS', 'E-mail or password is incorrect');
    }
    await repo.audit(user.id, 'auth.login', null, null, req.ip);
    return issue(reply, req, user);
  });

  /**
   * Rotation with reuse detection: each refresh token works once. Presenting
   * an already-rotated token means it was stolen (or replayed), so the whole
   * family — every session descended from that login — is revoked.
   */
  app.post('/v1/auth/refresh', { config: { rateLimit: 'auth' } }, async (req, reply) => {
    assertCsrf(req, origins);
    const token = req.cookies[RT_COOKIE];
    if (!token) throw unauthorized('No session');
    const outcome = await repo.sql.tx(async (q) => {
      const row = await repo.refreshByHash(q, hashToken(token));
      if (!row) return { kind: 'invalid' as const };
      if (row.revoked_at) { await repo.revokeFamily(q, row.family_id); return { kind: 'reuse' as const, userId: row.user_id }; }
      if (row.expires_at.getTime() < Date.now()) return { kind: 'invalid' as const };
      const next = newRefreshToken();
      const id = await repo.insertRefresh(q, row.user_id, row.family_id, hashToken(next), new Date(Date.now() + REFRESH_TTL_SEC * 1000), req.headers['user-agent']?.slice(0, 300) ?? null);
      await repo.revokeRefresh(q, row.id, id);
      return { kind: 'ok' as const, userId: row.user_id, next };
    });
    if (outcome.kind !== 'ok') {
      reply.clearCookie(RT_COOKIE, cookieBase);
      if (outcome.kind === 'reuse') await repo.audit(outcome.userId, 'auth.refresh_reuse', null, null, req.ip);
      throw unauthorized('Session expired — please sign in again');
    }
    const user = await repo.userById(outcome.userId);
    if (!user) throw unauthorized();
    reply.setCookie(RT_COOKIE, outcome.next, { ...cookieBase, maxAge: REFRESH_TTL_SEC });
    return { accessToken: await signAccess(secret, { sub: user.id, tier: user.tier }), expiresIn: ACCESS_TTL_SEC, user: publicUser(user) };
  });

  app.post('/v1/auth/logout', { config: { rateLimit: 'auth' } }, async (req, reply) => {
    assertCsrf(req, origins);
    const token = req.cookies[RT_COOKIE];
    if (token) {
      await repo.sql.tx(async (q) => {
        const row = await repo.refreshByHash(q, hashToken(token));
        if (row) await repo.revokeFamily(q, row.family_id);
      });
    }
    reply.clearCookie(RT_COOKIE, cookieBase);
    return reply.code(204).send();
  });

  app.get('/v1/me', async (req) => {
    const user = await repo.userById(requireUser(req).id);
    if (!user) throw unauthorized();
    return { user: publicUser(user) };
  });

  app.get('/v1/me/activity', async (req) => {
    const rows = await repo.auditFor(requireUser(req).id);
    return { items: rows.map((r) => ({ action: r.action, target: r.target, at: r.created_at.toISOString() })) };
  });

  // ── Google ──
  app.get('/v1/auth/google', { config: { rateLimit: 'auth' } }, async (_req, reply) => {
    if (!google) throw notFound('Google sign-in');
    const s = startGoogle(google);
    reply.setCookie(OAUTH_COOKIE, JSON.stringify({ s: s.state, n: s.nonce, v: s.verifier }), {
      httpOnly: true, secure: config.secureCookies, sameSite: 'lax', path: '/v1/auth/google', maxAge: 600, signed: true,
    });
    return reply.redirect(s.url);
  });

  app.get('/v1/auth/google/callback', { config: { rateLimit: 'auth' } }, async (req, reply) => {
    if (!google) throw notFound('Google sign-in');
    const q = parse(z.object({ code: z.string().max(2000).optional(), state: z.string().max(200).optional(), error: z.string().max(200).optional() }), req.query, 'callback');
    const fail = (why: string) => reply.redirect(`${config.WEB_ORIGIN}/#auth-error=${encodeURIComponent(why)}`);
    const raw = req.cookies[OAUTH_COOKIE];
    reply.clearCookie(OAUTH_COOKIE, { path: '/v1/auth/google' });
    if (q.error || !q.code || !q.state || !raw) return fail(q.error ?? 'missing_state');
    const unsigned = req.unsignCookie(raw);
    if (!unsigned.valid || !unsigned.value) return fail('bad_state');
    let saved: { s: string; n: string; v: string };
    try { saved = JSON.parse(unsigned.value); } catch { return fail('bad_state'); }
    if (saved.s !== q.state) return fail('state_mismatch');
    try {
      const profile = await finishGoogle(google, q.code, saved.v, saved.n, { ...(deps.googleFetch && { fetch: deps.googleFetch }), ...(deps.googleKeys && { keys: deps.googleKeys }) });
      const user = await repo.upsertGoogleUser(profile.sub, profile.email, cleanText(profile.name).slice(0, 100) || 'User');
      await repo.audit(user.id, 'auth.google', null, null, req.ip);
      await issue(reply, req, user);
      // The web app now calls /v1/auth/refresh to get an access token.
      return reply.redirect(`${config.WEB_ORIGIN}/#auth=google`);
    } catch (e) {
      req.log.warn({ err: e }, 'google sign-in failed');
      return fail('google_failed');
    }
  });
};
