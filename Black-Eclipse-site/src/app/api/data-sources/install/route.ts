import { NextResponse } from "next/server";
import { guardMutation } from "@/lib/api-guard";
import {
  createConnector,
  findConnectorByName,
  toPublicConnector,
  updateConnector,
  loadConnectorsIntoRegistry,
} from "@/lib/connectors/store";
import { installPreset, PresetInstallError } from "@/lib/connectors/install";
import { CONNECTOR_PRESETS, toPublicPreset } from "@/lib/connectors/presets";

export const dynamic = "force-dynamic";

const MAX_SECRET_LENGTH = 512;

// POST /api/data-sources/install
// Install a reviewed preset as a live connector. Re-running the same preset
// UPDATES the existing connector (an omitted key keeps the stored one), so the
// operator never lands in "the draft exists but nothing is live".
export async function POST(request: Request) {
  const blocked = guardMutation(request, "data-sources-install");
  if (blocked) return NextResponse.json(blocked.body, { status: blocked.status });

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Body must be JSON" }, { status: 400 });
  }

  const presetId = typeof body.presetId === "string" ? body.presetId.trim() : "";
  if (!presetId) return NextResponse.json({ error: "presetId is required" }, { status: 400 });

  if (body.secret !== undefined && typeof body.secret !== "string") {
    return NextResponse.json({ error: "secret must be a string" }, { status: 400 });
  }
  const secret = typeof body.secret === "string" ? body.secret : undefined;
  if (secret && secret.length > MAX_SECRET_LENGTH) {
    return NextResponse.json({ error: "secret is too long" }, { status: 400 });
  }
  if (body.enabled !== undefined && typeof body.enabled !== "boolean") {
    return NextResponse.json({ error: "enabled must be a boolean" }, { status: 400 });
  }

  try {
    const result = await installPreset(
      presetId,
      { secret, enabled: typeof body.enabled === "boolean" ? body.enabled : undefined },
      { findByName: findConnectorByName, create: createConnector, update: updateConnector }
    );
    await loadConnectorsIntoRegistry();
    return NextResponse.json(
      {
        action: result.action,
        connector: toPublicConnector(result.row),
        preset: toPublicPreset(result.preset),
      },
      { status: result.action === "created" ? 201 : 200 }
    );
  } catch (err) {
    if (err instanceof PresetInstallError) {
      if (err.code === "UNKNOWN_PRESET") {
        return NextResponse.json(
          {
            error: err.message,
            availablePresets: CONNECTOR_PRESETS.map(toPublicPreset),
          },
          { status: 404 }
        );
      }
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    // Never echo the request body (it may carry a key) or the secret. Log only
    // the error's type so a provider/store message cannot smuggle key material.
    console.error("[api/data-sources/install] failed:", err instanceof Error ? err.name : "unknown error");
    return NextResponse.json({ error: "Failed to install data source" }, { status: 500 });
  }
}
