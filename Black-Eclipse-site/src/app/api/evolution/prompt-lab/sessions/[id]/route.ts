import { NextResponse } from "next/server";
import { getPromptLabSession } from "@/lib/harness/clients/prompt-lab-client";
import { HarnessRuntimeUnavailable } from "@/lib/harness";

export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  if (!id) {
    return NextResponse.json({ error: "id is required" }, { status: 400 });
  }
  try {
    const session = await getPromptLabSession(id);
    return NextResponse.json({ success: true, session });
  } catch (err) {
    const unavailable = err instanceof HarnessRuntimeUnavailable;
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "prompt lab session failed" },
      { status: unavailable ? 503 : 404 },
    );
  }
}
