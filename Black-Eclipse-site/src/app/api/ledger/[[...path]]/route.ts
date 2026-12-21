import { NextResponse } from "next/server";
import { guardMutation } from "@/lib/api-guard";
import { proxyToPythonHarness } from "@/lib/harness/python-proxy";

export const dynamic = "force-dynamic";

// ── General Ledger operator proxy ────────────────────────────────────────────
// Thin front-door proxy to the Python `/ledger/*` double-entry engine.
// No accounting arithmetic lives in TypeScript; every balance, statement,
// check, export, and audit proof comes straight from Python.

function isAllowed(method: string, target: string): boolean {
  if (!target || target.includes("..")) return false;
  if (method === "GET") return true;
  if (method === "POST") return true;
  if (method === "DELETE") return true;
  return false;
}

const LEDGER_PROXY = {
  prefix: "/ledger",
  label: "general ledger",
  isAllowed,
  skipAuth: true,
};

export async function GET(request: Request, ctx: { params: Promise<{ path?: string[] }> }) {
  const { path = [] } = await ctx.params;
  return proxyToPythonHarness(request, path, "GET", LEDGER_PROXY);
}

export async function POST(request: Request, ctx: { params: Promise<{ path?: string[] }> }) {
  const blocked = guardMutation(request, "ledger-write");
  if (blocked) return NextResponse.json(blocked.body, { status: blocked.status });
  const { path = [] } = await ctx.params;
  return proxyToPythonHarness(request, path, "POST", LEDGER_PROXY);
}

export async function DELETE(request: Request, ctx: { params: Promise<{ path?: string[] }> }) {
  const blocked = guardMutation(request, "ledger-delete");
  if (blocked) return NextResponse.json(blocked.body, { status: blocked.status });
  const { path = [] } = await ctx.params;
  return proxyToPythonHarness(request, path, "DELETE", LEDGER_PROXY);
}
