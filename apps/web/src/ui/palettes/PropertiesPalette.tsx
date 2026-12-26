import { memo, useState } from 'react';
import {
  attributeRows, deg2rad, entityLength, hasAttributes, hatchArea, isDimension, hatchRings, unitsLabel, formatNumber, mat4Det3, normAngle, rad2deg, shapeVolume, type CadEntity, type Color, type EntityType,
} from '@opencad/cad-core';
import { colorLabel, LINEWEIGHTS, lineweightLabel, STANDARD_COLORS } from '../../cad/colors';
import { editEntities, applyProp } from '../../state/actions';
import { useUi } from '../../state/store';
import { Icon } from '../icons';
import { LINETYPES } from '@opencad/renderer';

const VARIES = '*VARIES*';

/** Geometry rows per entity type: label, getter, optional setter (read-only when absent). */
type Row<E> = { label: string; get: (e: E) => number | string; set?: (e: E, v: number) => E; angle?: boolean };
/** Per-type rows are typed against their own entity, then widened once here. */
const R = <E,>(r: Row<E>[]) => r as unknown as Row<CadEntity>[];
const rows: Partial<Record<EntityType, Row<CadEntity>[]>> = {
  LINE: R<Ln>([
    { label: 'Start X', get: (e: Ln) => e.start.x, set: (e: Ln, v) => ({ ...e, start: { ...e.start, x: v } }) },
    { label: 'Start Y', get: (e: Ln) => e.start.y, set: (e: Ln, v) => ({ ...e, start: { ...e.start, y: v } }) },
    { label: 'End X', get: (e: Ln) => e.end.x, set: (e: Ln, v) => ({ ...e, end: { ...e.end, x: v } }) },
    { label: 'End Y', get: (e: Ln) => e.end.y, set: (e: Ln, v) => ({ ...e, end: { ...e.end, y: v } }) },
    { label: 'Delta X', get: (e: Ln) => e.end.x - e.start.x },
    { label: 'Delta Y', get: (e: Ln) => e.end.y - e.start.y },
    { label: 'Length', get: (e: Ln) => Math.hypot(e.end.x - e.start.x, e.end.y - e.start.y) },
    { label: 'Angle', angle: true, get: (e: Ln) => normAngle(Math.atan2(e.end.y - e.start.y, e.end.x - e.start.x)) },
  ]),
  CIRCLE: R<Ci>([
    { label: 'Center X', get: (e: Ci) => e.center.x, set: (e: Ci, v) => ({ ...e, center: { ...e.center, x: v } }) },
    { label: 'Center Y', get: (e: Ci) => e.center.y, set: (e: Ci, v) => ({ ...e, center: { ...e.center, y: v } }) },
    { label: 'Radius', get: (e: Ci) => e.radius, set: (e: Ci, v) => (v > 0 ? { ...e, radius: v } : e) },
    { label: 'Diameter', get: (e: Ci) => e.radius * 2, set: (e: Ci, v) => (v > 0 ? { ...e, radius: v / 2 } : e) },
    { label: 'Circumference', get: (e: Ci) => 2 * Math.PI * e.radius, set: (e: Ci, v) => (v > 0 ? { ...e, radius: v / (2 * Math.PI) } : e) },
    { label: 'Area', get: (e: Ci) => Math.PI * e.radius ** 2, set: (e: Ci, v) => (v > 0 ? { ...e, radius: Math.sqrt(v / Math.PI) } : e) },
  ]),
  ARC: R<Ar>([
    { label: 'Center X', get: (e: Ar) => e.center.x, set: (e: Ar, v) => ({ ...e, center: { ...e.center, x: v } }) },
    { label: 'Center Y', get: (e: Ar) => e.center.y, set: (e: Ar, v) => ({ ...e, center: { ...e.center, y: v } }) },
    { label: 'Radius', get: (e: Ar) => e.radius, set: (e: Ar, v) => (v > 0 ? { ...e, radius: v } : e) },
    { label: 'Start angle', angle: true, get: (e: Ar) => e.startAngle, set: (e: Ar, v) => ({ ...e, startAngle: normAngle(v) }) },
    { label: 'End angle', angle: true, get: (e: Ar) => e.endAngle, set: (e: Ar, v) => ({ ...e, endAngle: normAngle(v) }) },
    { label: 'Total angle', angle: true, get: (e: Ar) => normAngle(e.endAngle - e.startAngle) },
    { label: 'Arc length', get: (e: Ar) => e.radius * normAngle(e.endAngle - e.startAngle) },
  ]),
  LWPOLYLINE: R<Pl>([
    { label: 'Vertices', get: (e: Pl) => e.vertices.length },
    { label: 'Global width', get: (e: Pl) => e.constantWidth, set: (e: Pl, v) => (v >= 0 ? { ...e, constantWidth: v } : e) },
    { label: 'Length', get: (e: Pl) => entityLength(e) },
    { label: 'Area', get: (e: Pl) => (e.closed ? polyArea(e) : 0) },
  ]),
  POINT: R<Pt>([
    { label: 'Position X', get: (e: Pt) => e.position.x, set: (e: Pt, v) => ({ ...e, position: { ...e.position, x: v } }) },
    { label: 'Position Y', get: (e: Pt) => e.position.y, set: (e: Pt, v) => ({ ...e, position: { ...e.position, y: v } }) },
  ]),
  '3DSOLID': R<So>([
    { label: 'Solid type', get: (e: So) => (e.shape.kind === 'SUBD' ? `Mesh (${e.shape.faces.length} faces)` : e.shape.kind[0] + e.shape.kind.slice(1).toLowerCase()) },
    { label: 'Smoothness', get: (e: So) => (e.shape.kind === 'SUBD' ? `Level ${e.shape.level}` : 'None') },
    { label: 'Position X', get: (e: So) => e.matrix[12]! },
    { label: 'Position Y', get: (e: So) => e.matrix[13]! },
    { label: 'Position Z', get: (e: So) => e.matrix[14]! },
    { label: 'Volume', get: (e: So) => shapeVolume(e.shape) * Math.abs(mat4Det3(e.matrix)) },
  ]),
  HATCH: R<Ha>([
    { label: 'Pattern', get: (e: Ha) => (e.gradient ? `Gradient ${e.gradient.name}` : e.pattern) },
    { label: 'Scale', get: (e: Ha) => e.scale, set: (e: Ha, v) => (v > 0 ? { ...e, scale: v } : e) },
    { label: 'Angle', angle: true, get: (e: Ha) => e.angle, set: (e: Ha, v) => ({ ...e, angle: v }) },
    { label: 'Boundaries', get: (e: Ha) => e.loops.length },
    { label: 'Area', get: (e: Ha) => hatchArea(hatchRings(e)) },
  ]),
  INSERT: R<In>([
    { label: 'Name', get: (e: In) => (e.dim ? `Dimension (${e.dim.kind})` : e.block) },
    { label: 'Measurement', get: (e: In) => (e.dim?.value !== undefined ? e.dim.value : '') },
    { label: 'Associative', get: (e: In) => (e.dim ? (e.dim.assoc ? 'Yes' : 'No') : '') },
    { label: 'Position X', get: (e: In) => e.position.x, set: (e: In, v) => ({ ...e, position: { ...e.position, x: v } }) },
    { label: 'Position Y', get: (e: In) => e.position.y, set: (e: In, v) => ({ ...e, position: { ...e.position, y: v } }) },
    { label: 'Rotation', angle: true, get: (e: In) => normAngle(Math.atan2(e.xAxis.y, e.xAxis.x)) },
    { label: 'Scale', get: (e: In) => Math.hypot(e.xAxis.x, e.xAxis.y),
      set: (e: In, v) => {
        if (!(v > 0)) return e;
        const k = v / Math.hypot(e.xAxis.x, e.xAxis.y);
        return { ...e, xAxis: { x: e.xAxis.x * k, y: e.xAxis.y * k }, yAxis: { x: e.yAxis.x * k, y: e.yAxis.y * k } };
      } },
    { label: 'Objects', get: (e: In) => e.entities.length },
  ]),
  TEXT: R<Tx>([
    { label: 'Position X', get: (e: Tx) => e.position.x, set: (e: Tx, v) => ({ ...e, position: { ...e.position, x: v } }) },
    { label: 'Position Y', get: (e: Tx) => e.position.y, set: (e: Tx, v) => ({ ...e, position: { ...e.position, y: v } }) },
    { label: 'Height', get: (e: Tx) => e.height, set: (e: Tx, v) => (v > 0 ? { ...e, height: v } : e) },
    { label: 'Rotation', angle: true, get: (e: Tx) => e.rotation, set: (e: Tx, v) => ({ ...e, rotation: v }) },
  ]),
};
type Ln = Extract<CadEntity, { type: 'LINE' }>; type Ci = Extract<CadEntity, { type: 'CIRCLE' }>;
type Ar = Extract<CadEntity, { type: 'ARC' }>; type Pl = Extract<CadEntity, { type: 'LWPOLYLINE' }>;
type Pt = Extract<CadEntity, { type: 'POINT' }>; type Ha = Extract<CadEntity, { type: 'HATCH' }>; type In = Extract<CadEntity, { type: 'INSERT' }>; type Tx = Extract<CadEntity, { type: 'TEXT' }>;
type So = Extract<CadEntity, { type: '3DSOLID' }>;

