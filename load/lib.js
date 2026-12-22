// Shared helpers for the k6 scenarios (k6 runs plain ES modules, no TypeScript).
import http from 'k6/http';
import { check, fail } from 'k6';

export const API = __ENV.API_URL || 'http://127.0.0.1:4000';
export const WS = API.replace(/^http/, 'ws');

const json = (token, extra = {}) => ({
  headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }), ...extra },
});

export const signup = (name) => {
  const email = `${name}-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e9).toString(36)}@load.test`;
  const r = http.post(`${API}/v1/auth/signup`, JSON.stringify({ email, password: 'load test password 123', displayName: name }), json());
  if (!check(r, { 'signup 201': (x) => x.status === 201 })) fail(`signup failed: ${r.status} ${r.body}`);
  const b = r.json();
  return { email, token: b.accessToken, userId: b.user.id };
};

export const POINT = (handle, x, y) => ({
  handle, type: 'POINT', layer: '0', color: { kind: 'aci', index: 256 }, linetype: 'ByLayer', lineweight: -1, transparency: -1, space: 'model',
  position: { x, y },
});

/** A drawing with `n` points, like a small real sheet. */
export const snapshot = (n) => ({
  format: 'opencad.document', version: 1, sysvars: { INSUNITS: 4 },
  layers: [{ name: '0', color: { kind: 'aci', index: 7 }, linetype: 'Continuous', lineweight: -3, transparency: 0, on: true, frozen: false, locked: false, plot: true, description: '' }],
  entities: Array.from({ length: n }, (_, i) => POINT((0x100 + i).toString(16).toUpperCase(), (i % 100) * 10, Math.floor(i / 100) * 10)),
});

export const createProject = (user, name, entities = 200) => {
  const p = http.post(`${API}/v1/projects`, JSON.stringify({ name }), json(user.token));
  if (!check(p, { 'project 201': (x) => x.status === 201 })) fail(`create project: ${p.status} ${p.body}`);
  const id = p.json().id;
  const s = http.put(`${API}/v1/projects/${id}/snapshot`, JSON.stringify({ snapshot: snapshot(entities) }), json(user.token, { 'If-Match': `"${id}.0"` }));
  if (!check(s, { 'first save 200': (x) => x.status === 200 })) fail(`first save: ${s.status} ${s.body}`);
  return id;
};

export const share = (owner, projectId, email, role = 'editor') => {
  const r = http.put(`${API}/v1/projects/${projectId}/members`, JSON.stringify({ email, role }), json(owner.token));
  check(r, { 'share 200': (x) => x.status === 200 });
};

export { json };
