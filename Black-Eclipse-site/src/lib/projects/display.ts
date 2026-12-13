// ── How a project is named and shown ─────────────────────────────────────────
// One place that decides the words for a workspace folder, so the chat pill, the
// Builds bar and the switcher cannot drift: an explicit name always wins, the
// folder's own name is the default, and a genuinely empty context is the only
// time the built-in repo label is used.

export interface ProjectNaming {
  label?: string | null;
  path?: string | null;
}

/** The last segment of a Windows or POSIX path, or null for no path. */
export function folderBasename(path: string | null | undefined): string | null {
  if (!path) return null;
  const parts = path.replace(/\\/g, '/').split('/').filter(Boolean);
  return parts[parts.length - 1] ?? null;
}

/**
 * The name shown for a project. Explicit label > folder name > fallback.
 * Never returns an empty string.
 */
export function projectDisplayName(
  project: ProjectNaming | null | undefined,
  fallback = 'Eclipse repo',
): string {
  const label = project?.label?.trim();
  if (label) return label;
  return folderBasename(project?.path) ?? fallback;
}

/**
 * A path that stays readable in a narrow pill: keep the drive/root and the tail,
 * collapse the middle. The full path is always available as a title/tooltip.
 */
export function shortenPath(path: string | null | undefined, max = 52): string {
  if (!path) return '';
  if (path.length <= max) return path;
  const normalized = path.replace(/\\/g, '/');
  const parts = normalized.split('/').filter(Boolean);
  if (parts.length <= 2) return path;
  const head = normalized.startsWith('/') ? `/${parts[0]}` : parts[0];
  const tail = parts[parts.length - 1];
  const middleParts = parts.slice(1, -1);
  const headPrefix = `${head}${sepFor(normalized)}`;
  const suffix = `${sepFor(normalized)}${tail}`;
  const budget = max - headPrefix.length - suffix.length;
  if (budget < 2) return path.slice(0, max);
  let middle = middleParts.join('/');
  if (middle.length > budget) middle = `…${middle.slice(-(budget - 1))}`;
  let out = `${headPrefix}${middle}${suffix}`;
  if (out.length > max) out = `${headPrefix}…${suffix}`;
  if (out.length > max) out = out.slice(0, max);
  return out;
}

function sepFor(normalized: string): string {
  return normalized.startsWith('/') ? '/' : '\\';
}
