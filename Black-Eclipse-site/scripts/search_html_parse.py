#!/usr/bin/env python3
"""Parse keyless search-engine HTML into normalized JSON results.

Reads one JSON object on stdin: {engine, html, limit}
Writes a JSON array of {title, url, snippet, publishedAt} to stdout.
Uses the vendored BeautifulSoup so selectors match the TypeScript providers.
"""

import base64
import json
import re
import sys
from urllib.parse import parse_qs, unquote, urlparse

from bs4 import BeautifulSoup


def clean(text):
    return re.sub(r"\s+", " ", text or "").strip()


def unwrap_ddg(href):
    href = href or ""
    if href.startswith("//"):
        href = "https:" + href
    try:
        parsed = urlparse(href)
        target = parse_qs(parsed.query).get("uddg", [None])[0]
        if target:
            return unquote(target)
        return href
    except Exception:  # noqa: BLE001
        return ""


def unwrap_bing(href):
    href = href or ""
    if not href:
        return ""
    try:
        parsed = urlparse(href, scheme="https")
        host = (parsed.hostname or "").lower()
        if not (host == "bing.com" or host.endswith(".bing.com")):
            return href
        encoded = parse_qs(parsed.query).get("u", [None])[0]
        if not encoded:
            return href
        s = encoded[2:] if encoded.startswith("a1") else encoded
        s = s.replace("-", "+").replace("_", "/")
        pad = "=" * ((4 - len(s) % 4) % 4)
        decoded = base64.b64decode(s + pad).decode("utf-8", errors="replace")
        return decoded if re.match(r"^https?://", decoded, re.I) else href
    except Exception:  # noqa: BLE001
        return href


def parse(engine, html, limit):
    soup = BeautifulSoup(html, "html.parser")
    out = []
    if engine == "duckduckgo-html":
        for el in soup.select("a.result__a"):
            if len(out) >= limit:
                break
            href = el.get("href") or ""
            title = clean(el.get_text())
            parent = el.find_parent(class_="result") or el.parent
            snippet_el = parent.select_one(".result__snippet") if parent else None
            snippet = clean(snippet_el.get_text()) if snippet_el else ""
            url = unwrap_ddg(href)
            if not url or not title:
                continue
            out.append({"title": title, "url": url, "snippet": snippet, "publishedAt": None})
    elif engine == "duckduckgo-lite":
        for el in soup.select("a.result-link"):
            if len(out) >= limit:
                break
            href = el.get("href") or ""
            title = clean(el.get_text())
            row = el.find_parent("tr")
            next_row = row.find_next_sibling("tr") if row else None
            snippet_el = next_row.select_one(".result-snippet") if next_row else None
            snippet = clean(snippet_el.get_text()) if snippet_el else ""
            url = unwrap_ddg(href)
            if not url or not title or not re.match(r"^https?:", url, re.I):
                continue
            out.append({"title": title, "url": url, "snippet": snippet, "publishedAt": None})
    elif engine == "bing-html":
        for li in soup.select("li.b_algo"):
            if len(out) >= limit:
                break
            anchor = li.select_one("h2 a")
            if not anchor:
                continue
            href = anchor.get("href") or ""
            title = clean(anchor.get_text())
            snippet_el = li.select_one(".b_caption p, .b_lineclamp2, p")
            snippet = clean(snippet_el.get_text()) if snippet_el else ""
            url = unwrap_bing(href)
            if not url or not title or not re.match(r"^https?://", url, re.I):
                continue
            out.append({"title": title, "url": url, "snippet": snippet, "publishedAt": None})
    elif engine == "mojeek":
        for li in soup.select("ul.results-standard > li"):
            if len(out) >= limit:
                break
            anchor = li.select_one("a.title, h2 a")
            if not anchor:
                continue
            href = anchor.get("href") or ""
            title = clean(anchor.get_text())
            snippet_el = li.select_one("p.s, .s")
            snippet = clean(snippet_el.get_text()) if snippet_el else ""
            if not href or not title:
                continue
            url = href if href.startswith("http") else "https://www.mojeek.com" + href
            out.append({"title": title, "url": url, "snippet": snippet, "publishedAt": None})
    return out


def main():
    try:
        payload = json.load(sys.stdin)
    except Exception:  # noqa: BLE001
        print("[]")
        return 0
    try:
        results = parse(
            str(payload.get("engine") or ""),
            str(payload.get("html") or ""),
            int(payload.get("limit") or 8),
        )
    except Exception:  # noqa: BLE001
        results = []
    print(json.dumps(results, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
