/**
 * Thin REST client. The access token lives only in memory; the refresh token
 * is an HttpOnly cookie the page can't read, renewed through /v1/auth/refresh
 * (single-flight, with the CSRF header the API requires).
 */
export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly details?: unknown, readonly headers?: Headers) { super(message); }
}

export interface PublicUser { id: string; email: string; displayName: string; tier: 'free' | 'pro'; hasPassword: boolean; google: boolean }
export interface AuthResult { accessToken: string; expiresIn: number; user: PublicUser }

let accessToken: string | null = null;
let refreshing: Promise<AuthResult | null> | null = null;
const listeners = new Set<(u: PublicUser | null) => void>();
export const onAuthChange = (fn: (u: PublicUser | null) => void) => { listeners.add(fn); return () => listeners.delete(fn); };
const setAuth = (r: AuthResult | null) => { accessToken = r?.accessToken ?? null; for (const l of listeners) l(r?.user ?? null); };

const errorFrom = async (res: Response): Promise<ApiError> => {
  let body: { error?: { code?: string; message?: string; details?: unknown } } = {};
  try { body = await res.json(); } catch { /* not JSON */ }
  return new ApiError(res.status, body.error?.code ?? 'HTTP_' + res.status, body.error?.message ?? res.statusText, body.error?.details, res.headers);
};

const cookieCall = async (path: string): Promise<Response> =>
  fetch(path, { method: 'POST', credentials: 'same-origin', headers: { 'X-Requested-With': 'opencad' } });

/** Renew the access token from the refresh cookie. Returns null when there is no session. */
export const refreshSession = (): Promise<AuthResult | null> =>
  (refreshing ??= (async () => {
    try {
      const res = await cookieCall('/v1/auth/refresh');
      if (!res.ok) { setAuth(null); return null; }
      const r = (await res.json()) as AuthResult;
      setAuth(r);
      return r;
    } catch { return null; } finally { refreshing = null; }
  })());

export interface RequestOpts { method?: string; body?: unknown; raw?: BodyInit; headers?: Record<string, string>; signal?: AbortSignal }

export const api = async <T = unknown>(path: string, opts: RequestOpts = {}, retried = false): Promise<{ data: T; res: Response }> => {
  const headers: Record<string, string> = { ...opts.headers };
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(path, {
    method: opts.method ?? 'GET', headers, credentials: 'same-origin',
    body: opts.raw ?? (opts.body !== undefined ? JSON.stringify(opts.body) : undefined),
    ...(opts.signal && { signal: opts.signal }),
  });
  if (res.status === 401 && !retried && !path.startsWith('/v1/auth/')) {
    if (await refreshSession()) return api<T>(path, opts, true);
  }
  if (!res.ok && res.status !== 304) throw await errorFrom(res);
  const text = res.status === 204 || res.status === 304 ? '' : await res.text();
  return { data: (text ? JSON.parse(text) : undefined) as T, res };
};

export const signIn = async (email: string, password: string) => { const { data } = await api<AuthResult>('/v1/auth/login', { method: 'POST', body: { email, password } }); setAuth(data); return data.user; };
export const signUp = async (email: string, password: string, displayName: string) => { const { data } = await api<AuthResult>('/v1/auth/signup', { method: 'POST', body: { email, password, displayName } }); setAuth(data); return data.user; };
export const signOut = async () => { await cookieCall('/v1/auth/logout').catch(() => {}); setAuth(null); };

/** Server-Sent Events over fetch (EventSource can't send the Authorization header). */
export const streamJob = async <T>(id: string, onStatus: (s: T) => void, signal?: AbortSignal): Promise<void> => {
  const res = await fetch(`/v1/jobs/${id}/events`, { headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : {}, ...(signal && { signal }) });
  if (!res.ok || !res.body) throw await errorFrom(res);
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    buf += value;
    let i;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const block = buf.slice(0, i); buf = buf.slice(i + 2);
      const data = block.split('\n').find((l) => l.startsWith('data: '));
      if (block.startsWith('event: status') && data) onStatus(JSON.parse(data.slice(6)) as T);
    }
  }
};
