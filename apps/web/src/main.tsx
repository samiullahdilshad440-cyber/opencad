import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { view } from './cad/viewRef';
import { useUi } from './state/store';
import './index.css';

// Dev/E2E hook: lets Playwright drive the engine directly. Stripped from production builds.
if (import.meta.env.DEV) Object.assign(window, { __opencad: { useUi, view } });

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
