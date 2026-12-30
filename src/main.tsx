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
