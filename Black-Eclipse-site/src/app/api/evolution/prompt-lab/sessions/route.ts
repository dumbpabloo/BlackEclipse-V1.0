import { NextResponse } from "next/server";
import {
  listPromptLabSessions,
  startPromptLabSession,
} from "@/lib/harness/clients/prompt-lab-client";
import type { PromptLabSessionInput } from "@/lib/harness/clients/prompt-lab-client";
import { HarnessRuntimeUnavailable } from "@/lib/harness";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const limit = Number(params.get("limit") ?? 50);
  try {
    const sessions = await listPromptLabSessions(
      Number.isFinite(limit) ? limit : 50,
    );
    return NextResponse.json({ success: true, sessions });
  } catch (err) {
    const unavailable = err instanceof HarnessRuntimeUnavailable;
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "prompt lab sessions failed" },
      { status: unavailable ? 503 : 500 },
    );
  }
}

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as PromptLabSessionInput;
    if (body.useStoredModel) {
      const provider = body.provider || "opencode-go";
      const model = body.model || "deepseek-v4.1-flash";
      const baseUrl = body.baseUrl || "https://opencode.ai/inference/go/openai/v1";
      const keyVar = provider === "opencode" ? "OPENCODE_API_KEY" : "OPENCODE_GO_API_KEY";
      const { resolveProviderKey } = await import("@/lib/provider-keys");
      const apiKey = await resolveProviderKey(keyVar);
      if (!apiKey) {
        return NextResponse.json(
          { error: `${keyVar} is not configured in the provider vault` },
          { status: 422 },
        );
      }
      const settings = {
        provider, model, baseUrl, apiKey, temperature: 0,
      };
      body.scorerModel = { ...settings };
      body.optimizerModel = { ...settings, temperature: 1 };
    }
    const result = await startPromptLabSession(body);
    return NextResponse.json(result);
  } catch (err) {
    const unavailable = err instanceof HarnessRuntimeUnavailable;
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "prompt lab session failed" },
      { status: unavailable ? 503 : 422 },
    );
  }
}
