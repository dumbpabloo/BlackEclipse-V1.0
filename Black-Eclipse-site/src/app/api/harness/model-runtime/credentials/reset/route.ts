import { NextResponse } from "next/server";
import { guardMutation } from "@/lib/api-guard";
import { resetCredentialCooldowns } from "@/lib/harness/clients/model-runtime-client";

export const dynamic = "force-dynamic";

/**
 * POST /api/harness/model-runtime/credentials/reset
 *
 * Forget every parked credential (cooldowns and refusals). This is the
 * operator's "Retry now": after fixing a key or renewing a subscription, the
 * next run must not still be paying for the previous failure. The Python
 * runtime owns the state; this route only forwards and reports how many pools
 * were cleared.
 */
export async function POST(request: Request) {
  const blocked = guardMutation(request, "model-runtime-credentials-reset");
  if (blocked) return NextResponse.json(blocked.body, { status: blocked.status });
  try {
    const pools = await resetCredentialCooldowns();
    return NextResponse.json({ success: true, pools });
  } catch (err) {
    console.error("[api/harness/model-runtime/credentials/reset] POST error:", err);
    return NextResponse.json({ error: "The agent runtime is not available" }, { status: 503 });
  }
}
