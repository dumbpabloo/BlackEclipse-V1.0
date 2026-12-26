import { describe, expect, it } from "vitest";
import {
  MAX_HTML_CHARS,
  MAX_HTML_DEPTH,
  isSafeHtmlInput,
  load,
} from "./safe-html";

describe("safe-html", () => {
  it("parses ordinary HTML and XML exactly like cheerio", () => {
    const $ = load('<div id="a"><p class="x">hello</p><p class="x">world</p></div>');
    expect($("p.x").length).toBe(2);
    expect($("#a p").first().text()).toBe("hello");
    const xml = load("<rss><channel><item><title>T1</title></item></channel></rss>", {
      xmlMode: true,
    });
    expect(xml("item title").text()).toBe("T1");
  });

  it("does not count void or self-closing tags toward nesting depth", () => {
    const manyBr = "<div>" + "<br><img src=x>".repeat(500) + "</div>";
    expect(isSafeHtmlInput(manyBr)).toBe(true);
    const selfClosing = "<root>" + "<a/>".repeat(500) + "</root>";
    expect(isSafeHtmlInput(selfClosing, { xmlMode: true })).toBe(true);
  });

  it("rejects documents nested deeper than the cap", () => {
    const deep = "<div>".repeat(MAX_HTML_DEPTH + 5) + "</div>".repeat(MAX_HTML_DEPTH + 5);
    expect(isSafeHtmlInput(deep)).toBe(false);
    // The guarded loader yields an empty document instead of crashing.
    expect(load(deep)("div").length).toBe(0);
  });

  it("rejects oversized documents and tag floods", () => {
    expect(isSafeHtmlInput("x".repeat(MAX_HTML_CHARS + 1))).toBe(false);
    const flood = "<span></span>".repeat(80_000);
    expect(isSafeHtmlInput(flood)).toBe(false);
  });

  it("ignores comments and declarations", () => {
    const html = "<!-- <div><div><div> --><!DOCTYPE html><p>ok</p>";
    expect(isSafeHtmlInput(html)).toBe(true);
    expect(load(html)("p").text()).toBe("ok");
  });
});
