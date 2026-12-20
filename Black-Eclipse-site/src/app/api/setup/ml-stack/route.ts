import { NextResponse } from "next/server";
import { guardMutation, rateLimit } from "@/lib/api-guard";
import {
  getMlStackStatus,
  isValidMlStackProfile,
  startMlStackInstall,
  writeMlStackProfile,
} from "@/lib/setup/ml-stack";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return NextResponse.json(getMlStackStatus());
  } catch (err) {
    console.error("[api/setup/ml-stack] status error:", err);
    return NextResponse.json(
      { error: "Could not inspect the ML stack." },
      { status: 500 },
    );
  }
}

export async function POST(request: Request) {
  const blocked = guardMutation(request, "setup-ml-stack");
  if (blocked) return NextResponse.json(blocked.body, { status: blocked.status });

  const limited = rateLimit("setup-ml-stack", { limit: 10, windowMs: 60_000 });
  if (!limited.ok) {
    return NextResponse.json(
      { error: `Too many requests — retry in ${limited.retryAfterSec}s` },
      { status: 429 },
    );
  }

  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const profile = body.profile;
  const install = body.install === true;

  if (!isValidMlStackProfile(profile)) {
    return NextResponse.json(
      { error: 'Expected profile: "core" | "classical" | "deeplearning" | "both"' },
      { status: 400 },
    );
  }

  try {
    if (install) {
      startMlStackInstall(profile);
      return NextResponse.json({ ok: true, ...getMlStackStatus() });
    }
    writeMlStackProfile(profile);
    return NextResponse.json({ ok: true, ...getMlStackStatus() });
  } catch (err) {
    console.error("[api/setup/ml-stack] error:", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Could not update ML stack." },
      { status: 500 },
    );
  }
}
