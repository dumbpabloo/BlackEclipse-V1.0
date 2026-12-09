import { NextResponse } from "next/server";
import { CONNECTOR_PRESETS, toPublicPreset } from "@/lib/connectors/presets";
import { listConnectorRows } from "@/lib/connectors/store";

export const dynamic = "force-dynamic";

// GET /api/data-sources/presets — reviewed connectors the operator can install
// in one click, with whether one is already live. No secrets are involved.
export async function GET() {
  try {
    const rows = await listConnectorRows();
    const presets = CONNECTOR_PRESETS.map((preset) => {
      const connector = rows.find((r) => r.name === preset.name);
      return {
        ...toPublicPreset(preset),
        installed: Boolean(connector),
        connectorId: connector?.id ?? null,
        enabled: connector?.enabled ?? false,
      };
    });
    return NextResponse.json({ presets });
  } catch (err) {
    console.error("[api/data-sources/presets] failed:", err instanceof Error ? err.message : "unknown error");
    return NextResponse.json({ error: "Failed to load connector presets" }, { status: 500 });
  }
}