const polyArea = (e: Pl) => {
  let a = 0;
  const v = e.vertices;
  for (let i = 0; i < v.length; i++) { const p = v[i]!, q = v[(i + 1) % v.length]!; a += p.x * q.y - q.x * p.y; }
  return Math.abs(a / 2);
};

const TYPE_LABEL: Record<EntityType, string> = {
  LINE: 'Line', RAY: 'Ray', XLINE: 'Xline', CIRCLE: 'Circle', ARC: 'Arc', POINT: 'Point', LWPOLYLINE: 'Polyline', ELLIPSE: 'Ellipse', TEXT: 'Text', HATCH: 'Hatch', INSERT: 'Block Reference', '3DSOLID': '3D Solid',
};

const ValueInput = ({ value, onCommit, readOnly }: { value: string; onCommit?: (v: string) => void; readOnly?: boolean }) => {
  const [draft, setDraft] = useState<string | null>(null);
  if (readOnly || !onCommit) return <span className="px-1 text-ink-dim truncate">{value}</span>;
  return (
    <input value={draft ?? value} onFocus={(e) => { setDraft(value); e.target.select(); }}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => { if (draft !== null && draft !== value) onCommit(draft); setDraft(null); }}
      onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') { setDraft(null); (e.target as HTMLInputElement).blur(); } }}
      className="w-full bg-transparent px-1 outline-none focus:bg-chrome-900 focus:ring-1 focus:ring-accent" />
  );
};

