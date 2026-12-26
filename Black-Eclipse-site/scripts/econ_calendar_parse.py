#!/usr/bin/env python3
"""Official economic-schedule HTML parsers for be-server's calendar route.

Mirrors the seven adapters in `src/lib/economics/calendars/*.ts` using the
vendored Python stack's BeautifulSoup. Rust fetches the HTML through its
SSRF-safe GET; this helper only parses bytes it is given.

Usage: econ_calendar_parse.py <kind> [url] [meta_json]
  kind: fomc | bls | bea | ecb | boe | boj | census
Reads HTML from stdin. Prints a JSON array of OfficialEvent objects, or
`{"__error": "..."}` on failure.
"""
import json
import re
import sys

from bs4 import BeautifulSoup

MONTHS = {
    "january": 0,
    "february": 1,
    "march": 2,
    "april": 3,
    "may": 4,
    "june": 5,
    "july": 6,
    "august": 7,
    "september": 8,
    "october": 9,
    "november": 10,
    "december": 11,
}
MONTHS_SHORT = {
    "jan": 0,
    "feb": 1,
    "mar": 2,
    "apr": 3,
    "may": 4,
    "jun": 5,
    "jul": 6,
    "aug": 7,
    "sep": 8,
    "sept": 8,
    "oct": 9,
    "nov": 10,
    "dec": 11,
}
DASHES = "[-\u2013\u2014]"


def iso_date(year, month, day):
    return f"{year:04d}-{month + 1:02d}-{day:02d}"


def squash(text):
    return " ".join(text.split())


def text_of(node):
    return node.get_text() if node is not None else ""


def select_one_text(node, selector):
    found = node.select_one(selector)
    return text_of(found) if found is not None else ""


def next_element(node):
    sib = node.next_sibling
    while sib is not None and getattr(sib, "name", None) is None:
        sib = sib.next_sibling
    return sib


def dedupe(events):
    seen = set()
    out = []
    for event in events:
        key = f"{event['title']}|{event['date']}"
        if key in seen:
            continue
        seen.add(key)
        out.append(event)
    out.sort(key=lambda e: e["date"])
    return out


def parse_fomc(html, url):
    soup = BeautifulSoup(html, "html.parser")
    meetings = []
    for panel in soup.select(".panel"):
        heading = select_one_text(panel, "h4")
        ym = re.search(r"(\d{4})\s+FOMC", heading, re.I)
        if not ym:
            continue
        year = int(ym.group(1))
        for row in panel.select(".fomc-meeting"):
            month_text = select_one_text(row, ".fomc-meeting__month").strip().lower()
            month = MONTHS.get(month_text)
            if month is None:
                continue
            raw_date = select_one_text(row, ".fomc-meeting__date").strip()
            cleaned = raw_date.replace("*", "").strip()
            if re.search(r"notation|conference|call|vote", cleaned, re.I):
                continue
            if not re.match(rf"^\d{{1,2}}(?:\s*{DASHES}\s*\d{{1,2}})?$", cleaned):
                continue
            rm = re.match(rf"^(\d{{1,2}})(?:\s*{DASHES}\s*(\d{{1,2}}))?", cleaned)
            if not rm:
                continue
            start_day = int(rm.group(1))
            end_day = int(rm.group(2)) if rm.group(2) else start_day
            decision_month = month
            decision_year = year
            if end_day < start_day:
                decision_month += 1
                if decision_month > 11:
                    decision_month = 0
                    decision_year += 1
            if not (1 <= start_day <= 31 and 1 <= end_day <= 31):
                continue
            meetings.append(
                {
                    "date": iso_date(decision_year, decision_month, end_day),
                    "time": "14:00 ET",
                    "title": "FOMC Interest Rate Decision",
                    "country": "US",
                    "confirmed": "*" not in raw_date,
                    "source": "official",
                    "url": url,
                }
            )
    seen = set()
    out = []
    for m in sorted(meetings, key=lambda x: x["date"]):
        if m["date"] in seen:
            continue
        seen.add(m["date"])
        out.append(m)
    return out


