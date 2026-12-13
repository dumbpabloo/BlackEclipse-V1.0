import { NextResponse } from "next/server";
import { requireApiAuth } from "@/lib/auth/server";
import { renameTrustedRoot, revokeTrustedRoot } from "@/lib/harness/clients/code-client";
import { HarnessRuntimeUnavailable } from "@/lib/harness";
import { corsPreflight, localCors } from "@/lib/workspace/cors";

export const dynamic = "force-dynamic";

// DELETE /api/workspace/roots/[id] — revoke an approved folder.
export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const denied = await requireApiAuth(request);
  if (denied) return denied;
  try {
    const { id } = await params;
    await revokeTrustedRoot(id);
    return NextResponse.json({ success: true, revoked: id }, { headers: localCors(request) });
  } catch (err) {
    const unavailable = err instanceof HarnessRuntimeUnavailable;
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "revoke failed" },
      { status: unavailable ? 503 : 400, headers: localCors(request) },
    );
  }
}

// PATCH /api/workspace/roots/[id] — rename an approved project (display name).
export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const denied = await requireApiAuth(request);
  if (denied) return denied;
  try {
    const { id } = await params;
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const label = typeof body.label === "string" ? body.label.trim() : "";
    if (!label) {
      return NextResponse.json(
        { error: "label is required" },
        { status: 400, headers: localCors(request) },
      );
    }
    const root = await renameTrustedRoot(id, label);
    return NextResponse.json({ success: true, root }, { headers: localCors(request) });
  } catch (err) {
    const unavailable = err instanceof HarnessRuntimeUnavailable;
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "rename failed" },
      { status: unavailable ? 503 : 400, headers: localCors(request) },
    );
  }
}

export async function OPTIONS(request: Request) {
  return corsPreflight(request);
}
