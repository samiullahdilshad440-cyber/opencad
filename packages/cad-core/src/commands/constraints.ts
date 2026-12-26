import { CadDocument } from '../document/CadDocument';
import type { CadEntity, Handle } from '../entities/types';
import { dist, len, sub, type Vec2 } from '../math/vec';
import { fmtLen } from './annotate';
import { selectObjects } from './builtins';
import type { CommandContext, CommandDefinition, PromptRequest, PromptResult } from './types';

/**
 * Parametric constraints: geometric constraints (horizontal, vertical,
 * parallel, perpendicular, coincident, concentric, equal, fix, tangent,
 * collinear, symmetric) and dimensional constraints (aligned length,
 * horizontal / vertical distance, angle, radius, diameter). A dimensional
 * constraint's value may be a formula of other parameters ("d1/2",
 * "width*2+10"), and PARAMETERS adds user parameters to build on. They are stored in the drawing (`_CONSTRAINTS`) and
 * re-applied after every edit to a constrained object, so moving one end of
 * a horizontal line keeps it horizontal and a coincident corner stays joined.
 *
 * The solver is a simple relaxation: each constraint moves the object that
 * was not just edited (and is not fixed) until everything agrees, or gives up
 * after a few passes. It does not solve simultaneous systems like a full
 * parametric engine, but covers the everyday drafting cases.
 */

type Gen<T> = Generator<PromptRequest, T, PromptResult>;

/** A point or segment on an object: start/end/mid/center, `v3` = polyline vertex 3, `s3` = polyline segment 3. */
export interface ConRef { h: Handle; part?: string }

export type GeomKind = 'horizontal' | 'vertical' | 'parallel' | 'perpendicular' | 'coincident' | 'concentric' | 'equal' | 'fix' | 'tangent' | 'collinear' | 'symmetric';
export type DimKind = 'aligned' | 'horizontal-dist' | 'vertical-dist' | 'angular' | 'radius' | 'diameter';

export interface Constraint {
  id: number;
  kind: GeomKind | DimKind;
  a: ConRef;
  b?: ConRef;
  /** Dimensional constraints: the value (length, radius or diameter). */
  value?: number;
  /** Dimensional constraints: parameter name (d1, rad1, dia1). */
  name?: string;
  /** Fix: where the point is held. */
  at?: Vec2;
  /** Symmetric: the symmetry line. */
  c?: ConRef;
  /** Dimensional constraints: formula the value comes from (other parameter names, + - * / ^, sin cos sqrt…). */
  expr?: string;
}

/** A user parameter (PARAMETERS New): a named value or formula other constraints can use. */
export interface UserParam { name: string; expr: string; value: number }
export const userParams = (doc: CadDocument): UserParam[] =>
  Array.isArray(doc.sysvars._PARAMS) ? (doc.sysvars._PARAMS as UserParam[]) : [];

// ─── Formulas ────────────────────────────────────────────────────────────────

const FUNCS: Record<string, (x: number) => number> = {
  sin: (x) => Math.sin((x * Math.PI) / 180), cos: (x) => Math.cos((x * Math.PI) / 180), tan: (x) => Math.tan((x * Math.PI) / 180),
  asin: (x) => (Math.asin(x) * 180) / Math.PI, acos: (x) => (Math.acos(x) * 180) / Math.PI, atan: (x) => (Math.atan(x) * 180) / Math.PI,
  sqrt: Math.sqrt, abs: Math.abs, round: Math.round, floor: Math.floor, ceil: Math.ceil, ln: Math.log, log: Math.log10, exp: Math.exp,
};

/**
 * Evaluate a parameter formula: numbers, names, + - * / ^ %, parentheses and
 * the functions above (angles in degrees). Throws on a syntax error or an
 * unknown name. A tiny recursive-descent parser — no eval.
 */
export const evalExpr = (expr: string, vars: Record<string, number>): number => {
  const src = expr.trim();
  let i = 0;
  const ws = () => { while (src[i] === ' ') i++; };
  const peek = () => { ws(); return src[i]; };
  const fail = (m: string): never => { throw new Error(`${m} in "${expr}"`); };
  const primary = (): number => {
    const ch = peek();
    if (ch === '(') { i++; const v = sum(); if (peek() !== ')') fail('Missing )'); i++; return v; }
    if (ch === '-') { i++; return -factor(); }
    if (ch === '+') { i++; return factor(); }
    const num = /^\d*\.?\d+(?:e[+-]?\d+)?/i.exec(src.slice(i));
    if (num) { i += num[0].length; return Number(num[0]); }
    const id = /^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i));
    if (!id) return fail('Unexpected character');
    i += id[0].length;
    const name = id[0];
    if (peek() === '(') {
      const f = FUNCS[name.toLowerCase()];
      if (!f) fail(`Unknown function ${name}`);
      i++; const v = sum(); if (peek() !== ')') fail('Missing )'); i++;
      return f!(v);
    }
    if (name.toLowerCase() === 'pi') return Math.PI;
    const key = Object.keys(vars).find((k) => k.toLowerCase() === name.toLowerCase());
    if (key === undefined) fail(`Unknown parameter ${name}`);
    return vars[key!]!;
  };
  const factor = (): number => {
    const b = primary();
    if (peek() === '^') { i++; return b ** factor(); }
    return b;
  };
  const product = (): number => {
    let v = factor();
    for (;;) {
      const op = peek();
      if (op === '*') { i++; v *= factor(); } else if (op === '/') { i++; v /= factor(); } else if (op === '%') { i++; v %= factor(); } else return v;
    }
  };
  const sum = (): number => {
    let v = product();
    for (;;) {
      const op = peek();
      if (op === '+') { i++; v += product(); } else if (op === '-') { i++; v -= product(); } else return v;
    }
  };
  const v = sum();
  if (peek() !== undefined) fail('Unexpected text');
  if (!Number.isFinite(v)) fail('Not a finite number');
  return v;
};

