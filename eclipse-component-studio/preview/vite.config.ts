import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { createRequire } from 'node:module';

const previewDir = path.dirname(fileURLToPath(import.meta.url));
const studioDir = path.resolve(previewDir, '..');
const eclipseSite = path.resolve(process.env.ECS_ECLIPSE_ROOT || path.join(studioDir, '..', 'Black-Eclipse-site'));
const require = createRequire(import.meta.url);
const ecsAnchorPlugin = require('./babel-anchor-plugin.cjs');

const toPosix = (p: string) => p.replace(/\\/g, '/');

// Tailwind v4 scans from the CSS file's project, so the Eclipse source tree must be
// registered explicitly. A generated entry (preview-only, gitignored) imports Eclipse's
// real globals.css and adds the Eclipse source root as a @source for baseline utilities.
const entryCssPath = path.join(previewDir, '.ecs-entry.css');
const entryCss = [
  `@import "${toPosix(path.join(eclipseSite, 'src', 'app', 'globals.css'))}";`,
  `@source "${toPosix(path.join(eclipseSite, 'src'))}";`,
  '',
].join('\n');
if (!fs.existsSync(entryCssPath) || fs.readFileSync(entryCssPath, 'utf8') !== entryCss) {
  fs.writeFileSync(entryCssPath, entryCss, 'utf8');
}

export default defineConfig({
  root: previewDir,
  base: '/',
  plugins: [
    tailwindcss(),
    react({
      babel: {
        plugins: [
          [
            ecsAnchorPlugin,
            {
              sourceRoot: eclipseSite,
              relativeRoot: eclipseSite,
              skipDir: previewDir,
            },
          ],
        ],
      },
    }),
  ],
  resolve: {
    alias: [
      { find: /^@\/(.*)/, replacement: path.join(eclipseSite, 'src', '$1') },
      { find: /^next\/navigation$/, replacement: path.join(previewDir, 'shims', 'next-navigation.tsx') },
      { find: /^next\/link$/, replacement: path.join(previewDir, 'shims', 'next-link.tsx') },
      { find: /^next\/image$/, replacement: path.join(previewDir, 'shims', 'next-image.tsx') },
      { find: /^next\/dynamic$/, replacement: path.join(previewDir, 'shims', 'next-dynamic.tsx') },
      // Base UI imports the CJS use-sync-external-store shim; serve an ESM re-export of
      // React 19's native hook so raw node_modules CJS does not break the preview.
      { find: /^use-sync-external-store\/(?:shim\/)?with-selector(?:\.js)?$/, replacement: path.join(previewDir, 'shims', 'use-sync-external-store-with-selector.ts') },
      { find: /^use-sync-external-store(?:\/shim)?(?:\/index\.js)?$/, replacement: path.join(previewDir, 'shims', 'use-sync-external-store-shim.ts') },
    ],
    dedupe: ['react', 'react-dom', 'react/jsx-runtime', 'react/jsx-dev-runtime'],
  },
  server: {
    host: '127.0.0.1',
    port: Number(process.env.ECS_PREVIEW_PORT || 4319),
    strictPort: true,
    fs: {
      allow: [previewDir, studioDir, eclipseSite],
    },
    watch: {
      ignored: ['**/node_modules/**', '**/.next/**', '**/.next-dev/**', '**/python/**', '**/desktop/**', '**/.git/**'],
    },
  },
  // The all-components workbench imports arbitrary Eclipse modules on demand. Letting Vite
  // discover new dependencies at that point triggers a mid-session re-optimization and the
  // iframe gets 504 (Outdated Optimize Dep). Disable discovery and prebundle the small set
  // the harness itself needs; Eclipse packages are served as their own ESM sources.
  optimizeDeps: {
    noDiscovery: true,
    include: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'react/jsx-dev-runtime'],
  },
});
