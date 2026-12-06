import { NextResponse } from "next/server";
import {
  listPromptLabBindings,
  savePromptLabBinding,
} from "@/lib/harness/clients/prompt-lab-client";
import type { PromptLabBinding } from "@/lib/harness/clients/prompt-lab-client";
import { HarnessRuntimeUnavailable } from "@/lib/harness";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  try {
    const bindings = await listPromptLabBindings(
      params.get("targetId") ?? undefined,
    );
    return NextResponse.json({ success: true, bindings });
  } catch (err) {
    const unavailable = err instanceof HarnessRuntimeUnavailable;
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "prompt lab bindings failed" },
      { status: unavailable ? 503 : 500 },
    );
  }
}

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as PromptLabBinding;
    const binding = await savePromptLabBinding(body);
    return NextResponse.json({ success: true, binding });
  } catch (err) {
    const unavailable = err instanceof HarnessRuntimeUnavailable;
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "prompt lab binding failed" },
      { status: unavailable ? 503 : 422 },
    );
  }
}
