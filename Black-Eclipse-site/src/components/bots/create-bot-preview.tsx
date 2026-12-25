'use client';

// Right-hand preview rail for the guided New bot wizard. Shows the live avatar
// (ghost, pixel or uploaded photo) and a truthful summary of the fields chosen
// so far; "Not set yet" stays until the operator fills them.

import { ImagePlus } from '@/lib/icons';
import { GhostAvatar } from '@/components/bots/ghost-avatar';
import { PixelAvatar } from '@/components/bots/pixel-avatar';
import type { GhostSpec } from '@/lib/bots/ghost';
import type { PixelSpec } from '@/lib/bots/pixel';
import { ARCHETYPE_LABELS, type BotPersonality } from '@/lib/bots/personality';
import { buildTrigger, scheduleSummary, type BotDraft } from '@/lib/bots/state';

export interface CreateBotPreviewProps {
  tab: 'ghost' | 'character' | 'upload';
  ghostSpec: GhostSpec;
  spec: PixelSpec;
  image: string | null;
  name: string;
  title: string;
  description: string;
  draft: BotDraft;
  personality: BotPersonality;
  workflowName?: string;
}

export function CreateBotPreview({
  tab, ghostSpec, spec, image, name, title, description, draft, personality, workflowName,
}: CreateBotPreviewProps) {
  const styleLabel = tab === 'upload' ? 'Upload · photo' : tab === 'ghost' ? 'Ghost · live' : 'Pixel · portrait';
  const lookLabel = tab === 'upload'
    ? (image ? 'Upload · photo' : 'Upload · not set')
    : tab === 'ghost' ? 'Ghost' : 'Pixel';
  const brainLabel = draft.kind === 'workflow'
    ? `Workflow${draft.workflowId ? ` · ${workflowName || draft.workflowId}` : ' · not chosen'}`
    : draft.kind === 'strategy'
      ? 'Strategy'
      : `Agent · ${draft.agentId}`;
  const modelLabel = draft.kind === 'agent'
    ? (draft.model ? `${draft.modelProvider ? `${draft.modelProvider} / ` : ''}${draft.model}` : 'App default')
    : null;
  const builtTrigger = buildTrigger(draft);
  const scheduleLabel = scheduleSummary({
    cron: null,
    intervalSeconds: null,
    runAt: null,
    eventType: null,
    eventFilter: {},
    condition: null,
    timezone: draft.timezone,
    startAt: null,
    endAt: null,
    ...builtTrigger,
    type: builtTrigger.type,
  });
  const voiceLabel = ARCHETYPE_LABELS[personality.archetypeId] ?? 'Custom';

  return (
    <aside className="glass-card-subtle flex flex-col gap-2.5 rounded-xl p-3">
      <div className="relative flex h-44 items-center justify-center overflow-hidden rounded-xl bg-black/35">
        <span className="absolute left-2.5 top-2.5 rounded-md bg-black/40 px-1.5 py-0.5 font-mono text-[9px] text-muted-foreground">
          {styleLabel}
        </span>
        {tab === 'upload' ? (
          image ? (
            <img src={image} alt={name || 'Uploaded bot avatar'} className="h-28 w-28 rounded-xl object-cover" />
          ) : (
            <span className="flex flex-col items-center gap-1.5 text-muted-foreground/70">
              <ImagePlus size={30} />
              <span className="text-[10px]">Your photo here</span>
            </span>
          )
        ) : tab === 'character' ? (
          <PixelAvatar spec={spec} size={124} title={name || 'Pixel avatar preview'} />
        ) : (
          <GhostAvatar spec={ghostSpec} size={124} title={name || 'Ghost avatar preview'} still />
        )}
      </div>

      <div>
        <div className={`truncate text-[13px] font-semibold ${name.trim() ? 'text-foreground' : 'text-muted-foreground/50'}`}>
          {name.trim() || 'Unnamed bot'}
        </div>
        <div className={`mt-px truncate text-[10.5px] ${title.trim() ? 'text-muted-foreground' : 'text-muted-foreground/50'}`}>
          {title.trim() || 'No title yet'}
        </div>
        {description.trim() && (
          <p className="mt-1.5 line-clamp-2 text-[10px] leading-snug text-muted-foreground/70">{description.trim()}</p>
        )}
      </div>

      <div className="grid">
        <MetaRow k="Look" v={lookLabel} muted={tab === 'upload' && !image} />
        <MetaRow k="Identity" v={name.trim() && description.trim() ? 'Set' : 'Not set yet'} muted={!(name.trim() && description.trim())} />
        <MetaRow k="Brain" v={draft.kind === 'workflow' && !draft.workflowId ? 'Workflow · not chosen' : brainLabel} muted={draft.kind === 'workflow' && !draft.workflowId} />
        {modelLabel && <MetaRow k="Model" v={modelLabel} />}
        <MetaRow k="Voice" v={voiceLabel} />
        <MetaRow k="Schedule" v={draft.schedule === 'manual' ? 'On demand' : scheduleLabel} />
      </div>
    </aside>
  );
}

function MetaRow({ k, v, muted }: { k: string; v: string; muted?: boolean }) {
  return (
    <div className="flex items-center gap-1.5 border-t border-white/[0.05] py-1.5 text-[10px]">
      <span className="w-[54px] shrink-0 text-muted-foreground/60">{k}</span>
      <span className={`min-w-0 truncate ${muted ? 'text-muted-foreground/50' : 'text-foreground/80'}`}>{v}</span>
    </div>
  );
}
