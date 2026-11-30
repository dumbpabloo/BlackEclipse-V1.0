// ─── Project workspace client (W15 Files tab) ───────────────────────────────
// Browser-safe reads over the runtime's confined per-project workspace. The Next
// proxy attaches the operator token; this module only shapes the calls.

export interface WorkspaceFile {
  path: string;
  kind: "file" | string;
  size: number;
  mtime: number;
  absolute: string;
}

export interface WorkspaceFileText {
  path: string;
  text: string;
  truncated: boolean;
  chars: number;
  bytes: number;
}

async function postJson<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    cache: "no-store",
  });
  const payload = (await res.json().catch(() => ({}))) as T & {
    error?: string;
    detail?: { message?: string } | string;
  };
  if (!res.ok) {
    const message =
      typeof payload.detail === "object" && payload.detail && "message" in payload.detail
        ? String(payload.detail.message)
        : typeof payload.detail === "string"
          ? payload.detail
          : payload.error ?? `request failed (${res.status})`;
    throw new Error(message);
  }
  return payload;
}

async function getJson<T>(path: string): Promise<T> {
  const res = await fetch(path, { cache: "no-store" });
  const body = (await res.json().catch(() => ({}))) as T & {
    error?: string;
    detail?: { message?: string } | string;
  };
  if (!res.ok) {
    const message =
      typeof body.detail === "object" && body.detail && "message" in body.detail
        ? String(body.detail.message)
        : typeof body.detail === "string"
          ? body.detail
          : body.error ?? `request failed (${res.status})`;
    throw new Error(message);
  }
  return body;
}

export async function listWorkspaceFiles(
  projectId: string,
  prefix = "",
  limit = 300,
): Promise<WorkspaceFile[]> {
  const query = new URLSearchParams();
  if (prefix) query.set("prefix", prefix);
  query.set("limit", String(limit));
  const body = await getJson<{ files: WorkspaceFile[] }>(
    `/api/harness/projects/${encodeURIComponent(projectId)}/workspace?${query.toString()}`,
  );
  return body.files ?? [];
}

export async function readWorkspaceFile(
  projectId: string,
  path: string,
): Promise<WorkspaceFileText> {
  const query = new URLSearchParams({ path });
  return getJson<WorkspaceFileText>(
    `/api/harness/projects/${encodeURIComponent(projectId)}/workspace/file?${query.toString()}`,
  );
}

/** Overwrite one project workspace text file (the Files tab's explicit save). */
export async function writeWorkspaceFile(
  projectId: string,
  path: string,
  text: string,
): Promise<{ path: string; bytes: number; sha256: string }> {
  return postJson(
    `/api/harness/projects/${encodeURIComponent(projectId)}/workspace/file`,
    { path, text },
  );
}
