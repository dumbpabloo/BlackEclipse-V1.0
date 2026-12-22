#!/usr/bin/env python3
"""Minimal SMTP sender used by the Rust alert notifier.

Reads one JSON object on stdin:
  {host, port, secure, user, pass, from, to, msg}
Exit code 0 on success; stderr carries the failure reason otherwise.
"""

import json
import smtplib
import sys
from email.message import EmailMessage


def main() -> int:
    try:
        payload = json.load(sys.stdin)
    except Exception as exc:  # noqa: BLE001
        print(f"invalid payload: {exc}", file=sys.stderr)
        return 2
    host = str(payload.get("host") or "")
    if not host:
        print("smtpHost is required", file=sys.stderr)
        return 2
    port = int(payload.get("port") or 587)
    secure = bool(payload.get("secure"))
    user = payload.get("user") or None
    password = payload.get("pass") or None
    sender = str(payload.get("from") or payload.get("to") or "")
    to = str(payload.get("to") or "")
    msg = EmailMessage()
    msg["Subject"] = "Black Eclipse Price Alert"
    msg["From"] = sender
    msg["To"] = to
    msg.set_content(str(payload.get("msg") or ""))
    try:
        if secure:
            server = smtplib.SMTP_SSL(host, port, timeout=15)
        else:
            server = smtplib.SMTP(host, port, timeout=15)
        try:
            server.ehlo()
            if not secure and server.has_extn("starttls"):
                server.starttls()
                server.ehlo()
            if user:
                server.login(user, password or "")
            server.sendmail(sender, [to], msg.as_string())
        finally:
            try:
                server.quit()
            except Exception:  # noqa: BLE001
                try:
                    server.close()
                except Exception:  # noqa: BLE001
                    pass
    except Exception as exc:  # noqa: BLE001
        print(f"smtp send failed: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