def parse_bls(html, url, meta):
    soup = BeautifulSoup(html, "html.parser")
    events = []
    for row in soup.select("table.release-list tbody tr"):
        cells = row.find_all("td")
        if len(cells) < 2:
            continue
        date_text = cells[1].get_text().strip()
        match = re.match(r"^([A-Za-z]{3,9})\.?\s+(\d{1,2}),\s*(\d{4})", date_text)
        if not match:
            continue
        month_key = match.group(1).lower()
        month = MONTHS.get(month_key)
        if month is None:
            month = MONTHS_SHORT.get(month_key[:3])
        if month is None:
            continue
        day = int(match.group(2))
        year = int(match.group(3))
        if not (1 <= day <= 31):
            continue
        time_text = cells[2].get_text().strip() if len(cells) > 2 else ""
        events.append(
            {
                "date": iso_date(year, month, day),
                "time": f"{time_text} ET" if time_text else None,
                "title": meta.get("title", ""),
                "country": "US",
                "importance": meta.get("importance", "high"),
                "confirmed": True,
                "source": "official",
                "url": url,
            }
        )
    return dedupe(events)


def parse_bea(html, url):
    soup = BeautifulSoup(html, "html.parser")
    events = []
    for table in soup.select("#release-schedule-table"):
        year_text = select_one_text(table, "thead th")
        ym = re.search(r"(\d{4})", year_text)
        if not ym:
            continue
        year = int(ym.group(1))
        for row in table.select("tbody tr"):
            date_text = select_one_text(row, ".release-date").strip()
            dm = re.match(r"^([A-Za-z]+)\s+(\d{1,2})$", date_text)
            if not dm:
                continue
            month = MONTHS.get(dm.group(1).lower())
            day = int(dm.group(2))
            if month is None or day < 1 or day > 31:
                continue
            release = squash(select_one_text(row, ".release-title"))
            if re.search(r"gross domestic product", release, re.I):
                title = "US GDP Release"
            elif re.search(r"personal income and outlays", release, re.I):
                title = "US PCE Inflation"
            else:
                continue
            time_text = select_one_text(row, ".scheduled-date small").strip()
            events.append(
                {
                    "date": iso_date(year, month, day),
                    "time": f"{time_text} ET" if time_text else None,
                    "title": title,
                    "country": "US",
                    "importance": "high",
                    "confirmed": True,
                    "source": "official",
                    "url": url,
                }
            )
    return dedupe(events)


def parse_ecb(html, url):
    soup = BeautifulSoup(html, "html.parser")
    events = []
    for dt in soup.select("dl dt"):
        date_text = dt.get_text().strip()
        match = re.match(r"^(\d{1,2})/(\d{1,2})/(\d{4})$", date_text)
        if not match:
            continue
        day = int(match.group(1))
        month = int(match.group(2)) - 1
        year = int(match.group(3))
        if day < 1 or day > 31 or month < 0 or month > 11:
            continue
        dd = next_element(dt)
        if dd is None or dd.name != "dd":
            continue
        description = squash(dd.get_text())
        if re.search(r"non-monetary", description, re.I):
            continue
        if not re.search(r"(^|\s)monetary policy meeting", description, re.I):
            continue
        if re.search(r"\(day 1\)", description, re.I):
            continue
        events.append(
            {
                "date": iso_date(year, month, day),
                "time": "14:15 CET",
                "title": "ECB Interest Rate Decision",
                "country": "EU",
                "importance": "high",
                "confirmed": True,
                "source": "official",
                "url": url,
            }
        )
    return dedupe(events)


def parse_boe(html, url):
    soup = BeautifulSoup(html, "html.parser")
    events = []
    for heading in soup.select("h2"):
        heading_text = squash(heading.get_text())
        ym = re.search(r"(\d{4})\b", heading_text)
        if not ym:
            continue
        year = int(ym.group(1))
        confirmed = not re.search(r"provisional|tentative|to be confirmed", heading_text, re.I)
        table = next_element(heading)
        if table is None or table.name != "table":
            continue
        for row in table.select("tbody tr"):
            cells = row.find_all("td")
            if not cells:
                continue
            date_text = squash(cells[0].get_text())
            match = re.search(r"(\d{1,2})\s+([A-Za-z]+)", date_text)
            if not match:
                continue
            day = int(match.group(1))
            month = MONTHS.get(match.group(2).lower())
            if month is None or day < 1 or day > 31:
                continue
            events.append(
                {
                    "date": iso_date(year, month, day),
                    "time": "12:00 UK",
                    "title": "BoE Bank Rate Decision",
                    "country": "UK",
                    "importance": "high",
                    "confirmed": confirmed,
                    "source": "official",
                    "url": url,
                }
            )
    return dedupe(events)


