/**
 * Hidden launcher used by the desktop shortcut when no release executable exists.
 * Starts the loopback preview/engine (and the Vite UI for the Tauri debug shell) if they
 * are not already listening, waits until they answer, then opens the Studio window.
 * Writes only to scripts/launch.log; no console window is shown when run through the VBS.
 */
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const studioDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const logFile = path.join(studioDir, 'scripts', 'launch.log');
const nodeExe = process.execPath;
const viteBin = path.join(studioDir, 'node_modules', 'vite', 'bin', 'vite.js');
const tsxCli = path.join(studioDir, 'node_modules', 'tsx', 'dist', 'cli.mjs');
const releaseExe = path.join(studioDir, 'src-tauri', 'target', 'release', 'eclipse-component-studio.exe');
const debugExe = path.join(studioDir, 'src-tauri', 'target', 'debug', 'eclipse-component-studio.exe');
const hiddenHelper = path.join(studioDir, 'scripts', 'run-hidden.vbs');

function log(message) {
  try {
    fs.appendFileSync(logFile, `[${new Date().toISOString()}] ${message}\n`);
  } catch {
    // logging is best-effort
  }
}

function portOpen(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port });
    const done = (ok) => {
      socket.removeAllListeners();
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(350, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

async function httpOk(url) {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1500);
    const response = await fetch(url, { signal: controller.signal });
    clearTimeout(timer);
    return response.ok;
  } catch {
    return false;
  }
}

/**
 * Vite's dev server answers `/` before its dependency optimizer is finished. A WebView that
 * loads during that window receives a 504 "Outdated Optimize Dep" for a module and does not
 * retry, leaving a blank window. Request the entry module and its prebundled deps once so the
 * optimizer finishes before the Tauri window points at 4318.
 */
async function warmUi() {
  const base = 'http://127.0.0.1:4318';
  for (let attempt = 0; attempt < 40; attempt += 1) {
    try {
      const entry = await fetch(`${base}/src/main.tsx`);
      if (entry.status === 504) {
        await new Promise((resolve) => setTimeout(resolve, 500));
        continue;
      }
      const text = await entry.text();
      const deps = Array.from(new Set(text.match(/\/node_modules\/\.vite\/deps\/[^"'()\s]+/g) ?? []));
      let pending = false;
      for (const dep of deps) {
        const response = await fetch(`${base}${dep}`);
        if (response.status === 504) pending = true;
        await response.arrayBuffer();
      }
      if (!pending) return true;
    } catch {
      // server still starting
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return false;
}

function startDetached(label, args, extraEnv = {}) {
  try {
    const env = { ...process.env, ...extraEnv };
    // On Windows, spawning a console process with detached:true creates its own visible
    // console window. Use a GUI-subsystem wscript helper that runs node with SW_HIDE
    // (window style 0) and exits; the service keeps running with no terminal window.
    if (process.platform === 'win32' && fs.existsSync(hiddenHelper)) {
      // Wait for the tiny helper to launch the service and exit; a parent Node process
      // exiting immediately would take its unref'd wscript child with it before it runs.
      const result = spawnSync('wscript.exe', ['//B', '//Nologo', hiddenHelper, nodeExe, ...args], {
        cwd: studioDir,
        stdio: 'ignore',
        windowsHide: true,
        env,
        timeout: 8000,
      });
      if (result.error) throw result.error;
      log(`started ${label} (hidden)`);
      return;
    }
    const child = spawn(nodeExe, args, {
      cwd: studioDir,
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      env,
    });
    child.unref();
    log(`started ${label} (pid ${child.pid ?? '?'})`);
  } catch (error) {
    log(`failed to start ${label}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function waitFor(description, check, timeoutMs = 120_000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (await check()) return true;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  log(`timed out waiting for ${description}`);
  return false;
}

async function main() {
  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  log('launch requested');

  const useRelease = fs.existsSync(releaseExe);
  const exe = useRelease ? releaseExe : debugExe;
  if (!fs.existsSync(exe)) {
    log(`missing desktop executable: ${exe}. Build it with pnpm desktop:dev (debug) or pnpm desktop:build (release).`);
    return;
  }
  if (!fs.existsSync(viteBin) || !fs.existsSync(tsxCli)) {
    log('missing node_modules. Run: pnpm install');
    return;
  }

  if (!(await portOpen(4319))) {
    // Do not force Vite to re-optimize deps on every launch; reusing the cached
    // optimized React bundle makes the first preview open noticeably faster.
    startDetached('preview', [viteBin, '--config', 'preview/vite.config.ts', '--port', '4319', '--strictPort']);
  }
  if (!(await portOpen(4317))) {
    startDetached('engine', [tsxCli, 'engine/server.ts'], { ECS_PREVIEW_URL: 'http://127.0.0.1:4319' });
  }
  if (!useRelease && !(await portOpen(4318))) {
    startDetached('studio-ui', [viteBin, '--config', 'vite.config.ts', '--port', '4318', '--strictPort']);
  }

  // Release shortcut opens immediately; the Studio UI retries until the engine answers.

  const spawnWindow = () => {
    try {
      const child = spawn(exe, [], {
        cwd: studioDir,
        detached: true,
        stdio: 'ignore',
        // The launcher already started the loopback services; tell a release shell not
        // to race it by starting a second engine/preview pair.
        env: { ...process.env, ECS_STUDIO_DIR: studioDir, ECS_SERVICES_MANAGED: '1' },
      });
      child.unref();
      log(`opened ${path.basename(exe)} (pid ${child.pid ?? '?'})`);
    } catch (error) {
      log(`could not open window: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  if (useRelease) {
    // Open the desktop window immediately; the embedded Studio UI shows its boot screen
    // and polls until the engine finishes indexing, avoiding a 4–6 s silent launch wait.
    spawnWindow();
    return;
  }

  const engineReady = await waitFor('engine health on 4317', () => httpOk('http://127.0.0.1:4317/api/health'));
  const uiUp = await waitFor('studio UI on 4318', () => httpOk('http://127.0.0.1:4318/'));
  const uiReady = uiUp ? await waitFor('Vite dependency optimization', warmUi) : false;
  if (!engineReady || !uiReady) {
    log('services did not become ready; window not opened');
    return;
  }
  spawnWindow();
}

void main();