/** Every parameter's current value by name. */
export const parameterValues = (doc: CadDocument): Record<string, number> => {
  const vars: Record<string, number> = {};
  for (const p of userParams(doc)) vars[p.name] = p.value;
  for (const c of constraintList(doc)) if (c.name && c.value !== undefined) vars[c.name] = c.value;
  return vars;
};

/**
 * Recompute every formula from the parameters it uses (repeating until
 * nothing changes, so chains of formulas settle) and re-solve the objects
 * whose constraint values changed. Returns the handles that need solving.
 */
export const refreshParameters = (doc: CadDocument): Set<Handle> => {
  let params = userParams(doc), list = constraintList(doc);
  const touched = new Set<Handle>();
  for (let pass = 0; pass < 20; pass++) {
    const vars: Record<string, number> = {};
    for (const p of params) vars[p.name] = p.value;
    for (const c of list) if (c.name && c.value !== undefined) vars[c.name] = c.value;
    let changed = false;
    params = params.map((p) => {
      let v: number;
      try { v = evalExpr(p.expr, vars); } catch { return p; }
      if (Math.abs(v - p.value) <= 1e-12 * Math.max(1, Math.abs(v))) return p;
      changed = true;
      return { ...p, value: v };
    });
    list = list.map((c) => {
      if (!c.expr) return c;
      let v: number;
      try { v = evalExpr(c.expr, vars); } catch { return c; }
      if (c.value !== undefined && Math.abs(v - c.value) <= 1e-12 * Math.max(1, Math.abs(v))) return c;
      changed = true;
      touched.add(c.a.h);
      return { ...c, value: v };
    });
    if (!changed) break;
  }
  if (params !== userParams(doc) && JSON.stringify(params) !== JSON.stringify(userParams(doc))) doc.setSysVar('_PARAMS', params);
  if (JSON.stringify(list) !== JSON.stringify(constraintList(doc))) saveList(doc, list);
  return touched;
};

export const constraintList = (doc: CadDocument): Constraint[] =>
  Array.isArray(doc.sysvars._CONSTRAINTS) ? (doc.sysvars._CONSTRAINTS as Constraint[]) : [];
const saveList = (doc: CadDocument, list: Constraint[]) => doc.setSysVar('_CONSTRAINTS', list);

// ─── Geometry access ─────────────────────────────────────────────────────────

const close = (a: Vec2, b: Vec2, tol = 1e-7) => dist(a, b) <= tol * Math.max(1, len(a), len(b));
const arcEnd = (c: Vec2, r: number, a: number): Vec2 => ({ x: c.x + r * Math.cos(a), y: c.y + r * Math.sin(a) });

export const refPointOf = (e: CadEntity, part = ''): Vec2 | null => {
  switch (e.type) {
    case 'LINE': return part === 'end' ? e.end : part === 'mid' ? { x: (e.start.x + e.end.x) / 2, y: (e.start.y + e.end.y) / 2 } : e.start;
    case 'CIRCLE': return e.center;
    case 'ARC': return part === 'start' ? arcEnd(e.center, e.radius, e.startAngle) : part === 'end' ? arcEnd(e.center, e.radius, e.endAngle) : e.center;
    case 'POINT': return e.position;
    case 'ELLIPSE': return e.center;
    case 'LWPOLYLINE': { const i = Number(part.slice(1)) || 0; return e.vertices[i] ? { x: e.vertices[i]!.x, y: e.vertices[i]!.y } : null; }
    default: return null;
  }
};

const withPoint = (e: CadEntity, part: string, p: Vec2): CadEntity => {
  switch (e.type) {
    case 'LINE':
      if (part === 'end') return { ...e, end: p };
      if (part === 'mid') { const m = refPointOf(e, 'mid')!, d = sub(p, m); return { ...e, start: { x: e.start.x + d.x, y: e.start.y + d.y }, end: { x: e.end.x + d.x, y: e.end.y + d.y } }; }
      return { ...e, start: p };
    case 'CIRCLE': return { ...e, center: p };
    case 'ELLIPSE': return { ...e, center: p };
    case 'POINT': return { ...e, position: p };
    case 'ARC': {
      if (part !== 'start' && part !== 'end') return { ...e, center: p };
      const a = Math.atan2(p.y - e.center.y, p.x - e.center.x), r = dist(p, e.center);
      return part === 'start' ? { ...e, startAngle: a, radius: r } : { ...e, endAngle: a, radius: r };
    }
    case 'LWPOLYLINE': {
      const i = Number(part.slice(1)) || 0;
      return { ...e, vertices: e.vertices.map((v, k) => (k === i ? { ...v, x: p.x, y: p.y } : v)) };
    }
    default: return e;
  }
};

/** A straight segment: a LINE, or polyline segment `s<i>`. */
const lineOf = (e: CadEntity, part = ''): [Vec2, Vec2] | null => {
  if (e.type === 'LINE') return [e.start, e.end];
  if (e.type === 'LWPOLYLINE') {
    const i = Number(part.slice(1)) || 0, n = e.vertices.length;
    const a = e.vertices[i], b = e.vertices[(i + 1) % n];
    if (!a || !b || (i === n - 1 && !e.closed) || a.bulge) return null;
    return [a, b];
  }
  return null;
};

const withLine = (e: CadEntity, part: string, p: Vec2, q: Vec2): CadEntity => {
  if (e.type === 'LINE') return { ...e, start: p, end: q };
  if (e.type === 'LWPOLYLINE') {
    const i = Number(part.slice(1)) || 0, n = e.vertices.length;
    return { ...e, vertices: e.vertices.map((v, k) => (k === i ? { ...v, x: p.x, y: p.y } : k === (i + 1) % n ? { ...v, x: q.x, y: q.y } : v)) };
  }
  return e;
};

const radiusOf = (e: CadEntity): number | null => (e.type === 'CIRCLE' || e.type === 'ARC' ? e.radius : null);

