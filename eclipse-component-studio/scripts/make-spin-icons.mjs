/**
 * Generates the 16-frame spinning Studio mark used by the Windows tray / taskbar icon
 * animation while Eclipse Component Studio is open. Run with: node scripts/make-spin-icons.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'src-tauri', 'icons', 'spin');
fs.mkdirSync(outDir, { recursive: true });
const FRAMES = 16;
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 64, height: 64 }, deviceScaleFactor: 1 });
for (let i = 0; i < FRAMES; i += 1) {
  const angle = -52 + (360 / FRAMES) * i;
  await page.setContent(`<html><body style="margin:0;background:transparent"><svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64">
    <g transform="rotate(${angle} 32 32)">
      <circle cx="32" cy="32" r="21" fill="none" stroke="#a3ff4a" stroke-width="7" stroke-dasharray="99 33" stroke-linecap="round"/>
      <circle cx="50" cy="14" r="5" fill="#a3ff4a"/>
    </g>
  </svg></body></html>`);
  const file = path.join(outDir, `frame_${String(i).padStart(2, '0')}.png`);
  await page.screenshot({ path: file, omitBackground: true });
}
await browser.close();
console.log(`Generated ${FRAMES} spin frames in ${outDir}`);
