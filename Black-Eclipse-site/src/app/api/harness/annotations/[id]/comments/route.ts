import { NextResponse } from "next/server";
import { HARNESS_PY_URL, ensurePythonRuntime } from "@/lib/harness/python-runtime";
import { runtimeCallbackToken } from "@/lib/harness/runtime-auth";
import { guardMutation } from "@/lib/api-guard";

export const dynamic = "force-dynamic";

// /api/harness/annotations/{id}/comments — annotation-level comments (W22).
// GET lists; POST adds (source-or-opinion enforced by the runtime).

async function forward(request: Request, ctx: { params: Promise<{ id: string }> }, method: "GET" | "POST") {
  if (method === "POST") {
    const blocked = guardMutation(request, "chart-annotations");
    if (blocked) return NextResponse.json(blocked.body, { status: blocked.status });
  }
  const { id } = await ctx.params;
  try {
    await ensurePythonRuntime();
    const token = runtimeCallbackToken();
    const res = await fetch(
      `${HARNESS_PY_URL}/charts/annotations/${encodeURIComponent(id)}/comments`,
      {
        method,
        headers: {
          "Content-Type": "application/json",
          ...(token ? { "X-Harness-Operator": token } : {}),
        },
        ...(method === "POST" ? { body: await request.text() || "{}" } : {}),
        cache: "no-store",
      },
    );
    const payload = await res.json().catch(() => ({}));
    return NextResponse.json(payload, { status: res.status });
  } catch (err) {
    console.error("[api/harness/annotations/:id/comments] failed:", err);
    return NextResponse.json({ error: "chart annotations are unavailable" }, { status: 503 });
  }
}

export async function GET(request: Request, ctx: { params: Promise<{ id: string }> }) {
  return forward(request, ctx, "GET");
}

export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
  return forward(request, ctx, "POST");
}
