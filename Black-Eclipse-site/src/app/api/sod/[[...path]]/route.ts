import { NextResponse } from "next/server";
import { guardMutation } from "@/lib/api-guard";
import { proxyToPythonHarness } from "@/lib/harness/python-proxy";

export const dynamic = "force-dynamic";

// ── Segregation-of-Duties operator proxy ─────────────────────────────────────
// Routes to Python `/sod/*` for configuring approval policies and recording
// human sign-offs (there is deliberately no agent tool for SoD sign-off).

const ALLOWED_GET = new Set(["policies", "status", "signoffs"]);
const ALLOWED_POST = new Set(["policies", "signoffs"]);

function isAllowed(method: string, target: string): boolean {
  if (!target || target.includes("..")) return false;
  if (method === "GET") return ALLOWED_GET.has(target);
  if (method === "POST") return ALLOWED_POST.has(target);
  if (method === "DELETE") return /^policies\/[^/]+$/.test(target);
  return false;
}

const SOD_PROXY = {
  prefix: "/sod",
  label: "segregation of duties",
  isAllowed,
  skipAuth: true,
};

export async function GET(request: Request, ctx: { params: Promise<{ path?: string[] }> }) {
  const { path = [] } = await ctx.params;
  return proxyToPythonHarness(request, path, "GET", SOD_PROXY);
}

export async function POST(request: Request, ctx: { params: Promise<{ path?: string[] }> }) {
  const blocked = guardMutation(request, "sod-write");
  if (blocked) return NextResponse.json(blocked.body, { status: blocked.status });
  const { path = [] } = await ctx.params;
  return proxyToPythonHarness(request, path, "POST", SOD_PROXY);
}

export async function DELETE(request: Request, ctx: { params: Promise<{ path?: string[] }> }) {
  const blocked = guardMutation(request, "sod-delete");
  if (blocked) return NextResponse.json(blocked.body, { status: blocked.status });
  const { path = [] } = await ctx.params;
  return proxyToPythonHarness(request, path, "DELETE", SOD_PROXY);
}
