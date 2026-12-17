// Click history rows by their title attribute and report whether the thread
// opens; screenshots per case.
const { chromium } = require("playwright");
(async () => {
  const b = await chromium.launch({ headless: true });
  const ctx = await b.newContext({ viewport: { width: 1720, height: 1100 } });
  const page = await ctx.newPage();
  const logs = [];
  page.on("pageerror", (e) => logs.push("PAGEERR " + e.message));
  page.on("console", (m) => { if (m.type() === "error") logs.push("CONSOLE " + m.text().slice(0, 160)); });
  await page.goto("http://127.0.0.1:3100", { waitUntil: "domcontentloaded", timeout: 90000 });
  await page.waitForTimeout(10000);
  const rows = await page.$$eval("[title]", (els) => els.map((e) => e.getAttribute("title")).filter((t) => t && (t.includes("·") )).slice(0, 30));
  console.log("sample row titles:", JSON.stringify(rows.slice(0, 12)));
  const targets = ["QA B8", "QA A5", "Analyze EURUSD using", "hi"];
  for (const t of targets) {
    const loc = page.locator(`[title^="${t}"]`).first();
    const n = await loc.count();
    console.log(`\n--- target "${t}" matches=${n}`);
    if (!n) continue;
    await loc.scrollIntoViewIfNeeded().catch(() => {});
    await loc.click({ timeout: 8000 }).catch((e) => console.log("clickerr", e.message.slice(0, 100)));
    await page.waitForTimeout(4000);
    const info = await page.evaluate(() => {
      const text = document.body.innerText.replace(/\s+/g, " ");
      const active = document.querySelector('[class*="bg-white/[0.06]"]');
      return { ph: document.querySelector("textarea")?.placeholder || "", wentWrong: /Something went wrong/i.test(text), len: text.length, tail: text.slice(-260) };
    });
    console.log(`  ph="${info.ph}" wentWrong=${info.wentWrong} len=${info.len}\n  tail: ${info.tail}`);
    await page.screenshot({ path: `C:/Users/demo/AppData/Local/Temp/opencode/ui-row-${t.replace(/\W+/g, "_")}.png` });
  }
  console.log("logs:", JSON.stringify(logs.slice(0, 8)));
  await b.close();
})();
