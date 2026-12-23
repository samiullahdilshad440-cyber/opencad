import { hatchRings } from '../entities/geometry';
import { findPattern, GRADIENT_NAMES, hatchArea, HATCH_PATTERNS } from '../entities/hatch';
import type { CadEntity, Color, HatchGradient, PolylineVertex } from '../entities/types';
import { rad2deg } from '../math/angle';
import { findBoundary, segsToLoop } from '../modify/boundary';
import { chainPaths, entityPath, mergeSegs, pathToGeometry, type Seg } from '../modify/path';
import { isPoint, selectObjects } from './builtins';
import { formatNumber } from './coords';
import { styleOf } from './modify2';
import type { CommandContext, CommandDefinition, PromptRequest, PromptResult } from './types';

/**
 * HATCH (-HATCH), GRADIENT, BOUNDARY and REGION. Boundaries come from a picked
 * internal point (planar face detection with islands) or from selected
 * closed objects.
 */

type Gen<T> = Generator<PromptRequest, T, PromptResult>;
const sv = (ctx: CommandContext, k: string, d: unknown) => ctx.doc.sysvars[k] ?? d;

/** Closed loops from selected objects: circles, closed polylines, ellipses and closed chains of lines/arcs. */
export const loopsFromObjects = (ents: CadEntity[]): { loops: PolylineVertex[][]; used: string[] } => {
  const loops: PolylineVertex[][] = [];
  const used: string[] = [];
  const open: { id: string; segs: Seg[] }[] = [];
  for (const e of ents) {
    if (e.type === 'ELLIPSE') {
      const full = Math.abs(Math.abs(e.endParam - e.startParam) - 2 * Math.PI) < 1e-9 || Math.abs(e.endParam - e.startParam) < 1e-12;
      if (!full) continue;
      const pts: PolylineVertex[] = [];
      for (let i = 0; i < 96; i++) {
        const t = (i / 96) * 2 * Math.PI, minor = { x: -e.majorAxis.y * e.ratio, y: e.majorAxis.x * e.ratio };
        pts.push({ x: e.center.x + e.majorAxis.x * Math.cos(t) + minor.x * Math.sin(t), y: e.center.y + e.majorAxis.y * Math.cos(t) + minor.y * Math.sin(t), bulge: 0 });
      }
      loops.push(pts); used.push(e.handle);
      continue;
    }
    const p = entityPath(e);
    if (!p) continue;
    if (p.closed) { loops.push(segsToLoop(p.segs)); used.push(e.handle); } else open.push({ id: e.handle, segs: p.segs });
  }
  for (const ch of chainPaths(open, 1e-6)) if (ch.closed) { loops.push(segsToLoop(mergeSegs(ch.segs))); used.push(...ch.ids); }
  return { loops, used };
};

interface FillSpec { pattern: string; scale: number; angle: number; gradient: HatchGradient | null }

function* pickPattern(ctx: CommandContext, cur: FillSpec): Gen<void> {
  ctx.print(`Patterns: ${HATCH_PATTERNS.map((p) => p.name).join(', ')}`);
  const n = yield { type: 'string', message: 'Enter a pattern name or [?/Solid]', defaultValue: cur.pattern };
  if (n.kind !== 'string') return;
  const v = n.value.trim().toUpperCase();
  if (v === '?') { for (const p of HATCH_PATTERNS) ctx.print(`  ${p.name.padEnd(8)} ${p.description}`); return; }
  const name = v === 'S' ? 'SOLID' : v;
  if (!findPattern(name)) { ctx.print(`Unknown pattern "${n.value}". Type ? to list the patterns.`); return; }
  cur.pattern = name;
  ctx.doc.setSysVar('HPNAME', name);
}

