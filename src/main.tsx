import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import 'katex/dist/katex.min.css';
import './index.css';
import App from './App';
import { ErrorBoundary } from './components/ErrorBoundary';
import { initPwaUpdater } from './core/pwa/pwaUpdater';
import { installGlobalDiagHooks } from './lib/diagnostics/diagLogger';

initPwaUpdater();
installGlobalDiagHooks();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
);
