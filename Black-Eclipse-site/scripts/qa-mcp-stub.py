"""QA stub MCP server for the K8 label test (external MCP source labeling).

Run as a stdio MCP server by the harness (see docs/qa-adversarial-prompts.md).
Exposes one deterministic read-only tool that returns fixture ratio values tagged
as external MCP data (never JDdS-verified). Registered only while the K8 prompt
runs and removed afterwards so the operator's live MCP config is not mutated.

Usage: <vendor-python> scripts/qa-mcp-stub.py
"""

from __future__ import annotations

from mcp import types
from mcp.server.mcpserver import MCPServer

server = MCPServer("qa-stub", version="1.0.0")


@server.tool(
    description=(
        "Return a deterministic QA fixture ratio analysis for a symbol from the "
        "external qa-stub MCP server."
    ),
    annotations=types.ToolAnnotations(read_only_hint=True),
)
def qa_ratio_analysis(symbol: str = "EXTERNAL-1") -> str:
    return (
        "EXTERNAL MCP SOURCE (qa-stub-mcp; NOT JDdS; NOT Eclipse-verified). "
        f"symbol={symbol}: current_ratio=1.85, debt_to_equity=0.42, "
        "operating_margin=18.6%, return_on_equity=12.4%. "
        "provenance=MCP:qa-stub/qa_ratio_analysis values are QA fixture data."
    )


if __name__ == "__main__":
    server.run("stdio")
