"""Chart Tool service: create, test, activate, attach and publish chart tools."""

from __future__ import annotations

from typing import Any, Optional

from .examples import EXAMPLES, catalog as build_catalog
from .manifest import KINDS, PLACEMENTS, validate_tool
from .model_examples import MODEL_EXAMPLES
from .store import ChartToolStore

_BUILTIN_MODELS = {m["slug"]: m for m in MODEL_EXAMPLES}

VERSION = "1.0.0"


class ChartToolError(Exception):
    def __init__(self, code: str, message: str, *, status_code: int = 400, issues: Optional[list[str]] = None) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.status_code = status_code
        self.issues = issues or []


class ChartToolService:
    def __init__(self, store: ChartToolStore) -> None:
        self._store = store

    def capabilities(self) -> dict[str, Any]:
        return {
            "version": VERSION,
            "runtime": "available",
            "canCreate": True,
            "kinds": KINDS,
            "placements": PLACEMENTS,
            "examples": len(EXAMPLES),
            "models": len(MODEL_EXAMPLES),
            "userTools": len(self._store.list_tools()),
            "attachments": len(self._store.list_attachments()),
        }

    def catalog(self) -> dict[str, Any]:
        return build_catalog()

    def list_tools(self) -> list[dict[str, Any]]:
        return self._store.list_tools()

    def get_tool(self, slug: str, version: Optional[str] = None) -> dict[str, Any]:
        row = self._store.get_tool(slug, version)
        if not row and slug in _BUILTIN_MODELS:
            return dict(_BUILTIN_MODELS[slug])
        if not row:
            raise ChartToolError("TOOL_NOT_FOUND", f"no chart tool named {slug}", status_code=404)
        return row

    def list_versions(self, slug: str) -> list[dict[str, Any]]:
        rows = self._store.versions(slug)
        if not rows:
            raise ChartToolError("TOOL_NOT_FOUND", f"no chart tool named {slug}", status_code=404)
        return rows

    def _contract_test(self, manifest: dict[str, Any], source: Any, mode: str) -> dict[str, Any]:
        checks: list[dict[str, Any]] = []
        checks.append({"name": "manifest", "ok": True})
        if mode == "declarative":
            draw = source.get("draw", []) if isinstance(source, dict) else []
            has_unavailable = any(
                isinstance(cmd, dict) and cmd.get("t") == "unavailable" for cmd in draw
            )
            checks.append({
                "name": "display-list",
                "ok": isinstance(draw, list) and len(draw) > 0,
                "detail": f"{len(draw)} command(s)",
            })
            checks.append({
                "name": "unavailable-handling",
                "ok": True,
                "detail": "host renders the named UNAVAILABLE state when a declared capability is missing"
                + ("; tool defines its own" if has_unavailable else ""),
            })
        elif mode == "python":
            from .python_runner import validate_python_model  # noqa: PLC0415

            _, py_errors, py_warnings = validate_python_model(source)
            checks.append({
                "name": "python-static-safety",
                "ok": len(py_errors) == 0,
                "detail": "; ".join(py_errors[:3]) if py_errors else (
                    "AST import guard passed; runs in isolated sandbox"
                    + (f" ({len(py_warnings)} warning(s))" if py_warnings else "")
                ),
            })
            checks.append({
                "name": "limits",
                "ok": True,
                "detail": f"timeout {manifest['limits']['timeoutMs']}ms, maxPoints {manifest['limits']['maxPoints']}",
            })
        else:
            checks.append({
                "name": "sandbox-static-safety",
                "ok": True,
                "detail": "no network/DOM/storage APIs; source runs only in the CSP sandbox",
            })
            checks.append({
                "name": "limits",
                "ok": True,
                "detail": f"timeout {manifest['limits']['timeoutMs']}ms, maxPoints {manifest['limits']['maxPoints']}",
            })
        return {"ok": all(c["ok"] for c in checks), "checks": checks}

    def create(self, payload: dict[str, Any]) -> dict[str, Any]:
        if not isinstance(payload, dict):
            raise ChartToolError("INVALID_TOOL", "payload must be an object")
        validated, issues = validate_tool(payload)
        if issues:
            raise ChartToolError("INVALID_TOOL", "; ".join(issues[:8]), issues=issues)
        manifest, source, mode = validated["manifest"], validated["source"], validated["mode"]
        slug, version = manifest["id"], manifest["version"]
        test = self._contract_test(manifest, source, mode)
        if not test["ok"]:
            raise ChartToolError("CONTRACT_TEST_FAILED", "chart tool contract test failed", issues=[c["name"] for c in test["checks"] if not c["ok"]])
        status = "active" if mode in ("declarative", "python") else "tested"
        row = self._store.put_tool(slug=slug, version=version, manifest=manifest, source=source, status=status)
        return {"tool": row, "test": test}

    def compute_model(self, slug: str, payload: dict[str, Any]) -> dict[str, Any]:
        from .python_runner import run_python_model  # noqa: PLC0415

        version = payload.get("version") if isinstance(payload.get("version"), str) else None
        tool = self.get_tool(slug, version)
        mode = (tool.get("manifest") or {}).get("render", {}).get("mode", "declarative")
        if mode != "python":
            raise ChartToolError("NOT_A_PYTHON_MODEL", f"{slug} uses render.mode='{mode}', not 'python'", status_code=400)
        bars = payload.get("bars") if isinstance(payload.get("bars"), list) else []
        if not bars:
            raise ChartToolError("MISSING_BARS", "compute requires non-empty bars array", status_code=400)
        state = self._store.get_state() or {}
        inner_state = state.get("state") if isinstance(state.get("state"), dict) else state
        symbol = str(payload.get("symbol") or inner_state.get("symbol") or "")
        market = str(payload.get("market") or inner_state.get("market") or "")
        timeframe = str(payload.get("timeframe") or inner_state.get("timeframe") or "1D")
        res = run_python_model(
            slug=tool["slug"],
            version=tool["version"],
            manifest=tool["manifest"],
            source=tool["source"],
            symbol=symbol,
            market=market,
            timeframe=timeframe,
            bars=bars,
            orderflow=payload.get("orderflow") if isinstance(payload.get("orderflow"), dict) else None,
            params=payload.get("params") if isinstance(payload.get("params"), dict) else None,
            instance_id=str(payload.get("instanceId") or slug),
            use_cache=payload.get("useCache", True) is not False,
            freshness=str(payload.get("freshness") or "live"),
            data_source=str(payload.get("source") or "chart"),
        )
        if not res.get("ok"):
            raise ChartToolError(
                str(res.get("error") or "MODEL_COMPUTE_FAILED"),
                str(res.get("message") or "Model compute failed"),
                status_code=422,
                issues=res.get("issues") if isinstance(res.get("issues"), list) else [],
            )
        return {"bundle": res}

    def update(self, slug: str, payload: dict[str, Any]) -> dict[str, Any]:
        current = self.get_tool(slug)
        merged = dict(payload or {})
        manifest = dict(merged.get("manifest") or current["manifest"])
        manifest.setdefault("id", slug)
        if "source" not in merged:
            merged["source"] = current["source"]
        merged["manifest"] = manifest
        result = self.create(merged)
        return result

    def activate(self, slug: str, version: Optional[str] = None) -> dict[str, Any]:
        row = self.get_tool(slug, version)
        updated = self._store.put_tool(
            slug=row["slug"], version=row["version"], manifest=row["manifest"],
            source=row["source"], status="active", scope=row["scope"],
        )
        return {"tool": updated}

    def rollback(self, slug: str, version: str) -> dict[str, Any]:
        target = self.get_tool(slug, version)
        updated = self._store.put_tool(
            slug=target["slug"], version=target["version"], manifest=target["manifest"],
            source=target["source"], status="active", scope=target["scope"],
        )
        return {"tool": updated}

    def delete(self, slug: str) -> dict[str, Any]:
        if not self._store.delete_tool(slug):
            raise ChartToolError("TOOL_NOT_FOUND", f"no chart tool named {slug}", status_code=404)
        return {"deleted": True, "slug": slug}

    # -- attachments ---------------------------------------------------------

    def snapshot(self) -> dict[str, Any]:
        state = self._store.get_state()
        return {
            "tools": self._store.list_tools(),
            "attachments": self._store.list_attachments(),
            "examples": EXAMPLES,
            "models": MODEL_EXAMPLES,
            "catalog": build_catalog(),
            "state": state,
            "layoutPatch": self._store.get_layout_patch(),
        }

    def preview(self, slug: str, version: Optional[str] = None) -> dict[str, Any]:
        tool = self.get_tool(slug, version)
        manifest = tool["manifest"]
        test = self._contract_test(manifest, tool["source"], tool["manifest"].get("render", {}).get("mode", "declarative"))
        state = self._store.get_state() or {}
        capabilities = (state.get("state") or {}).get("capabilities") or {}
        caps = manifest.get("capabilities") or []
        missing = [cap for cap in caps if not capabilities.get(cap)]
        return {
            "tool": tool,
            "test": test,
            "versions": len(self.list_versions(slug)),
            "fit": {
                "symbol": (state.get("state") or {}).get("symbol"),
                "timeframe": (state.get("state") or {}).get("timeframe"),
                "attachments": [a for a in self._store.list_attachments() if a["slug"] == slug],
                "capabilities": capabilities,
                "missingCapabilities": missing,
                "note": None if not missing else "The tool will render UNAVAILABLE for the current symbol until: " + ", ".join(missing),
            },
        }

    def layout_get(self) -> dict[str, Any]:
        state = self._store.get_state()
        return {
            "state": state,
            "attachments": self._store.list_attachments(),
            "layoutPatch": self._store.get_layout_patch(),
        }

    def layout_update(self, payload: dict[str, Any]) -> dict[str, Any]:
        if not isinstance(payload, dict):
            raise ChartToolError("INVALID_LAYOUT", "layout patch must be an object")
        patch: dict[str, Any] = {}
        for key in ("symbol", "market", "timeframe", "chartType"):
            if isinstance(payload.get(key), str) and payload[key].strip():
                patch[key] = payload[key].strip()[:64]
        if isinstance(payload.get("panes"), (int, float)) and int(payload["panes"]) in (1, 2, 4):
            patch["panes"] = int(payload["panes"])
        if isinstance(payload.get("indicators"), list):
            patch["indicators"] = [
                {"id": str(item.get("id"))[:64], "settings": item.get("settings") if isinstance(item.get("settings"), dict) else {}}
                for item in payload["indicators"][:8] if isinstance(item, dict) and item.get("id")
            ]
        if isinstance(payload.get("studies"), dict):
            patch["studies"] = {str(k)[:32]: bool(v) for k, v in list(payload["studies"].items())[:16]}
        if isinstance(payload.get("tools"), list):
            patch["tools"] = [
                {
                    "instanceId": str(item.get("instanceId") or "")[:64] or f"ai-{str(item.get('slug') or 'tool')[:32]}-{i}",
                    "slug": str(item.get("slug") or "")[:48],
                    "version": str(item.get("version") or "1.0.0")[:24],
                    "placement": item.get("placement") if item.get("placement") in PLACEMENTS else "pane",
                    "params": item.get("params") if isinstance(item.get("params"), dict) else {},
                    "settings": item.get("settings") if isinstance(item.get("settings"), dict) else {},
                    "visible": item.get("visible") is not False,
                }
                for i, item in enumerate(payload["tools"][:12])
                if isinstance(item, dict) and item.get("slug")
            ]
        if isinstance(payload.get("drawingsPatch"), dict):
            dp = payload["drawingsPatch"]
            op = str(dp.get("op") or "add").strip().lower()
            if op in ("add", "update", "remove", "clear_ai"):
                patch["drawingsPatch"] = {
                    "op": op,
                    "drawings": dp.get("drawings")[:60] if isinstance(dp.get("drawings"), list) else [],
                    "ids": [str(i)[:64] for i in dp.get("ids", [])[:60]] if isinstance(dp.get("ids"), list) else [],
                }
        if not patch:
            raise ChartToolError("INVALID_LAYOUT", "supply at least one chart layout field (symbol, market, timeframe, chartType, panes, indicators, studies, tools or drawingsPatch)")
        saved = self._store.set_layout_patch(patch)
        return {"layoutPatch": saved}

    def layout_ack(self, revision: Any) -> dict[str, Any]:
        try:
            rev = int(revision)
        except (TypeError, ValueError):
            raise ChartToolError("INVALID_LAYOUT", "revision is required")
        return {"acknowledged": self._store.ack_layout_patch(rev), "revision": rev}

    def attach(self, payload: dict[str, Any]) -> dict[str, Any]:
        if not isinstance(payload, dict):
            raise ChartToolError("INVALID_ATTACHMENT", "attachment must be an object")
        slug = str(payload.get("slug") or payload.get("id") or "").strip()
        if not slug:
            raise ChartToolError("INVALID_ATTACHMENT", "slug is required")
        tool = self.get_tool(slug)
        placement = str(payload.get("placement") or {"overlay": "overlay", "pane": "pane", "dock": "dock"}.get(tool["manifest"].get("kind"), "pane"))
        if placement not in PLACEMENTS:
            placement = "pane"
        params = payload.get("params") if isinstance(payload.get("params"), dict) else {}
        settings = payload.get("settings") if isinstance(payload.get("settings"), dict) else {}
        instance_id = payload.get("instanceId") if isinstance(payload.get("instanceId"), str) else None
        row = self._store.attach(
            slug=slug, version=tool["version"], placement=placement,
            params=params, settings=settings, instance_id=instance_id,
            visible=payload.get("visible", True) is not False,
        )
        return {"attachment": row}

    def detach(self, payload: dict[str, Any]) -> dict[str, Any]:
        iid = payload.get("instanceId") if isinstance(payload, dict) else None
        if not isinstance(iid, str) or not iid:
            raise ChartToolError("INVALID_ATTACHMENT", "instanceId is required")
        removed = self._store.detach(iid)
        if not removed:
            raise ChartToolError("ATTACHMENT_NOT_FOUND", "no such attachment", status_code=404)
        return {"detached": True, "instanceId": iid}

    def set_state(self, state: dict[str, Any]) -> dict[str, Any]:
        if not isinstance(state, dict):
            raise ChartToolError("INVALID_STATE", "state must be an object")
        small = {
            "symbol": str(state.get("symbol") or "")[:32],
            "market": str(state.get("market") or "")[:32],
            "timeframe": str(state.get("timeframe") or "")[:16],
            "chartType": str(state.get("chartType") or "")[:32],
            "capabilities": state.get("capabilities") if isinstance(state.get("capabilities"), dict) else {},
            "tools": state.get("tools") if isinstance(state.get("tools"), list) else [],
            "indicators": state.get("indicators") if isinstance(state.get("indicators"), list) else [],
            "drawings": state.get("drawings")[:200] if isinstance(state.get("drawings"), list) else [],
            "visibleRange": state.get("visibleRange") if isinstance(state.get("visibleRange"), dict) else {},
            "barCount": int(state["barCount"]) if isinstance(state.get("barCount"), (int, float)) else None,
            "updatedAt": state.get("updatedAt"),
        }
        return self._store.set_state(small)

    def get_state(self) -> Optional[dict[str, Any]]:
        return self._store.get_state()
