#!/usr/bin/env python3
"""Timezone-aware 5-field cron helper for be-server workflow schedules.

Mirrors `src/lib/graph-studio/cron.ts`: parses the cron expression, resolves the
next matching minute strictly after `from_ms` in the named IANA timezone using
`zoneinfo`, bounded to 40 days. Prints one JSON object:
  {"next": <epoch-ms>|null} or {"error": "..."}.
"""
import json
import sys
from datetime import datetime, timedelta, timezone

try:
    from zoneinfo import ZoneInfo
except Exception:  # pragma: no cover
    ZoneInfo = None

MAX_SEARCH_MINUTES = 40 * 24 * 60


def parse_field(raw, lo, hi, label):
    text = raw.strip()
    if not text:
        raise ValueError(f"cron: empty {label} field")
    allowed = set()
    restricted = text != "*"
    for part in text.split(","):
        pieces = part.split("/")
        range_part = pieces[0]
        step_part = pieces[1] if len(pieces) > 1 else None
        if step_part is None:
            step = 1
        else:
            try:
                step_num = float(step_part)
            except Exception:
                step_num = float("nan")
            if not step_num.is_integer() or step_num < 1:
                raise ValueError(f"cron: bad step in {label} field")
            step = int(step_num)
        if range_part == "*":
            start, end = lo, hi
        else:
            bounds = range_part.split("-")
            try:
                a = float(bounds[0])
                b = float(bounds[1]) if len(bounds) > 1 else a
            except Exception:
                raise ValueError(f"cron: bad range in {label} field")
            if not a.is_integer() or not b.is_integer():
                raise ValueError(f"cron: bad range in {label} field")
            start, end = int(a), int(b)
            if start < lo or end > hi or start > end:
                raise ValueError(f"cron: bad range in {label} field")
        value = start
        while value <= end:
            allowed.add(value)
            value += step
    if not allowed:
        raise ValueError(f"cron: {label} field matches nothing")
    return allowed, restricted


def parse_cron(expression):
    fields = expression.strip().split()
    if len(fields) != 5:
        raise ValueError(
            "cron: expected 5 fields (minute hour day-of-month month day-of-week)"
        )
    return {
        "minute": parse_field(fields[0], 0, 59, "minute"),
        "hour": parse_field(fields[1], 0, 23, "hour"),
        "dayOfMonth": parse_field(fields[2], 1, 31, "day-of-month"),
        "month": parse_field(fields[3], 1, 12, "month"),
        "dayOfWeek": parse_field(fields[4], 0, 6, "day-of-week"),
    }


def matches(cron, dt):
    minute_allowed, _ = cron["minute"]
    hour_allowed, _ = cron["hour"]
    dom_allowed, dom_restricted = cron["dayOfMonth"]
    month_allowed, _ = cron["month"]
    dow_allowed, dow_restricted = cron["dayOfWeek"]
    if dt.minute not in minute_allowed:
        return False
    if dt.hour not in hour_allowed:
        return False
    if dt.month not in month_allowed:
        return False
    # Python weekday: Mon=0..Sun=6; JS getDay: Sun=0..Sat=6.
    py_weekday = dt.weekday()
    js_weekday = (py_weekday + 1) % 7
    dom_ok = dt.day in dom_allowed
    dow_ok = js_weekday in dow_allowed
    if dom_restricted and dow_restricted:
        return dom_ok or dow_ok
    if dom_restricted:
        return dom_ok
    if dow_restricted:
        return dow_ok
    return True


def main():
    try:
        if len(sys.argv) < 4:
            print(json.dumps({"error": "usage: cron_helper.py <expr> <tz> <from_ms>"}))
            return
        expression = sys.argv[1]
        tz_name = sys.argv[2]
        from_ms = int(sys.argv[3])
        cron = parse_cron(expression)
        if ZoneInfo is None:
            print(json.dumps({"error": "cron: timezone support unavailable"}))
            return
        if tz_name in ("UTC", "Etc/UTC", "GMT", "Z"):
            # UTC needs no IANA database (Windows Python lacks tzdata here).
            tz = timezone.utc
        else:
            try:
                tz = ZoneInfo(tz_name)
            except Exception:
                print(json.dumps({"error": f'cron: unknown timezone "{tz_name}"'}))
                return
        start_ms = (from_ms // 60000) * 60000 + 60000
        for i in range(MAX_SEARCH_MINUTES):
            cand_ms = start_ms + i * 60000
            dt = datetime.fromtimestamp(cand_ms / 1000.0, tz=timezone.utc).astimezone(tz)
            if matches(cron, dt):
                print(json.dumps({"next": cand_ms}))
                return
        print(json.dumps({"next": None}))
    except Exception as exc:
        print(json.dumps({"error": str(exc)}))


if __name__ == "__main__":
    main()
