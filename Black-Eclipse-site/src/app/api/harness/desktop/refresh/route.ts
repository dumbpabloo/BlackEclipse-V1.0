import { spawn } from "child_process";
import path from "path";
import { NextResponse } from "next/server";
import { requireApiAuth } from "@/lib/auth/server";

export const dynamic = "force-dynamic";

/**
 * Trigger a Stable desktop rebuild & refresh (`scripts/desktop-refresh.js`)
 * after a self-edit under `src/**` has been verified and promoted.
 */
export async function POST(request: Request) {
  const denied = await requireApiAuth(request);
  if (denied) return denied;
  try {
    const script = path.join(process.cwd(), "scripts", "desktop-refresh.js");
    const child = spawn(process.execPath, [script], {
      cwd: process.cwd(),
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    });
    child.unref();
    return NextResponse.json({
      success: true,
      status: "rebuilding",
    });
  } catch (err) {
    return NextResponse.json(
      {
        success: false,
        error: err instanceof Error ? err.message : "failed to start desktop refresh",
      },
      { status: 500 },
    );
  }
}
