import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './app/App';
import { recoverDrafts } from './app/autosave';
import { registerServiceWorker } from './app/serviceWorker';
import { startSyncAfterPaint } from './app/syncControl';
import './app/theme';
import './app/theme.css';
import { requestPersistence } from './db';
import { isNative } from './platform';

// The native shell already ships every file.
if (!isNative) registerServiceWorker();
void requestPersistence();
// After the first screen, so a note opening now takes up its own draft first.
setTimeout(recoverDrafts, 2000);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
startSyncAfterPaint();
