// Live-collaboration load: many people drawing in shared drawings over WebSockets.
//   k6 run load/live.js
//   k6 run -e VUS=200 -e ROOM_SIZE=10 -e SESSION=60 load/live.js
// Each VU joins a room (ROOM_SIZE people per drawing), adds a point every
// OPS_MS and moves its cursor every PRESENCE_MS, for SESSION seconds, then
// rejoins. Measures the time from sending a change to its ACK, and fan-out.
// Run the API with RATE_LIMIT_SCALE=100 so ticket requests aren't throttled.
import http from 'k6/http';
import ws from 'k6/ws';
import { check } from 'k6';
import { Counter, Rate, Trend } from 'k6/metrics';
import { API, createProject, json, POINT, share, signup, WS } from './lib.js';

const VUS = Number(__ENV.VUS || 100);
const ROOM_SIZE = Number(__ENV.ROOM_SIZE || 10);
const SESSION = Number(__ENV.SESSION || 30);
const OPS_MS = Number(__ENV.OPS_MS || 1000);
const PRESENCE_MS = Number(__ENV.PRESENCE_MS || 100);

export const options = {
  scenarios: {
    drafters: { executor: 'ramping-vus', stages: [{ duration: '20s', target: VUS }, { duration: __ENV.HOLD || '1m', target: VUS }, { duration: '10s', target: 0 }] },
  },
  thresholds: {
    live_ack_ms: ['p(95)<200', 'p(99)<500'],
    live_welcome_ms: ['p(95)<1000'],
    live_rejects: ['rate<0.01'],
    live_errors: ['count<1'],
    checks: ['rate>0.99'],
  },
};

const ackMs = new Trend('live_ack_ms', true);
const welcomeMs = new Trend('live_welcome_ms', true);
const rejects = new Rate('live_rejects');
const fanout = new Counter('live_ops_received');
const errors = new Counter('live_errors');

export function setup() {
  const owner = signup('owner');
  const rooms = Math.ceil(VUS / ROOM_SIZE);
  const users = Array.from({ length: Math.min(VUS, Number(__ENV.USERS || 50)) }, (_, i) => signup(`drafter${i}`));
  const projects = Array.from({ length: rooms }, (_, i) => createProject(owner, `Live room ${i}`, 500));
  for (const p of projects) for (const u of users) share(owner, p, u.email);
  return { users, projects };
}

export default function (data) {
  const user = data.users[(__VU - 1) % data.users.length];
  const projectId = data.projects[Math.floor((__VU - 1) / ROOM_SIZE) % data.projects.length];
  const t = http.post(`${API}/v1/projects/${projectId}/live-ticket`, '{}', json(user.token));
  if (!check(t, { 'ticket 200': (r) => r.status === 200 })) return;
  const url = `${WS}${t.json().url}`;

  const clientId = `k6-${__VU}-${__ITER}`;
  const sent = {};
  let clientSeq = 0, nextHandle = 0, end = 0, welcomed = false;
  const opened = Date.now();

  const res = ws.connect(url, {}, (socket) => {
    socket.on('open', () => socket.send(JSON.stringify({ type: 'HELLO', projectId, clientId, lastSeq: 0, wantHandles: true })));
    socket.on('message', (raw) => {
      const m = JSON.parse(raw);
      switch (m.type) {
        case 'WELCOME':
          welcomed = true;
          welcomeMs.add(Date.now() - opened);
          nextHandle = m.handles.start; end = m.handles.end;
          break;
        case 'ACK': if (sent[m.clientSeq]) { ackMs.add(Date.now() - sent[m.clientSeq]); delete sent[m.clientSeq]; rejects.add(false); } break;
        case 'REJECT': rejects.add(true); delete sent[m.clientSeq]; break;
        case 'OPS': fanout.add(1); break;
        case 'HANDLES': nextHandle = m.start; end = m.end; break;
        case 'ERROR': errors.add(1); console.warn(`ERROR ${m.code}: ${m.message}`); break;
        default: break;
      }
    });
    socket.setInterval(() => {
      if (!welcomed || nextHandle >= end) return;
      const seq = ++clientSeq;
      const h = (nextHandle++).toString(16).toUpperCase();
      sent[seq] = Date.now();
      socket.send(JSON.stringify({ type: 'OPS', clientSeq: seq, baseSeq: 0, ops: [{ op: 'entity.create', entity: POINT(h, Math.random() * 1000, Math.random() * 1000) }] }));
    }, OPS_MS);
    socket.setInterval(() => {
      if (welcomed) socket.send(JSON.stringify({ type: 'PRESENCE', cursor: { x: Math.random() * 1000, y: Math.random() * 1000 }, selection: [], command: null }));
    }, PRESENCE_MS);
    socket.setTimeout(() => socket.close(), SESSION * 1000);
  });
  check(res, { 'upgraded (101)': (r) => r && r.status === 101 });
  check(null, { 'got WELCOME': () => welcomed });
}
