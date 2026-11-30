import { NextResponse } from "next/server";
import { HARNESS_PY_URL, ensurePythonRuntime } from "@/lib/harness/python-runtime";
import { runtimeCallbackToken } from "@/lib/harness/runtime-auth";
import { guardMutation } from "@/lib/api-guard";

export const dynamic = "force-dynamic";

// /api/harness/annotations — the runtime's chart annotations (W22).
// GET lists annotations for a symbol; POST adds one. The runtime owns the store
// and the source-or-opinion rule; this route only forwards and reports.

async function forward(request: Request, method: "GET" | "POST") {
  const blocked = method === "GET" ? null : guardMutation(request, "chart-annotations");
  if (blocked) return NextResponse.json(blocked.body, { status: blocked.status });
  try {
    await ensurePythonRuntime();
    const incoming = new URL(request.url);
    const url = new URL(`${HARNESS_PY_URL}/charts/annotations`);
    if (method === "GET") url.search = incoming.search;
    const token = runtimeCallbackToken();
    const res = await fetch(url, {
      method,
      headers: {
        "Content-Type": "application/json",
        ...(token ? { "X-Harness-Operator": token } : {}),
      },
      ...(method === "POST" ? { body: await request.text() } : {}),
      cache: "no-store",
    });
    const payload = await res.json().catch(() => ({}));
    return NextResponse.json(payload, { status: res.status });
  } catch (err) {
    console.error("[api/harness/annotations] request failed:", err);
    return NextResponse.json({ error: "chart annotations are unavailable" }, { status: 503 });
  }
}

export async function GET(request: Request) {
  return forward(request, "GET");
}

export async function POST(request: Request) {
  return forward(request, "POST");
}
