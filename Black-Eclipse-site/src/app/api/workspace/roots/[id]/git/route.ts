import { NextResponse } from "next/server";
import { getProjectGit, type ProjectGitState } from "@/lib/harness/clients/code-client";
import { HarnessRuntimeUnavailable } from "@/lib/harness";
import { corsPreflight, localCors } from "@/lib/workspace/cors";

export const dynamic = "force-dynamic";

// GET /api/workspace/roots/[id]/git — read-only branch + dirty state for the
// project footer. `id` is an approved root id or `__default__` (the fallback
// folder). A coarse TTL cache keeps the popover/footer from re-running git
// status on every render; a miss/failure is never cached.
const TTL_MS = 4_000;
const cache = new Map<string, { at: number; state: ProjectGitState }>();

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    const now = Date.now();
    const hit = cache.get(id);
    if (hit && now - hit.at < TTL_MS) {
      return NextResponse.json({ success: true, ...hit.state }, { headers: localCors(request) });
    }
    const state = await getProjectGit(id);
    cache.set(id, { at: now, state });
    if (cache.size > 64) cache.clear();
    return NextResponse.json({ success: true, ...state }, { headers: localCors(request) });
  } catch (err) {
    const unavailable = err instanceof HarnessRuntimeUnavailable;
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "project git lookup failed" },
      { status: unavailable ? 503 : 500, headers: localCors(request) },
    );
  }
}

export async function OPTIONS(request: Request) {
  return corsPreflight(request);
}
