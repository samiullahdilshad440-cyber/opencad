import { createHash, randomBytes } from 'node:crypto';
import { jwtVerify, SignJWT } from 'jose';

export const ACCESS_TTL_SEC = 15 * 60;
export const REFRESH_TTL_SEC = 30 * 24 * 3600;
const ISS = 'opencad';
const AUD = 'opencad-api';

export interface AccessClaims { sub: string; tier: 'free' | 'pro' }

export const signAccess = (secret: Uint8Array, c: AccessClaims, now = Math.floor(Date.now() / 1000)) =>
  new SignJWT({ tier: c.tier })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setSubject(c.sub).setIssuer(ISS).setAudience(AUD)
    .setIssuedAt(now).setExpirationTime(now + ACCESS_TTL_SEC)
    .sign(secret);

export const verifyAccess = async (secret: Uint8Array, token: string): Promise<AccessClaims | null> => {
  try {
    const { payload } = await jwtVerify(token, secret, { issuer: ISS, audience: AUD, algorithms: ['HS256'] });
    if (typeof payload.sub !== 'string') return null;
    return { sub: payload.sub, tier: payload.tier === 'pro' ? 'pro' : 'free' };
  } catch { return null; }
};

/** Opaque refresh token; only its SHA-256 is stored. */
export const newRefreshToken = () => randomBytes(32).toString('base64url');
export const hashToken = (t: string) => createHash('sha256').update(t).digest('base64url');
