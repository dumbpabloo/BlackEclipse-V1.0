import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const shell = process.platform === 'win32';

if (!fs.existsSync(path.join(root, 'dist', 'index.html'))) {
  console.log('Building the Studio UI first…');
  const build = spawnSync('pnpm run build', { cwd: root, stdio: 'inherit', shell });
  if (build.status !== 0) process.exit(build.status ?? 1);
}

const children = [];
let stopping = false;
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

function start(command) {
  const child = spawn(command, { cwd: root, shell, stdio: 'inherit', env: process.env });
  children.push(child);
  child.on('exit', (code) => {
    if (!stopping && code && code !== 0) shutdown(code);
  });
}

start('pnpm exec vite --config preview/vite.config.ts --port 4319 --strictPort');
await new Promise((resolve) => setTimeout(resolve, 700));
start('pnpm exec tsx engine/server.ts');
console.log('\nEclipse Component Studio is running at http://127.0.0.1:4317');
console.log('The UI is served by the local engine; API requests stay on loopback. Preview runs on 4319.');
console.log('Press Ctrl+C to stop.\n');
