'use client';

// ── Workbench view registry ─────────────────────────────────────────────────
// The launcher menu is data, not JSX: adding a view is one entry here plus its
// panel component. Order and icons are shared by the launcher, the panel header
// and the keyboard affordances.

import {
  Boxes,
  ChatsCircle,
  Code,
  FileText,
  FolderOpen,
  Globe,
  ListChecks,
  Terminal,
  type LucideIcon,
} from '@/lib/icons';
import type { WorkbenchContent } from '@/lib/workbench/store';

export interface WorkbenchViewMeta {
  id: WorkbenchContent;
  label: string;
  hint: string;
  icon: LucideIcon;
  /** Grouped under "Tools" in the launcher, matching the screenshot. */
  group: 'tools';
}

export const WORKBENCH_VIEWS: readonly WorkbenchViewMeta[] = [
  {
    id: 'notebook',
    label: 'Notebook',
    hint: 'Interactive Python & Plotly quant notebook',
    icon: Code,
    group: 'tools',
  },
  {
    id: 'review',
    label: 'Review',
    hint: 'Files and diffs from the active run',
    icon: FileText,
    group: 'tools',
  },
  {
    id: 'terminal',
    label: 'Terminal',
    hint: 'Shell, processes, ports and providers',
    icon: Terminal,
    group: 'tools',
  },
  {
    id: 'files',
    label: 'Open File',
    hint: 'Browse the bound project workspace',
    icon: FolderOpen,
    group: 'tools',
  },
  {
    id: 'browser',
    label: 'Browser',
    hint: 'Preview a local app',
    icon: Globe,
    group: 'tools',
  },
  {
    id: 'side-question',
    label: 'Side Question',
    hint: 'Ask without touching the main chat',
    icon: ChatsCircle,
    group: 'tools',
  },
  {
    id: 'plugins',
    label: 'Plugins',
    hint: 'Installed agent plugins',
    icon: Boxes,
    group: 'tools',
  },
];

const BY_ID = new Map(WORKBENCH_VIEWS.map((view) => [view.id, view] as const));

export function workbenchViewMeta(id: WorkbenchContent): WorkbenchViewMeta {
  return (
    BY_ID.get(id) ?? {
      id,
      label: id,
      hint: '',
      icon: ListChecks,
      group: 'tools',
    }
  );
}
