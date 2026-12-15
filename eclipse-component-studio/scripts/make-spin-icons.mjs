/**
 * Generates the 24-frame spinning Studio mark used by the Windows tray / window taskbar
 * icon animation while Eclipse Component Studio is open. Frames keep the same dark
 * rounded-square tile and inner ring as the static app icon so the spinning icon reads as
 * the proper Eclipse Studio logo rather than a bare lime arc. Run with:
 * node scripts/make-spin-icons.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'src-tauri', 'icons', 'spin');
fs.mkdirSync(outDir, { recursive: true });
const FRAMES = 24;
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 64, height: 64 }, deviceScaleFactor: 1 });
for (let i = 0; i < FRAMES; i += 1) {
  const angle = (360 / FRAMES) * i;
  const dotAngle = (-52 * Math.PI) / 180 + (angle * Math.PI) / 180;
  const dotX = 32 + 21.5 * Math.cos(dotAngle);
  const dotY = 32 + 21.5 * Math.sin(dotAngle);
  await page.setContent(`<html><body style="margin:0;background:transparent"><svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64">
    <rect x="2" y="2" width="60" height="60" rx="14" fill="#0b0d10"/>
    <rect x="2.75" y="2.75" width="58.5" height="58.5" rx="13.25" fill="none" stroke="#ffffff" stroke-opacity="0.09" stroke-width="1.5"/>
    <circle cx="32" cy="32" r="11" fill="none" stroke="#2c323b" stroke-width="2.4"/>
    <g transform="rotate(${angle} 32 32)">
      <circle cx="32" cy="32" r="18.5" fill="none" stroke="#a3ff4a" stroke-width="6.2" stroke-dasharray="93 23.24" stroke-linecap="round"/>
      <circle cx="${dotX.toFixed(2)}" cy="${dotY.toFixed(2)}" r="4.1" fill="#a3ff4a"/>
    </g>
  </svg></body></html>`);
  const file = path.join(outDir, `frame_${String(i).padStart(2, '0')}.png`);
  await page.screenshot({ path: file, omitBackground: true });
}
await browser.close();
// Remove stale frames from older shorter animations.
for (const name of fs.readdirSync(outDir)) {
  const match = /^frame_(\d+)\.png$/.exec(name);
  if (match && Number(match[1]) >= FRAMES) fs.rmSync(path.join(outDir, name), { force: true });
}
console.log(`Generated ${FRAMES} spin frames in ${outDir}`);
