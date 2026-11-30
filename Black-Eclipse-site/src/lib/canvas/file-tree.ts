// ─── Project file tree (Files tab) ──────────────────────────────────────────
// The runtime lists a project workspace as FLAT relative paths. The dock has to
// show it as a real folder tree with collapsible directories, so this module owns
// the pure shaping: build nodes from paths, aggregate sizes, and flatten the tree
// into the rows that are currently visible. No React, no fetching.

import type { WorkspaceFile } from '@/lib/harness/clients/workspace-client';

export interface FileTreeNode {
  /** Display name for this segment. */
  name: string;
  /** Full workspace-relative POSIX path (`""` for the synthetic root). */
  path: string;
  kind: 'directory' | 'file';
  /** Bytes for a file; the summed bytes beneath a directory. */
  size: number;
  /** Number of files beneath a directory (1 for a file). */
  fileCount: number;
  children: FileTreeNode[];
}

export interface FileTreeRow {
  node: FileTreeNode;
  depth: number;
}

const ROOT_PATH = '';

function newDirectory(name: string, path: string): FileTreeNode {
  return { name, path, kind: 'directory', size: 0, fileCount: 0, children: [] };
}

/** Normalize a listed path, or return null when it is not a safe relative path. */
export function normalizeWorkspacePath(raw: string): string | null {
  const value = String(raw ?? '').replace(/\\/g, '/').trim();
  if (!value) return null;
  const segments = value.split('/').filter((part) => part !== '' && part !== '.');
  if (segments.length === 0) return null;
  if (segments.some((part) => part === '..')) return null;
  return segments.join('/');
}

function sortNodes(nodes: FileTreeNode[]): void {
  nodes.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'directory' ? -1 : 1;
    return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
  });
  for (const node of nodes) {
    if (node.children.length) sortNodes(node.children);
  }
}

function aggregate(node: FileTreeNode): { size: number; count: number } {
  if (node.kind === 'file') {
    node.fileCount = 1;
    return { size: node.size, count: 1 };
  }
  let size = 0;
  let count = 0;
  for (const child of node.children) {
    const childTotals = aggregate(child);
    size += childTotals.size;
    count += childTotals.count;
  }
  node.size = size;
  node.fileCount = count;
  return { size, count };
}

/**
 * Build the sorted tree. Directories come before files at every level, and names
 * sort naturally/case-insensitively so `run-2` precedes `run-10`.
 */
export function buildFileTree(
  files: Iterable<Pick<WorkspaceFile, 'path' | 'size'>>,
): FileTreeNode[] {
  const root = newDirectory('', ROOT_PATH);
  const directories = new Map<string, FileTreeNode>([[ROOT_PATH, root]]);

  for (const file of files) {
    const path = normalizeWorkspacePath(file.path);
    if (!path || path.endsWith('/')) continue;
    const segments = path.split('/');
    let parent = root;
    for (let index = 0; index < segments.length - 1; index += 1) {
      const segmentPath = segments.slice(0, index + 1).join('/');
      let directory = directories.get(segmentPath);
      if (!directory) {
        directory = newDirectory(segments[index], segmentPath);
        directories.set(segmentPath, directory);
        parent.children.push(directory);
      }
      parent = directory;
    }
    const name = segments[segments.length - 1];
    const size = Number.isFinite(file.size) ? Math.max(0, Number(file.size)) : 0;
    parent.children.push({
      name,
      path,
      kind: 'file',
      size,
      fileCount: 1,
      children: [],
    });
  }

  aggregate(root);
  sortNodes(root.children);
  return root.children;
}

/** Every directory path in the tree (useful for "collapse all"). */
export function directoryPaths(nodes: readonly FileTreeNode[]): string[] {
  const paths: string[] = [];
  const walk = (list: readonly FileTreeNode[]) => {
    for (const node of list) {
      if (node.kind !== 'directory') continue;
      paths.push(node.path);
      walk(node.children);
    }
  };
  walk(nodes);
  return paths;
}

/**
 * The rows a user can currently see. A collapsed directory contributes its own
 * row but none of its descendants.
 */
export function flattenFileTree(
  nodes: readonly FileTreeNode[],
  collapsed: ReadonlySet<string> = new Set(),
  depth = 0,
): FileTreeRow[] {
  const rows: FileTreeRow[] = [];
  for (const node of nodes) {
    rows.push({ node, depth });
    if (node.kind === 'directory' && !collapsed.has(node.path)) {
      rows.push(...flattenFileTree(node.children, collapsed, depth + 1));
    }
  }
  return rows;
}

/** Immutably toggle one directory's collapsed state. */
export function toggleCollapsed(
  collapsed: ReadonlySet<string>,
  path: string,
): Set<string> {
  const next = new Set(collapsed);
  if (next.has(path)) next.delete(path);
  else next.add(path);
  return next;
}
