/**
 * Best-effort incremental JSON parser for streaming tool-call arguments.
 *
 * Inspired by CopilotKit's `partialJSONParse` (`@copilotkit/shared`): closes
 * unclosed strings, trailing escapes/commas/colons, and open arrays/objects so
 * Generative UI components can render progressively during `inProgress`
 * streaming without throwing `SyntaxError`.
 */

export function partialJSONParse<T = Record<string, unknown>>(raw: string): T {
  const trimmed = raw.trim();
  if (!trimmed) return {} as T;

  try {
    return JSON.parse(trimmed) as T;
  } catch {
    // Fall through to best-effort repair.
  }

  let inString = false;
  let escaped = false;
  const stack: string[] = [];
  let out = '';

  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    out += ch;

    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      stack.push('}');
    } else if (ch === '[') {
      stack.push(']');
    } else if ((ch === '}' || ch === ']') && stack.length > 0) {
      if (stack[stack.length - 1] === ch) {
        stack.pop();
      }
    }
  }

  if (escaped) {
    out = out.slice(0, -1);
  }
  if (inString) {
    out += '"';
  }

  // Strip trailing incomplete key/value separators (e.g. `{"a":` or `{"a": 1,`).
  out = out.replace(/,\s*$/, '');
  out = out.replace(/:\s*$/, ': null');
  // Handle dangling object key without colon: `{"a": 1, "b"` -> `{"a": 1}`
  out = out.replace(/,\s*"[^"]*"\s*$/, '');

  while (stack.length > 0) {
    out += stack.pop();
  }

  try {
    const parsed = JSON.parse(out);
    return (parsed && typeof parsed === 'object' ? parsed : {}) as T;
  } catch {
    return {} as T;
  }
}
