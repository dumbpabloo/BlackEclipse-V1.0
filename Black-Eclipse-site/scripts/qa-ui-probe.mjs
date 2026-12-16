// Probe multiple chat-history entries: click each and report how much new text
// appears outside the sidebar (blank thread => ~0).
import { chromium } from "playwright";

const titles = process.argv.slice(2);
const b = await chromium.launch({ headless: true });
const page = await (await b.newContext({ viewport: { width: 1700, height: 1000 } })).newPage();
const errors = [];
page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
page.on("console", (m) => { if (m.type() === "error") errors.push("console: " + m.text().slice(0, 200)); });
page.on("response", (r) => { if (r.url().includes("/api/chat/transcript") && !r.ok()) errors.push(`transcript ${r.status()} ${r.url().slice(0, 120)}`); });
await page.goto("http://127.0.0.1:3100", { waitUntil: "domcontentloaded", timeout: 90000 });
await page.waitForTimeout(8000);

// Capture sidebar text as the baseline (the aside/nav holding "Chat History").
const baseline = await page.evaluate(() => {
  const aside = Array.from(document.querySelectorAll("aside, nav")).sort((a, b) => (b.innerText || "").length - (a.innerText || "").length)[0];
  return aside ? aside.innerText : "";
});
console.log("baseline chars:", baseline.length);
for (const want of titles) {
  const loc = page.getByText(want, { exact: false }).first();
  const count = await loc.count().catch(() => 0);
  if (!count) { console.log(`${want} :: NOT FOUND`); continue; }
  errors.length = 0;
  await loc.click({ timeout: 8000 }).catch(() => {});
  await page.waitForTimeout(3500);
  const added = await page.evaluate((base) => {
    const aside = Array.from(document.querySelectorAll("aside, nav")).sort((a, b) => (b.innerText || "").length - (a.innerText || "").length)[0];
    const asideText = aside ? aside.innerText : "";
    const full = document.body.innerText;
    const outside = full.split(asideText).join("");
    return { len: outside.trim().length, head: outside.replace(/\s+/g, " ").trim().slice(0, 260) };
  }, baseline);
  console.log(`${want} :: threadChars=${added.len} errors=${errors.length} :: ${added.head}`);
}
await b.close();
