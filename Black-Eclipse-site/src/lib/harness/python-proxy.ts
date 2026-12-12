import { NextResponse } from "next/server";
import { requireApiAuth } from "@/lib/auth/server";
import { HARNESS_PY_URL, ensurePythonRuntime } from "@/lib/harness/python-runtime";
import { runtimeCallbackToken } from "@/lib/harness/runtime-auth";
import { runtimeIdentityHeaders } from "@/lib/harness/runtime-identity";

export interface PythonProxyOptions {
  /** Python route prefix without trailing slash, e.g. "/security" or "/finance-guardrails". */
  prefix: string;
  /** Human-readable subsystem label for error messages and logs. */
  label: string;
  /** Optional allowlist check; if omitted, all subpaths under `prefix` are forwarded. */
  isAllowed?: (method: string, target: string) => boolean;
  /** Whether to attach the operator callback token header. Defaults to true. */
  includeOperatorToken?: boolean;
  /** Skip `requireApiAuth` check when the route handles its own guard. Defaults to false. */
  skipAuth?: boolean;
}

/**
 * Shared catch-all proxy helper for Next.js front-door routes that forward
 * directly to the Python harness (`python/harness/`).
 */
export async function proxyToPythonHarness(
  request: Request,
  path: string[],
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  options: PythonProxyOptions,
): Promise<Response> {
  if (!options.skipAuth) {
    const denied = await requireApiAuth(request);
    if (denied) return denied;
  }

  const target = path.join("/");
  if (options.isAllowed && !options.isAllowed(method, target)) {
    return NextResponse.json(
      { status: "UNAVAILABLE", error: `unsupported ${options.label} route: ${method} ${target}` },
      { status: 404 },
    );
  }

  try {
    await ensurePythonRuntime();
    const url = new URL(`${HARNESS_PY_URL}${options.prefix}${target ? `/${target}` : ""}`);
    const incoming = new URL(request.url);
    incoming.searchParams.forEach((v, k) => url.searchParams.set(k, v));

    const operatorToken = options.includeOperatorToken === false ? undefined : runtimeCallbackToken();
    const identityHeaders = await runtimeIdentityHeaders(request);

    const hasBody = method !== "GET" && method !== "DELETE";
    const res = await fetch(url, {
      method,
      headers: {
        ...(operatorToken ? { "X-Harness-Operator": operatorToken } : {}),
        ...identityHeaders,
        ...(hasBody ? { "Content-Type": "application/json" } : {}),
      },
      body: hasBody ? await request.text() : undefined,
      cache: "no-store",
    });

    if (!res.ok) {
      return NextResponse.json(
        { status: "UNAVAILABLE", error: `runtime returned ${res.status}` },
        { status: res.status === 400 || res.status === 404 ? res.status : 502 },
      );
    }
    return NextResponse.json((await res.json()) as Record<string, unknown>);
  } catch (err) {
    console.error(`[api${options.prefix}] ${method} ${target} failed:`, err);
    return NextResponse.json(
      { status: "UNAVAILABLE", error: `${options.label} unavailable` },
      { status: 503 },
    );
  }
}
