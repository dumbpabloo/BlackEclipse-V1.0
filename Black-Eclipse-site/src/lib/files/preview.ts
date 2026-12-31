// Client-safe file type classification + bounded text fetch for the universal
// file viewer (workbench Open File, session attachments, local files).

export type FilePreviewKind =
  | 'image'
  | 'pdf'
  | 'audio'
  | 'video'
  | 'table'
  | 'spreadsheet'
  | 'office'
  | 'text'
  | 'binary';

const IMAGE_EXT = new Set([
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'ico', 'avif', 'svg', 'tif', 'tiff',
]);
const AUDIO_EXT = new Set(['mp3', 'wav', 'ogg', 'm4a', 'aac', 'flac', 'opus']);
const VIDEO_EXT = new Set(['mp4', 'webm', 'mov', 'mkv', 'avi', 'm4v']);
const TABLE_EXT = new Set(['csv', 'tsv']);
const SPREADSHEET_EXT = new Set(['xlsx', 'xlsm', 'xls', 'parquet']);
const OFFICE_EXT = new Set(['docx', 'pptx']);
const TEXT_EXT = new Set([
  'txt', 'md', 'markdown', 'json', 'jsonl', 'ndjson', 'yaml', 'yml',
  'toml', 'ini', 'cfg', 'conf', 'log', 'xml', 'html', 'htm', 'css', 'scss', 'less',
  'js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx', 'py', 'rs', 'go', 'java', 'kt', 'c', 'h',
  'cpp', 'hpp', 'cs', 'rb', 'php', 'sh', 'bash', 'zsh', 'ps1', 'sql', 'r', 'ipynb',
  'tex', 'bat', 'cmd', 'dockerfile', 'makefile', 'gitignore', 'env', 'properties',
]);

export function fileExtension(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? name;
  const idx = base.lastIndexOf('.');
  if (idx <= 0 || idx === base.length - 1) return '';
  return base.slice(idx + 1).toLowerCase();
}

export function fileMime(name: string, declared?: string | null): string {
  const mime = (declared ?? '').toLowerCase();
  if (mime && mime !== 'application/octet-stream') return mime;
  const ext = fileExtension(name);
  if (ext === 'pdf') return 'application/pdf';
  if (ext === 'svg') return 'image/svg+xml';
  if (ext === 'png') return 'image/png';
  if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg';
  if (ext === 'gif') return 'image/gif';
  if (ext === 'webp') return 'image/webp';
  if (ext === 'mp3') return 'audio/mpeg';
  if (ext === 'wav') return 'audio/wav';
  if (ext === 'mp4') return 'video/mp4';
  if (ext === 'webm') return 'video/webm';
  if (ext === 'csv') return 'text/csv';
  if (ext === 'tsv') return 'text/tab-separated-values';
  if (ext === 'xlsx') return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  if (ext === 'xlsm') return 'application/vnd.ms-excel.sheet.macroenabled.12';
  if (ext === 'xls') return 'application/vnd.ms-excel';
  if (ext === 'docx') return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  if (ext === 'pptx') return 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
  if (TEXT_EXT.has(ext)) return 'text/plain';
  return 'application/octet-stream';
}

export function filePreviewKind(name: string, declared?: string | null): FilePreviewKind {
  const mime = (declared ?? '').toLowerCase();
  const ext = fileExtension(name);
  if (mime === 'application/pdf' || ext === 'pdf') return 'pdf';
  if (mime.startsWith('image/') || IMAGE_EXT.has(ext)) return 'image';
  if (mime.startsWith('audio/') || AUDIO_EXT.has(ext)) return 'audio';
  if (mime.startsWith('video/') || VIDEO_EXT.has(ext)) return 'video';
  if (
    TABLE_EXT.has(ext)
    || mime === 'text/csv'
    || mime === 'text/tab-separated-values'
  ) {
    return 'table';
  }
  if (
    SPREADSHEET_EXT.has(ext)
    || mime === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    || mime === 'application/vnd.ms-excel.sheet.macroenabled.12'
    || mime === 'application/vnd.ms-excel'
    || mime === 'application/vnd.apache.parquet'
  ) {
    return 'spreadsheet';
  }
  if (
    OFFICE_EXT.has(ext)
    || mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    || mime === 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
  ) {
    return 'office';
  }
  if (
    mime.startsWith('text/')
    || mime === 'application/json'
    || mime === 'application/xml'
    || mime === 'application/javascript'
    || TEXT_EXT.has(ext)
  ) {
    return 'text';
  }
  // Unknown extension with no declared mime: try text if it has no extension
  // at all (LICENSE, Makefile, Dockerfile, ...), otherwise binary.
  if (!ext && !mime) return 'text';
  return 'binary';
}

/** Read at most `maxBytes` from a URL and decode it as UTF-8 text. */
export async function readTextPrefix(maxBytes: number, url: string): Promise<{ text: string; truncated: boolean }> {
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    const detail = (body as { detail?: unknown }).detail;
    const message = typeof detail === 'string'
      ? detail
      : detail && typeof detail === 'object' && 'message' in detail
        ? String((detail as { message?: unknown }).message)
        : (body as { error?: unknown }).error;
    throw new Error(typeof message === 'string' && message ? message : `could not open that file (${res.status})`);
  }
  if (!res.body) {
    const full = await res.text();
    const text = full.slice(0, maxBytes);
    return { text, truncated: text.length < full.length };
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  let bytes = 0;
  let truncated = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.length === 0) continue;
      if (bytes + value.length > maxBytes) {
        text += decoder.decode(value.subarray(0, maxBytes - bytes), { stream: true });
        bytes = maxBytes;
        truncated = true;
        await reader.cancel().catch(() => {});
        break;
      }
      text += decoder.decode(value, { stream: true });
      bytes += value.length;
      if (bytes >= maxBytes) {
        truncated = true;
        await reader.cancel().catch(() => {});
        break;
      }
    }
  } finally {
    text += decoder.decode();
  }
  return { text, truncated };
}
