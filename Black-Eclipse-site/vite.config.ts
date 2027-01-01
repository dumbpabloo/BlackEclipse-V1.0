import path from 'path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/postcss';

/**
 * Strip unused Phosphor icon weights (`thin`, `light`, `bold`, `duotone`) from
 * `@phosphor-icons/react/dist/defs/*.es.js` during production builds.
 * Eclipse renders icons at default `regular` (and keeps `fill` as a safe
 * active-state fallback), eliminating ~380 KB of unused SVG path literals from
 * the initial `index` chunk and reducing V8 parse/AST memory.
 */
function phosphorPruneWeights(): Plugin {
  const KEEP = new Set(['regular', 'fill']);
  return {
    name: 'be-phosphor-prune-weights',
    apply: 'build',
    transform(code, id) {
      const norm = id.replace(/\\/g, '/');
      if (!norm.includes('/@phosphor-icons/react/dist/defs/') || !norm.endsWith('.es.js')) {
        return null;
      }
      const mapStart = code.indexOf('new Map([');
      const mapEnd = code.lastIndexOf(']);');
      if (mapStart === -1 || mapEnd === -1 || mapEnd <= mapStart) return null;

      // Parse top-level `[ "<weight>", <expr> ]` entries cleanly by tracking bracket depth.
      const body = code.slice(mapStart + 'new Map(['.length, mapEnd);
      const kept: string[] = [];
      let i = 0;
      while (i < body.length) {
        const open = body.indexOf('[', i);
        if (open === -1) break;
        let depth = 0;
        let inStr = false;
        let quote = '';
        let j = open;
        for (; j < body.length; j += 1) {
          const ch = body[j];
          if (inStr) {
            if (ch === '\\') { j += 1; continue; }
            if (ch === quote) inStr = false;
          } else {
            if (ch === '"' || ch === "'") { inStr = true; quote = ch; }
            else if (ch === '[') depth += 1;
            else if (ch === ']') {
              depth -= 1;
              if (depth === 0) break;
            }
          }
        }
        if (depth !== 0) return null; // bail out safely on unexpected syntax
        const entry = body.slice(open, j + 1);
        const match = entry.match(/^\[\s*["']([a-z]+)["']\s*,/);
        if (!match || KEEP.has(match[1])) {
          kept.push(entry);
        }
        i = j + 1;
      }
      if (kept.length === 0) return null;
      const next = `${code.slice(0, mapStart + 'new Map(['.length)}\n${kept.join(',\n')}\n${code.slice(mapEnd)}`;
      return { code: next, map: null };
    },
  };
}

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
  plugins: [react(), phosphorPruneWeights()],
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
          const norm = id.replace(/\\/g, '/');
          if (!norm.includes('/node_modules/')) return undefined;
          // Dynamic imports are already split into on-demand chunks by Rollup;
          // forcing heavy engines (mermaid/monaco/tiptap/echarts) into named
          // manual chunks hoisted Vite's preload helper into them and made the
          // entry import/preload them at boot. Match exact package paths so
          // scoped packages like `@xyflow/react`, `@tiptap/react`, or
          // `@monaco-editor/react` never leak into `vendor-react`.
          if (
            norm.includes('/node_modules/react/') ||
            norm.includes('/node_modules/react-dom/') ||
            norm.includes('/node_modules/scheduler/')
          ) {
            return 'vendor-react';
          }
          if (
            norm.includes('/node_modules/react-markdown/') ||
            norm.includes('/node_modules/remark-') ||
            norm.includes('/node_modules/rehype-') ||
            norm.includes('/node_modules/unified/') ||
            norm.includes('/node_modules/micromark')
          ) {
            return 'vendor-markdown';
          }
          return undefined;
        },
      },
    },
  },
});
