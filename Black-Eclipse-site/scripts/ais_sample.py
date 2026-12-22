#!/usr/bin/env python3
"""Sample live AISStream PositionReport messages for a short bounded window.

Reads JSON on stdin: {api_key, boxes, sample_ms, max_nodes}
Writes JSON on stdout: {nodes: [...]} or {error: "..."}
"""

import asyncio
import json
import math
import sys

import websockets

STREAM_URL = "wss://stream.aisstream.io/v0/stream"


def finite_number(value):
    if value is None or value == "":
        return None
    try:
        n = float(value)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(n):
        return None
    return n


async def sample(payload):
    api_key = str(payload.get("api_key") or "")
    boxes = payload.get("boxes") or []
    sample_ms = int(payload.get("sample_ms") or 12000)
    max_nodes = int(payload.get("max_nodes") or 800)
    nodes = {}
    loop = asyncio.get_event_loop()
    deadline = loop.time() + sample_ms / 1000.0
    ws = None
    try:
        remaining = max(0.05, deadline - loop.time())
        ws = await asyncio.wait_for(websockets.connect(STREAM_URL, max_size=None), timeout=remaining)
    except asyncio.TimeoutError:
        return {"error": "AISStream did not open within the sample window."}
    except Exception as exc:  # noqa: BLE001
        return {"error": f"AISStream connection failed: {exc}"}
    try:
        try:
            await ws.send(
                json.dumps(
                    {
                        "APIKey": api_key,
                        "BoundingBoxes": boxes,
                        "FilterMessageTypes": ["PositionReport"],
                    }
                )
            )
        except Exception as exc:  # noqa: BLE001
            return {"error": f"AISStream subscribe failed: {exc}"}
        while True:
            remaining = deadline - loop.time()
            if remaining <= 0:
                break
            try:
                raw = await asyncio.wait_for(ws.recv(), timeout=remaining)
            except asyncio.TimeoutError:
                break
            except Exception:  # noqa: BLE001
                break
            try:
                msg = json.loads(raw if isinstance(raw, str) else raw.decode("utf-8", errors="replace"))
            except Exception:  # noqa: BLE001
                continue
            if not isinstance(msg, dict):
                continue
            if msg.get("error") or msg.get("MessageType") != "PositionReport":
                continue
            message = msg.get("Message") or {}
            p = message.get("PositionReport") if isinstance(message, dict) else None
            meta = msg.get("MetaData") or {}
            if not isinstance(p, dict) or not isinstance(meta, dict):
                continue
            user_id = p.get("UserID")
            mmsi_raw = user_id if user_id is not None and user_id != "" else meta.get("MMSI")
            mmsi = str(mmsi_raw if mmsi_raw is not None else "").strip()
            lat = finite_number(p.get("Latitude") if p.get("Latitude") is not None else meta.get("latitude"))
            lon = finite_number(p.get("Longitude") if p.get("Longitude") is not None else meta.get("longitude"))
            if not mmsi or lat is None or lon is None:
                continue
            if lat < -90 or lat > 90 or lon < -180 or lon > 180:
                continue
            name = str(meta.get("ShipName") or "").strip() or f"MMSI {mmsi}"
            sog = finite_number(p.get("Sog"))
            cog = finite_number(p.get("Cog"))
            heading_raw = finite_number(p.get("TrueHeading"))
            heading = heading_raw if heading_raw is not None and heading_raw != 511 else None
            nav = finite_number(p.get("NavigationalStatus"))
            nodes[mmsi] = {
                "mmsi": mmsi,
                "name": name,
                "lat": lat,
                "lon": lon,
                "sog": sog,
                "cog": cog,
                "heading": heading,
                "navStatus": int(nav) if nav is not None else None,
                "time": meta.get("time_utc") if meta.get("time_utc") is not None else None,
            }
            if len(nodes) >= max_nodes:
                # Keep collecting updates only for the first max_nodes MMSIs
                # (Map values slice semantics keep first 800 entries).
                pass
    finally:
        try:
            await ws.close()
        except Exception:  # noqa: BLE001
            pass
    return {"nodes": list(nodes.values())[:max_nodes]}


def main():
    try:
        payload = json.load(sys.stdin)
    except Exception as exc:  # noqa: BLE001
        print(json.dumps({"error": f"AISStream connection failed: {exc}"}))
        return 0
    try:
        result = asyncio.run(sample(payload))
    except Exception as exc:  # noqa: BLE001
        result = {"error": f"AISStream connection failed: {exc}"}
    print(json.dumps(result, ensure_ascii=False, default=str))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
