'use client';

// ── Project marks ─────────────────────────────────────────────────────────────
// Projects have no stored artwork today. The list uses a plain monochrome
// initial tile, and the footer shows a favicon only when one exists — so adding
// favicon support later is just supplying `faviconUrl` on the project, with no
// layout change here.

import { projectAvatar } from '@/lib/projects/switcher';
import { cn } from '@/lib/utils';

export interface ProjectMarkInput {
  id?: string;
  path?: string | null;
  label?: string | null;
  faviconUrl?: string | null;
}

const SIZES = {
  sm: 'h-[19px] w-[19px] rounded-[5.5px] text-[10px]',
  md: 'h-7 w-7 rounded-lg text-xs',
  lg: 'h-9 w-9 rounded-[10px] text-[15px]',
} as const;

/** A project's favicon when it has one; renders nothing otherwise. */
export function ProjectFavicon({
  project,
  size = 16,
  className,
}: {
  project: ProjectMarkInput | null | undefined;
  size?: number;
  className?: string;
}) {
  if (!project?.faviconUrl) return null;
  return (
    <img
      src={project.faviconUrl}
      alt=""
      width={size}
      height={size}
      className={cn('shrink-0 rounded-[4px] object-cover', className)}
    />
  );
}

const HUE_CLASSES = {
  amber: 'bg-amber-500/20 text-amber-300 border-amber-400/25',
  sky: 'bg-sky-500/20 text-sky-300 border-sky-400/25',
  violet: 'bg-violet-500/20 text-violet-300 border-violet-400/25',
  rose: 'bg-rose-500/20 text-rose-300 border-rose-400/25',
  teal: 'bg-teal-500/20 text-teal-300 border-teal-400/25',
  orange: 'bg-orange-500/20 text-orange-300 border-orange-400/25',
  indigo: 'bg-indigo-500/25 text-indigo-300 border-indigo-400/30',
} as const;

/** Project initial tile. Neutral by default; pass `tinted` for distinct sidebar project badges. */
export function ProjectAvatar({
  project,
  size = 'sm',
  tinted = false,
  className,
}: {
  project: ProjectMarkInput;
  size?: keyof typeof SIZES;
  tinted?: boolean;
  className?: string;
}) {
  const { initial, hue } = projectAvatar(project);
  return (
    <span
      aria-hidden="true"
      className={cn(
        'inline-grid shrink-0 place-items-center overflow-hidden border font-semibold leading-none',
        tinted
          ? HUE_CLASSES[hue]
          : 'border-border/60 bg-accent/30 text-muted-foreground',
        SIZES[size],
        className,
      )}
    >
      {project.faviconUrl ? (
        <img src={project.faviconUrl} alt="" className="h-full w-full object-cover" />
      ) : (
        initial
      )}
    </span>
  );
}
