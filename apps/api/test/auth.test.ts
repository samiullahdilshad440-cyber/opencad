import { exportJWK, generateKeyPair, SignJWT, createLocalJWKSet } from 'jose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cookieFrom, nextIp, setup, signup, WEB } from './helpers';

type Ctx = Awaited<ReturnType<typeof setup>>;
let ctx: Ctx;
beforeAll(async () => { ctx = await setup(); });
afterAll(async () => { await ctx.app.close(); await ctx.deps.close(); });

describe('health and headers', () => {
  it('reports adapters and sets security headers', async () => {
    const r = await ctx.app.inject({ method: 'GET', url: '/healthz' });
    expect(r.json()).toEqual({ status: 'ok', db: 'pglite', storage: 'memory', queue: 'inline', live: { rooms: 0, sessions: 0 } });
    expect(r.headers['content-security-policy']).toContain("default-src 'none'");
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    expect(r.headers['x-frame-options']).toBe('DENY');
    expect(r.headers['cache-control']).toBe('no-store');
  });

  it('answers CORS preflight only for the web origin', async () => {
    const ok = await ctx.app.inject({ method: 'OPTIONS', url: '/v1/projects', headers: { origin: WEB, 'access-control-request-method': 'POST' } });
    expect(ok.statusCode).toBe(204);
    expect(ok.headers['access-control-allow-origin']).toBe(WEB);
    expect(ok.headers['access-control-allow-credentials']).toBe('true');
    const evil = await ctx.app.inject({ method: 'GET', url: '/healthz', headers: { origin: 'https://evil.example' } });
    expect(evil.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('uses one error envelope for unknown routes', async () => {
    const r = await ctx.app.inject({ method: 'GET', url: '/v1/nope' });
    expect(r.statusCode).toBe(404);
    expect(r.json()).toEqual({ error: { code: 'NOT_FOUND', message: 'No such endpoint' } });
  });
});

describe('sign-up and sign-in', () => {
  it('signs up, sets a hardened refresh cookie and authenticates /v1/me', async () => {
    const ip = nextIp();
    const r = await ctx.app.inject({ method: 'POST', url: '/v1/auth/signup', remoteAddress: ip, payload: { email: 'Ada@Example.com ', password: 'correct horse battery', displayName: ' Ada\u0007 ' } });
    expect(r.statusCode).toBe(201);
    const body = r.json();
    expect(body.user).toMatchObject({ email: 'ada@example.com', displayName: 'Ada', tier: 'free', hasPassword: true });
    expect(body.user).not.toHaveProperty('password_hash');
    const c = r.cookies.find((x) => x.name === 'oc_rt')!;
    expect(c).toMatchObject({ httpOnly: true, sameSite: 'Strict', path: '/v1/auth' });
    const me = await ctx.app.inject({ method: 'GET', url: '/v1/me', headers: { authorization: `Bearer ${body.accessToken}` } });
    expect(me.json().user.email).toBe('ada@example.com');

    const dup = await ctx.app.inject({ method: 'POST', url: '/v1/auth/signup', remoteAddress: ip, payload: { email: 'ada@example.com', password: 'another long password', displayName: 'A' } });
    expect(dup.statusCode).toBe(409);
  });

  it('validates input', async () => {
    const r = await ctx.app.inject({ method: 'POST', url: '/v1/auth/signup', remoteAddress: nextIp(), payload: { email: 'not-an-email', password: 'short', displayName: '' } });
    expect(r.statusCode).toBe(400);
    expect(r.json().error.code).toBe('VALIDATION');
    expect(Object.keys(r.json().error.details.fieldErrors)).toEqual(expect.arrayContaining(['email', 'password', 'displayName']));
  });

  it('logs in; wrong password and unknown e-mail get the same answer', async () => {
    const u = await signup(ctx.app, 'login');
    const ok = await ctx.app.inject({ method: 'POST', url: '/v1/auth/login', remoteAddress: u.ip, payload: { email: u.email, password: 'correct horse battery' } });
    expect(ok.statusCode).toBe(200);
    const bad = await ctx.app.inject({ method: 'POST', url: '/v1/auth/login', remoteAddress: u.ip, payload: { email: u.email, password: 'wrong password!!' } });
    const none = await ctx.app.inject({ method: 'POST', url: '/v1/auth/login', remoteAddress: u.ip, payload: { email: 'ghost@example.com', password: 'wrong password!!' } });
    expect(bad.statusCode).toBe(401);
    expect(none.statusCode).toBe(401);
    expect(bad.json()).toEqual(none.json());
  });

  it('rejects missing, malformed and forged access tokens', async () => {
    expect((await ctx.app.inject({ method: 'GET', url: '/v1/me' })).statusCode).toBe(401);
    expect((await ctx.app.inject({ method: 'GET', url: '/v1/me', headers: { authorization: 'Bearer abc.def.ghi' } })).json().error.code).toBe('TOKEN_INVALID');
    const forged = await new SignJWT({ tier: 'pro' }).setProtectedHeader({ alg: 'HS256' }).setSubject('00000000-0000-4000-8000-000000000000')
      .setIssuer('opencad').setAudience('opencad-api').setExpirationTime('1h').sign(new TextEncoder().encode('x'.repeat(32)));
    expect((await ctx.app.inject({ method: 'GET', url: '/v1/me', headers: { authorization: `Bearer ${forged}` } })).statusCode).toBe(401);
  });
});

describe('refresh rotation', () => {
  const refresh = (ip: string, cookie: string, headers: Record<string, string> = { 'x-requested-with': 'opencad', origin: WEB }) =>
    ctx.app.inject({ method: 'POST', url: '/v1/auth/refresh', remoteAddress: ip, headers: { cookie, ...headers } });

  it('requires the CSRF header and a same-site origin', async () => {
    const u = await signup(ctx.app, 'csrf');
    expect((await refresh(u.ip, u.cookie, {})).statusCode).toBe(403);
    expect((await refresh(u.ip, u.cookie, { 'x-requested-with': 'opencad', origin: 'https://evil.example' })).statusCode).toBe(403);
    expect((await refresh(u.ip, u.cookie)).statusCode).toBe(200);
  });

  it('rotates on every use and revokes the family when an old token is replayed', async () => {
    const u = await signup(ctx.app, 'rotate');
    const r1 = await refresh(u.ip, u.cookie);
    expect(r1.statusCode).toBe(200);
    const c2 = cookieFrom(r1);
    expect(c2).not.toBe(u.cookie);
    expect(r1.json().accessToken).toBeTruthy();

    // Attacker replays the first token → whole family revoked …
    const replay = await refresh(u.ip, u.cookie);
    expect(replay.statusCode).toBe(401);
    // … so the legitimate, newer token is dead too.
    expect((await refresh(u.ip, c2)).statusCode).toBe(401);
    const activity = await u.req({ method: 'GET', url: '/v1/me/activity' });
    expect(activity.json().items.map((i: { action: string }) => i.action)).toContain('auth.refresh_reuse');
  });

  it('logout revokes the session', async () => {
    const u = await signup(ctx.app, 'logout');
    const out = await ctx.app.inject({ method: 'POST', url: '/v1/auth/logout', remoteAddress: u.ip, headers: { cookie: u.cookie, 'x-requested-with': 'opencad' } });
    expect(out.statusCode).toBe(204);
    expect((await refresh(u.ip, u.cookie)).statusCode).toBe(401);
  });
});

describe('rate limits', () => {
  it('auth endpoints: 10 per minute per IP, then 429 with Retry-After', async () => {
    const ip = nextIp();
    const codes: number[] = [];
    let last;
    for (let i = 0; i < 11; i++) {
      last = await ctx.app.inject({ method: 'POST', url: '/v1/auth/login', remoteAddress: ip, payload: { email: 'x@example.com', password: 'whatever!!' } });
      codes.push(last.statusCode);
    }
    expect(codes.slice(0, 10).every((c) => c === 401)).toBe(true);
    expect(codes[10]).toBe(429);
    expect(Number(last!.headers['retry-after'])).toBeGreaterThanOrEqual(1);
    expect(last!.headers['ratelimit-remaining']).toBe('0');
    expect(last!.json().error.code).toBe('RATE_LIMITED');
    // A different IP is unaffected.
    const other = await ctx.app.inject({ method: 'POST', url: '/v1/auth/login', remoteAddress: nextIp(), payload: { email: 'x@example.com', password: 'whatever!!' } });
    expect(other.statusCode).toBe(401);
  });
});

describe('Google sign-in (OIDC)', () => {
  it('starts with PKCE/state/nonce and completes against verified ID tokens', async () => {
    const { publicKey, privateKey } = await generateKeyPair('RS256');
    const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256' };
    let nonce = '';
    const g = await setup({ GOOGLE_CLIENT_ID: 'client-123', GOOGLE_CLIENT_SECRET: 'shh' }, {
      googleKeys: createLocalJWKSet({ keys: [jwk] }),
      googleFetch: (async (_url: string, init: RequestInit) => {
        const form = new URLSearchParams(String(init.body));
        expect(form.get('code_verifier')).toMatch(/^[\w-]{43,}$/);
        const idToken = await new SignJWT({ email: 'grace@example.com', email_verified: true, name: 'Grace', nonce })
          .setProtectedHeader({ alg: 'RS256', kid: 'k1' }).setIssuer('https://accounts.google.com').setAudience('client-123')
          .setSubject('google-sub-1').setIssuedAt().setExpirationTime('5m').sign(privateKey);
        return new Response(JSON.stringify({ id_token: idToken }), { status: 200 });
      }) as typeof fetch,
    });
    try {
      expect((await g.app.inject({ method: 'GET', url: '/v1/auth/providers' })).json()).toEqual({ password: true, google: true });
      const ip = nextIp();
      const start = await g.app.inject({ method: 'GET', url: '/v1/auth/google', remoteAddress: ip });
      expect(start.statusCode).toBe(302);
      const loc = new URL(start.headers.location as string);
      expect(loc.origin).toBe('https://accounts.google.com');
      expect(loc.searchParams.get('code_challenge_method')).toBe('S256');
      const state = loc.searchParams.get('state')!;
      nonce = loc.searchParams.get('nonce')!;
      const oauthCookie = cookieFrom(start, 'oc_oauth');

      const wrong = await g.app.inject({ method: 'GET', url: `/v1/auth/google/callback?code=abc&state=nope`, remoteAddress: ip, headers: { cookie: oauthCookie } });
      expect(wrong.headers.location).toContain('#auth-error=state_mismatch');

      const done = await g.app.inject({ method: 'GET', url: `/v1/auth/google/callback?code=abc&state=${state}`, remoteAddress: ip, headers: { cookie: oauthCookie } });
      expect(done.headers.location).toBe(`${WEB}/#auth=google`);
      const rt = cookieFrom(done);
      const r = await g.app.inject({ method: 'POST', url: '/v1/auth/refresh', remoteAddress: ip, headers: { cookie: rt, 'x-requested-with': 'opencad' } });
      expect(r.json().user).toMatchObject({ email: 'grace@example.com', google: true, hasPassword: false });

      // Forged state cookie (bad signature) is refused.
      const forged = await g.app.inject({ method: 'GET', url: `/v1/auth/google/callback?code=abc&state=${state}`, remoteAddress: ip, headers: { cookie: `oc_oauth=${encodeURIComponent(JSON.stringify({ s: state, n: nonce, v: 'x' }))}` } });
      expect(forged.headers.location).toContain('#auth-error=bad_state');
    } finally { await g.app.close(); await g.deps.close(); }
  });

  it('is off (404) without credentials', async () => {
    expect((await ctx.app.inject({ method: 'GET', url: '/v1/auth/google', remoteAddress: nextIp() })).statusCode).toBe(404);
  });
});
