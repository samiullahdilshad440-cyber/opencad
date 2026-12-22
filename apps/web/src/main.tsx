import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { view } from './cad/viewRef';
import { liveSession, useLive } from './cloud/live';
import { useUi } from './state/store';
import './index.css';

// Dev/E2E hook: lets Playwright drive the engine directly. Stripped from production builds.
if (import.meta.env.DEV) Object.assign(window, { __opencad: { useUi, view, useLive, live: liveSession, cloud: () => import('./cloud/cloud') } });

// Offline app shell (production builds only; the dev server has its own module graph).
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  addEventListener('load', () => { navigator.serviceWorker.register('/sw.js').catch(() => { /* offline start just won't be available */ }); });
}

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
