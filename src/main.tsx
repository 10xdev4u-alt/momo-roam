import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@earendil-works/elanor-fonts/niphra-sans.css';
import '@earendil-works/elanor-fonts/niphra-mono.css';
import '@earendil-works/design-tokens/radius.css';
import '@earendil-works/design-tokens/pi.css';
import '@earendil-works/elanor-react/elanor.min.css';
import '@earendil-works/elanor-markdown/markdown.css';
import 'katex/dist/katex.min.css';
import './styles/app.css';
import { App } from './App';

const container = document.getElementById('root');
if (!container) throw new Error('#root not found');

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// Shell-only service worker in production builds (expects dist/sw.js emitted by vite.config.ts).
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`, { scope: import.meta.env.BASE_URL }).catch(() => {
      /* offline shell is optional; the app still runs */
    });
  });
}