/** Nearest constrainable point of an object to a pick. */
export const nearestPart = (e: CadEntity, at: Vec2): string | null => {
  const parts = e.type === 'LINE' ? ['start', 'end', 'mid'] : e.type === 'ARC' ? ['start', 'end', 'center'] : e.type === 'CIRCLE' || e.type === 'ELLIPSE' ? ['center'] : e.type === 'POINT' ? [''] : e.type === 'LWPOLYLINE' ? e.vertices.map((_, i) => `v${i}`) : [];
  let best: string | null = null, bd = Infinity;
  for (const p of parts) { const q = refPointOf(e, p); if (q && dist(q, at) < bd) { bd = dist(q, at); best = p; } }
  return best;
};

/** Nearest straight segment of an object to a pick ('' for a line). */
export const nearestSegment = (e: CadEntity, at: Vec2): string | null => {
  if (e.type === 'LINE') return '';
  if (e.type !== 'LWPOLYLINE') return null;
  let best: string | null = null, bd = Infinity;
  const n = e.closed ? e.vertices.length : e.vertices.length - 1;
  for (let i = 0; i < n; i++) {
    const s = lineOf(e, `s${i}`);
    if (!s) continue;
    const [a, b] = s, d = sub(b, a), L2 = d.x * d.x + d.y * d.y || 1;
    const t = Math.max(0, Math.min(1, ((at.x - a.x) * d.x + (at.y - a.y) * d.y) / L2));
    const dd = dist(at, { x: a.x + d.x * t, y: a.y + d.y * t });
    if (dd < bd) { bd = dd; best = `s${i}`; }
  }
  return best;
};

// ─── Solver ──────────────────────────────────────────────────────────────────

const rotateTo = (p: Vec2, q: Vec2, angle: number, pivot: 'start' | 'mid'): [Vec2, Vec2] => {
  const L = dist(p, q), c = Math.cos(angle), s = Math.sin(angle);
  if (pivot === 'start') return [p, { x: p.x + c * L, y: p.y + s * L }];
  const m = { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 };
  return [{ x: m.x - (c * L) / 2, y: m.y - (s * L) / 2 }, { x: m.x + (c * L) / 2, y: m.y + (s * L) / 2 }];
};

/** The direction nearest the line's current one among `angle` and `angle + π`. */
const nearestDir = (p: Vec2, q: Vec2, angle: number) => {
  const cur = Math.atan2(q.y - p.y, q.x - p.x);
  return Math.cos(cur - angle) >= 0 ? angle : angle + Math.PI;
};

type Ctx = { doc: CadDocument; dirty: Set<Handle>; fixed: (r: ConRef) => boolean };

