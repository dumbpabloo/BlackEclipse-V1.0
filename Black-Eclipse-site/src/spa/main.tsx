import React from 'react';
import { createRoot } from 'react-dom/client';
import '../app/globals.css';
import '../app/fonts.css';
import '../app/katex.css';
import { SpaApp } from './app';

const container = document.getElementById('root');
if (!container) {
  throw new Error('Root element #root not found');
}

createRoot(container).render(
  <React.StrictMode>
    <SpaApp />
  </React.StrictMode>,
);
