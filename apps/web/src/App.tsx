import { lazy, Suspense, useEffect } from 'react';
import { useUi } from './state/store';
import { initCloud } from './cloud/cloud';
import './cloud/commands';
import { CloudDialogs } from './ui/dialogs/CloudDialogs';
import { SettingsDialog } from './ui/dialogs/SettingsDialog';
import { ShortcutsDialog } from './ui/dialogs/ShortcutsDialog';
import { HelpDialog } from './ui/dialogs/HelpDialog';
import { AttributeDialog } from './ui/dialogs/AttributeDialog';
import { TextEditorDialog } from './ui/dialogs/TextEditorDialog';
import { Ribbon } from './ui/ribbon/Ribbon';
import { installKeyboard } from './ui/shell/keyboard';
import { StatusBar } from './ui/shell/StatusBar';
import { FileTabs, TitleBar } from './ui/shell/TitleBar';
import { Viewport } from './ui/shell/Viewport';

// Palettes are split out of the initial bundle (opened on demand).
const LayerManager = lazy(() => import('./ui/palettes/LayerManager').then((m) => ({ default: m.LayerManager })));
const ToolPalettes = lazy(() => import('./ui/palettes/ToolPalettes').then((m) => ({ default: m.ToolPalettes })));
const PropertiesPalette = lazy(() => import('./ui/palettes/PropertiesPalette').then((m) => ({ default: m.PropertiesPalette })));

export const App = () => {
  const showLayers = useUi((s) => s.showLayers);
  const showProperties = useUi((s) => s.showProperties);
  const showToolPalettes = useUi((s) => s.showToolPalettes);
  useEffect(() => installKeyboard(), []);
  useEffect(() => { void initCloud(); }, []);
  useEffect(() => {
    const { engine } = useUi.getState();
    if (engine.history.length === 0) {
      engine.print('Welcome to OpenCAD. Type a command (e.g. L for LINE, C for CIRCLE) — aliases work like in AutoCAD tutorials.');
      engine.print('F3 Osnap · F7 Grid · F8 Ortho · F10 Polar · F12 Dynamic Input · mouse wheel to zoom, middle-drag to pan.');
    }
  }, []);
  return (
    <div className="h-full flex flex-col">
      <TitleBar />
      <Ribbon />
      <FileTabs />
      <div className="flex-1 flex min-h-0 relative">
        <Viewport />
        <Suspense fallback={null}>
          {showProperties && <PropertiesPalette />}
          {showLayers && <LayerManager />}
          {showToolPalettes && <ToolPalettes />}
        </Suspense>
      </div>
      <StatusBar />
      <CloudDialogs />
      <SettingsDialog />
      <ShortcutsDialog />
      <HelpDialog />
      <AttributeDialog />
      <TextEditorDialog />
    </div>
  );
};
