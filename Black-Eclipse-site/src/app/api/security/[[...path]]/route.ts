import { proxyToPythonHarness } from "@/lib/harness/python-proxy";

export const dynamic = "force-dynamic";

// ── Security subsystem admin proxy ───────────────────────────────────────────
// Reads and administrator actions pass through to the Python `/security/*`
// routes (the SAME SecurityGateway the effect authorizers use). Every Python
// route is operator-gated; this proxy injects the runtime operator token, so no
// secret crosses the wire to the browser. Paths are allowlisted, never proxied
// blindly.
const ALLOWED_GET = new Set([
  "status",
  "health",
  "metrics",
  "policy",
  "audit",
  "audit/verify",
  "capabilities",
  "approvals",
]);
const ALLOWED_POST = new Set([
  "policy/reload",
  "capabilities",
  "check",
  "network/check",
]);

function isAllowed(method: string, target: string): boolean {
  if (method === "GET") return ALLOWED_GET.has(target);
  if (method === "POST") {
    return ALLOWED_POST.has(target) || target.startsWith("capabilities/") || target.startsWith("approvals/");
  }
  return false;
}

const SECURITY_PROXY = {
  prefix: "/security",
  label: "security layer",
  isAllowed,
};

export async function GET(
  request: Request,
  context: { params: Promise<{ path?: string[] }> },
): Promise<Response> {
  const { path = [] } = await context.params;
  return proxyToPythonHarness(request, path, "GET", SECURITY_PROXY);
}

export async function POST(
  request: Request,
  context: { params: Promise<{ path?: string[] }> },
): Promise<Response> {
  const { path = [] } = await context.params;
  return proxyToPythonHarness(request, path, "POST", SECURITY_PROXY);
}
