import type { CommandDefinition } from '@opencad/cad-core';
import { confirmDiscard } from '../state/actions';
import { registerUiCommands, useUi } from '../state/store';
import { useCloud, type Dialog } from './cloud';
import { exportLocal, importDxfLocal, pickFile } from './localFiles';

const instant = (name: string, description: string, fn: () => void): CommandDefinition => ({
  name, description, noUndo: true,
  // eslint-disable-next-line require-yield
  *run() { fn(); },
});
const dialog = (d: Exclude<Dialog, null>) => () => {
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

registerUiCommands(
  instant('SCRIPT', 'Run a script file (.scr)', () => { void pickFile('.scr,.txt').then(async (f) => { if (f) runScript(await f.text()); }); }),
  instant('DXFIN', 'Open a DXF file', () => { if (confirmDiscard()) void pickFile('.dxf').then((f) => f && importDxfLocal(f)); }),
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
