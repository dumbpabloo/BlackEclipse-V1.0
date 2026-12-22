#!/usr/bin/env python3
"""Parse PSX company-page announcements into normalized JSON rows.

Reads the page HTML on stdin and writes a JSON array to stdout matching
`parsePsxAnnouncements` in src/lib/fundamentals/filings/psx-announcements.ts.
"""

import json
import re
import sys
from bs4 import BeautifulSoup

MONTHS = {
    "jan": 1,
    "feb": 2,
    "mar": 3,
    "apr": 4,
    "may": 5,
    "jun": 6,
    "jul": 7,
    "aug": 8,
    "sep": 9,
    "oct": 10,
    "nov": 11,
    "dec": 12,
}
CATEGORIES = ["Financial Results", "Board Meetings", "Others"]
ORIGIN = "https://dps.psx.com.pk"


def clean_text(el):
    return re.sub(r"\s+", " ", el.get_text()).strip()


def main():
    try:
        html = sys.stdin.read()
    except Exception:  # noqa: BLE001
        print("[]")
        return 0
    if not html:
        print("[]")
        return 0
    soup = BeautifulSoup(html, "html.parser")
    out = []
    container = soup.select_one("#announcements")
    if container is None:
        print("[]")
        return 0
    tables = container.select("table")
    for index, table in enumerate(tables):
        category = CATEGORIES[index] if index < len(CATEGORIES) else "Others"
        for row in table.select("tbody tr"):
            cells = row.find_all("td")
            if len(cells) < 2:
                continue
            date_text = cells[0].get_text().strip()
            match = re.match(r"^([A-Za-z]{3,9})\.?\s+(\d{1,2}),\s*(\d{4})$", date_text)
            if not match:
                continue
            month = MONTHS.get(match.group(1).lower()[:3])
            day = int(match.group(2))
            year = int(match.group(3))
            if month is None or day < 1 or day > 31:
                continue
            title = re.sub(r"\s+", " ", cells[1].get_text()).strip()
            if not title:
                continue
            anchor = row.select_one('a[href^="/download/document/"]')
            pdf = anchor.get("href") if anchor is not None else None
            image_el = row.select_one("[data-images]")
            image_id = image_el.get("data-images") if image_el is not None else None
            document_id = None
            if pdf:
                m = re.search(r"/download/document/(\d+)\.pdf", pdf)
                if m:
                    document_id = m.group(1)
            if document_id is None and image_id:
                part = str(image_id).split("-")[0]
                if part:
                    document_id = part
            out.append(
                {
                    "date": f"{year:04d}-{month:02d}-{day:02d}",
                    "title": title,
                    "category": category,
                    "documentId": document_id,
                    "url": (ORIGIN + pdf) if pdf else None,
                }
            )
    seen = set()
    deduped = []
    for item in out:
        key = item["date"] + "|" + item["title"]
        if key in seen:
            continue
        seen.add(key)
        deduped.append(item)
    deduped.sort(key=lambda i: i["date"], reverse=True)
    print(json.dumps(deduped, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
