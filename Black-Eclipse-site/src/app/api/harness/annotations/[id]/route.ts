import { NextResponse } from "next/server";
import { HARNESS_PY_URL, ensurePythonRuntime } from "@/lib/harness/python-runtime";
import { runtimeCallbackToken } from "@/lib/harness/runtime-auth";
import { guardMutation } from "@/lib/api-guard";

export const dynamic = "force-dynamic";

// DELETE /api/harness/annotations/{id} — remove one chart annotation (W22).

export async function DELETE(request: Request, ctx: { params: Promise<{ id: string }> }) {
  const blocked = guardMutation(request, "chart-annotations");
  if (blocked) return NextResponse.json(blocked.body, { status: blocked.status });
  const { id } = await ctx.params;
  try {
    await ensurePythonRuntime();
    const token = runtimeCallbackToken();
    const res = await fetch(`${HARNESS_PY_URL}/charts/annotations/${encodeURIComponent(id)}`, {
      method: "DELETE",
      headers: token ? { "X-Harness-Operator": token } : {},
      cache: "no-store",
    });
    const payload = await res.json().catch(() => ({}));
    return NextResponse.json(payload, { status: res.status });
  } catch (err) {
    console.error("[api/harness/annotations/:id] delete failed:", err);
    return NextResponse.json({ error: "chart annotations are unavailable" }, { status: 503 });
  }
}
