// Source-record browsing client. The runtime owns redaction and paging; this
// client only asks for one page and returns its typed shape.

export type SourceRecordType =
  | "market" | "fundamentals" | "macro" | "web" | "filing" | "mcp"
  | "workspace" | "document" | "file" | "code" | "tool";

export interface SourceRecord {
  id: string;
  threadId: string | null;
  runId: string;
  callId: string | null;
  agentId: string | null;
  tool: string;
  provider: string | null;
  sourceType: SourceRecordType;
  identifier: string | null;
  params: Record<string, unknown>;
  resultSha256: string;
  bytes: number;
  status: "ok" | "error";
  errorCode: string | null;
  createdAt: string;
}

export interface SourceRecordPage {
  records: SourceRecord[];
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
}

export interface SourceRecordQuery {
  threadId?: string;
  runId?: string;
  type?: string;
  limit?: number;
  offset?: number;
}

export async function listSourceRecords(query: SourceRecordQuery): Promise<SourceRecordPage> {
  const params = new URLSearchParams();
  if (query.threadId) params.set("threadId", query.threadId);
  if (query.runId) params.set("runId", query.runId);
  if (query.type) params.set("type", query.type);
  params.set("limit", String(query.limit ?? 25));
  params.set("offset", String(query.offset ?? 0));
  const res = await fetch(`/api/harness/provenance/records?${params.toString()}`, {
    cache: "no-store",
  });
  const body = (await res.json().catch(() => ({}))) as Partial<SourceRecordPage> & {
    error?: string;
    detail?: { message?: string } | string;
  };
  if (!res.ok) {
    const detail = body.detail;
    const message =
      typeof detail === "object" && detail && "message" in detail
        ? String(detail.message)
        : typeof detail === "string"
          ? detail
          : body.error ?? `source records returned ${res.status}`;
    throw new Error(message);
  }
  return {
    records: body.records ?? [],
    total: body.total ?? 0,
    limit: body.limit ?? (query.limit ?? 25),
    offset: body.offset ?? (query.offset ?? 0),
    hasMore: Boolean(body.hasMore),
  };
}
