import React from 'react';
import { createRoot } from 'react-dom/client';
import '../app/globals.css';
import '../app/icon-motion.css';
import '../app/fonts.css';
import '../app/tables.css';
import { installGlobalErrorCapture } from '@/lib/diagnostics/self-diagnostics';
import { SpaApp } from './app';

installGlobalErrorCapture();

const container = document.getElementById('root');
if (!container) {
  throw new Error('Root element #root not found');
}

const root = createRoot(container);
root.render(
  <React.StrictMode>
    <SpaApp />
  </React.StrictMode>,
);

// Fade out the inline boot screen (`index.html`) once the SPA has decided which
// first screen to render, so the native splash -> boot screen -> app handoff is
// seamless (and never reveals the setup placeholder while the state loads).
const boot = document.getElementById('be-boot');
if (boot) {
  let dismissed = false;
  const dismiss = () => {
    if (dismissed) return;
    dismissed = true;
    // Allow immediate typing/clicks even while the short fade finishes.
    boot.style.pointerEvents = 'none';
    requestAnimationFrame(() => {
      boot.classList.add('be-boot-done');
      let removed = false;
      const remove = () => {
        if (removed) return;
        removed = true;
        boot.remove();
      };
      boot.addEventListener('transitionend', remove, { once: true });
      setTimeout(remove, 180);
    });
  };
  if (document.documentElement.dataset.beAppReady === '1') {
    dismiss();
  } else {
    window.addEventListener('be:app-ready', dismiss, { once: true });
  }
}
