import { spawn } from "child_process";
import path from "path";
import { NextResponse } from "next/server";
import { requireApiAuth } from "@/lib/auth/server";

export const dynamic = "force-dynamic";

const DEV_PREVIEW_URL = "http://127.0.0.1:3101";

/**
 * Launch or focus the Dev preview channel (port 3101) so a self-edit under
 * `src/**` can be seen live without waiting for a full Stable rebuild.
 */
export async function POST(request: Request) {
  const denied = await requireApiAuth(request);
  if (denied) return denied;
  try {
    const script = path.join(process.cwd(), "scripts", "desktop-dev.js");
    const child = spawn(process.execPath, [script], {
      cwd: process.cwd(),
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    });
    child.unref();
    return NextResponse.json({
      success: true,
      url: DEV_PREVIEW_URL,
      status: "launching",
    });
  } catch (err) {
    return NextResponse.json(
      {
        success: false,
        error: err instanceof Error ? err.message : "failed to launch dev preview",
      },
      { status: 500 },
    );
  }
}