/** Apply one constraint; returns true if something moved. */
const enforce = (c: Constraint, x: Ctx): boolean => {
  const { doc } = x;
  const A = doc.entities.get(c.a.h), B = c.b ? doc.entities.get(c.b.h) : undefined;
  if (!A || (c.b && !B)) return false;
  const put = (h: Handle, e: CadEntity) => { doc.modifyEntity(h, () => e); x.dirty.add(h); return true; };
  // Which side gives way: the one not just edited and not fixed (b by default).
  const pickMover = (): 'a' | 'b' | null => {
    const fa = x.fixed(c.a), fb = !!c.b && x.fixed(c.b);
    if (fa && fb) return null;
    if (fb) return 'a';
    if (fa) return 'b';
    const da = x.dirty.has(c.a.h), db = x.dirty.has(c.b!.h);
    return da && !db ? 'b' : !da && db ? 'a' : 'b';
  };
  switch (c.kind) {
    case 'fix': {
      const p = refPointOf(A, c.a.part), at = c.at;
      if (!p || !at || close(p, at)) return false;
      return put(A.handle, withPoint(A, c.a.part ?? '', at));
    }
    case 'horizontal': case 'vertical': {
      const s = lineOf(A, c.a.part);
      if (!s) return false;
      const [p, q] = s, want = c.kind === 'horizontal' ? 0 : Math.PI / 2;
      const ang = nearestDir(p, q, want);
      if (Math.abs(Math.sin(Math.atan2(q.y - p.y, q.x - p.x) - ang)) < 1e-12) return false;
      // Keep a fixed end (or the start) where it is.
      const endFixed = x.fixed({ h: A.handle, part: A.type === 'LINE' ? 'end' : `v${(Number((c.a.part ?? 's0').slice(1)) || 0) + 1}` });
      if (endFixed) { const [q2, p2] = rotateTo(q, p, ang + Math.PI, 'start'); return put(A.handle, withLine(A, c.a.part ?? '', p2, q2)); }
      const [p2, q2] = rotateTo(p, q, ang, 'start');
      return put(A.handle, withLine(A, c.a.part ?? '', p2, q2));
    }
    case 'parallel': case 'perpendicular': {
      const sa = lineOf(A, c.a.part), sb = lineOf(B!, c.b!.part);
      if (!sa || !sb) return false;
      const m = pickMover();
      if (!m) return false;
      const [src, dst, E, part] = m === 'b' ? [sa, sb, B!, c.b!.part ?? ''] : [sb, sa, A, c.a.part ?? ''];
      const base = Math.atan2(src[1].y - src[0].y, src[1].x - src[0].x) + (c.kind === 'perpendicular' ? Math.PI / 2 : 0);
      const ang = nearestDir(dst[0], dst[1], base);
      if (Math.abs(Math.sin(Math.atan2(dst[1].y - dst[0].y, dst[1].x - dst[0].x) - ang)) < 1e-12) return false;
      const [p2, q2] = rotateTo(dst[0], dst[1], ang, 'mid');
      return put(E.handle, withLine(E, part, p2, q2));
    }
    case 'coincident': case 'concentric': {
      const pa = refPointOf(A, c.kind === 'concentric' ? 'center' : c.a.part), pb = refPointOf(B!, c.kind === 'concentric' ? 'center' : c.b!.part);
      if (!pa || !pb || close(pa, pb)) return false;
      const m = pickMover();
      if (!m) return false;
      return m === 'b'
        ? put(B!.handle, withPoint(B!, c.kind === 'concentric' ? 'center' : c.b!.part ?? '', pa))
        : put(A.handle, withPoint(A, c.kind === 'concentric' ? 'center' : c.a.part ?? '', pb));
    }
    case 'equal': {
      const m = pickMover();
      if (!m) return false;
      const [S, D, sp, dp] = m === 'b' ? [A, B!, c.a.part, c.b!.part] : [B!, A, c.b!.part, c.a.part];
      const rs = radiusOf(S), rd = radiusOf(D);
      if (rs !== null && rd !== null) return Math.abs(rs - rd) > 1e-9 * Math.max(1, rs) ? put(D.handle, { ...D, radius: rs } as CadEntity) : false;
      const ls = lineOf(S, sp), ld = lineOf(D, dp);
      if (!ls || !ld) return false;
      const L = dist(ls[0], ls[1]), cur = dist(ld[0], ld[1]);
      if (Math.abs(L - cur) <= 1e-9 * Math.max(1, L) || cur < 1e-12) return false;
      const k = L / cur;
      return put(D.handle, withLine(D, dp ?? '', ld[0], { x: ld[0].x + (ld[1].x - ld[0].x) * k, y: ld[0].y + (ld[1].y - ld[0].y) * k }));
    }
    case 'aligned': {
      const s = lineOf(A, c.a.part);
      if (!s || c.value === undefined) return false;
      const cur = dist(s[0], s[1]);
      if (Math.abs(cur - c.value) <= 1e-9 * Math.max(1, c.value) || cur < 1e-12) return false;
      const k = c.value / cur;
      const endFixed = x.fixed({ h: A.handle, part: A.type === 'LINE' ? 'end' : `v${(Number((c.a.part ?? 's0').slice(1)) || 0) + 1}` });
      const [p, q] = endFixed ? [s[1], s[0]] : [s[0], s[1]];
      const q2 = { x: p.x + (q.x - p.x) * k, y: p.y + (q.y - p.y) * k };
      return put(A.handle, endFixed ? withLine(A, c.a.part ?? '', q2, p) : withLine(A, c.a.part ?? '', p, q2));
    }
    case 'tangent': {
      const m = pickMover();
      if (!m) return false;
      const ra = radiusOf(A), rb = radiusOf(B!);
      if (ra !== null && rb !== null) {
        // Two circles/arcs: centres apart by r1 + r2 (outside) or |r1 − r2| (inside), whichever is nearer.
        const ca = refPointOf(A, 'center')!, cb = refPointOf(B!, 'center')!;
        const d = dist(ca, cb), want = Math.abs(d - (ra + rb)) <= Math.abs(d - Math.abs(ra - rb)) ? ra + rb : Math.abs(ra - rb);
        if (Math.abs(d - want) <= 1e-9 * Math.max(1, want)) return false;
        const [fromC, E, toC] = m === 'b' ? [ca, B!, cb] : [cb, A, ca];
        const u = d > 1e-12 ? { x: (toC.x - fromC.x) / d, y: (toC.y - fromC.y) / d } : { x: 1, y: 0 };
        return put(E.handle, withPoint(E, 'center', { x: fromC.x + u.x * want, y: fromC.y + u.y * want }));
      }
      // Line and circle/arc: the centre sits one radius from the line.
      const [L, Lp, R] = ra === null ? [A, c.a.part, B!] : [B!, c.b!.part, A];
      const seg = lineOf(L, Lp), r = radiusOf(R);
      if (!seg || r === null) return false;
      const [p, q] = seg, d = sub(q, p), Ln = len(d);
      if (Ln < 1e-12) return false;
      const n = { x: -d.y / Ln, y: d.x / Ln }, cen = refPointOf(R, 'center')!;
      const sd = (cen.x - p.x) * n.x + (cen.y - p.y) * n.y, want = sd >= 0 ? r : -r;
      if (Math.abs(sd - want) <= 1e-9 * Math.max(1, r)) return false;
      const moveLine = (m === 'a') === (L === A);
      if (moveLine) {
        const k = sd - want;
        return put(L.handle, withLine(L, Lp ?? '', { x: p.x + n.x * k, y: p.y + n.y * k }, { x: q.x + n.x * k, y: q.y + n.y * k }));
      }
      return put(R.handle, withPoint(R, 'center', { x: cen.x + n.x * (want - sd), y: cen.y + n.y * (want - sd) }));
    }
    case 'collinear': {
      const sa = lineOf(A, c.a.part), sb = lineOf(B!, c.b!.part);
      if (!sa || !sb) return false;
      const m = pickMover();
      if (!m) return false;
      const [src, dst, E, part] = m === 'b' ? [sa, sb, B!, c.b!.part ?? ''] : [sb, sa, A, c.a.part ?? ''];
      const d = sub(src[1], src[0]), Ln = len(d);
      if (Ln < 1e-12) return false;
      const u = { x: d.x / Ln, y: d.y / Ln };
      // Project the other line's ends onto this one's infinite line (keeps its length and position along it).
      const proj = (p: Vec2) => { const t = (p.x - src[0].x) * u.x + (p.y - src[0].y) * u.y; return { x: src[0].x + u.x * t, y: src[0].y + u.y * t }; };
      const mid = proj({ x: (dst[0].x + dst[1].x) / 2, y: (dst[0].y + dst[1].y) / 2 }), half = dist(dst[0], dst[1]) / 2;
      const dir = (dst[1].x - dst[0].x) * u.x + (dst[1].y - dst[0].y) * u.y >= 0 ? 1 : -1;
      const p2 = { x: mid.x - u.x * half * dir, y: mid.y - u.y * half * dir }, q2 = { x: mid.x + u.x * half * dir, y: mid.y + u.y * half * dir };
      if (close(p2, dst[0]) && close(q2, dst[1])) return false;
      return put(E.handle, withLine(E, part, p2, q2));
    }
    case 'symmetric': {
      const C = c.c ? doc.entities.get(c.c.h) : undefined;
      const axis = C ? lineOf(C, c.c!.part) : null;
      const pa = refPointOf(A, c.a.part), pb = refPointOf(B!, c.b!.part);
      if (!axis || !pa || !pb) return false;
      const m = pickMover();
      if (!m) return false;
      const d = sub(axis[1], axis[0]), Ln = len(d);
      if (Ln < 1e-12) return false;
      const u = { x: d.x / Ln, y: d.y / Ln };
      const mirror = (p: Vec2) => {
        const t = (p.x - axis[0].x) * u.x + (p.y - axis[0].y) * u.y, f = { x: axis[0].x + u.x * t, y: axis[0].y + u.y * t };
        return { x: 2 * f.x - p.x, y: 2 * f.y - p.y };
      };
      const [src, E, part, cur] = m === 'b' ? [pa, B!, c.b!.part ?? '', pb] : [pb, A, c.a.part ?? '', pa];
      const want = mirror(src);
      if (close(want, cur)) return false;
      return put(E.handle, withPoint(E, part, want));
    }
    case 'horizontal-dist': case 'vertical-dist': {
      const pa = refPointOf(A, c.a.part), pb = B ? refPointOf(B, c.b!.part) : null;
      if (!pa || !pb || c.value === undefined) return false;
      const m = pickMover();
      if (!m) return false;
      const ax = c.kind === 'horizontal-dist' ? 'x' : 'y';
      const cur = pb[ax] - pa[ax], sign = cur < 0 ? -1 : 1;
      if (Math.abs(Math.abs(cur) - c.value) <= 1e-9 * Math.max(1, c.value)) return false;
      if (m === 'b') return put(B!.handle, withPoint(B!, c.b!.part ?? '', { ...pb, [ax]: pa[ax] + sign * c.value }));
      return put(A.handle, withPoint(A, c.a.part ?? '', { ...pa, [ax]: pb[ax] - sign * c.value }));
    }
    case 'angular': {
      const sa = lineOf(A, c.a.part), sb = lineOf(B!, c.b!.part);
      if (!sa || !sb || c.value === undefined) return false;
      const m = pickMover();
      if (!m) return false;
      const [src, dst, E, part] = m === 'b' ? [sa, sb, B!, c.b!.part ?? ''] : [sb, sa, A, c.a.part ?? ''];
      const as = Math.atan2(src[1].y - src[0].y, src[1].x - src[0].x), ad = Math.atan2(dst[1].y - dst[0].y, dst[1].x - dst[0].x);
      const v = (c.value * Math.PI) / 180;
      // The target direction nearest the current one (either side, either sense of the line).
      let best = ad, bd = Infinity;
      for (const t of [as + v, as - v, as + v + Math.PI, as - v + Math.PI]) {
        const diff = Math.abs(Math.atan2(Math.sin(t - ad), Math.cos(t - ad)));
        if (diff < bd) { bd = diff; best = t; }
      }
      if (bd < 1e-12) return false;
      const [p2, q2] = rotateTo(dst[0], dst[1], best, 'mid');
      return put(E.handle, withLine(E, part, p2, q2));
    }
    case 'radius': case 'diameter': {
      const r = radiusOf(A);
      if (r === null || c.value === undefined) return false;
      const want = c.kind === 'diameter' ? c.value / 2 : c.value;
      return Math.abs(r - want) > 1e-9 * Math.max(1, want) ? put(A.handle, { ...A, radius: want } as CadEntity) : false;
    }
  }
  return false;
};

