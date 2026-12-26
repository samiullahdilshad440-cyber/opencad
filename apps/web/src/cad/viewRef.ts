import type { StandardView, Vec2, VisualStyleName } from '@opencad/cad-core';
import { activeViewport, currentTab, isViewport, VISUAL_STYLE_LABELS } from '@opencad/cad-core';
import { host, useUi } from '../state/store';
import { setTitleGetter, ViewController } from './ViewController';

/**
 * The single ViewController instance. It reads chrome settings straight from
 * the store each frame (getState — no React subscription in the hot path).
 */
export const view = new ViewController({
  getSelection: () => useUi.getState().selection,
  onSelectionChange: (h) => useUi.getState().setSelection(h),
  getSettings: () => {
    const s = useUi.getState();
    return {
      osnap: s.toggles.OSNAP, otrack: s.toggles.OTRACK, dyn: s.toggles.DYNMODE, lwDisplay: s.toggles.LWDISPLAY,
      transparency: s.toggles.TRANSPARENCY, layout: s.layout, visualStyle: s.visualStyle,
    };
  },
  onViewInfo: ({ viewName, perspective }) => useUi.setState({ viewName, perspective }),
  onCursor: (p) => cursorListener?.(p),
});

let cursorListener: ((p: { x: number; y: number } | null) => void) | null = null;
/** Live collaboration listens to the cursor (presence). */
export const setCursorListener = (fn: typeof cursorListener) => { cursorListener = fn; };
setTitleGetter(() => useUi.getState().fileName.replace(/\.ocad$/, ''));

// Bind to the current session and re-bind whenever a drawing is created/opened.
view.setSession(useUi.getState().doc, useUi.getState().engine);
useUi.subscribe((s, prev) => {
  if (s.doc !== prev.doc) view.setSession(s.doc, s.engine);
  if (s.selection !== prev.selection || s.toggles !== prev.toggles || s.layout !== prev.layout || s.visualStyle !== prev.visualStyle) view.requestFrame();
});

export const setVisualStyle = (style: VisualStyleName) => {
  // Inside a layout viewport (MSPACE) the style belongs to that viewport, and plots with it.
  const { doc } = useUi.getState();
  const vp = activeViewport(doc);
  if (vp && currentTab(doc) !== 'Model') {
    try {
      doc.undo.begin('VSCURRENT');
      doc.modifyEntity(vp.handle, (x) => {
        if (!isViewport(x)) return x;
        const { style: _s, ...rest } = x.vport;
        return { ...x, vport: { ...rest, ...(style !== '2dwireframe' && { style }) } };
      });
    } catch (e) { useUi.getState().engine.print(e instanceof Error ? e.message : String(e)); } finally { doc.undo.end(); }
    view.requestFrame();
    return;
  }
  useUi.setState({ visualStyle: style });
  view.requestFrame();
};

// View commands from the command line (ZOOM, PAN, REGEN, VSCURRENT, -VIEW, 3DORBIT, PERSPECTIVE, PLAN).
host.view = (a) => {
  switch (a.type) {
    case 'pan': view.startPanMode(); break;
    case 'regen': view.requestFrame(); break;
    case 'visualStyle': setVisualStyle(a.style); break;
    case 'view': view.setStandardView(a.name); break;
    case 'orbit': view.startOrbitMode(a.free); break;
    case 'perspective': view.setPerspective(a.on); break;
    case 'plan': view.planView(); break;
    case 'zoom': {
      const m = a.mode.toLowerCase();
      const args = (a.args ?? {}) as { a?: Vec2; b?: Vec2; center?: Vec2; height?: number; factor?: number };
      if (m === 'window' && args.a && args.b) view.zoomWindow(args.a, args.b);
      else if (m === 'center' && args.center) view.zoomCenter(args.center, args.height, args.factor);
      else if (m === 'scale' && args.factor) view.zoomBy(args.factor);
      else if (m === 'scaleextents' && args.factor) { view.zoomExtents(); view.zoomBy(args.factor); }
      else if (m.startsWith('e') || m.startsWith('a')) view.zoomExtents();
      else if (m.startsWith('p')) view.zoomPrevious();
      else if (m.startsWith('i')) view.zoomBy(2);
      else if (m.startsWith('o')) view.zoomBy(0.5);
      else useUi.getState().engine.print('Use the mouse wheel to zoom; double-click the wheel for Extents.');
    }
  }
};
host.fileName = () => useUi.getState().fileName;
host.viewState = () => {
  const { doc, visualStyle } = useUi.getState();
  const vp = currentTab(doc) !== 'Model' ? activeViewport(doc) : null;
  return { visualStyle: vp ? vp.vport.style ?? '2dwireframe' : visualStyle, perspective: view.view.perspective };
};

export const viewActions = {
  zoomExtents: () => view.zoomExtents(),
  zoomPrevious: () => view.zoomPrevious(),
  setView: (name: StandardView) => view.setStandardView(name),
  setVisualStyle,
  setPerspective: (on: boolean) => view.setPerspective(on),
  home: () => view.home(),
};

export { VISUAL_STYLE_LABELS };