function* fillCommand(ctx: CommandContext, gradient: boolean): Gen<void> {
  const spec: FillSpec = {
    pattern: String(sv(ctx, 'HPNAME', 'ANSI31')),
    scale: Number(sv(ctx, 'HPSCALE', 1)) || 1,
    angle: Number(sv(ctx, 'HPANG', 0)) || 0,
    gradient: null,
  };
  if (gradient) {
    const c2 = sv(ctx, 'GFCLR2', null) as Color | null;
    spec.gradient = {
      name: (GRADIENT_NAMES as readonly string[]).includes(String(sv(ctx, 'GFNAME', 'LINEAR'))) ? sv(ctx, 'GFNAME', 'LINEAR') as HatchGradient['name'] : 'LINEAR',
      color2: c2 ?? { kind: 'rgb', r: 40, g: 70, b: 160 },
      angle: Number(sv(ctx, 'GFANG', 0)) || 0,
      centered: true,
    };
  }
  const describe = () => (spec.gradient
    ? `Gradient ${spec.gradient.name}, angle ${formatNumber(rad2deg(spec.gradient.angle), 0)}`
    : `Pattern ${spec.pattern}${spec.pattern === 'SOLID' ? '' : `, scale ${formatNumber(spec.scale, 4)}, angle ${formatNumber(rad2deg(spec.angle), 0)}`}`);
  const made: string[] = [];
  const addHatch = (loops: PolylineVertex[][]) => {
    const e = ctx.doc.addEntity({ type: 'HATCH', loops, pattern: spec.gradient ? 'SOLID' : spec.pattern, scale: spec.scale, angle: spec.angle, gradient: spec.gradient ? { ...spec.gradient } : null });
    made.push(e.handle);
    const area = hatchArea(hatchRings(e as Extract<CadEntity, { type: 'HATCH' }>));
    ctx.print(`Hatch created: ${loops.length} boundar${loops.length === 1 ? 'y' : 'ies'}, area = ${formatNumber(area, (ctx.doc.sysvars.LUPREC as number) ?? 4)}`);
  };
  ctx.print(describe());
  for (;;) {
    const kws = gradient ? ['Select objects', 'Undo', 'Gradient', 'Color', 'Angle'] : ['Select objects', 'Undo', 'Pattern', 'Scale', 'Angle'];
    const r = yield { type: 'point', message: 'Pick internal point', keywords: kws, allowNone: true };
    if (r.kind === 'keyword') {
      switch (r.value) {
        case 'Undo': {
          const h = made.pop();
          if (h && ctx.doc.get(h)) ctx.doc.deleteEntity(h); else ctx.print('Nothing to undo.');
          break;
        }
        case 'Pattern': yield* pickPattern(ctx, spec); break;
        case 'Scale': {
          const s = yield { type: 'distance', message: 'Specify a scale for the pattern', defaultValue: spec.scale };
          if (s.kind === 'number' && s.value > 0) { spec.scale = s.value; ctx.doc.setSysVar('HPSCALE', s.value); }
          break;
        }
        case 'Angle': {
          const a = yield { type: 'angle', message: gradient ? 'Specify gradient angle' : 'Specify an angle for the pattern', defaultValue: rad2deg(gradient ? spec.gradient!.angle : spec.angle) };
          if (a.kind !== 'number') break;
          if (gradient) { spec.gradient!.angle = a.value; ctx.doc.setSysVar('GFANG', a.value); } else { spec.angle = a.value; ctx.doc.setSysVar('HPANG', a.value); }
          break;
        }
        case 'Gradient': {
          const g = yield { type: 'keyword', message: 'Enter gradient type', keywords: [...GRADIENT_NAMES], defaultValue: spec.gradient!.name };
          if (g.kind === 'keyword') { spec.gradient!.name = g.value as HatchGradient['name']; ctx.doc.setSysVar('GFNAME', g.value); }
          break;
        }
        case 'Color': {
          const c = yield { type: 'integer', message: 'Enter second gradient color (ACI 1-255)', defaultValue: spec.gradient!.color2.kind === 'aci' ? spec.gradient!.color2.index : 7 };
          if (c.kind === 'number' && c.value >= 1 && c.value <= 255) { spec.gradient!.color2 = { kind: 'aci', index: c.value }; ctx.doc.setSysVar('GFCLR2', spec.gradient!.color2); }
          break;
        }
        case 'Select objects': {
          const hs = yield* selectObjects(ctx);
          const { loops } = loopsFromObjects(hs.map((h) => ctx.doc.require(h)));
          if (!loops.length) { ctx.print('No closed objects selected (use circles, closed polylines or closed chains of lines and arcs).'); break; }
          addHatch(loops);
          break;
        }
      }
      ctx.print(describe());
      continue;
    }
    if (!isPoint(r)) return;
    ctx.print('Analyzing the selected data...');
    const loops = findBoundary(ctx.doc, r.point);
    if (!loops) { ctx.print('Valid hatch boundary not found. The point must be inside an area closed by lines, arcs, circles or polylines.'); continue; }
    addHatch(loops);
  }
}

const HATCH: CommandDefinition = { name: 'HATCH', *run(ctx) { yield* fillCommand(ctx, false); } };
const GRADIENT: CommandDefinition = { name: 'GRADIENT', *run(ctx) { yield* fillCommand(ctx, true); } };

const BOUNDARY: CommandDefinition = {
  name: 'BOUNDARY',
  *run(ctx) {
    let total = 0;
    for (;;) {
      const r = yield { type: 'point', message: 'Pick internal point', allowNone: true };
      if (!isPoint(r)) break;
      const loops = findBoundary(ctx.doc, r.point);
      if (!loops) { ctx.print('Valid boundary not found.'); continue; }
      for (const l of loops) ctx.doc.addEntity({ type: 'LWPOLYLINE', vertices: l, closed: true, constantWidth: 0 });
      total += loops.length;
    }
    ctx.print(`BOUNDARY created ${total} polyline${total === 1 ? '' : 's'}`);
  },
};

/**
 * REGION: closed areas become closed polylines (OpenCAD's region stand-in —
 * they can be hatched, extruded and measured with AREA). Closed chains of
 * lines and arcs are joined; circles and closed polylines already qualify.
 */
const REGION: CommandDefinition = {
  name: 'REGION',
  *run(ctx) {
    const hs = yield* selectObjects(ctx);
    const ents = hs.map((h) => ctx.doc.require(h));
    const already = ents.filter((e) => (e.type === 'CIRCLE' || (e.type === 'LWPOLYLINE' && e.closed))).length;
    const open: { id: string; segs: Seg[] }[] = [];
    for (const e of ents) { const p = entityPath(e); if (p && !p.closed) open.push({ id: e.handle, segs: p.segs }); }
    let made = 0;
    ctx.doc.batch(() => {
      for (const ch of chainPaths(open, 1e-6)) {
        if (!ch.closed) continue;
        const g = pathToGeometry(mergeSegs(ch.segs), true, { polyline: true });
        if (!g) continue;
        ctx.doc.addEntity(g, styleOf(ctx.doc.require(ch.ids[0]!)));
        for (const h of ch.ids) ctx.doc.deleteEntity(h);
        made++;
      }
    });
    ctx.print(`${made + already} loop${made + already === 1 ? '' : 's'} extracted.`);
    ctx.print(`${made + already} Region${made + already === 1 ? '' : 's'} created${already ? ` (${already} already closed)` : ''}.`);
  },
};

export const HATCH_COMMANDS: CommandDefinition[] = [HATCH, GRADIENT, BOUNDARY, REGION];
