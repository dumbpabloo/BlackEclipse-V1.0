import { NextResponse } from "next/server";
import { stagePromptLabSession } from "@/lib/harness/clients/prompt-lab-client";
import { HarnessRuntimeUnavailable } from "@/lib/harness";

export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  if (!id) {
    return NextResponse.json({ error: "id is required" }, { status: 400 });
  }
  try {
    const body = await request.json().catch(() => ({}));
    const result = await stagePromptLabSession(id, body);
    return NextResponse.json(result);
  } catch (err) {
    const unavailable = err instanceof HarnessRuntimeUnavailable;
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "staging the prompt candidate failed" },
      { status: unavailable ? 503 : 422 },
    );
  }
}
