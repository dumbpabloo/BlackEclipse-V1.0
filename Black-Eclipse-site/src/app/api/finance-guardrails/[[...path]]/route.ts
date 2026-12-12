import { NextResponse } from "next/server";
import { guardMutation } from "@/lib/api-guard";
import { proxyToPythonHarness } from "@/lib/harness/python-proxy";

export const dynamic = "force-dynamic";

// ── Money guardrail operator proxy ───────────────────────────────────────────
// Reads state, updates caps, and evaluates a hypothetical intent against the
// Python `/finance-guardrails/*` routes. Paths are allowlisted; every Python
// route is operator-gated and this proxy injects the runtime operator token, so
// no secret reaches the browser.

const ALLOWED_GET = new Set(["status", "intents"]);
const ALLOWED_PUT = new Set(["config"]);
const ALLOWED_POST = new Set(["evaluate"]);

function isAllowed(method: string, target: string): boolean {
  if (method === "GET") return ALLOWED_GET.has(target);
  if (method === "PUT") return ALLOWED_PUT.has(target);
  if (method === "POST") return ALLOWED_POST.has(target);
  return false;
}

const GUARDRAILS_PROXY = {
  prefix: "/finance-guardrails",
  label: "money guardrails",
  isAllowed,
  skipAuth: true,
};

export async function GET(request: Request, ctx: { params: Promise<{ path?: string[] }> }) {
  const { path = [] } = await ctx.params;
  return proxyToPythonHarness(request, path, "GET", GUARDRAILS_PROXY);
}

export async function PUT(request: Request, ctx: { params: Promise<{ path?: string[] }> }) {
  const blocked = guardMutation(request, "finance-guardrails-config");
  if (blocked) return NextResponse.json(blocked.body, { status: blocked.status });
  const { path = [] } = await ctx.params;
  return proxyToPythonHarness(request, path, "PUT", GUARDRAILS_PROXY);
}

export async function POST(request: Request, ctx: { params: Promise<{ path?: string[] }> }) {
  const blocked = guardMutation(request, "finance-guardrails-evaluate");
  if (blocked) return NextResponse.json(blocked.body, { status: blocked.status });
  const { path = [] } = await ctx.params;
  return proxyToPythonHarness(request, path, "POST", GUARDRAILS_PROXY);
}
