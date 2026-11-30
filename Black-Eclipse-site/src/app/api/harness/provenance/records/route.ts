import { NextResponse } from "next/server";
import { HARNESS_PY_URL, ensurePythonRuntime } from "@/lib/harness/python-runtime";
import { runtimeCallbackToken } from "@/lib/harness/runtime-auth";

export const dynamic = "force-dynamic";

// GET /api/harness/provenance/records — paginated SourceRecord browsing.
//
// The runtime owns the table and the redaction; this is a thin proxy that
// forwards the query and attaches the operator token. It stores nothing.

export async function GET(request: Request) {
  try {
    await ensurePythonRuntime();
    const incoming = new URL(request.url);
    const params = new URLSearchParams();
    for (const key of ["threadId", "runId", "type", "limit", "offset"]) {
      const value = incoming.searchParams.get(key);
      if (value !== null && value !== "") params.set(key, value);
    }
    if (!params.has("threadId") && !params.has("runId")) {
      return NextResponse.json(
        { error: "threadId or runId is required", code: "INVALID_INPUT" },
        { status: 400 },
      );
    }
    const token = runtimeCallbackToken();
    const res = await fetch(`${HARNESS_PY_URL}/provenance/records?${params.toString()}`, {
      headers: {
        "Content-Type": "application/json",
        ...(token ? { "X-Harness-Operator": token } : {}),
      },
      cache: "no-store",
    });
    const payload = (await res.json().catch(() => ({}))) as {
      detail?: { message?: string } | string;
      error?: string;
    };
    if (!res.ok) {
      const detail = payload.detail;
      const message =
        typeof detail === "object" && detail && "message" in detail
          ? String(detail.message)
          : typeof detail === "string"
            ? detail
            : `source records returned ${res.status}`;
      return NextResponse.json(
        { error: message, detail },
        { status: res.status },
      );
    }
    return NextResponse.json(payload);
  } catch (err) {
    console.error("[api/harness/provenance/records] request failed:", err);
    return NextResponse.json(
      { error: "the source-record store is unavailable", code: "UNAVAILABLE" },
      { status: 503 },
    );
  }
}
