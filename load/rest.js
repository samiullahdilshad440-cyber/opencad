// REST load: browse projects, open drawings, autosave revisions.
//   k6 run load/rest.js                               (API at http://127.0.0.1:4000)
//   k6 run -e API_URL=https://staging.example load/rest.js
// Start the API with RATE_LIMIT_SCALE=100 (or similar) so the test measures
// the server rather than the per-user rate limits it is designed to enforce.
import http from 'k6/http';
import { check, sleep } from 'k6';
import { Trend } from 'k6/metrics';
import { API, createProject, json, signup, snapshot } from './lib.js';

const USERS = Number(__ENV.USERS || 20);

export const options = {
  scenarios: {
    designers: {
      executor: 'ramping-vus',
      stages: [
        { duration: __ENV.RAMP || '30s', target: Number(__ENV.VUS || 50) },
        { duration: __ENV.HOLD || '1m', target: Number(__ENV.VUS || 50) },
        { duration: '15s', target: 0 },
      ],
    },
  },
  thresholds: {
    http_req_failed: ['rate<0.01'],
    'http_req_duration{kind:read}': ['p(95)<300'],
    'http_req_duration{kind:save}': ['p(95)<800'],
    checks: ['rate>0.99'],
  },
};

const saveBytes = new Trend('save_payload_bytes');

export function setup() {
  return { users: Array.from({ length: USERS }, (_, i) => signup(`rest${i}`)) };
}

// Per-VU state: each VU edits its own drawing.
let mine = null;

export default function (data) {
  const user = data.users[(__VU - 1) % data.users.length];
  if (!mine) mine = { id: createProject(user, `Load ${__VU}`, 300), head: 1, n: 300 };
  const read = { tags: { kind: 'read' } };

  const list = http.get(`${API}/v1/projects`, { ...json(user.token), ...read });
  check(list, { 'list 200': (r) => r.status === 200 });
  const proj = http.get(`${API}/v1/projects/${mine.id}`, { ...json(user.token), ...read });
  check(proj, { 'project 200': (r) => r.status === 200 });
  const snap = http.get(`${API}/v1/projects/${mine.id}/snapshot`, { ...json(user.token, { 'Accept-Encoding': 'gzip' }), ...read });
  check(snap, { 'snapshot 200': (r) => r.status === 200 });
  sleep(1 + Math.random());

  // Autosave: the drawing grew by a few objects.
  mine.n += 5;
  const body = JSON.stringify({ snapshot: snapshot(mine.n) });
  saveBytes.add(body.length);
  const put = http.put(`${API}/v1/projects/${mine.id}/snapshot`, body, { ...json(user.token, { 'If-Match': `"${mine.id}.${mine.head}"` }), tags: { kind: 'save' } });
  if (check(put, { 'save 200': (r) => r.status === 200 })) mine.head = put.json().headRevision;
  const revs = http.get(`${API}/v1/projects/${mine.id}/revisions?limit=20`, { ...json(user.token), ...read });
  check(revs, { 'revisions 200': (r) => r.status === 200 });
  sleep(2 + Math.random() * 2);
}
