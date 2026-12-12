/**
 * Minimal, pure RFC 6902 JSON Patch applier for `ui.state.delta` and
 * `ui.activity.delta` events.
 *
 * Uses immutable copy-on-write so React state/memo checks detect updates
 * cleanly without mutating previous snapshots.
 */

export interface JsonPatchOp {
  op: 'add' | 'replace' | 'remove';
  path: string;
  value?: unknown;
}

function decodePointer(path: string): string[] {
  if (!path || path === '/') return [];
  return path
    .replace(/^\//, '')
    .split('/')
    .map((seg) => seg.replace(/~1/g, '/').replace(/~0/g, '~'));
}

function cloneContainer(value: unknown): Record<string, unknown> | unknown[] {
  if (Array.isArray(value)) return [...value];
  if (value && typeof value === 'object') return { ...(value as Record<string, unknown>) };
  return {};
}

function applyOne(root: Record<string, unknown>, op: JsonPatchOp): Record<string, unknown> {
  const segments = decodePointer(op.path);
  if (segments.length === 0) {
    if (op.op === 'remove') return {};
    if (op.value && typeof op.value === 'object' && !Array.isArray(op.value)) {
      return { ...(op.value as Record<string, unknown>) };
    }
    return root;
  }

  const nextRoot = { ...root };
  let cursor: Record<string, unknown> | unknown[] = nextRoot;

  for (let i = 0; i < segments.length - 1; i += 1) {
    const key = segments[i];
    const current = Array.isArray(cursor) ? cursor[Number(key)] : cursor[key];
    const cloned = cloneContainer(current);
    if (Array.isArray(cursor)) {
      cursor[Number(key)] = cloned;
    } else {
      cursor[key] = cloned;
    }
    cursor = cloned;
  }

  const leaf = segments[segments.length - 1];
  if (Array.isArray(cursor)) {
    const idx = leaf === '-' ? cursor.length : Number(leaf);
    if (op.op === 'remove') {
      if (Number.isInteger(idx) && idx >= 0 && idx < cursor.length) {
        cursor.splice(idx, 1);
      }
    } else if (op.op === 'add') {
      if (leaf === '-' || idx >= cursor.length) {
        cursor.push(op.value);
      } else if (Number.isInteger(idx) && idx >= 0) {
        cursor.splice(idx, 0, op.value);
      }
    } else if (op.op === 'replace') {
      if (Number.isInteger(idx) && idx >= 0 && idx < cursor.length) {
        cursor[idx] = op.value;
      }
    }
  } else {
    if (op.op === 'remove') {
      delete cursor[leaf];
    } else {
      cursor[leaf] = op.value;
    }
  }

  return nextRoot;
}

export function applyJsonPatch(
  target: Record<string, unknown>,
  ops: readonly JsonPatchOp[],
): Record<string, unknown> {
  let current = target;
  for (const op of ops) {
    if (!op || typeof op.path !== 'string') continue;
    current = applyOne(current, op);
  }
  return current;
}