const Section = ({ title, children }: { title: string; children: React.ReactNode }) => {
  const [open, setOpen] = useState(true);
  return (
    <div>
      <button onClick={() => setOpen(!open)} className="w-full flex items-center gap-1 h-[22px] px-1 bg-chrome-600 text-[11px] font-semibold uppercase tracking-wide">
        <Icon name="chevronDown" size={11} className={open ? '' : '-rotate-90'} />{title}
      </button>
      {open && <div className="divide-y divide-chrome-600/50">{children}</div>}
    </div>
  );
};
const Field = ({ label, children }: { label: string; children: React.ReactNode }) => (
  <div className="grid grid-cols-[46%_54%] items-center min-h-[22px]">
    <span className="px-2 text-ink-dim truncate">{label}</span>
    <span className="border-l border-chrome-600/50 min-w-0">{children}</span>
  </div>
);

const same = <T,>(xs: T[], key: (x: T) => string): string => {
  if (!xs.length) return '';
  const k = key(xs[0]!);
  return xs.every((x) => key(x) === k) ? k : VARIES;
};

/** Properties palette (PR / Ctrl+1). */
export const PropertiesPalette = memo(function PropertiesPalette() {
  useUi((s) => s.docVersion);
  const doc = useUi((s) => s.doc);
  const selection = useUi((s) => s.selection);
  const set = useUi((s) => s.set);
  const [typeFilter, setTypeFilter] = useState<EntityType | 'ALL'>('ALL');
  const prec = doc.sysvars.LUPREC as number;

  const all = selection.map((h) => doc.get(h)).filter((e): e is CadEntity => !!e);
  const types = [...new Set(all.map((e) => e.type))];
  const filter = types.includes(typeFilter as EntityType) ? typeFilter : 'ALL';
  const ents = filter === 'ALL' ? all : all.filter((e) => e.type === filter);
  const singleType = types.length === 1 ? types[0]! : filter !== 'ALL' ? filter : null;

  const edit = (fn: (e: CadEntity) => CadEntity) => editEntities('PROPERTIES', ents.map((e) => e.handle), fn);
  const layers = [...doc.layers.values()];

  const general = ents.length ? (
    <>
      <Field label="Color">
        <select className="w-full bg-transparent outline-none" value={same(ents, (e) => (e.color.kind === 'aci' ? String(e.color.index) : 'rgb'))}
          onChange={(e) => edit((x) => ({ ...x, color: { kind: 'aci', index: Number(e.target.value) } as Color }))}>
          {same(ents, (e) => JSON.stringify(e.color)) === VARIES && <option value={VARIES}>{VARIES}</option>}
          {[256, 0, ...STANDARD_COLORS].map((i) => <option key={i} value={i} className="bg-chrome-800">{colorLabel({ kind: 'aci', index: i })}</option>)}
        </select>
      </Field>
      <Field label="Layer">
        <select className="w-full bg-transparent outline-none" value={same(ents, (e) => e.layer)} onChange={(e) => edit((x) => ({ ...x, layer: e.target.value }))}>
          {same(ents, (e) => e.layer) === VARIES && <option value={VARIES}>{VARIES}</option>}
          {layers.map((l) => <option key={l.name} className="bg-chrome-800">{l.name}</option>)}
        </select>
      </Field>
      <Field label="Linetype">
        <select className="w-full bg-transparent outline-none" value={same(ents, (e) => e.linetype)} onChange={(e) => edit((x) => ({ ...x, linetype: e.target.value }))}>
          {same(ents, (e) => e.linetype) === VARIES && <option value={VARIES}>{VARIES}</option>}
          {['ByLayer', 'ByBlock', ...LINETYPES.map((l) => l.name)].map((n) => <option key={n} className="bg-chrome-800">{n}</option>)}
        </select>
      </Field>
      <Field label="Lineweight">
        <select className="w-full bg-transparent outline-none" value={same(ents, (e) => String(e.lineweight))} onChange={(e) => edit((x) => ({ ...x, lineweight: Number(e.target.value) }))}>
          {same(ents, (e) => String(e.lineweight)) === VARIES && <option value={VARIES}>{VARIES}</option>}
          {[-1, -2, -3, ...LINEWEIGHTS].map((w) => <option key={w} value={w} className="bg-chrome-800">{lineweightLabel(w)}</option>)}
        </select>
      </Field>
      <Field label="Transparency">
        <ValueInput value={same(ents, (e) => (e.transparency < 0 ? 'ByLayer' : String(e.transparency)))}
          onCommit={(v) => { const n = v.toLowerCase() === 'bylayer' ? -1 : Math.max(0, Math.min(90, Math.round(Number(v)))); if (Number.isFinite(n)) edit((x) => ({ ...x, transparency: n })); }} />
      </Field>
    </>
  ) : (
    <>
      <Field label="Color"><span className="px-1">{colorLabel((doc.sysvars.CECOLOR as Color | undefined) ?? { kind: 'aci', index: 256 })}</span></Field>
      <Field label="Layer">
        <select className="w-full bg-transparent outline-none" value={doc.sysvars.CLAYER} onChange={(e) => applyProp('layer', e.target.value)}>
          {layers.map((l) => <option key={l.name} className="bg-chrome-800">{l.name}</option>)}
        </select>
      </Field>
      <Field label="Linetype"><span className="px-1">{(doc.sysvars.CELTYPE as string | undefined) ?? 'ByLayer'}</span></Field>
      <Field label="Lineweight"><span className="px-1">{lineweightLabel((doc.sysvars.CELWEIGHT as number | undefined) ?? -1)}</span></Field>
    </>
  );

  const geomRows = singleType ? (rows[singleType] ?? []) : [];
  const fmt = (r: Row<CadEntity>, e: CadEntity) => {
    const v = r.get(e);
    return typeof v === 'number' ? (r.angle ? formatNumber(rad2deg(v), 0) : formatNumber(v, prec)) : v;
  };

  return (
    <aside className="w-[270px] shrink-0 bg-chrome-700 border-l border-black/40 flex flex-col text-[12px]" aria-label="Properties">
      <div className="flex items-center h-[26px] bg-chrome-600 px-2">
        <span className="flex-1 font-semibold">Properties</span>
        <button title="Close (Ctrl+1)" className="p-0.5 rounded-sm hover:bg-chrome-500" onClick={() => set('showProperties', false)}><Icon name="close" size={14} /></button>
      </div>
      <div className="p-1.5 border-b border-chrome-600">
        <select className="w-full h-[24px] bg-chrome-800 border border-chrome-500 rounded-sm" value={filter} onChange={(e) => setTypeFilter(e.target.value as EntityType | 'ALL')}>
          {all.length === 0 && <option value="ALL">No selection</option>}
          {all.length > 0 && <option value="ALL">{types.length === 1 ? TYPE_LABEL[types[0]!] : 'All'} ({all.length})</option>}
          {types.length > 1 && types.map((t) => <option key={t} value={t}>{TYPE_LABEL[t]} ({all.filter((e) => e.type === t).length})</option>)}
        </select>
      </div>
      <div className="flex-1 overflow-y-auto">
        <Section title="General">{general}</Section>
        {geomRows.length > 0 && (
          <Section title="Geometry">
            {geomRows.map((r) => (
              <Field key={r.label} label={r.label}>
                <ValueInput value={same(ents, (e) => fmt(r, e))} readOnly={!r.set}
                  onCommit={(v) => {
                    const n = Number(v);
                    if (!Number.isFinite(n) || !r.set) return;
                    edit((e) => r.set!(e, r.angle ? deg2rad(n) : n));
                  }} />
              </Field>
            ))}
            {singleType === 'LWPOLYLINE' && (
              <Field label="Closed">
                <select className="w-full bg-transparent outline-none" value={same(ents, (e) => String((e as Pl).closed))}
                  onChange={(e) => edit((x) => ({ ...(x as Pl), closed: e.target.value === 'true' }))}>
                  <option value="true" className="bg-chrome-800">Yes</option><option value="false" className="bg-chrome-800">No</option>
                </select>
              </Field>
            )}
            {singleType === 'INSERT' && ents.every((e) => isDimension(e)) && ents.length === 1 && (
              <Field label="Text override">
                <ValueInput value={(ents[0] as In).dim?.text ?? '<>'} onCommit={(v) => {
                  // Rebuild through TEXTEDIT so the dimension keeps its geometry and undo works.
                  const h = ents[0]!.handle, d = (ents[0] as In).dim!;
                  const engine = useUi.getState().engine;
                  engine.run('TEXTEDIT');
                  engine.submitEntity(h, d.loc ?? { x: 0, y: 0 });
                  engine.submitText(v.trim() || '.');
                  engine.submitText('');
                }} />
              </Field>
            )}
            {singleType === 'INSERT' && ents.length === 1 && hasAttributes(ents[0]!) && attributeRows(ents[0] as In).map((r) => (
              <Field key={r.tag} label={r.tag}>
                <ValueInput value={r.value} onCommit={(v) => edit((x) => ({ ...(x as In), attribs: { ...(x as In).attribs, [r.tag]: v } }))} />
              </Field>
            ))}
            {singleType === 'TEXT' && ents.length === 1 && (ents[0] as Tx).attdef && (['tag', 'prompt', 'default'] as const).map((k) => (
              <Field key={k} label={k === 'tag' ? 'Tag' : k === 'prompt' ? 'Prompt' : 'Default'}>
                <ValueInput value={(ents[0] as Tx).attdef![k]} onCommit={(v) => edit((x) => {
                  const t = x as Tx, d = { ...t.attdef!, [k]: k === 'tag' ? v.trim().toUpperCase() || t.attdef!.tag : v };
                  return { ...t, attdef: d, value: d.tag };
                })} />
              </Field>
            ))}
            {singleType === 'TEXT' && !(ents.length === 1 && (ents[0] as Tx).attdef) && (
              <Field label="Contents"><ValueInput value={same(ents, (e) => (e as Tx).value)} onCommit={(v) => edit((x) => ({ ...(x as Tx), value: v }))} /></Field>
            )}
          </Section>
        )}
        {ents.length === 0 && (
          <Section title="View">
            <Field label="Units"><span className="px-1">{unitsLabel(doc.sysvars, ', ')}</span></Field>
            <Field label="Objects"><span className="px-1">{doc.entities.size}</span></Field>
            <Field label="Layers"><span className="px-1">{doc.layers.size}</span></Field>
          </Section>
        )}
      </div>
    </aside>
  );
});