/** Re-apply constraints touching `seed` (all of them when omitted). */
export const solveConstraints = (doc: CadDocument, seed?: ReadonlySet<Handle>): void => {
  let list = constraintList(doc);
  if (!list.length) return;
  // Constraints on erased objects go with them.
  const live = list.filter((c) => doc.entities.has(c.a.h) && (!c.b || doc.entities.has(c.b.h)) && (!c.c || doc.entities.has(c.c.h)));
  if (live.length !== list.length) { saveList(doc, live); list = live; }
  const fixes = list.filter((c) => c.kind === 'fix');
  const fixed = (r: ConRef) => fixes.some((f) => f.a.h === r.h && (f.a.part ?? '') === (r.part ?? ''));
  const dirty = new Set<Handle>(seed ?? list.flatMap((c) => [c.a.h, ...(c.b ? [c.b.h] : [])]));
  const x: Ctx = { doc, dirty, fixed };
  for (let pass = 0; pass < 12; pass++) {
    let moved = false;
    for (const c of list) {
      if (!dirty.has(c.a.h) && !(c.b && dirty.has(c.b.h)) && !(c.c && dirty.has(c.c.h))) continue;
      try { moved = enforce(c, x) || moved; } catch { /* locked layer: leave it */ }
    }
    if (!moved) return;
  }
};

CadDocument.commitHooks.unshift((doc, touched) => {
  if (constraintList(doc).length) solveConstraints(doc, touched);
});

// ─── Commands ────────────────────────────────────────────────────────────────

const addConstraint = (ctx: CommandContext, c: Omit<Constraint, 'id'>): Constraint => {
  const list = constraintList(ctx.doc);
  const id = list.reduce((m, k) => Math.max(m, k.id), 0) + 1;
  const full = { ...c, id } as Constraint;
  saveList(ctx.doc, [...list, full]);
  solveConstraints(ctx.doc, new Set([c.a.h]));
  return full;
};

function* pickLine(ctx: CommandContext, message: string): Gen<ConRef | null> {
  for (;;) {
    const r = yield { type: 'entity', message };
    if (r.kind !== 'entity') return null;
    const e = ctx.doc.require(r.handle), part = nearestSegment(e, r.point);
    if (part === null || !lineOf(e, part)) { ctx.print('Select a line or a straight polyline segment.'); continue; }
    return part ? { h: e.handle, part } : { h: e.handle };
  }
}

function* pickPoint(ctx: CommandContext, message: string): Gen<ConRef | null> {
  for (;;) {
    const r = yield { type: 'entity', message };
    if (r.kind !== 'entity') return null;
    const e = ctx.doc.require(r.handle), part = nearestPart(e, r.point);
    if (part === null) { ctx.print('That object has no constraint points.'); continue; }
    return part ? { h: e.handle, part } : { h: e.handle };
  }
}

