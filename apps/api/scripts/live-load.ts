/**
 * Node version of load/live.js, for machines without k6:
 *   API_URL=http://127.0.0.1:4000 VUS=100 ROOM_SIZE=10 SECONDS=30 pnpm --filter @opencad/api exec tsx scripts/live-load.ts
 * Start the API with RATE_LIMIT_SCALE=1000 first. Prints ACK latency
 * percentiles, fan-out and errors; exits 1 if the k6 thresholds would fail.
 */
import WebSocket from 'ws';

const API = process.env.API_URL ?? 'http://127.0.0.1:4000';
const WS_BASE = API.replace(/^http/, 'ws');
const VUS = Number(process.env.VUS ?? 100);
const ROOM_SIZE = Number(process.env.ROOM_SIZE ?? 10);
const SECONDS = Number(process.env.SECONDS ?? 30);
const OPS_MS = Number(process.env.OPS_MS ?? 1000);
const PRESENCE_MS = Number(process.env.PRESENCE_MS ?? 100);

const post = async (path: string, body: unknown, token?: string, headers: Record<string, string> = {}, method = 'POST') => {
  const r = await fetch(API + path, { method, headers: { ...(body !== undefined && { 'Content-Type': 'application/json' }), ...(token && { Authorization: `Bearer ${token}` }), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${await r.text()}`);
  return r.json() as Promise<any>;
};
const POINT = (handle: string, x: number, y: number) => ({ handle, type: 'POINT', layer: '0', color: { kind: 'aci', index: 256 }, linetype: 'ByLayer', lineweight: -1, transparency: -1, space: 'model', position: { x, y } });
const snapshot = (n: number) => ({
  format: 'opencad.document', version: 1, sysvars: { INSUNITS: 4 },
  layers: [{ name: '0', color: { kind: 'aci', index: 7 }, linetype: 'Continuous', lineweight: -3, transparency: 0, on: true, frozen: false, locked: false, plot: true, description: '' }],
  entities: Array.from({ length: n }, (_, i) => POINT((0x100 + i).toString(16).toUpperCase(), i % 100, Math.floor(i / 100))),
});
const signup = async (name: string) => {
  const email = `${name}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}@load.test`;
  const b = await post('/v1/auth/signup', { email, password: 'load test password 123', displayName: name });
  return { email, token: b.accessToken as string };
};

const pct = (xs: number[], p: number) => { if (!xs.length) return NaN; const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]!; };

const main = async () => {
  console.log(`setup: ${VUS} people, ${ROOM_SIZE} per drawing, ${SECONDS}s, a change every ${OPS_MS}ms, cursor every ${PRESENCE_MS}ms`);
  const owner = await signup('owner');
  const users = await Promise.all(Array.from({ length: Math.min(VUS, 50) }, (_, i) => signup(`drafter${i}`)));
  const rooms = Math.ceil(VUS / ROOM_SIZE);
  const projects: string[] = [];
  for (let i = 0; i < rooms; i++) {
    const p = await post('/v1/projects', { name: `Live room ${i}` }, owner.token);
    await post(`/v1/projects/${p.id}/snapshot`, { snapshot: snapshot(500) }, owner.token, { 'If-Match': `"${p.id}.0"` }, 'PUT');
    await Promise.all(users.map((u) => post(`/v1/projects/${p.id}/members`, { email: u.email, role: 'editor' }, owner.token, {}, 'PUT')));
    projects.push(p.id);
  }

  const ack: number[] = [], welcome: number[] = [];
  let received = 0, rejects = 0, errors = 0, sentTotal = 0, connectFailures = 0;
  const stopAt = Date.now() + SECONDS * 1000;

  const vu = async (i: number) => {
    const user = users[i % users.length]!;
    const projectId = projects[Math.floor(i / ROOM_SIZE) % projects.length]!;
    await new Promise((r) => setTimeout(r, Math.random() * 2000)); // spread the joins
    const { url } = await post(`/v1/projects/${projectId}/live-ticket`, undefined, user.token);
    const t0 = Date.now();
    const ws = new WebSocket(WS_BASE + url);
    const sent = new Map<number, number>();
    let seq = 0, next = 0, end = 0, welcomed = false;
    const timers: NodeJS.Timeout[] = [];
    await new Promise<void>((resolve) => {
      ws.on('error', () => { connectFailures++; resolve(); });
      ws.on('close', () => { timers.forEach(clearInterval); resolve(); });
      ws.on('open', () => ws.send(JSON.stringify({ type: 'HELLO', projectId, clientId: `node-${i}`, lastSeq: 0, wantHandles: true })));
      ws.on('message', (raw) => {
        const m = JSON.parse(raw.toString());
        if (m.type === 'WELCOME') { welcomed = true; welcome.push(Date.now() - t0); next = m.handles.start; end = m.handles.end; }
        else if (m.type === 'ACK') { const s = sent.get(m.clientSeq); if (s) { ack.push(Date.now() - s); sent.delete(m.clientSeq); } }
        else if (m.type === 'REJECT') rejects++;
        else if (m.type === 'OPS') received++;
        else if (m.type === 'ERROR') { errors++; console.warn(m.code, m.message); }
      });
      timers.push(setInterval(() => {
        if (!welcomed || next >= end) return;
        const s = ++seq;
        sent.set(s, Date.now());
        sentTotal++;
        ws.send(JSON.stringify({ type: 'OPS', clientSeq: s, baseSeq: 0, ops: [{ op: 'entity.create', entity: POINT((next++).toString(16).toUpperCase(), Math.random() * 1000, Math.random() * 1000) }] }));
      }, OPS_MS));
      timers.push(setInterval(() => { if (welcomed) ws.send(JSON.stringify({ type: 'PRESENCE', cursor: { x: Math.random() * 1000, y: Math.random() * 1000 }, selection: [], command: null })); }, PRESENCE_MS));
      timers.push(setInterval(() => { if (Date.now() > stopAt) ws.close(); }, 200));
    });
  };

  const t = Date.now();
  await Promise.all(Array.from({ length: VUS }, (_, i) => vu(i)));
  await new Promise((r) => setTimeout(r, 500));
  const health = await (await fetch(`${API}/healthz`)).json();
  const secs = (Date.now() - t) / 1000;
  const report = {
    people: VUS, drawings: rooms, seconds: Math.round(secs),
    changesSent: sentTotal, changesAcked: ack.length, rejects, errors, connectFailures,
    changesPerSec: Math.round(ack.length / secs),
    broadcastsReceived: received,
    ackMs: { p50: pct(ack, 50), p95: pct(ack, 95), p99: pct(ack, 99), max: Math.max(...ack) },
    welcomeMs: { p50: pct(welcome, 50), p95: pct(welcome, 95) },
    serverAfter: health.live,
  };
  console.log(JSON.stringify(report, null, 2));
  const ok = report.ackMs.p95 < 200 && report.ackMs.p99 < 500 && report.welcomeMs.p95 < 1000 && rejects / Math.max(1, sentTotal) < 0.01 && errors === 0 && connectFailures === 0;
  console.log(ok ? 'PASS (k6 thresholds met)' : 'FAIL (k6 thresholds not met)');
  process.exit(ok ? 0 : 1);
};

main().catch((e) => { console.error(e); process.exit(1); });
