import { NextResponse } from "next/server";
import { HARNESS_PY_URL, ensurePythonRuntime } from "@/lib/harness/python-runtime";
import { runtimeCallbackToken } from "@/lib/harness/runtime-auth";
import { guardMutation } from "@/lib/api-guard";

export const dynamic = "force-dynamic";

// /api/harness/shares/** → the runtime's /shares/** routes (W14 UI).
// The token is returned once from POST /shares; this proxy never stores it.

type Ctx = { params: Promise<{ path?: string[] }> };

async function forward(request: Request, ctx: Ctx, method: string) {
  if (method !== "GET") {
    const blocked = guardMutation(request, "shares");
    if (blocked) return NextResponse.json(blocked.body, { status: blocked.status });
  }
  try {
    await ensurePythonRuntime();
    const { path } = await ctx.params;
    const segments = (path ?? []).map(encodeURIComponent).join("/");
    const target = segments ? `${HARNESS_PY_URL}/shares/${segments}` : `${HARNESS_PY_URL}/shares`;
    const url = new URL(target);
    url.search = new URL(request.url).search;
    const token = runtimeCallbackToken();
    const res = await fetch(url, {
      method,
      headers: {
        "Content-Type": "application/json",
        ...(token ? { "X-Harness-Operator": token } : {}),
      },
      ...(method === "GET" ? {} : { body: await request.text() || "{}" }),
      cache: "no-store",
    });
    const payload = await res.json().catch(() => ({}));
    return NextResponse.json(payload, { status: res.status });
  } catch (err) {
    console.error("[api/harness/shares] request failed:", err);
    return NextResponse.json({ error: "sharing is unavailable" }, { status: 503 });
  }
}

export async function GET(request: Request, ctx: Ctx) {
  return forward(request, ctx, "GET");
}

export async function POST(request: Request, ctx: Ctx) {
  return forward(request, ctx, "POST");
}