function* pickLineOrRound(ctx: CommandContext, message: string): Gen<ConRef | null> {
  for (;;) {
    const r = yield { type: 'entity', message };
    if (r.kind !== 'entity') return null;
    const e = ctx.doc.require(r.handle);
    if (radiusOf(e) !== null) return { h: e.handle };
    const part = nearestSegment(e, r.point);
    if (part !== null && lineOf(e, part)) return part ? { h: e.handle, part } : { h: e.handle };
    ctx.print('Select a line, a straight polyline segment, a circle or an arc.');
  }
}

function* pickRound(ctx: CommandContext, message: string): Gen<ConRef | null> {
  for (;;) {
    const r = yield { type: 'entity', message };
    if (r.kind !== 'entity') return null;
    const e = ctx.doc.require(r.handle);
    if (radiusOf(e) === null) { ctx.print('Select a circle or an arc.'); continue; }
    return { h: e.handle };
  }
}

const label = (k: string) => k[0]!.toUpperCase() + k.slice(1);

const geom = (kind: GeomKind): CommandDefinition => ({
  name: `GC${kind.toUpperCase()}`,
  *run(ctx) {
    let a: ConRef | null, b: ConRef | null = null;
    if (kind === 'horizontal' || kind === 'vertical') {
      a = yield* pickLine(ctx, 'Select a line or polyline segment');
    } else if (kind === 'parallel' || kind === 'perpendicular') {
      a = yield* pickLine(ctx, 'Select first object');
      if (!a) return;
      b = yield* pickLine(ctx, 'Select second object');
    } else if (kind === 'coincident') {
      a = yield* pickPoint(ctx, 'Select first point');
      if (!a) return;
      b = yield* pickPoint(ctx, 'Select second point');
    } else if (kind === 'concentric') {
      a = yield* pickRound(ctx, 'Select first circle or arc');
      if (!a) return;
      b = yield* pickRound(ctx, 'Select second circle or arc');
    } else if (kind === 'equal') {
      const r = yield { type: 'entity', message: 'Select first object (lines or circles/arcs)' };
      if (r.kind !== 'entity') return;
      const e = ctx.doc.require(r.handle);
      const round = radiusOf(e) !== null;
      a = round ? { h: e.handle } : (() => { const p = nearestSegment(e, r.point); return p === null ? null : p ? { h: e.handle, part: p } : { h: e.handle }; })();
      if (!a) { ctx.print('Select a line, polyline segment, circle or arc.'); return; }
      b = round ? yield* pickRound(ctx, 'Select second circle or arc') : yield* pickLine(ctx, 'Select second line');
    } else if (kind === 'tangent') {
      a = yield* pickLineOrRound(ctx, 'Select first object (line, circle or arc)');
      if (!a) return;
      b = yield* pickLineOrRound(ctx, 'Select second object');
      if (b && radiusOf(ctx.doc.require(a.h)) === null && radiusOf(ctx.doc.require(b.h)) === null) { ctx.print('At least one object must be a circle or an arc.'); return; }
    } else if (kind === 'collinear') {
      a = yield* pickLine(ctx, 'Select first object');
      if (!a) return;
      b = yield* pickLine(ctx, 'Select second object');
    } else if (kind === 'symmetric') {
      a = yield* pickPoint(ctx, 'Select first point');
      if (!a) return;
      b = yield* pickPoint(ctx, 'Select second point');
      if (!b) return;
      const axis = yield* pickLine(ctx, 'Select symmetry line');
      if (!axis) return;
      if (axis.h === a.h || axis.h === b.h) { ctx.print('The symmetry line must be another object.'); return; }
      addConstraint(ctx, { kind, a, b, c: axis });
      ctx.print('Symmetric constraint applied.');
      return;
    } else {
      a = yield* pickPoint(ctx, 'Select point to fix');
      if (!a) return;
      const e = ctx.doc.require(a.h);
      addConstraint(ctx, { kind, a, at: refPointOf(e, a.part)! });
      ctx.print('Fix constraint applied.');
      return;
    }
    if (!a || (kind !== 'horizontal' && kind !== 'vertical' && !b)) return;
    if (b && b.h === a.h && (b.part ?? '') === (a.part ?? '')) { ctx.print('Select two different objects.'); return; }
    addConstraint(ctx, { kind, a, ...(b && { b }) });
    ctx.print(`${label(kind)} constraint applied.`);
  },
});

const GEOM_KINDS: GeomKind[] = ['horizontal', 'vertical', 'parallel', 'perpendicular', 'coincident', 'concentric', 'equal', 'fix', 'tangent', 'collinear', 'symmetric'];
const GEOM_CMDS = GEOM_KINDS.map(geom);

const GEOMCONSTRAINT: CommandDefinition = {
  name: 'GEOMCONSTRAINT',
  *run(ctx, opts) {
    const k = yield { type: 'keyword', message: 'Enter constraint type', keywords: ['Horizontal', 'Vertical', 'Perpendicular', 'PArallel', 'Tangent', 'Coincident', 'CONcentric', 'COLlinear', 'Symmetric', 'Equal', 'Fix'], defaultValue: 'Horizontal' };
    if (k.kind !== 'keyword') return;
    yield* GEOM_CMDS.find((c) => c.name === `GC${k.value.toUpperCase()}`)!.run(ctx, opts);
  },
};

const nextName = (doc: CadDocument, prefix: string) => {
  const used = new Set(constraintList(doc).map((c) => c.name));
  let i = 1;
  while (used.has(`${prefix}${i}`)) i++;
  return `${prefix}${i}`;
};

const PREFIX: Record<DimKind, string> = { aligned: 'd', 'horizontal-dist': 'd', 'vertical-dist': 'd', angular: 'ang', radius: 'rad', diameter: 'dia' };
const CMD: Record<DimKind, string> = { aligned: 'DCALIGNED', 'horizontal-dist': 'DCHORIZONTAL', 'vertical-dist': 'DCVERTICAL', angular: 'DCANGULAR', radius: 'DCRADIUS', diameter: 'DCDIAMETER' };

