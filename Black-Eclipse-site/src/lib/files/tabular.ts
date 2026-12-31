// Client-side RFC-4180 CSV/TSV parser + structured preview fetcher for
// Excel (.xlsx/.xlsm), Parquet, Word (.docx) and PowerPoint (.pptx) files.

export interface SheetMeta {
  name: string;
  rowCount: number;
  colCount: number;
}

export interface SpreadsheetPreview {
  kind: 'spreadsheet';
  format: string;
  sheets: SheetMeta[];
  activeSheet: string;
  columns: string[];
  rows: (string | number | boolean)[][];
  offset: number;
  limit: number;
  totalRows: number;
  truncated: boolean;
}

export interface OfficeDocBlock {
  type: 'heading' | 'paragraph' | 'table';
  level?: number;
  text?: string;
  rows?: (string | number | boolean)[][];
}

export interface OfficeDocPreview {
  kind: 'office_doc';
  format: string;
  blocks: OfficeDocBlock[];
  truncated: boolean;
}

export interface OfficeSlide {
  number: number;
  title: string;
  texts: string[];
  tables: (string | number | boolean)[][][];
}

export interface OfficeSlidesPreview {
  kind: 'office_slides';
  format: string;
  slideCount: number;
  slides: OfficeSlide[];
  truncated: boolean;
}

export interface UnsupportedPreview {
  kind: 'unsupported' | 'error';
  format: string;
  reason: string;
}

export type StructuredPreview =
  | SpreadsheetPreview
  | OfficeDocPreview
  | OfficeSlidesPreview
  | UnsupportedPreview;

const MAX_CLIENT_ROWS = 500;
const MAX_CLIENT_COLS = 100;

/** Detect delimiter from the first non-empty line (preferring tab for TSV). */
export function detectDelimiter(text: string, hint?: 'csv' | 'tsv'): string {
  if (hint === 'tsv') return '\t';
  const firstLine = text.split(/\r?\n/, 5).find((l) => l.trim().length > 0) ?? '';
  let commas = 0;
  let tabs = 0;
  let semis = 0;
  let inQ = false;
  for (let i = 0; i < firstLine.length; i++) {
    const ch = firstLine[i];
    if (ch === '"') inQ = !inQ;
    else if (!inQ) {
      if (ch === ',') commas++;
      else if (ch === '\t') tabs++;
      else if (ch === ';') semis++;
    }
  }
  if (tabs > commas && tabs >= semis && tabs > 0) return '\t';
  if (semis > commas && semis > 0) return ';';
  return ',';
}

/** Parse RFC-4180 CSV/TSV text (handling quoted commas & embedded newlines). */
export function parseDelimitedTable(
  rawText: string,
  options?: { format?: 'csv' | 'tsv'; maxRows?: number; sourceTruncated?: boolean },
): SpreadsheetPreview {
  const fmt = options?.format ?? 'csv';
  const maxRows = Math.max(1, options?.maxRows ?? MAX_CLIENT_ROWS);
  const text = rawText.charCodeAt(0) === 0xfeff ? rawText.slice(1) : rawText;
  const delim = detectDelimiter(text, fmt);

  const parsedRows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQ = false;
  let truncated = Boolean(options?.sourceTruncated);

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQ) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          inQ = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }
    if (ch === '"' && cell.length === 0) {
      inQ = true;
    } else if (ch === delim) {
      if (row.length < MAX_CLIENT_COLS) row.push(cell);
      cell = '';
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      if (row.length < MAX_CLIENT_COLS) row.push(cell);
      cell = '';
      if (row.some((v) => v.trim().length > 0)) {
        parsedRows.push(row);
        if (parsedRows.length >= maxRows + 1) {
          truncated = true;
          break;
        }
      }
      row = [];
    } else {
      cell += ch;
    }
  }
  if (!truncated && (cell.length > 0 || row.length > 0)) {
    if (row.length < MAX_CLIENT_COLS) row.push(cell);
    if (row.some((v) => v.trim().length > 0)) {
      parsedRows.push(row);
    }
  }

  if (parsedRows.length === 0) {
    return {
      kind: 'spreadsheet',
      format: fmt,
      sheets: [{ name: 'Data', rowCount: 0, colCount: 0 }],
      activeSheet: 'Data',
      columns: [],
      rows: [],
      offset: 0,
      limit: maxRows,
      totalRows: 0,
      truncated,
    };
  }

  const headerRaw = parsedRows[0];
  const bodyRaw = parsedRows.slice(1);
  const colCount = Math.min(
    MAX_CLIENT_COLS,
    Math.max(headerRaw.length, ...bodyRaw.map((r) => r.length)),
  );
  const columns = Array.from({ length: colCount }, (_, idx) => {
    const h = (headerRaw[idx] ?? '').trim();
    return h || `Col ${idx + 1}`;
  });
  const rows = bodyRaw.map((r) =>
    Array.from({ length: colCount }, (_, idx) => r[idx] ?? ''),
  );

  return {
    kind: 'spreadsheet',
    format: fmt,
    sheets: [{ name: 'Data', rowCount: rows.length, colCount }],
    activeSheet: 'Data',
    columns,
    rows,
    offset: 0,
    limit: maxRows,
    totalRows: rows.length,
    truncated,
  };
}

function appendWindow(params: URLSearchParams, sheet?: string, offset = 0, limit = 200): void {
  if (sheet) params.set('sheet', sheet);
  if (offset > 0) params.set('offset', String(offset));
  if (limit !== 200) params.set('limit', String(limit));
}

/** Fetch a bounded server-side preview for Excel/Parquet/Word/PowerPoint files. */
export async function fetchStructuredPreview(opts: {
  name: string;
  url?: string;
  artifactId?: string;
  sheet?: string;
  offset?: number;
  limit?: number;
  signal?: AbortSignal;
}): Promise<StructuredPreview> {
  const { name, url, artifactId, sheet, offset = 0, limit = 200, signal } = opts;
  let res: Response;

  if (artifactId) {
    const params = new URLSearchParams();
    appendWindow(params, sheet, offset, limit);
    const qs = params.toString();
    res = await fetch(
      `/api/artifacts/${encodeURIComponent(artifactId)}/table${qs ? `?${qs}` : ''}`,
      { cache: 'no-store', signal },
    );
  } else if (url && url.startsWith('/api/workspace/file/raw?')) {
    const rawParams = new URLSearchParams(url.slice('/api/workspace/file/raw?'.length));
    appendWindow(rawParams, sheet, offset, limit);
    res = await fetch(`/api/workspace/file/preview?${rawParams.toString()}`, {
      cache: 'no-store',
      signal,
    });
  } else if (url) {
    const fileRes = await fetch(url, { cache: 'no-store', signal });
    if (!fileRes.ok) {
      throw new Error(`Could not read file bytes (${fileRes.status})`);
    }
    const blob = await fileRes.blob();
    const params = new URLSearchParams({ name });
    appendWindow(params, sheet, offset, limit);
    res = await fetch(`/api/workspace/file/preview?${params.toString()}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: blob,
      signal,
    });
  } else {
    throw new Error('No file source available for preview.');
  }

  const body = (await res.json().catch(() => ({}))) as {
    preview?: StructuredPreview;
    detail?: string | { message?: string };
    error?: string;
  };
  if (!res.ok || !body.preview) {
    const msg =
      typeof body.detail === 'string'
        ? body.detail
        : body.detail && typeof body.detail === 'object' && body.detail.message
          ? body.detail.message
          : body.error;
    throw new Error(msg || `Could not preview ${name} (${res.status})`);
  }
  return body.preview;
}
