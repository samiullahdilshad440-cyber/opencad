import { CadDocument, LockedLayerError, type CadEntity, type DocumentSnapshot, type EntityProps } from '@opencad/cad-core';
import { DocumentSnapshotSchema } from '@opencad/protocol';
import { saveNow, useCloud } from '../cloud/cloud';
import { useUi } from './store';

/** Edit several entities as ONE undo step (like a Properties-palette edit in AutoCAD). */
export const editEntities = (label: string, handles: string[], update: (e: CadEntity) => CadEntity) => {
  const { doc, engine } = useUi.getState();
  doc.undo.begin(label);
  try {
    doc.batch(() => { for (const h of handles) if (doc.get(h)) doc.modifyEntity(h, update); });
  } catch (err) {
    doc.undo.rollback();
    engine.print(err instanceof LockedLayerError ? `${err.message}; objects on locked layers were not changed.` : String(err));
    return;
  }
  doc.undo.end();
};

/** Ribbon Layers/Properties dropdowns: change selected objects, or the "current" setting when nothing is selected. */
export const applyProp = <K extends keyof EntityProps>(key: K, value: EntityProps[K]) => {
  const { doc, selection } = useUi.getState();
  if (selection.length) { editEntities('PROPERTIES', selection, (e) => ({ ...e, [key]: value })); return; }
  const sysvar = ({ layer: 'CLAYER', color: 'CECOLOR', linetype: 'CELTYPE', lineweight: 'CELWEIGHT' } as Record<string, string>)[key];
  if (sysvar) doc.setSysVar(sysvar, value as never);
};

// ─── Native file format (.ocad = validated JSON snapshot) ─────────────────

export const saveDrawing = (saveAs = false) => {
  const { doc, fileName, markSaved, engine } = useUi.getState();
  // Cloud drawings save in place (and autosave); Save As always writes a local copy.
  const cloud = useCloud.getState();
  if (!saveAs && cloud.project) {
    if (cloud.project.role === 'viewer') { engine.print('You can only view this drawing. Use Save As to keep a local copy.'); return; }
    void saveNow().then(() => engine.print(`Saved "${cloud.project?.name}" to the cloud.`));
    return;
  }
  let name = fileName;
  if (saveAs) {
    const n = window.prompt('Save drawing as', fileName);
    if (!n) return;
    name = n.endsWith('.ocad') ? n : `${n}.ocad`;
  }
  const blob = new Blob([JSON.stringify(doc.toJSON())], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  markSaved(name);
  engine.print(`Drawing saved as ${name}.`);
};

export const openDrawing = () => {
  const input = Object.assign(document.createElement('input'), { type: 'file', accept: '.ocad,application/json' });
  input.onchange = async () => {
    const file = input.files?.[0];
    if (!file) return;
    const { engine, loadSnapshot } = useUi.getState();
    if (file.size > 200 * 1024 * 1024) { engine.print('File is too large (limit 200 MB).'); return; }
    try {
      const parsed = DocumentSnapshotSchema.safeParse(JSON.parse(await file.text()));
      if (!parsed.success) { engine.print(`${file.name} is not a valid OpenCAD drawing.`); return; }
      loadSnapshot(parsed.data as DocumentSnapshot, file.name);
    } catch {
      engine.print(`Could not read ${file.name}.`);
    }
  };
  input.click();
};

export const confirmDiscard = () => !useUi.getState().dirty || window.confirm('Discard unsaved changes to the current drawing?');

export type { CadDocument };