/** Current measured value of a dimensional constraint's geometry. */
const measure = (doc: CadDocument, kind: DimKind, a: ConRef, b?: ConRef): number | null => {
  const A = doc.entities.get(a.h), B = b ? doc.entities.get(b.h) : undefined;
  if (!A) return null;
  if (kind === 'radius' || kind === 'diameter') { const r = radiusOf(A); return r === null ? null : kind === 'diameter' ? 2 * r : r; }
  if (kind === 'aligned' && !b) { const s = lineOf(A, a.part); return s ? dist(s[0], s[1]) : null; }
  if (!B) return null;
  if (kind === 'angular') {
    const sa = lineOf(A, a.part), sb = lineOf(B, b!.part);
    if (!sa || !sb) return null;
    const d = Math.atan2(sb[1].y - sb[0].y, sb[1].x - sb[0].x) - Math.atan2(sa[1].y - sa[0].y, sa[1].x - sa[0].x);
    return Math.abs((Math.atan2(Math.sin(d), Math.cos(d)) * 180) / Math.PI);
  }
  const pa = refPointOf(A, a.part), pb = refPointOf(B, b!.part);
  if (!pa || !pb) return null;
  return kind === 'horizontal-dist' ? Math.abs(pb.x - pa.x) : kind === 'vertical-dist' ? Math.abs(pb.y - pa.y) : dist(pa, pb);
};

/** Ask for a value or a formula ("d1/2"); returns [value, formula?]. */
function* askValue(ctx: CommandContext, name: string, def: string): Gen<[number, string | undefined] | null> {
  for (;;) {
    const r = yield { type: 'string', message: `${name} =`, defaultValue: def };
    const text = r.kind === 'string' ? r.value.trim() : r.kind === 'none' ? def : null;
    if (text === null) return null;
    const vars = parameterValues(ctx.doc);
    delete vars[name];
    try {
      const v = evalExpr(text, vars);
      if (!(v > 0)) { ctx.print('The value must be positive.'); continue; }
      return [v, /^[\d.eE+-]+$/.test(text) ? undefined : text];
    } catch (e) { ctx.print((e as Error).message); }
  }
}

const dimc = (kind: DimKind): CommandDefinition => ({
  name: CMD[kind],
  *run(ctx) {
    let a: ConRef | null, b: ConRef | undefined;
    if (kind === 'radius' || kind === 'diameter') a = yield* pickRound(ctx, 'Select arc or circle');
    else if (kind === 'angular') {
      a = yield* pickLine(ctx, 'Select first line');
      if (!a) return;
      b = (yield* pickLine(ctx, 'Select second line')) ?? undefined;
      if (!b) return;
    } else if (kind === 'aligned') a = yield* pickLine(ctx, 'Select a line or polyline segment');
    else {
      a = yield* pickPoint(ctx, 'Specify first constraint point');
      if (!a) return;
      b = (yield* pickPoint(ctx, 'Specify second constraint point')) ?? undefined;
      if (!b) return;
    }
    if (!a) return;
    const cur = measure(ctx.doc, kind, a, b);
    if (cur === null) { ctx.print('Those objects cannot take this constraint.'); return; }
    const same = (x?: ConRef, y?: ConRef) => (!x && !y) || (!!x && !!y && x.h === y.h && (x.part ?? '') === (y.part ?? ''));
    const existing = constraintList(ctx.doc).find((c) => c.kind === kind && same(c.a, a!) && same(c.b, b));
    const name = existing?.name ?? nextName(ctx.doc, PREFIX[kind]);
    const got = yield* askValue(ctx, name, existing?.expr ?? String(Math.round((existing?.value ?? cur) * 1e6) / 1e6));
    if (!got) return;
    const [value, expr] = got;
    if (existing) {
      saveList(ctx.doc, constraintList(ctx.doc).map((c) => {
        if (c.id !== existing.id) return c;
        const { expr: _e, ...rest } = c;
        return { ...rest, value, ...(expr && { expr }) };
      }));
      const more = refreshParameters(ctx.doc);
      solveConstraints(ctx.doc, new Set([a.h, ...(b ? [b.h] : []), ...more]));
    } else addConstraint(ctx, { kind, a, ...(b && { b }), value, name, ...(expr && { expr }) });
    ctx.print(`${name} = ${expr ? `${expr} = ` : ''}${kind === 'angular' ? `${Math.round(value * 1e4) / 1e4}°` : fmtLen(ctx, value)}`);
  },
});

const DIM_KINDS: DimKind[] = ['aligned', 'horizontal-dist', 'vertical-dist', 'angular', 'radius', 'diameter'];
const DIM_CMDS = DIM_KINDS.map(dimc);

/** DCLINEAR: horizontal or vertical distance, whichever the two points are further apart in. */
const DCLINEAR: CommandDefinition = {
  name: 'DCLINEAR',
  *run(ctx, opts) {
    const k = yield { type: 'keyword', message: 'Enter orientation', keywords: ['Horizontal', 'Vertical'], defaultValue: 'Horizontal' };
    const v = k.kind === 'keyword' ? k.value : k.kind === 'none' ? 'Horizontal' : null;
    if (!v) return;
    yield* DIM_CMDS.find((c) => c.name === (v === 'Vertical' ? 'DCVERTICAL' : 'DCHORIZONTAL'))!.run(ctx, opts);
  },
};

const DIMCONSTRAINT: CommandDefinition = {
  name: 'DIMCONSTRAINT',
  *run(ctx, opts) {
    const k = yield { type: 'keyword', message: 'Enter constraint type', keywords: ['LInear', 'Horizontal', 'Vertical', 'Aligned', 'ANgular', 'Radius', 'Diameter'], defaultValue: 'Aligned' };
    if (k.kind !== 'keyword') return;
    if (k.value === 'LInear') { yield* DCLINEAR.run(ctx, opts); return; }
    yield* DIM_CMDS.find((c) => c.name === `DC${k.value.toUpperCase()}`)!.run(ctx, opts);
  },
};

