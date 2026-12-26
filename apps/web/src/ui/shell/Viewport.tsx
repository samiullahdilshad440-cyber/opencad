import { memo, useEffect, useRef } from 'react';
import { view } from '../../cad/viewRef';
import { activeViewport } from '@opencad/cad-core';
import { useUi } from '../../state/store';
import { CommandLine } from './CommandLine';
import { NavigationBar, ViewCube, ViewportControls } from './ViewNav';

const ModelChrome = () => {
  const layout = useUi((s) => s.layout);
  const cube = useUi((s) => s.showViewCube);
  const nav = useUi((s) => s.showNavBar);
  // Inside a layout viewport (MSPACE) the ViewCube turns that viewport's view.
  const inViewport = useUi((s) => s.layout !== 'Model' && !!activeViewport(s.doc) && s.docVersion >= 0);
  if (layout !== 'Model' && !inViewport) return null;
  return <><ViewportControls />{cube && <ViewCube />}{nav && <NavigationBar />}</>;
};

export const Viewport = memo(function Viewport() {
  const glRef = useRef<HTMLCanvasElement>(null);
  const overlayRef = useRef<HTMLCanvasElement>(null);
  const dynRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    view.attach(glRef.current!, overlayRef.current!);
    view.dynEl = dynRef.current;
    return () => { view.detach(); view.dynEl = null; };
  }, []);
  return (
    <div className="relative flex-1 min-w-0 min-h-0 overflow-hidden bg-canvas">
      {/* WebGL2 drawing (CadRenderer) under a 2D overlay for cursor, snaps, grips and windows. */}
      <canvas ref={glRef} className="absolute inset-0 pointer-events-none" aria-hidden="true" />
      <canvas ref={overlayRef} className="absolute inset-0 touch-none" style={{ cursor: 'none' }} aria-label="Drawing area" role="img" data-testid="drawing-area" />
      <ModelChrome />
      {/* Dynamic input tooltip — positioned and filled by the ViewController (no React renders). */}
      <div ref={dynRef} className="pointer-events-none absolute left-0 top-0 z-10 hidden items-center gap-1 text-[11px]" style={{ display: 'none' }}>
        <span data-msg className="bg-chrome-700/95 border border-chrome-500 px-1.5 py-0.5 text-ink whitespace-nowrap" />
        <span data-typed className="bg-white text-black px-1 py-0.5 font-mono min-w-[40px]" style={{ display: 'none' }} />
        <span data-f1 className="bg-chrome-900/95 border border-chrome-500 px-1 py-0.5 font-mono min-w-[56px]" />
        <span data-f2 className="bg-chrome-900/95 border border-chrome-500 px-1 py-0.5 font-mono min-w-[40px]" />
      </div>
      <CommandLine />
    </div>
  );
});
