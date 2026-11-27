import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { listenForInstall } from './state/pwa';
/* Bundled rather than fetched from Google, so the app makes no third-party request. */
import '@fontsource-variable/nunito/wght.css';
import './styles.css';

// Before anything renders: the install prompt is offered once, early.
listenForInstall();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