export const describeConstraint = (doc: CadDocument, c: Constraint): string => describe(doc, c);

/** Remove one constraint (the badge's ×), as an undoable change. */
export const deleteConstraint = (doc: CadDocument, id: number): boolean => {
  const list = constraintList(doc);
  if (!list.some((c) => c.id === id)) return false;
  doc.undo.begin('DELCONSTRAINT');
  try { saveList(doc, list.filter((c) => c.id !== id)); } finally { doc.undo.end(); }
  return true;
};

const describe = (doc: CadDocument, c: Constraint) => {
  const tag = (r: ConRef) => `${doc.entities.get(r.h)?.type ?? '?'} ${r.h}${r.part ? ` (${r.part})` : ''}`;
  if (c.name) return `${c.name} = ${c.expr ? `${c.expr} = ` : ''}${Math.round(c.value! * 1e6) / 1e6}  ${label(c.kind)} on ${tag(c.a)}${c.b ? ` + ${tag(c.b)}` : ''}`;
  return `${label(c.kind)}: ${tag(c.a)}${c.b ? ` + ${tag(c.b)}` : ''}${c.c ? ` about ${tag(c.c)}` : ''}`;
};

/** CONSTRAINTBAR: list the constraints on the selected objects. */
const CONSTRAINTBAR: CommandDefinition = {
  name: 'CONSTRAINTBAR', noUndo: true,
  *run(ctx) {
    const hs = new Set(yield* selectObjects(ctx));
    if (!hs.size) return;
    const mine = constraintList(ctx.doc).filter((c) => hs.has(c.a.h) || (c.b && hs.has(c.b.h)));
    ctx.print(mine.length ? mine.map((c) => `  ${describe(ctx.doc, c)}`).join('\n') : 'No constraints on the selected objects.');
  },
};

/** DELCONSTRAINT: remove every constraint on the selected objects. */
const DELCONSTRAINT: CommandDefinition = {
  name: 'DELCONSTRAINT',
  *run(ctx) {
    const hs = new Set(yield* selectObjects(ctx));
    if (!hs.size) return;
    const list = constraintList(ctx.doc);
    const keep = list.filter((c) => !hs.has(c.a.h) && !(c.b && hs.has(c.b.h)));
    saveList(ctx.doc, keep);
    ctx.print(`${list.length - keep.length} constraint(s) removed.`);
  },
};

/**
 * PARAMETERS at the command line: List every parameter, Edit one (a value or
 * a formula of others), add a New user parameter, or Delete a user parameter.
 * Changing one re-evaluates every formula that uses it and re-solves the drawing.
 */
const PARAMETERS: CommandDefinition = {
  name: 'PARAMETERS',
  *run(ctx) {
    const dims = () => constraintList(ctx.doc).filter((c) => c.name);
    const k = yield { type: 'keyword', message: 'Enter an option', keywords: ['List', 'Edit', 'New', 'Delete'], defaultValue: 'List' };
    if (k.kind !== 'keyword') return;
    if (k.value === 'List') {
      const lines = [
        ...userParams(ctx.doc).map((p) => `  ${p.name} = ${p.expr === String(p.value) ? '' : `${p.expr} = `}${Math.round(p.value * 1e6) / 1e6}  (user parameter)`),
        ...dims().map((c) => `  ${describe(ctx.doc, c)}`),
      ];
      ctx.print(lines.length ? lines.join('\n') : 'No parameters.');
      return;
    }
    const n = yield { type: 'string', message: k.value === 'New' ? 'Enter new parameter name' : 'Enter parameter name' };
    if (n.kind !== 'string') return;
    const name = n.value.trim();
    const user = userParams(ctx.doc).find((p) => p.name.toLowerCase() === name.toLowerCase());
    const c = dims().find((d) => d.name!.toLowerCase() === name.toLowerCase());
    if (k.value === 'New') {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) { ctx.print('A name starts with a letter and uses letters, digits and _.'); return; }
      if (user || c || FUNCS[name.toLowerCase()] || name.toLowerCase() === 'pi') { ctx.print(`"${name}" is already used.`); return; }
    } else if (k.value === 'Delete') {
      if (!user) { ctx.print(c ? `${c.name} belongs to a constraint; DELCONSTRAINT removes it.` : `No user parameter "${name}".`); return; }
      ctx.doc.setSysVar('_PARAMS', userParams(ctx.doc).filter((p) => p !== user));
      ctx.print(`${user.name} deleted. Formulas that used it keep their last values.`);
      return;
    } else if (!user && !c) { ctx.print(`No parameter "${name}".`); return; }
    const realName = user?.name ?? c?.name ?? name;
    const got = yield* askValue(ctx, realName, user?.expr ?? c?.expr ?? String(Math.round((c?.value ?? 1) * 1e6) / 1e6));
    if (!got) return;
    const [value, expr] = got;
    if (c) {
      saveList(ctx.doc, constraintList(ctx.doc).map((x) => {
        if (x.id !== c.id) return x;
        const { expr: _e, ...rest } = x;
        return { ...rest, value, ...(expr && { expr }) };
      }));
    } else {
      const p: UserParam = { name: realName, expr: expr ?? String(value), value };
      ctx.doc.setSysVar('_PARAMS', user ? userParams(ctx.doc).map((x) => (x === user ? p : x)) : [...userParams(ctx.doc), p]);
    }
    const more = refreshParameters(ctx.doc);
    solveConstraints(ctx.doc, new Set([...(c ? [c.a.h, ...(c.b ? [c.b.h] : [])] : []), ...more]));
    ctx.print(`${realName} = ${expr ? `${expr} = ` : ''}${Math.round(value * 1e6) / 1e6}`);
  },
};

export const CONSTRAINT_COMMANDS: CommandDefinition[] = [
  ...GEOM_CMDS, GEOMCONSTRAINT, ...DIM_CMDS, DCLINEAR, DIMCONSTRAINT, CONSTRAINTBAR, DELCONSTRAINT, PARAMETERS,
];
