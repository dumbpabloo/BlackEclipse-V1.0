import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const shell = process.platform === 'win32';
const colors = { engine: '\x1b[36m', preview: '\x1b[35m', ui: '\x1b[32m', reset: '\x1b[0m' };
const children = [];
let stopping = false;

function start(name, command) {
  const child = spawn(command, { cwd: root, shell, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, FORCE_COLOR: '1' } });
  children.push(child);
  const prefix = `${colors[name] ?? ''}[${name}]${colors.reset} `;
  const pipe = (stream, target) => {
    let buffer = '';
    stream.on('data', (chunk) => {
      buffer += chunk.toString();
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';
      for (const line of lines) if (line.trim()) target.write(prefix + line + '\n');
    });
  };
  pipe(child.stdout, process.stdout);
  pipe(child.stderr, process.stderr);
  child.on('exit', (code) => {
    if (stopping) return;
    if (code && code !== 0) {
      console.error(`${prefix}exited with code ${code}. Stopping the other Studio processes.`);
      shutdown(code);
    }
  });
  return child;
}

function killTree(child) {
  if (!child || child.killed) return;
  try {
    if (process.platform === 'win32') spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    else child.kill('SIGTERM');
  } catch {
    // best effort
  }
}

function shutdown(code = 0) {
  if (stopping) return;
  stopping = true;
  for (const child of children) killTree(child);
  setTimeout(() => process.exit(code), 250);
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

console.log('Starting Eclipse Component Studio…');
// --force clears Vite's dependency prebundle cache on every start. The preview imports
// Eclipse source from a sibling project whose tsconfig/lockfile can change underneath it;
// a stale optimized-deps cache otherwise fails with 504 (Outdated Optimize Dep).
start('preview', 'pnpm exec vite --config preview/vite.config.ts --port 4319 --strictPort --force');
await new Promise((resolve) => setTimeout(resolve, 600));
start('engine', 'pnpm exec tsx engine/server.ts');
await new Promise((resolve) => setTimeout(resolve, 600));
start('ui', 'pnpm exec vite --config vite.config.ts --port 4318 --strictPort');
console.log('\nStudio UI:     http://127.0.0.1:4318');
console.log('Engine API:    http://127.0.0.1:4317/api/health');
console.log('Preview:       http://127.0.0.1:4319');
console.log('Press Ctrl+C to stop.\n');
