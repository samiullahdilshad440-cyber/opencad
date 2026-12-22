import { createHash, randomBytes } from 'node:crypto';
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';

/**
 * Google sign-in: OAuth 2.0 authorization-code flow with PKCE, `state`
 * (CSRF) and `nonce` (replay), and the ID token verified against Google's
 * published keys (issuer, audience, expiry, nonce, email_verified).
 */
const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const ISSUERS = ['https://accounts.google.com', 'accounts.google.com'];

export interface GoogleConfig { clientId: string; clientSecret: string; redirectUri: string }
export interface GoogleProfile { sub: string; email: string; name: string }
export interface OAuthStart { url: string; state: string; nonce: string; verifier: string }

const b64url = (b: Buffer) => b.toString('base64url');

export const startGoogle = (cfg: GoogleConfig): OAuthStart => {
  const state = b64url(randomBytes(24)), nonce = b64url(randomBytes(24)), verifier = b64url(randomBytes(48));
  const q = new URLSearchParams({
    client_id: cfg.clientId, redirect_uri: cfg.redirectUri, response_type: 'code', scope: 'openid email profile',
    state, nonce, code_challenge: b64url(createHash('sha256').update(verifier).digest()), code_challenge_method: 'S256', prompt: 'select_account',
  });
  return { url: `${AUTH_URL}?${q}`, state, nonce, verifier };
};

let jwks: JWTVerifyGetKey | undefined;

export const finishGoogle = async (
  cfg: GoogleConfig, code: string, verifier: string, nonce: string,
  deps: { fetch?: typeof fetch; keys?: JWTVerifyGetKey } = {},
): Promise<GoogleProfile> => {
  const res = await (deps.fetch ?? fetch)(TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ code, client_id: cfg.clientId, client_secret: cfg.clientSecret, redirect_uri: cfg.redirectUri, grant_type: 'authorization_code', code_verifier: verifier }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`Google token exchange failed (${res.status})`);
  const body = (await res.json()) as { id_token?: string };
  if (!body.id_token) throw new Error('Google returned no id_token');
  const keys = deps.keys ?? (jwks ??= createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs')));
  const { payload } = await jwtVerify(body.id_token, keys, { issuer: ISSUERS, audience: cfg.clientId });
  if (payload.nonce !== nonce) throw new Error('ID token nonce mismatch');
  if (payload.email_verified !== true || typeof payload.email !== 'string') throw new Error('Google account e-mail is not verified');
  return { sub: String(payload.sub), email: payload.email.toLowerCase(), name: typeof payload.name === 'string' ? payload.name : payload.email.split('@')[0]! };
};
