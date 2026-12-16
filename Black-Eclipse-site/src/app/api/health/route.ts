import { NextResponse } from "next/server";
import packageJson from "../../../../package.json";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Cheap process-identity/liveness endpoint. Unlike /api/updates this NEVER
// fetches the remote signed manifest: the desktop watchdog probes liveness
// every 15s with a 3s read timeout, so tying it to the update check caused
// false "local service unresponsive" offline screens when GitHub was cold/slow.
export function GET() {
  return NextResponse.json(
    { ok: true, app: "black-eclipse", version: packageJson.version },
    {
      headers: {
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    },
  );
}
