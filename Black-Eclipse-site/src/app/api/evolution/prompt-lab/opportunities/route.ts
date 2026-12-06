import { NextResponse } from "next/server";
import {
  createPromptLabOpportunity,
  listPromptLabOpportunities,
} from "@/lib/harness/clients/prompt-lab-client";
import type { PromptLabOpportunityInput } from "@/lib/harness/clients/prompt-lab-client";
import { HarnessRuntimeUnavailable } from "@/lib/harness";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const limit = Number(params.get("limit") ?? 50);
  try {
    const opportunities = await listPromptLabOpportunities({
      status: params.get("status") ?? undefined,
      limit: Number.isFinite(limit) ? limit : 50,
    });
    return NextResponse.json({ success: true, opportunities });
  } catch (err) {
    const unavailable = err instanceof HarnessRuntimeUnavailable;
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "prompt lab opportunities failed" },
      { status: unavailable ? 503 : 500 },
    );
  }
}

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as PromptLabOpportunityInput;
    const opportunity = await createPromptLabOpportunity(body);
    return NextResponse.json({ success: true, opportunity });
  } catch (err) {
    const unavailable = err instanceof HarnessRuntimeUnavailable;
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "prompt lab opportunity failed" },
      { status: unavailable ? 503 : 422 },
    );
  }
}
