// Click chat-history items by searching their visible title; report whether the
// thread renders, or shows a blank/error state. Screenshots saved to TEMP/opencode.
const { chromium } = require("playwright");
(async () => {
  const arg = process.argv[2] || "[]";
  const cases = JSON.parse(arg.startsWith("[") ? arg : require("fs").readFileSync(arg, "utf8"));
  const b = await chromium.launch({ headless: true });
  const ctx = await b.newContext({ viewport: { width: 1720, height: 1100 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push("PAGEERR " + e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push("CONSOLE " + m.text().slice(0, 160)); });
  page.on("response", (r) => { if (r.url().includes("/api/chat/transcript") && !r.ok()) errors.push(`HTTP ${r.status()} ${r.url().slice(0, 100)}`); });
  await page.goto("http://127.0.0.1:3100", { waitUntil: "domcontentloaded", timeout: 90000 });
  await page.waitForTimeout(9000);
  for (const c of cases) {
    const search = page.locator("input[placeholder*=Search]").first();
    await search.fill(c.search);
    await page.waitForTimeout(1200);
    const loc = page.getByText(c.title, { exact: false }).first();
    const count = await loc.count().catch(() => 0);
    errors.length = 0;
    if (!count) { console.log(`CASE ${c.id}: row not found for search "${c.search}"`); continue; }
    await loc.click({ timeout: 8000 }).catch((e) => console.log("clickerr", e.message.slice(0, 80)));
    await page.waitForTimeout(4500);
    const info = await page.evaluate(() => {
      const text = document.body.innerText.replace(/\s+/g, " ");
      const ph = document.querySelector("textarea")?.placeholder || "";
      return {
        ph,
        hasWentWrong: /Something went wrong/i.test(text),
        hasRetry: /Retry/i.test(text),
        snippetCount: (text.match(/PROVIDER_ERROR|PROVIDER_NOT_CONFIGURED|UNAVAILABLE|timeout|RUN_|Something went wrong/g) || []).length,
        tail: text.slice(-420),
      };
    });
    console.log(`CASE ${c.id} [${c.title.slice(0, 28)}] ph="${info.ph}" wentWrong=${info.hasWentWrong} retry=${info.hasRetry} matches=${info.snippetCount} errs=${errors.length}`);
    console.log("   tail:", info.tail.slice(-300));
    if (errors.length) console.log("   errors:", errors.slice(0, 3));
    await page.screenshot({ path: `C:/Users/demo/AppData/Local/Temp/opencode/ui-case-${c.id}.png` });
  }
  await b.close();
})();