def parse_boj(html, url):
    soup = BeautifulSoup(html, "html.parser")
    events = []
    for heading in soup.select("h2[id]"):
        ym = re.match(r"^(20\d{2})$", heading.get_text().strip())
        if not ym:
            continue
        year = int(ym.group(1))
        scope = []
        sib = next_element(heading)
        while sib is not None and sib.name != "h2":
            scope.append(sib)
            sib = next_element(sib)
        table = None
        for node in scope:
            if node.name == "table":
                table = node
                break
        if table is None:
            for node in scope:
                found = node.select_one("table")
                if found is not None:
                    table = found
                    break
        if table is None:
            continue
        for row in table.select("tbody tr"):
            cell = row.find("td")
            if cell is None:
                continue
            text = squash(cell.get_text())
            date_part = text.split("[")[0]
            mm = re.search(r"([A-Z][a-z]{2})\.?", date_part)
            if not mm:
                continue
            month = MONTHS_SHORT.get(mm.group(1).lower())
            days = [int(d) for d in re.findall(r"\b(\d{1,2})\b", date_part)]
            if month is None or not days:
                continue
            day = days[-1]
            if day < 1 or day > 31:
                continue
            events.append(
                {
                    "date": iso_date(year, month, day),
                    "time": None,
                    "title": "BoJ Policy Rate Decision",
                    "country": "JP",
                    "importance": "high",
                    "confirmed": True,
                    "source": "official",
                    "url": url,
                }
            )
    return dedupe(events)


def parse_census(html, url):
    soup = BeautifulSoup(html, "html.parser")
    events = []
    for table in soup.select("table"):
        first_row = table.find("tr")
        header = squash(first_row.get_text()) if first_row is not None else ""
        if not re.search(r"data month", header, re.I) or not re.search(
            r"release date", header, re.I
        ):
            continue
        for row in table.select("tr"):
            cells = row.find_all("td")
            if len(cells) < 2:
                continue
            date_text = squash(cells[1].get_text())
            match = re.match(r"^([A-Za-z]+)\s+(\d{1,2}),\s*(\d{4})$", date_text)
            if not match:
                continue
            month = MONTHS.get(match.group(1).lower())
            day = int(match.group(2))
            year = int(match.group(3))
            if month is None or day < 1 or day > 31:
                continue
            events.append(
                {
                    "date": iso_date(year, month, day),
                    "time": "08:30 AM ET",
                    "title": "US Advance Retail Sales",
                    "country": "US",
                    "importance": "high",
                    "confirmed": True,
                    "source": "official",
                    "url": url,
                }
            )
    return dedupe(events)


def main():
    try:
        if len(sys.argv) < 2:
            raise ValueError("missing parser kind")
        kind = sys.argv[1]
        url = sys.argv[2] if len(sys.argv) > 2 else ""
        meta = {}
        if len(sys.argv) > 3 and sys.argv[3]:
            meta = json.loads(sys.argv[3])
        html = sys.stdin.buffer.read().decode("utf-8", errors="replace")
        if kind == "fomc":
            events = parse_fomc(html, url)
        elif kind == "bls":
            events = parse_bls(html, url, meta)
        elif kind == "bea":
            events = parse_bea(html, url)
        elif kind == "ecb":
            events = parse_ecb(html, url)
        elif kind == "boe":
            events = parse_boe(html, url)
        elif kind == "boj":
            events = parse_boj(html, url)
        elif kind == "census":
            events = parse_census(html, url)
        else:
            raise ValueError(f"unknown parser kind: {kind}")
        sys.stdout.write(json.dumps(events))
    except Exception as exc:  # noqa: BLE001
        sys.stdout.write(json.dumps({"__error": str(exc)}))


if __name__ == "__main__":
    main()
