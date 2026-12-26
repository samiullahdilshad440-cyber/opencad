import { clipboard, type CadEntity, type CommandDefinition } from '@opencad/cad-core';
import { confirmDiscard, openDrawing, saveDrawing } from '../state/actions';
import { registerUiCommands, setPlotDialogOpener, useUi } from '../state/store';
import { useCloud, type Dialog } from './cloud';
import { CLOUD_ENABLED } from './config';
import { attachDrawing, exportLocal, importDxfLocal, pickFile } from './localFiles';

const instant = (name: string, description: string, fn: () => void): CommandDefinition => ({
  name, description, noUndo: true,
  // eslint-disable-next-line require-yield
  *run() { fn(); },
});
const dialog = (d: Exclude<Dialog, null>) => () => {
  if (!CLOUD_ENABLED && d !== 'export') {
    useUi.getState().engine.print('Accounts, cloud drawings and sharing are not available on this site. Ctrl+S saves the drawing as a file on this computer (OPEN reads it back); EXPORT writes DXF or PDF.');
    return;
  }
  const { user, set } = useCloud.getState();
  set('dialog', !user && d !== 'export' ? 'signin' : d);
};

/**
 * SCRIPT: run an AutoCAD-style .scr file — one command-line entry per line
 * (an empty line is Enter). Lines starting with ";" are comments.
 */
export const runScript = (text: string): number => {
  const { engine } = useUi.getState();
  // Scripts start at the Command: prompt.
  if (engine.isActive) engine.cancel();
  const lines = text.replace(/\r/g, '').split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  let n = 0;
  for (const line of lines) {
    if (line.trimStart().startsWith(';')) continue;
    engine.submitText(line);
    n++;
  }
  engine.print(`Script finished: ${n} entries.`);
  return n;
};

setPlotDialogOpener(dialog('export'));

registerUiCommands(
  instant('NEW', 'Start a new drawing', () => { if (confirmDiscard()) useUi.getState().newDrawing(); }),
  instant('OPEN', 'Open a drawing file (.ocad)', () => { if (confirmDiscard()) openDrawing(); }),
  instant('SAVE', 'Save the drawing', () => saveDrawing(false)),
  instant('QSAVE', 'Save the drawing', () => saveDrawing(false)),
  instant('SAVEAS', 'Save the drawing under a new name', () => saveDrawing(true)),
  instant('SCRIPT', 'Run a script file (.scr)', () => { void pickFile('.scr,.txt').then(async (f) => { if (f) runScript(await f.text()); }); }),
  instant('DXFIN', 'Open a DXF file', () => { if (confirmDiscard()) void pickFile('.dxf').then((f) => f && importDxfLocal(f)); }),
  instant('XATTACH', 'Attach another drawing (.ocad or .dxf) as an external reference', () => { void pickFile('.ocad,.dxf,application/json').then((f) => f && attachDrawing(f)); }),
  instant('DXFOUT', 'Save the drawing as DXF (R12)', () => exportLocal('dxf')),
  instant('EXPORTPDF', 'Export to PDF', () => exportLocal('pdf')),
  instant('EXPORTSVG', 'Export to SVG', () => exportLocal('svg')),
  instant('EXPORT', 'Export to DXF, SVG or PDF', dialog('export')),
  instant('PLOT', 'Print / plot to PDF', dialog('export')),
  instant('CLOUDOPEN', 'Open a drawing from the cloud', dialog('projects')),
  instant('VERSIONS', 'Show saved versions of the cloud drawing', dialog('versions')),
  instant('SHARE', 'Share the cloud drawing', dialog('share')),
  instant('SIGNIN', 'Sign in to save drawings in the cloud', () => useCloud.getState().set('dialog', 'signin')),
);

// COPYCLIP/CUTCLIP contents survive reloads and are shared between tabs, like the system clipboard.
const CLIP_KEY = 'opencad.clipboard';
const readClip = () => {
  try {
    const raw = localStorage.getItem(CLIP_KEY);
    if (raw) clipboard.entities = JSON.parse(raw) as CadEntity[];
  } catch { /* ignore a corrupt or blocked store */ }
};
readClip();
clipboard.onCopy = (ents) => { try { localStorage.setItem(CLIP_KEY, JSON.stringify(ents)); } catch { /* too large */ } };
window.addEventListener('storage', (e) => { if (e.key === CLIP_KEY) readClip(); });
