/**
 * End-to-end verification of Eclipse Component Studio against the running dev servers.
 * Requires: pnpm dev (engine 4317, UI 4318, preview 4319) and a Black-Eclipse-site checkout.
 * Flow: Library gallery → search → open Label → edit per-side padding → copy import →
 * back/reopen retains edit → undo → Scenarios → Glass Atelier → HomeCard edits/handoff →
 * Button scenario (cva size, clipboard, undo, guardrail block) → read-only hash audit.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const siteRoot = path.resolve(root, '..', 'Black-Eclipse-site');
const STUDIO = process.env.ECS_STUDIO_URL || 'http://127.0.0.1:4318';
const PREVIEW_ORIGIN = 'http://127.0.0.1:4319';
const shotsDir = path.join(root, 'docs', 'screenshots');
fs.mkdirSync(shotsDir, { recursive: true });

const results = [];
let failures = 0;
function check(name, condition, detail = '') {
  const ok = Boolean(condition);
  results.push({ name, ok, detail });
  if (!ok) failures += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}
function sha(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}
async function waitFor(fn, timeout = 15000, interval = 120) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    try {
      if (await fn()) return true;
    } catch {
      // retry
    }
    await new Promise((resolve) => setTimeout(resolve, interval));
  }
  return false;
}
async function reachable(url) {
  try {
    const r = await fetch(url);
    return r.ok;
  } catch {
    return false;
  }
}
async function noLoader(page) {
  await waitFor(() => page.evaluate(() => !document.body.innerText.includes('Starting real-component preview') && !document.body.innerText.includes('Mounting ')), 20000);
}

for (const url of [`${STUDIO}/api/health`, `${STUDIO}/`, `${PREVIEW_ORIGIN}/?scenario=primitives/buttons`]) {
  if (!(await reachable(url))) {
    console.error(`Not reachable: ${url}\nStart the app first with: pnpm dev`);
    process.exit(2);
  }
}

const auditFiles = {
  homePrimitives: path.join(siteRoot, 'src/components/screens/dashboard/home-primitives.tsx'),
  button: path.join(siteRoot, 'src/components/ui/button.tsx'),
  globals: path.join(siteRoot, 'src/app/globals.css'),
  label: path.join(siteRoot, 'src/components/ui/label.tsx'),
};
const beforeHashes = Object.fromEntries(Object.entries(auditFiles).map(([key, file]) => [key, sha(file)]));

const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({ viewport: { width: 1480, height: 920 } });
await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: STUDIO });
const page = await context.newPage();
const pageErrors = [];
page.on('pageerror', (error) => pageErrors.push(error.message));
page.on('console', (message) => {
  // A 409 from /api/thumbnail is the designed "needs app context" fallback; the card handles
  // the image error and renders a source tile, so Chromium's resource log is expected.
  if (message.type() === 'error' && !(message.text().includes('409') && message.text().includes('Failed to load resource'))) pageErrors.push(message.text());
});

const inspector = page.locator('aside').last();
const sidebar = page.locator('aside[aria-label="Primary navigation"]');

try {
  await page.goto(STUDIO, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.getByRole('heading', { name: 'Library', exact: true }).waitFor({ timeout: 60000 });
  await page.locator('[data-library-grid] article').first().waitFor({ timeout: 30000 });
  await waitFor(async () => (await page.locator('[data-library-grid] article').count()) >= 24, 10000);

  // ---- 1. Default landing is the Library gallery page ----
  check('Default view is the Library page, not an editor stage', (await page.locator('iframe').count()) === 0 && (await page.getByRole('heading', { name: 'Library', exact: true }).count()) === 1);
  check('Sidebar is navigation only — no per-component list', (await sidebar.innerText()).includes('Scenarios') && (await sidebar.innerText()).includes('Design system') && (await sidebar.innerText()).includes('Categories') && !(await sidebar.innerText()).includes('DropdownMenuLabel') && !(await sidebar.innerText()).includes('Button'));
  const boxes = await page.locator('[data-library-grid] article').evaluateAll((els) => els.slice(0, 4).map((el) => { const r = el.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width) }; }));
  check('Gallery renders a 3-column card grid at 1480 px', boxes.length === 4 && boxes[0].y === boxes[1].y && boxes[1].y === boxes[2].y && boxes[3].y > boxes[0].y && boxes[0].w > 300, boxes.map((b) => `${b.x},${b.y} ${b.w}px`).join(' | '));
  const backgrounds = await page.evaluate(() => ({
    body: getComputedStyle(document.body).backgroundImage,
    main: getComputedStyle(document.querySelector('main')).backgroundImage,
    sidebar: getComputedStyle(document.querySelector('aside[aria-label="Primary navigation"]')).backgroundImage,
    bg: getComputedStyle(document.body).backgroundColor,
  }));
  check('Studio page has no grid, gradient or glow background', backgrounds.body === 'none' && backgrounds.main === 'none' && backgrounds.sidebar === 'none', JSON.stringify(backgrounds));

  const countText = await page.locator('main header').innerText();
  const countMatch = /(\d+) of (\d+)/.exec(countText);
  check(
    'Library lists every exported Eclipse component',
    Boolean(countMatch) && countMatch[1] === countMatch[2] && Number(countMatch[1]) >= 800,
    countText.split('\n').slice(0, 4).join(' | '),
  );
  const buttonCard = page.locator('[data-library-grid] article').filter({ has: page.getByRole('heading', { name: 'Button', exact: true }) }).first();
  const buttonCardText = await buttonCard.innerText();
  check('Cards carry real metadata (cva 6×8, source path, usage)', buttonCardText.includes('cva 6×8') && buttonCardText.includes('ui/button.tsx') && buttonCardText.includes('Primary, outline'));

  // Real thumbnail generated from the preview harness + cached.
  const thumbStart = Date.now();
  const firstThumb = await page.evaluate(async () => {
    const res = await fetch('/api/thumbnail?file=' + encodeURIComponent('src/components/ui/button.tsx') + '&name=Button');
    const buffer = await res.arrayBuffer();
    return { ok: res.ok, type: res.headers.get('content-type'), bytes: buffer.byteLength };
  });
  const thumbMs = Date.now() - thumbStart;
  const secondStart = Date.now();
  const secondThumb = await page.evaluate(async () => {
    const res = await fetch('/api/thumbnail?file=' + encodeURIComponent('src/components/ui/button.tsx') + '&name=Button');
    return { ok: res.ok, bytes: (await res.arrayBuffer()).byteLength };
  });
  const secondMs = Date.now() - secondStart;
  check('Thumbnail API renders a real PNG for Button and serves it from cache', firstThumb.ok && firstThumb.type === 'image/png' && firstThumb.bytes > 2000 && secondThumb.ok && secondThumb.bytes === firstThumb.bytes && secondMs < 500, `first ${thumbMs}ms · cached ${secondMs}ms · ${firstThumb.bytes} bytes`);
  const buttonImgLoaded = await waitFor(async () => buttonCard.locator('img').evaluate((img) => img.complete && img.naturalWidth > 0), 45000);
  check('Card shows the real rendered preview image on the page', buttonImgLoaded);
  await page.screenshot({ path: path.join(shotsDir, 'library-gallery.png') });

  // ---- 2. Search → open Label → live edit → copy import → back/reopen retains edit ----
  await page.locator('#ecs-library-search').fill('Label');
  const labelFirst = await waitFor(async () => (await page.locator('[data-library-grid] article').first().locator('h3').innerText()) === 'Label', 5000);
  const labelCard = page.locator('[data-library-grid] article').filter({ has: page.getByRole('heading', { name: 'Label', exact: true }) }).filter({ hasText: 'ui/label.tsx' }).first();
  check('Search narrows the gallery page and ranks the exact name first', labelFirst && (await labelCard.count()) === 1, `first card: ${(await page.locator('[data-library-grid] article').first().locator('h3').innerText())}`);
  await waitFor(() => labelCard.locator('img').evaluate((img) => img.complete && img.naturalWidth > 0).catch(() => false), 30000).catch(() => false);
  await page.screenshot({ path: path.join(shotsDir, 'library-filtered.png') });

  await labelCard.click();
  const frame = page.frameLocator('iframe[title="Eclipse UI preview"]');
  const labelEl = frame.locator('label[data-slot="label"]');
  await waitFor(() => page.evaluate(() => decodeURIComponent(document.querySelector('iframe[title="Eclipse UI preview"]')?.getAttribute('src') ?? '').includes('component=Label')), 10000);
  await labelEl.first().waitFor({ timeout: 30000 });
  await noLoader(page);
  const editorHeader = await page.locator('header').innerText();
  check('Clicking a card opens the component in the editor', editorHeader.includes('Label') && editorHeader.includes('Component editor') && (await page.locator('header button[title="Back to Library"]').count()) === 1);
  await labelEl.first().click();
  const gotLabel = await waitFor(async () => (await inspector.innerText()).includes('ui/label.tsx') && /Editable/.test(await inspector.innerText()), 6000);
  check('Auto-mounted component maps back to its real source', gotLabel, 'ui/label.tsx');
  const labelSpacing = inspector.locator('section').filter({ hasText: 'Padding' }).first();
  const padTop = labelSpacing.getByLabel('Top', { exact: true }).first();
  await padTop.fill('20');
  await padTop.press('Enter');
  const gotLabelEdit = await waitFor(async () => /\b1\b/.test(await page.locator('header button').filter({ hasText: 'Changes' }).innerText()), 8000);
  const labelPad = await labelEl.first().evaluate((el) => getComputedStyle(el).paddingTop);
  check('Per-side padding edits the auto-mounted component live', gotLabelEdit && Math.abs(parseFloat(labelPad) - 20) < 0.6, `padding-top ${labelPad}`);
  const previewSurfaces = await frame.locator('body').evaluate((body) => ({ before: getComputedStyle(body, '::before').backgroundImage, body: getComputedStyle(body).backgroundImage }));
  const editorCanvasBg = await page.evaluate(() => getComputedStyle(document.querySelector('.studio-canvas')).backgroundImage);
  check('Preview stage and editor canvas have no grid background', previewSurfaces.before === 'none' && previewSurfaces.body === 'none' && editorCanvasBg === 'none', JSON.stringify({ ...previewSurfaces, editorCanvasBg }));
  await waitFor(async () => (await labelSpacing.locator('input[aria-label="All"]').first().inputValue()) === '20' && (await labelSpacing.locator('input[aria-label="Left"]').first().inputValue()) === '0', 3000);
  await page.screenshot({ path: path.join(shotsDir, 'editor-from-gallery.png') });

  await page.locator('header button[title="Back to Library"]').click();
  await page.getByRole('heading', { name: 'Library', exact: true }).waitFor({ timeout: 5000 });
  const labelCardAfter = page.locator('[data-library-grid] article').filter({ has: page.getByRole('heading', { name: 'Label', exact: true }) }).filter({ hasText: 'ui/label.tsx' }).first();
  await labelCardAfter.waitFor({ timeout: 5000 });
  check('Back returns to the Library and the card shows the pending edit count', (await labelCardAfter.innerText()).includes('1 edit'));
  await labelCardAfter.getByRole('button', { name: 'Copy import for Label' }).click();
  await waitFor(async () => (await page.evaluate(() => navigator.clipboard.readText())) === 'import { Label } from "@/components/ui/label"', 3000);
  const copiedImport = await page.evaluate(() => navigator.clipboard.readText());
  check('Card copy action copies the real import statement', copiedImport === 'import { Label } from "@/components/ui/label"', copiedImport);

  await labelCardAfter.click();
  await frame.locator('label[data-slot="label"]').first().waitFor({ timeout: 20000 });
  await noLoader(page);
  const reopened = await waitFor(async () => /\b1\b/.test(await page.locator('header button').filter({ hasText: 'Changes' }).innerText()) && (await frame.locator('label[data-slot="label"]').first().evaluate((el) => getComputedStyle(el).paddingTop)) === '20px', 6000);
  check('Reopening the card restores the live session edit without a reload', reopened);
  await page.getByTitle(/^Undo /).click();
  await waitFor(async () => /\b0\b/.test(await page.locator('header button').filter({ hasText: 'Changes' }).innerText()), 6000);
  await page.locator('header button[title="Back to Library"]').click();
  await page.getByRole('heading', { name: 'Library', exact: true }).waitFor({ timeout: 5000 });
  await page.locator('#ecs-library-search').fill('');
  await waitFor(async () => (await page.locator('[data-library-grid] article').count()) >= 24, 6000);

  // ---- 3. Scenarios → Glass Atelier → HomeCard edits + handoff ----
  await sidebar.locator('nav button').filter({ hasText: 'Scenarios' }).click();
  await page.getByRole('heading', { name: 'Scenarios', exact: true }).waitFor({ timeout: 5000 });
  const scenarioCards = page.locator('main article[role="button"]');
  await scenarioCards.first().waitFor({ timeout: 10000 });
  const scenarioCardCount = await scenarioCards.count();
  check('Scenarios page shows the curated scenes as cards', scenarioCardCount === 206, `${scenarioCardCount} cards`);
  await page.locator('main article[role="button"]').filter({ hasText: 'Glass Atelier' }).first().click();
  await waitFor(() => page.evaluate(() => decodeURIComponent(document.querySelector('iframe[title="Eclipse UI preview"]')?.getAttribute('src') ?? '').includes('scenario=surfaces/glass-atelier')), 10000);
  await frame.locator('section.glass-card').first().waitFor({ timeout: 45000 });
  await noLoader(page);
  await waitFor(async () => (await frame.locator('[data-ecs-source]').count()) >= 20, 10000);
  const anchorCount = await frame.locator('[data-ecs-source]').count();
  check('Scenario opens in the editor with real anchored components', anchorCount >= 20 && (await frame.locator('section.glass-card').count()) > 0 && (await frame.locator('button[data-slot="button"]').count()) > 0, `${anchorCount} anchored elements`);
  await page.locator('header button[title="Show anchored layers on this canvas"]').click();
  const homeRow = page.locator('.studio-popover button').filter({ hasText: 'Glass Card' }).first();
  await homeRow.waitFor({ timeout: 12000 });
  const tSelect0 = Date.now();
  await homeRow.click();
  const gotHome = await waitFor(async () => (await inspector.innerText()).includes('HomeCard'), 6000);
  check('Layers popover selects HomeCard via its source anchor', gotHome, `${Date.now() - tSelect0}ms`);
  check('Inspector reports cn() literal scope and editability', /cn\(\) literal arguments/.test(await inspector.innerText()) && /Editable/.test(await inspector.innerText()));
  await page.keyboard.press('Escape');

  await inspector.getByRole('button', { name: 'md', exact: true }).click();
  const spacing = inspector.locator('section').filter({ hasText: 'Padding' }).first();
  const paddingX = spacing.getByLabel('X', { exact: true }).first();
  const paddingY = spacing.getByLabel('Y', { exact: true }).first();
  const tEdit0 = Date.now();
  await paddingX.fill('24');
  await paddingX.press('Enter');
  await waitFor(async () => (await page.locator('header button').filter({ hasText: 'Changes' }).innerText()).includes('1'), 6000);
  const editMs = Date.now() - tEdit0;
  await paddingY.fill('20');
  await paddingY.press('Enter');
  await inspector.getByRole('button', { name: 'Base', exact: true }).click();
  const radiusSection = inspector.locator('section').filter({ hasText: 'Border & radius' }).first();
  const radius = radiusSection.getByLabel('All', { exact: true });
  await radius.fill('17.28');
  await radius.press('Enter');
  const gotThree = await waitFor(async () => /\b3\b/.test(await page.locator('header button').filter({ hasText: 'Changes' }).innerText()), 8000);
  check('Three responsive/radius edits commit through the inspector', gotThree, `first edit → state ${editMs}ms`);

  const homeSection = frame.locator('section[data-ecs-source^="src/components/screens/dashboard/home-primitives.tsx"]').first();
  await waitFor(async () => {
    const cls = (await homeSection.getAttribute('class')) ?? '';
    const style = await homeSection.evaluate((el) => getComputedStyle(el).paddingLeft);
    return cls.includes('md:px-[24px]') && cls.includes('md:py-[20px]') && Math.abs(parseFloat(style) - 24) < 0.6;
  }, 5000);
  const homeClass = (await homeSection.getAttribute('class')) ?? '';
  const homeStyle = await homeSection.evaluate((el) => {
    const cs = getComputedStyle(el);
    return { paddingLeft: cs.paddingLeft, paddingTop: cs.paddingTop, borderRadius: cs.borderTopLeftRadius, glass: cs.backdropFilter, bg: cs.backgroundColor };
  });
  check('Live preview swaps real utility classes (no md:p-5, glass kept)', homeClass.includes('md:px-[24px]') && homeClass.includes('md:py-[20px]') && homeClass.includes('rounded-2xl') && !/\bmd:p-5\b/.test(homeClass) && homeClass.includes('glass-card'), homeClass.slice(-120));
  check('Computed preview geometry reflows to 24px / 20px and 17.28px radius', Math.abs(parseFloat(homeStyle.paddingLeft) - 24) < 0.6 && Math.abs(parseFloat(homeStyle.paddingTop) - 20) < 0.6 && Math.abs(parseFloat(homeStyle.borderRadius) - 17.28) < 0.6, JSON.stringify(homeStyle));
  check('Glass still reports a real backdrop-filter and translucent tint', homeStyle.glass.includes('blur(18px)') && !homeStyle.bg.startsWith('rgb('), `${homeStyle.glass} · ${homeStyle.bg}`);
  await page.screenshot({ path: path.join(shotsDir, 'studio-homecard-edited.png') });

  await page.locator('header button').filter({ hasText: 'Changes' }).click();
  const dialog = page.getByRole('dialog', { name: 'Changes and OpenCode handoff' });
  await dialog.waitFor({ timeout: 5000 });
  const readyText = await dialog.innerText();
  check('Changes drawer is Ready with 3 edits, 1 file, 0 errors', readyText.includes('Ready for OpenCode') && readyText.includes('1 edited target') && readyText.includes('1 file') && readyText.includes('0 errors'), readyText.split('\n').slice(0, 4).join(' | '));
  check('Handoff includes exact md replacements and verification commands', readyText.includes('md:px-[24px]') && readyText.includes('md:py-[20px]') && readyText.includes('npx tsc --noEmit') && readyText.includes('npm run desktop:refresh') && !readyText.includes('PREVIEW FIXTURE'));
  await dialog.getByRole('button', { name: 'Copy for OpenCode' }).click();
  await dialog.getByText('Copied', { exact: true }).waitFor({ timeout: 4000 });
  const copiedHome = await page.evaluate(() => navigator.clipboard.readText());
  check('Copy for OpenCode writes the Markdown handoff to the clipboard', copiedHome.startsWith('# Eclipse Component Studio') && copiedHome.includes('src/components/screens/dashboard/home-primitives.tsx') && copiedHome.includes('md:px-[24px]') && copiedHome.includes('Source fingerprint') && !copiedHome.includes('data-ecs-source'), `${copiedHome.length} chars`);
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached', timeout: 3000 });

  // ---- 4. Back to Scenarios, switch with pending edits, Button cva flow ----
  await page.locator('header button[title="Back to Scenarios"]').click();
  await page.getByRole('heading', { name: 'Scenarios', exact: true }).waitFor({ timeout: 5000 });
  await page.locator('main article[role="button"]').filter({ hasText: 'Button variants & sizes' }).first().click();
  const confirmDialog = page.getByRole('alertdialog', { name: 'Switch preview scenario' });
  await confirmDialog.waitFor({ timeout: 4000 });
  const confirmText = await confirmDialog.innerText();
  check('Opening another component with pending edits asks before discarding them', confirmText.includes('discard 3 edits') && confirmText.includes('Button variants & sizes'));
  await confirmDialog.getByRole('button', { name: /Discard & switch/ }).click();
  await confirmDialog.waitFor({ state: 'detached', timeout: 3000 });
  await waitFor(() => page.evaluate(() => decodeURIComponent(document.querySelector('iframe[title="Eclipse UI preview"]')?.getAttribute('src') ?? '').includes('scenario=primitives/buttons')), 10000);
  await frame.locator('button[data-slot="button"]').first().waitFor({ timeout: 30000 });
  await noLoader(page);
  await waitFor(async () => (await frame.locator('button[data-slot="button"]').count()) > 3, 10000);
  const firstButton = frame.locator('button', { hasText: 'Open workflow' }).first();
  const tButton0 = Date.now();
  await firstButton.click();
  const gotButton = await waitFor(async () => {
    const txt = await inspector.innerText();
    return txt.includes('default / default') && txt.includes('cva variants');
  }, 6000);
  check('Button click resolves to ui/button.tsx cva context (default / default)', gotButton, `${Date.now() - tButton0}ms`);

  const dims = inspector.locator('section').filter({ hasText: 'Width' }).first();
  const heightInput = dims.getByLabel('Height', { exact: true });
  await heightInput.fill('41');
  await heightInput.press('Enter');
  const gotOne = await waitFor(async () => /\b1\b/.test(await page.locator('header button').filter({ hasText: 'Changes' }).innerText()), 8000);
  await waitFor(async () => {
    const cls = (await firstButton.getAttribute('class')) ?? '';
    const h = await firstButton.evaluate((el) => el.getBoundingClientRect().height);
    return cls.includes('h-[41px]') && Math.abs(h - 41) < 0.6;
  }, 5000);
  const buttonClass = (await firstButton.getAttribute('class')) ?? '';
  const buttonHeight = await firstButton.evaluate((el) => el.getBoundingClientRect().height);
  check('Button height edit previews at 41px', gotOne && buttonClass.includes('h-[41px]') && Math.abs(buttonHeight - 41) < 0.6, `${buttonHeight.toFixed(2)}px`);
  const siblingHeight = await frame.locator('button', { hasText: 'Open workflow' }).nth(1).evaluate((el) => el.getBoundingClientRect().height);
  check('cva edit stays scoped to the matching variant context', Math.abs(siblingHeight - buttonHeight) > 1, `other variant height ${siblingHeight.toFixed(2)}px`);

  await page.locator('header button').filter({ hasText: 'Changes' }).click();
  await dialog.waitFor({ timeout: 5000 });
  const buttonDialogText = await dialog.innerText();
  check('Button handoff is Ready and targets the cva size literal', buttonDialogText.includes('Ready for OpenCode') && buttonDialogText.includes('src/components/ui/button.tsx') && buttonDialogText.includes('h-[41px]') && buttonDialogText.includes('size "default"'));
  await page.screenshot({ path: path.join(shotsDir, 'studio-changes-ready.png') });
  await dialog.getByRole('button', { name: 'Copy for OpenCode' }).click();
  await dialog.getByText('Copied', { exact: true }).waitFor({ timeout: 4000 });
  const copiedAll = await page.evaluate(() => navigator.clipboard.readText());
  check('Clipboard bundle contains the complete cva source replacement', copiedAll.startsWith('# Eclipse Component Studio') && copiedAll.includes('src/components/ui/button.tsx') && copiedAll.includes('size "default"') && copiedAll.includes('h-[41px]') && copiedAll.includes('Preconditions') && copiedAll.includes('npx tsc --noEmit') && !copiedAll.includes('data-ecs-source') && !copiedAll.includes('home-primitives.tsx'), `${copiedAll.length} chars`);
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached', timeout: 3000 });

  await page.getByTitle(/^Undo /).click();
  const undone = await waitFor(async () => {
    const txt = await page.locator('header button').filter({ hasText: 'Changes' }).innerText();
    const cls = (await firstButton.getAttribute('class')) ?? '';
    const h = await firstButton.evaluate((el) => el.getBoundingClientRect().height);
    return /\b0\b/.test(txt) && !cls.includes('h-[41px]') && h < 37;
  }, 6000);
  const heightAfterUndo = await firstButton.evaluate((el) => el.getBoundingClientRect().height);
  const classAfterUndo = (await firstButton.getAttribute('class')) ?? '';
  check('Undo reverts the cva edit in preview and history', undone && !classAfterUndo.includes('h-[41px]') && heightAfterUndo < 37, `height back to ${heightAfterUndo.toFixed(2)}px (h-8)`);

  // ---- 5. Guardrail block: 9px interface text must not be copyable ----
  await inspector.getByRole('button', { name: 'Base', exact: true }).click();
  const typography = inspector.locator('section').filter({ hasText: 'Typography' }).first();
  const sizeInput = typography.getByLabel('Size', { exact: true });
  await sizeInput.fill('9');
  await sizeInput.press('Enter');
  const blocked = await waitFor(async () => {
    const txt = await page.locator('header button').filter({ hasText: 'Changes' }).innerText();
    const copy = page.getByRole('button', { name: /Review & copy/ });
    return /\b1\b/.test(txt) && (await copy.isDisabled());
  }, 8000);
  check('Guardrail blocks 9px interface text before handoff', blocked);
  const copyDisabled = await page.getByRole('button', { name: /Review & copy/ }).isDisabled();
  check('Top-bar copy action is disabled while blocked', copyDisabled);
  await page.locator('header button').filter({ hasText: 'Changes' }).click();
  await dialog.waitFor({ timeout: 5000 });
  const blockedText = await dialog.innerText();
  const blockedCopyDisabled = await dialog.getByRole('button', { name: 'Copy for OpenCode' }).isDisabled();
  check('Changes drawer explains the block and disables Copy', blockedText.includes('Blocked') && blockedText.includes('type/min-size') && blockedText.includes('below Eclipse') && blockedCopyDisabled);
  await page.screenshot({ path: path.join(shotsDir, 'studio-guardrail-blocked.png') });
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached', timeout: 3000 });

  // ---- 6. Read-only audit + console health ----
  const afterHashes = Object.fromEntries(Object.entries(auditFiles).map(([key, file]) => [key, sha(file)]));
  check('Eclipse checkout files are byte-identical after the whole session', JSON.stringify(beforeHashes) === JSON.stringify(afterHashes));
  check('No page errors or console errors in the Studio session', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '));
} catch (error) {
  failures += 1;
  results.push({ name: 'verification script completed', ok: false, detail: String(error) });
  console.error('FAIL  verification script threw:', error);
  try {
    await page.screenshot({ path: path.join(shotsDir, 'studio-failure.png') });
  } catch {
    // ignore
  }
} finally {
  await browser.close();
}

console.log(`\n${results.filter((r) => r.ok).length}/${results.length} checks passed.`);
process.exit(failures > 0 ? 1 : 0);
