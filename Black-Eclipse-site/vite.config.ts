import path from 'path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/postcss';

/**
 * Parallel Vite SPA build configuration (Phase 2 of the Rust migration).
 *
 * Keeps Next.js 100% intact until parity is verified. Output goes to
 * `dist-spa/` so it never collides with `.next/` or `dist/`.
 *
 * During development, `/api/*` proxies to the local loopback backend
 * (port 3100 — Next.js today, Rust Axum `be-server` once wired).
 */
export default defineConfig({
  plugins: [react()],
  css: {
    // Pass @tailwindcss/postcss directly so we never alter postcss.config.mjs
    // (which Next.js reads in string-plugin format).
    postcss: {
      plugins: [tailwindcss()],
    },
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
      // Drop-in client shim for the 17 components importing `next/dynamic`.
      'next/dynamic': path.resolve(__dirname, 'src/lib/compat/next-dynamic.tsx'),
    },
  },
  define: {
    // Match Next.js client env expectation for modules that read NODE_ENV.
    'process.env.NODE_ENV': JSON.stringify(process.env.NODE_ENV || 'production'),
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': {
        target: process.env.BE_API_ORIGIN || 'http://127.0.0.1:3100',
        changeOrigin: false,
      },
    },
  },
  worker: {
    // Required for satellite.js WASM pthreads worker (uses top-level await).
    format: 'es',
  },
  build: {
    outDir: 'dist-spa',
    emptyOutDir: true,
    target: 'es2022',
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined;
          // Dynamic imports are already split into on-demand chunks by Rollup;
          // forcing heavy engines (mermaid/monaco/tiptap/echarts) into named
          // manual chunks hoisted Vite's preload helper into them and made the
          // entry import/preload them at boot. Keep only these shared vendors.
          if (id.includes('/react/') || id.includes('/react-dom/') || id.includes('/scheduler/')) {
            return 'vendor-react';
          }
          if (
            id.includes('react-markdown') ||
            id.includes('remark-') ||
            id.includes('rehype-') ||
            id.includes('unified') ||
            id.includes('micromark')
          ) {
            return 'vendor-markdown';
          }
          return undefined;
        },
      },
    },
  },
});
