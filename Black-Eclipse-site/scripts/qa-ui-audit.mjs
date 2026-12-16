// Audit: click old conversations in the running app UI and report which open
// blank (no message content rendered). Usage: node scripts/qa-ui-audit.mjs [count]
import { chromium } from "playwright";
const base = "http://127.0.0.1:3100";
const count = Number(process.argv[2]) || 20;
const s = await (await fetch(base + "/api/chat/transcript?summary=1")).json();
const old = s.conversations.filter((c) => !c.id.startsWith("qa-")).sort((a, b) => b.updatedAt - a.updatedAt).slice(0, count);
const b = await chromium.launch({ headless: true });
const page = await (await b.newContext({ viewport: { width: 1720, height: 1100 } })).newPage();
const errors = [];
page.on("response", (r) => { if (r.url().includes("/api/harness/runs/") && r.status() >= 400) errors.push(`${r.status()} ${r.url().slice(base.length)}`); });
await page.goto(base, { waitUntil: "domcontentloaded", timeout: 90000 });
await page.waitForTimeout(9000);
let blank = 0, ok = 0;
for (const c of old) {
  const full = await (await fetch(base + "/api/chat/transcript?chatId=" + encodeURIComponent(c.id))).json();
  const msgs = full.transcript?.messages || [];
  const firstUser = msgs.find((m) => m.role === "user");
  const needle = (firstUser?.content || "").replace(/\s+/g, " ").trim().slice(0, 40);
  const item = page.locator("aside, nav").getByText(c.title, { exact: true }).first();
  const loc = (await item.count().catch(() => 0)) ? item : page.getByText(c.title, { exact: true }).first();
  const found = await loc.count().catch(() => 0);
  if (!found) { console.log(`NOROW ${c.id} msgs=${msgs.length} "${c.title.slice(0, 40)}"`); continue; }
  errors.length = 0;
  await loc.click({ timeout: 6000 }).catch(() => {});
  await page.waitForTimeout(3000);
  const text = await page.evaluate(() => document.body.innerText.replace(/\s+/g, " "));
  const hasNeedle = needle.length > 12 ? text.includes(needle.slice(0, 30)) : text.includes("Ask a follow-up");
  const placeholder = await page.locator("textarea").first().getAttribute("placeholder").catch(() => "");
  if (hasNeedle) ok++; else blank++;
  console.log(`${hasNeedle ? "OK   " : "BLANK"} ${c.id} msgs=${msgs.length} last=${(msgs[msgs.length - 1]?.status) || "-"} ph="${placeholder}" errs=${errors.length} "${c.title.slice(0, 36)}"`);
  if (!hasNeedle) console.log("      errors:", JSON.stringify(errors.slice(0, 3)));
}
console.log(`summary: ok=${ok} blank=${blank}`);
await b.close();
