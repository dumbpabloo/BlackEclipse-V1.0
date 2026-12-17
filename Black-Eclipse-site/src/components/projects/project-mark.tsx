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

/** Neutral initial tile used in the switcher (never tinted by project). */
export function ProjectAvatar({
  project,
  size = 'sm',
  className,
}: {
  project: ProjectMarkInput;
  size?: keyof typeof SIZES;
  className?: string;
}) {
  const { initial } = projectAvatar(project);
  return (
    <span
      aria-hidden="true"
      className={cn(
        'inline-grid shrink-0 place-items-center overflow-hidden border border-border/60 bg-accent/30 font-semibold leading-none text-muted-foreground',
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
