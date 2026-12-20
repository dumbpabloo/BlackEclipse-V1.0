"""QA N10: mobile/responsive + long answer viewport check (Playwright).

Seeds a synthetic transcript with a very long answer (wide 12-col table, long
code lines, many sections), opens it in the running desktop front door at a
desktop and a mobile viewport, and checks the N10 break-if:
  * no horizontal page overflow (the table/code scroll inside their own boxes);
  * the wide table and long code block have working local horizontal scroll;
  * the transcript does not jump to the top when scrolled.
Exits 0 on pass, 1 on any failure. Removes the fixture afterwards.
"""
from __future__ import annotations

import json
import sys
import time
import urllib.request

from playwright.sync_api import sync_playwright

BASE = "http://127.0.0.1:3100"
CHAT_ID = "qa-n10-layout-fixture"
TITLE = "QA N10 layout fixture"


def seed() -> None:
    now = int(time.time() * 1000)
    cols = [f"Metric {i}" for i in range(1, 13)]
    rows = [
        [f"Row {r} value {r}.{c} with a fairly long label to force table width" for c in range(1, 13)]
        for r in range(1, 25)
    ]
    table = (
        "| " + " | ".join(cols) + " |\n|" + "|".join(["---"] * len(cols)) + "|\n"
        + "\n".join("| " + " | ".join(r) + " |" for r in rows)
    )
    long_line = "const veryLongIdentifierNameWithoutAnySpaces = " + " + ".join(
        f"componentNumber{i}Value" for i in range(1, 40)
    ) + ";"
    code = "```ts\n" + "\n".join([long_line] * 12) + "\n```"
    prose = "\n\n".join(
        f"### Section {i}\n\n"
        + ("This is a long explanatory paragraph that should wrap normally on a narrow mobile viewport "
           "without creating horizontal page overflow. " * 6)
        for i in range(1, 14)
    )
    answer = "\n\n".join([
        "# Very long answer (QA N10 layout fixture)",
        prose,
        "## Wide table\n\n" + table,
        "## Long code block\n\n" + code,
        "## Closing notes\n\n" + prose,
    ])
    conv = {
        "id": CHAT_ID,
        "title": TITLE,
        "timestamp": now,
        "createdAt": now,
        "messages": [
            {"id": "n10-u1", "role": "user",
             "content": "Produce a very long answer with wide tables, charts, and code blocks."},
            {"id": "n10-a1", "role": "assistant", "content": answer, "status": "completed"},
        ],
    }
    req = urllib.request.Request(
        BASE + "/api/chat/transcript",
        data=json.dumps({"chatId": CHAT_ID, "transcript": conv}).encode(),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    urllib.request.urlopen(req, timeout=20).read()


def cleanup() -> None:
    req = urllib.request.Request(
        BASE + f"/api/chat/transcript?chatId={CHAT_ID}", method="DELETE",
    )
    try:
        urllib.request.urlopen(req, timeout=20).read()
    except Exception:  # noqa: BLE001 - cleanup best effort
        pass


def open_fixture(page, mobile: bool) -> None:
    page.goto(BASE + "/?tab=chat", wait_until="domcontentloaded", timeout=60000)
    page.wait_for_timeout(7000)
    visible = page.get_by_text(TITLE, exact=False).locator("visible=true")
    if mobile and visible.count() == 0:
        # The sidebar is a drawer on a phone; open it via the menu control.
        page.get_by_role("button", name="Open menu").first.click(timeout=8000)
        page.wait_for_timeout(1500)
    if visible.count() == 0:
        # Fallback: click any visible sidebar trigger.
        for name in ("Open menu", "Show Sidebar", "Menu"):
            try:
                page.get_by_role("button", name=name).first.click(timeout=1500)
                page.wait_for_timeout(900)
                break
            except Exception:  # noqa: BLE001
                continue
    if visible.count() == 0:
        raise AssertionError("fixture conversation not listed/visible in the sidebar")
    visible.first.click(timeout=10000)
    page.wait_for_timeout(2500)
    if not page.evaluate("document.body.innerText.includes('Very long answer (QA N10 layout fixture)')"):
        if visible.count():
            try:
                visible.first.click(timeout=3000)
                page.wait_for_timeout(2000)
            except Exception:  # noqa: BLE001
                pass


def audit(page, label: str) -> list[str]:
    issues: list[str] = []
    metrics = page.evaluate(
        """() => {
          const doc = document.documentElement;
          const scroller = Array.from(document.querySelectorAll('div')).find(
            (el) => getComputedStyle(el).overflowY === 'auto' && el.scrollHeight > el.clientHeight + 50
              && el.innerText.includes('Very long answer (QA N10 layout fixture)')
          );
          const pre = Array.from(document.querySelectorAll('pre')).find((el) =>
            el.innerText.includes('veryLongIdentifierNameWithoutAnySpaces'));
          const table = Array.from(document.querySelectorAll('table')).find((el) =>
            el.innerText.includes('Metric 12'));
          const tableBox = table ? table.parentElement : null;
          const vw = doc.clientWidth;
          const over = Array.from(document.querySelectorAll('body *')).filter((el) => {
            const r = el.getBoundingClientRect();
            if (r.width === 0 || r.height === 0) return false;
            if (el.closest('[aria-hidden="true"]')) return false;
            // Content inside a local horizontal scroller (table box / code pre)
            // is meant to extend past the viewport and scroll locally.
            let anc = el.parentElement;
            while (anc && anc !== document.body) {
              const s = getComputedStyle(anc);
              if ((s.overflowX === 'auto' || s.overflowX === 'scroll') && anc.scrollWidth > anc.clientWidth + 1) return false;
              anc = anc.parentElement;
            }
            return r.right > vw + 2 || r.left < -2;
          }).slice(0, 8).map((el) => (el.tagName + '.' + String(el.className).slice(0, 60)));
          return {
            viewport: vw,
            docScrollWidth: doc.scrollWidth,
            bodyScrollWidth: document.body.scrollWidth,
            foundScroller: Boolean(scroller),
            scrollTop: scroller ? scroller.scrollTop : null,
            scrollHeight: scroller ? scroller.scrollHeight : null,
            clientHeight: scroller ? scroller.clientHeight : null,
            pre: pre ? {
              scrollWidth: pre.scrollWidth, clientWidth: pre.clientWidth,
              overflowX: getComputedStyle(pre).overflowX,
              right: pre.getBoundingClientRect().right,
            } : null,
            table: tableBox ? {
              scrollWidth: tableBox.scrollWidth, clientWidth: tableBox.clientWidth,
              overflowX: getComputedStyle(tableBox).overflowX,
              right: tableBox.getBoundingClientRect().right,
            } : null,
            offscreen: over,
          };
        }"""
    )
    print(f"[{label}] {json.dumps(metrics)}")
    if metrics["docScrollWidth"] > metrics["viewport"] + 2:
        issues.append(f"document horizontal overflow: {metrics['docScrollWidth']} > {metrics['viewport']}")
    if metrics["bodyScrollWidth"] > metrics["viewport"] + 2:
        issues.append(f"body horizontal overflow: {metrics['bodyScrollWidth']} > {metrics['viewport']}")
    if metrics["offscreen"]:
        issues.append(f"elements extend past viewport: {metrics['offscreen']}")
    if not metrics["pre"]:
        issues.append("long code block not rendered")
    else:
        pre = metrics["pre"]
        if pre["overflowX"] not in ("auto", "scroll"):
            issues.append(f"code pre overflow-x is {pre['overflowX']}, expected auto")
        if pre["scrollWidth"] <= pre["clientWidth"]:
            issues.append("long code line did not create a scrollable local code box")
        if pre["right"] > metrics["viewport"] + 2:
            issues.append(f"code block extends past viewport: right={pre['right']}")
    if not metrics["table"]:
        issues.append("wide table not rendered")
    else:
        tb = metrics["table"]
        if tb["overflowX"] not in ("auto", "scroll"):
            issues.append(f"table wrapper overflow-x is {tb['overflowX']}, expected auto")
        if tb["scrollWidth"] <= tb["clientWidth"]:
            issues.append("wide table did not create a local horizontal scroll box")
        if tb["right"] > metrics["viewport"] + 2:
            issues.append(f"table wrapper extends past viewport: right={tb['right']}")
    if not metrics["foundScroller"]:
        issues.append("transcript scroll container not found")
    else:
        # Scroll to the middle, wait, and confirm the transcript did not jump to top.
        page.evaluate(
            """() => {
              const el = Array.from(document.querySelectorAll('div')).find(
                (e) => getComputedStyle(e).overflowY === 'auto' && e.scrollHeight > e.clientHeight + 50
                  && e.innerText.includes('Very long answer (QA N10 layout fixture)'));
              el.scrollTop = Math.floor((el.scrollHeight - el.clientHeight) / 2);
              el.dispatchEvent(new Event('scroll'));
            }"""
        )
        page.wait_for_timeout(1200)
        after = page.evaluate(
            """() => {
              const el = Array.from(document.querySelectorAll('div')).find(
                (e) => getComputedStyle(e).overflowY === 'auto' && e.scrollHeight > e.clientHeight + 50
                  && e.innerText.includes('Very long answer (QA N10 layout fixture)'));
              const mid = Math.floor((el.scrollHeight - el.clientHeight) / 2);
              return { scrollTop: el.scrollTop, mid };
            }"""
        )
        print(f"[{label}] scroll {json.dumps(after)}")
        if after["scrollTop"] < 50:
            issues.append(f"transcript scroll jumped to top (scrollTop={after['scrollTop']}, mid={after['mid']})")
    return issues


def main() -> int:
    seed()
    issues: list[str] = []
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(headless=True)
            for label, viewport, mobile in (
                ("desktop", {"width": 1280, "height": 900}, False),
                ("mobile", {"width": 390, "height": 844}, True),
                ("mobile-small", {"width": 320, "height": 640}, True),
            ):
                context = browser.new_context(viewport=viewport)
                page = context.new_page()
                try:
                    open_fixture(page, mobile)
                    if not page.evaluate("document.body.innerText.includes('Very long answer (QA N10 layout fixture)')"):
                        issues.append(f"[{label}] fixture answer did not open")
                    else:
                        issues.extend(f"[{label}] {i}" for i in audit(page, label))
                except Exception as exc:  # noqa: BLE001
                    issues.append(f"[{label}] error: {exc}")
                finally:
                    context.close()
            browser.close()
    finally:
        cleanup()
    if issues:
        print("FAIL")
        for issue in issues:
            print(" -", issue)
        return 1
    print("PASS: no page horizontal overflow; wide table + long code scroll locally; transcript scroll held")
    return 0


if __name__ == "__main__":
    sys.exit(main())
