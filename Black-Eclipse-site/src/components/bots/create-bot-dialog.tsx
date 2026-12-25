'use client';

// ── New bot dialog ───────────────────────────────────────────────────────────
// The primary creation surface: pick a face (or upload a photo), name it, give it
// a title and a description, and optionally open Advanced to fine-tune the
// schedule. Nothing is saved until "Create bot" — creation persists through the
// REAL automation API and the chosen avatar through the client avatar store.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { cn } from '@/lib/utils';
import { useT } from '@/lib/i18n';
import { ArrowLeft, ArrowRight, Bot, CalendarClock, ChartLine, Check, GitBranch, ImagePlus, Layers, Loader2, Upload, XIcon } from '@/lib/icons';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';

import { ScheduleEditor } from '@/components/bots/schedule-editor';
import { RunBehaviourEditor } from '@/components/bots/run-behaviour-editor';
import { BotModelPicker } from '@/components/bots/bot-model-picker';
import {
  Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import { createAutomation, prepareBotTrading, updateAutomation, type AutomationView } from '@/lib/harness/clients/automation-browser';
import { listWorkflows, type WorkflowSummary } from '@/lib/graph-studio/persistence-client';
import { TradingSetupPanel } from '@/components/bots/trading/trading-setup-panel';
import {
  buildSessionWindow, buildTradingAction, buildTradingAuthority, parseSymbols, validateTradingDraft,
  type TradingConsent, type TradingContext,
} from '@/lib/bots/trading';
import { useBotAvatarStore } from '@/lib/bots/avatar-store';
import { fileToAvatarDataUrl } from '@/lib/bots/image';
import { importBotInput } from '@/lib/bots/transfer';
import { useAgentChoices } from '@/lib/agent-presets/use-agent-choices';
import {
  DEFAULT_GHOST_SPEC, randomGhostSpec, type GhostSpec,
} from '@/lib/bots/ghost';
import { GhostCustomizer } from '@/components/bots/ghost-customizer';
import {
  DEFAULT_PIXEL_SPEC, createRng, randomPixelSpec, type PixelSpec,
} from '@/lib/bots/pixel';
import { PixelCustomizer } from '@/components/bots/pixel-customizer';
import { CreateBotPreview } from '@/components/bots/create-bot-preview';
import { PersonalityEditor } from '@/components/bots/personality-editor';
import {
  cloneArchetypePersonality,
  readBotPersonality,
  type BotPersonality,
} from '@/lib/bots/personality';
import {
  buildModelConfig, buildPolicies, buildTrigger, detectSchedule, draftFromBot, emptyBotDraft,
  validateDraft, type BotDraft, type DraftIssue,
} from '@/lib/bots/state';

type Tab = 'ghost' | 'character' | 'upload';

const TABS: ReadonlyArray<{ id: Tab; labelKey?: string; label?: string }> = [
  { id: 'ghost', label: 'Ghost' },
  { id: 'character', label: 'Pixel' },
  { id: 'upload', labelKey: 'bots.dialog.tab.upload' },
];

type WizardStep = 'look' | 'identity' | 'brain' | 'voice' | 'schedule';
const WIZARD_STEPS: ReadonlyArray<{ id: WizardStep; label: string }> = [
  { id: 'look', label: 'Look' },
  { id: 'identity', label: 'Identity' },
  { id: 'brain', label: 'Brain' },
  { id: 'voice', label: 'Voice' },
  { id: 'schedule', label: 'Schedule' },
];

const BRAIN_OPTIONS: ReadonlyArray<{
  kind: 'agent' | 'workflow' | 'strategy';
  icon: typeof Bot;
  title: string;
  desc: string;
}> = [
  {
    kind: 'agent',
    icon: Bot,
    title: 'Agent',
    desc: 'One bounded agent turn with the tool surface you allow. Best for research, monitoring and chat.',
  },
  {
    kind: 'workflow',
    icon: GitBranch,
    title: 'Workflow',
    desc: 'Runs a saved Graph Studio workflow. Deterministic steps and repeatable outputs.',
  },
  {
    kind: 'strategy',
    icon: ChartLine,
    title: 'Strategy',
    desc: 'Runs a saved quant strategy on a schedule. Trading still requires its own authority.',
  },
];

function stepForIssue(field: DraftIssue['field']): WizardStep {
  if (field === 'name' || field === 'objective') return 'identity';
  if (field === 'workflowId' || field === 'agentId' || field === 'trading') return 'brain';
  if (field === 'schedule' || field === 'cron' || field === 'runAt' || field === 'intervalValue') return 'schedule';
  return 'identity';
}

export interface CreateBotDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  existingNames: string[];
  /** The user's bots — a new bot can start from one of them. */
  bots?: AutomationView[];
  onCreated: (bot: AutomationView) => void;
}

export function CreateBotDialog({
  open, onOpenChange, existingNames, bots = [], onCreated,
}: CreateBotDialogProps) {
  const t = useT();
  const setAvatar = useBotAvatarStore((s) => s.setAvatar);
  const setGhost = useBotAvatarStore((s) => s.setGhost);
  const setAvatarMode = useBotAvatarStore((s) => s.setMode);
  const setAvatarImage = useBotAvatarStore((s) => s.setImage);

  const [tab, setTab] = useState<Tab>('ghost');
  const [spec, setSpec] = useState<PixelSpec>(() => randomPixelSpec(createRng()));
  const [ghostSpec, setGhostSpec] = useState<GhostSpec>(() => randomGhostSpec(createRng()));
  const [image, setImage] = useState<string | null>(null);
  const [personality, setPersonality] = useState<BotPersonality>(() => cloneArchetypePersonality('dry-contrarian'));
  const [name, setName] = useState('');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [draft, setDraft] = useState<BotDraft>(() => emptyBotDraft());
  const [workflows, setWorkflows] = useState<WorkflowSummary[]>([]);
  const [tradingConsent, setTradingConsent] = useState<TradingConsent | null>(null);
  const [tradingContext, setTradingContext] = useState<TradingContext>({
    strategies: [],
    connections: [],
  });
  // True once the operator edits the schedule by hand in Advanced — after that,
  // a schedule phrase in the description must NOT override their explicit choice.
  const [scheduleTouched, setScheduleTouched] = useState(false);
  const [detectedSchedule, setDetectedSchedule] = useState<string | null>(null);
  // True while the current schedule came from the description (not the operator).
  // Lets us revert to "on demand" when that phrase is deleted, instead of leaving
  // a phantom schedule the user can no longer see.
  const [autoSchedule, setAutoSchedule] = useState(false);
  const [step, setStep] = useState<WizardStep>('look');
  const [issues, setIssues] = useState<DraftIssue[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** The bot this draft was started from, or ''. Never a live link — a copy. */
  const [reuseId, setReuseId] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  const importRef = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);

  // The live agent list: built-ins + the operator's own presets. A saved value
  // the runtime no longer knows is shown (labelled) instead of vanishing, so an
  // edit cannot silently retarget the bot to the default agent.
  const {
    choices: agentChoices,
    loading: agentChoicesLoading,
    error: agentChoicesError,
  } = useAgentChoices(open, draft.agentId);

  const agentGroups = useMemo(() => ({
    builtins: agentChoices.filter((choice) => choice.source === 'builtin'),
    presets: agentChoices.filter((choice) => choice.source === 'preset'),
    unknown: agentChoices.filter((choice) => choice.source === 'unknown'),
  }), [agentChoices]);

  // Fresh dialog each time it opens — a new face, empty fields, collapsed Advanced.
  useEffect(() => {
    if (!open) return;
    const nextSeed = Math.floor(Math.random() * 1e9);
    setTab('ghost');
    setSpec(randomPixelSpec(createRng(nextSeed)));
    setGhostSpec(randomGhostSpec(createRng(nextSeed + 17)));
    setImage(null);
    setPersonality(cloneArchetypePersonality('dry-contrarian'));
    setName('');
    setTitle('');
    setDescription('');
    setDraft(emptyBotDraft());
    setScheduleTouched(false);
    setDetectedSchedule(null);
    setAutoSchedule(false);
    setStep('look');
    setIssues([]);
    setError(null);
    setReuseId('');
    setImporting(false);
    setImportError(null);
    void listWorkflows()
      .then(setWorkflows)
      .catch(() => setWorkflows([]));
  }, [open]);

  // Every step starts at the top of the body — never inherit the previous step's scroll.
  useEffect(() => {
    if (!open) return;
    const id = window.requestAnimationFrame(() => scrollRef.current?.scrollTo({ top: 0 }));
    return () => window.cancelAnimationFrame(id);
  }, [step, open]);

  const nameKey = useMemo(() => name.trim().toLowerCase(), [name]);
  const issueFor = (field: DraftIssue['field']) => issues.find((i) => i.field === field);

  const randomize = useCallback(() => {
    const nextSeed = Math.floor(Math.random() * 1e9);
    setSpec(randomPixelSpec(createRng(nextSeed)));
  }, []);

  const onNameChange = (value: string) => {
    setName(value);
  };

  // Read a schedule out of the description ("check my portfolio every 5 minutes")
  // and apply it, unless the operator has already set the schedule by hand.
  const onDescriptionChange = (value: string) => {
    setDescription(value);
    setIssues((prev) => prev.filter((i) => i.field !== 'objective'));
    if (scheduleTouched) return;
    const detected = detectSchedule(value);
    if (detected) {
      setDraft((d) => ({ ...d, ...detected.patch }));
      setDetectedSchedule(detected.summary);
      setAutoSchedule(true);
    } else {
      setDetectedSchedule(null);
      // The phrase that scheduled it is gone — undo the auto-schedule so the bot
      // is not silently left on a cadence the description no longer mentions.
      if (autoSchedule) {
        setDraft((d) => ({ ...d, schedule: 'manual' }));
        setAutoSchedule(false);
      }
    }
  };

  const reuseSource = useMemo(
    () => (reuseId ? bots.find((bot) => bot.id === reuseId) ?? null : null),
    [bots, reuseId],
  );

  // Start from an existing bot: a COPY of its brain, schedule and identity.
  // Nothing links the two afterwards; editing this draft never touches the
  // original, and the original keeps its own schedule.
  const applyReuse = (id: string) => {
    setReuseId(id);
    const source = bots.find((bot) => bot.id === id);
    if (!source) return;
    const base = draftFromBot(source);
    const taken = new Set(existingNames.map((name) => name.trim().toLowerCase()));
    let candidate = `Copy of ${source.name}`.slice(0, 160);
    let suffix = 2;
    while (taken.has(candidate.trim().toLowerCase())) {
      candidate = `Copy of ${source.name} (${suffix})`.slice(0, 160);
      suffix += 1;
    }
    setName(candidate);
    setTitle(source.description ?? '');
    setDescription(source.action.objective ?? source.description ?? '');
    setDraft({
      ...base,
      name: candidate,
      // A copy never inherits another bot's market authority: the trial,
      // consent, tier, live mode and broker connection are per-bot and must be
      // granted again. Strategy, symbols and risk preferences still travel.
      trading: {
        ...base.trading,
        trialId: '',
        consent: null,
        consentPhrase: '',
        tier: 'l0',
        mode: 'shadow',
        dryRun: true,
        connectionId: '',
        autoMode: false,
      },
    });
    setTradingConsent(null);
    setIssues([]);
    // The objective text must not re-detect a schedule over the copied one.
    setScheduleTouched(true);
    setDetectedSchedule(null);
    setAutoSchedule(false);
    // Keep the face, so the copy is recognisable as a sibling.
    const avatarState = useBotAvatarStore.getState();
    const face = avatarState.avatars[id];
    if (face) setSpec(face);
    const ghost = avatarState.ghosts[id];
    if (ghost) setGhostSpec(ghost);
    setTab(avatarState.modes[id] === 'pixel' ? 'character' : 'ghost');
    setImage(avatarState.images[id] ?? null);
    const copiedPersonality = readBotPersonality(source.action.config);
    if (copiedPersonality) setPersonality(copiedPersonality);
  };

  const onUpload = async (file: File | undefined) => {
    if (!file) return;
    try {
      setError(null);
      setImage(await fileToAvatarDataUrl(file));
      setTab('upload');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not read the image.');
    }
  };

  // Import an exported bot as a DRAFT — the same guarantee the sidebar's import
  // makes: a file can bring a configuration, never start an autonomous schedule.
  const importFile = useCallback(async (file: File | undefined) => {
    if (!file || importing) return;
    setImporting(true);
    setImportError(null);
    try {
      const parsed = JSON.parse(await file.text()) as unknown;
      const input = importBotInput(parsed);
      const created = await createAutomation(input);
      onCreated(created);
      onOpenChange(false);
    } catch (err) {
      setImportError(
        err instanceof Error
          ? `${t('bots.importFailed')} ${err.message}`
          : t('bots.importFailed'),
      );
    } finally {
      setImporting(false);
      if (importRef.current) importRef.current.value = '';
    }
  }, [importing, onCreated, onOpenChange, t]);

  const tradingCheck = useMemo(
    () =>
      validateTradingDraft(draft.trading, tradingContext, tradingConsent, {
        requireStrategy: draft.kind === 'strategy',
      }),
    [draft.trading, draft.kind, tradingContext, tradingConsent],
  );

  const create = useCallback(async () => {
    if (saving) return;
    const nextDraft: BotDraft = { ...draft, name: name.trim(), objective: description.trim() };
    // Only enforce the agent id when the live list actually loaded; a network
    // failure must not block saving an unrelated edit.
    const knownAgentIds = agentChoicesError
      ? undefined
      : agentChoices.filter((choice) => choice.source !== 'unknown').map((choice) => choice.id);
    const found = validateDraft(nextDraft, knownAgentIds);
    if (nameKey && existingNames.some((n) => n.trim().toLowerCase() === nameKey)) {
      found.push({ field: 'name', message: t('bots.create.duplicate') });
    }
    const isStrategy = nextDraft.kind === 'strategy';
    // Any enabled agent-trading config travels with the bot; only demo/live
    // needs a broker mandate prepared. Shadow agent trading is a plain config.
    const agentTrading = nextDraft.kind === 'agent' && nextDraft.trading.enabled;
    const needsTradePrepare = isStrategy || (agentTrading && nextDraft.trading.mode !== 'shadow');
    if (needsTradePrepare) {
      for (const issue of tradingCheck.issues) {
        if (issue.severity === 'error') found.push({ field: 'trading', message: issue.message });
      }
    }
    setIssues(found);
    if (found.length) {
      setStep(stepForIssue(found[0].field));
      return;
    }
    // A reused bot that runs on a cadence starts PAUSED: two copies firing at
    // the same minute is a surprise, and the user opted into creating a bot,
    // not into duplicating its schedule.
    const cloneScheduled = Boolean(reuseSource) && buildTrigger(nextDraft).type !== 'manual';
    // A live choice is the operator's grant: the server still checks the typed
    // phrase and an armed connection, but the tier must match the mode we send.
    const authority = buildTradingAuthority(nextDraft.trading);
    if (nextDraft.trading.mode === 'live') authority.tier = 'l2';
    setSaving(true);
    setError(null);
    try {
      let bot = await createAutomation({
        name: nextDraft.name,
        description: title.trim() || undefined,
        // A strategy bot is created as a DRAFT: trading is prepared (trial +
        // mandate + consent) before it is allowed to run. A failure leaves a
        // visible draft instead of a bot that silently never trades.
        state: needsTradePrepare ? 'draft' : cloneScheduled ? 'draft' : 'active',
        trigger: buildTrigger(nextDraft),
        action: isStrategy
          ? {
              type: 'run_strategy' as const,
              objective: nextDraft.objective,
              config: buildTradingAction(nextDraft.trading, nextDraft.objective, tradingConsent)
                .config as unknown as Record<string, unknown>,
              workflowId: null,
              agentId: null,
              workflowInput: {},
              toolName: null,
              toolArgs: {},
              taskTitle: null,
              skillId: null,
              skillVersion: null,
              workspaceRoot: null,
              autonomy: null,
              notificationTemplate: null,
              credentialRef: null,
            }
          : nextDraft.kind === 'workflow'
            ? {
                type: 'execute_workflow',
                objective: nextDraft.objective,
                workflowId: null,
                workflowInput: {},
                config: {
                  graphWorkflowId: nextDraft.workflowId,
                  graphWorkflowName: workflows.find((w) => w.id === nextDraft.workflowId)?.name ?? null,
                },
              }
            : {
                type: 'run_agent', objective: nextDraft.objective, agentId: nextDraft.agentId,
                config: {
                  ...buildModelConfig(nextDraft),
                  personality,
                  // A trading agent carries its mode and reference images into
                  // every chat/scheduled turn (the persona reads them).
                  ...(nextDraft.trading.enabled
                    ? {
                        mode: nextDraft.trading.mode,
                        visuals: nextDraft.trading.visuals,
                        // The same window a strategy bot gets; the dispatcher
                        // gates the agent's scheduled runs on it.
                        session: buildSessionWindow(nextDraft.trading),
                      }
                    : {}),
                },
              },
        executionAuthority: authority,
        ...buildPolicies(nextDraft),
        tags: isStrategy ? ['bot', 'trading'] : ['bot'],
      });

      if (needsTradePrepare) {
        const trading = nextDraft.trading;
        try {
          const prepared = await prepareBotTrading(bot.id, {
            strategyId: isStrategy ? trading.strategyId : "",
            strategyVersion: isStrategy ? trading.strategyVersion : "",
            mode: trading.mode,
            connectionId: trading.connectionId,
            symbols: parseSymbols(trading.symbolsText),
            timeframe: trading.timeframe,
            volume: trading.volume,
            stopLossPoints: trading.stopLossPoints,
            takeProfitPoints: trading.takeProfitPoints,
            maxOrders: trading.maxOrdersPerDay,
            maxMargin: trading.maxMarginPerOrder,
            confirmation: trading.mode === 'shadow' ? '' : trading.consentPhrase,
            session: buildSessionWindow(trading),
          });
          bot = prepared.automation;
          if (!cloneScheduled) {
            bot = await updateAutomation(bot.id, { state: 'active' });
          }
        } catch (err) {
          // The bot exists as a draft; say exactly that. No half-prepared bot is
          // ever activated, and the operator can retry from its panel.
          setAvatar(bot.id, spec);
          setGhost(bot.id, ghostSpec);
          setAvatarMode(bot.id, tab === 'character' ? 'pixel' : 'ghost');
          setAvatarImage(bot.id, image);
          onCreated(bot);
          setError(
            `Bot created as a draft, but trading could not be prepared: ${
              err instanceof Error ? err.message : 'unknown error'
            }. Open it and retry.`,
          );
          return;
        }
      }

      setAvatar(bot.id, spec);
      setGhost(bot.id, ghostSpec);
      setAvatarMode(bot.id, tab === 'character' ? 'pixel' : 'ghost');
      setAvatarImage(bot.id, image);
      onCreated(bot);
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'creation failed');
    } finally {
      setSaving(false);
    }
  }, [saving, draft, name, description, title, nameKey, existingNames, t, spec, ghostSpec, tab, image, workflows, onCreated, onOpenChange, setAvatar, setGhost, setAvatarMode, setAvatarImage, agentChoices, agentChoicesError, reuseSource, tradingCheck, tradingConsent]);

  const stepIndex = WIZARD_STEPS.findIndex((s) => s.id === step);
  const workflowName = workflows.find((w) => w.id === draft.workflowId)?.name;
  const goNext = () => {
    const next = WIZARD_STEPS[stepIndex + 1];
    if (next) setStep(next.id);
  };
  const goBack = () => {
    const prev = WIZARD_STEPS[stepIndex - 1];
    if (prev) setStep(prev.id);
  };
  const changeSchedule = (patch: Partial<BotDraft>) => {
    setScheduleTouched(true);
    setDetectedSchedule(null);
    setAutoSchedule(false);
    setDraft((d) => ({ ...d, ...patch }));
    setIssues((prev) => prev.filter((i) => i.field !== 'schedule' && i.field !== 'cron' && i.field !== 'runAt' && i.field !== 'intervalValue'));
  };

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!saving) onOpenChange(next); }}>
      <DialogContent
        showCloseButton={false}
        className="glass-card-strong flex max-h-[92vh] w-[95vw] flex-col gap-0 overflow-hidden rounded-2xl border border-white/15 p-0 dark:border-white/10 sm:max-w-5xl"
      >
        <DialogHeader className="relative shrink-0 px-5 pb-2 pr-12 pt-4">
          <DialogTitle>{t('bots.dialog.title')}</DialogTitle>
          <DialogDescription>{t('bots.dialog.subtitle')}</DialogDescription>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="Close"
            onClick={() => onOpenChange(false)}
            className="absolute top-3 right-3 z-20 cursor-pointer"
          >
            <XIcon />
          </Button>
        </DialogHeader>

        {/* Guided step bar — every step is reachable; Create validates and jumps. */}
        <div className="flex shrink-0 items-center px-5 pb-3.5">
          {WIZARD_STEPS.map((s, idx) => {
            const active = s.id === step;
            const done = idx < stepIndex;
            return (
              <div key={s.id} className="flex min-w-0 flex-1 items-center last:flex-none">
                <button
                  type="button"
                  onClick={() => setStep(s.id)}
                  aria-current={active ? 'step' : undefined}
                  className={cn(
                    'inline-flex shrink-0 cursor-pointer items-center gap-1.5 text-[10.5px] transition-colors',
                    active ? 'text-foreground' : done ? 'text-muted-foreground' : 'text-muted-foreground/60 hover:text-muted-foreground',
                  )}
                >
                  <span
                    className={cn(
                      'flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full border font-mono text-[9px]',
                      active
                        ? 'border-white/30 bg-white/10 text-foreground'
                        : done
                          ? 'border-white/20 bg-white/[0.05] text-foreground/80'
                          : 'border-white/10 text-muted-foreground/60',
                    )}
                  >
                    {done ? <Check size={10} /> : idx + 1}
                  </span>
                  <span className="truncate">{s.label}</span>
                </button>
                {idx < WIZARD_STEPS.length - 1 && <span className="mx-2 h-px min-w-2 flex-1 bg-white/[0.07]" />}
              </div>
            );
          })}
        </div>

        <div ref={scrollRef} className="bots-dialog-scroll min-h-0 flex-1 overflow-y-auto px-5 pb-4">
          <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_264px]">
            <div className="min-w-0">
              {step === 'look' && (
                <div className="flex flex-col gap-3.5">
                  <StepIntro
                    kicker="Step 1 of 5"
                    title="Choose how it looks"
                    sub="Create a living ghost, a pixel portrait or upload a photo. Every control from the full studio is here."
                  />

                  <div className="glass-card-subtle flex flex-col gap-2 rounded-xl p-2.5">
                    <div className="flex flex-wrap items-center gap-2">
                      {bots.length > 0 && (
                        <select
                          value={reuseId}
                          aria-label="Start from an existing bot"
                          onChange={(event) => {
                            if (event.target.value) applyReuse(event.target.value);
                            else setReuseId('');
                          }}
                          className="h-8 min-w-0 flex-1 rounded-lg border border-input bg-transparent px-2.5 text-[11px] outline-none focus-visible:border-ring"
                        >
                          <option value="">Start from · Blank bot</option>
                          {bots.map((bot) => (
                            <option key={bot.id} value={bot.id}>
                              {bot.name}
                              {bot.action.type === 'execute_workflow' ? ' · workflow' : ' · agent'}
                            </option>
                          ))}
                        </select>
                      )}
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-8 shrink-0 cursor-pointer gap-1.5 text-[11px]"
                        disabled={importing || saving}
                        onClick={() => importRef.current?.click()}
                      >
                        {importing ? <Loader2 size={13} className="animate-spin" /> : <Upload size={13} />}
                        {importing ? t('bots.importing') : t('bots.import')}
                      </Button>
                    </div>
                    {reuseSource && (
                      <p className="text-[10.5px] leading-relaxed text-muted-foreground">
                        Copies its brain, objective{reuseSource.trigger.type !== 'manual' ? ', schedule (created paused)' : ''} and face.
                        The original keeps its own schedule; editing this copy never changes it.
                      </p>
                    )}
                    {importError && <p className="text-[10.5px] text-rose-300">{importError}</p>}
                    <input
                      ref={importRef}
                      type="file"
                      accept="application/json,.json"
                      className="hidden"
                      onChange={(event) => void importFile(event.target.files?.[0])}
                    />
                  </div>

                  <div role="tablist" className="grid grid-cols-3 gap-1 rounded-xl glass-card-subtle p-1">
                    {TABS.map(({ id, labelKey, label }) => (
                      <button
                        key={id}
                        type="button"
                        role="tab"
                        aria-selected={tab === id}
                        onClick={() => setTab(id)}
                        className={cn(
                          'cursor-pointer rounded-lg py-1.5 text-[11px] font-medium transition-colors',
                          tab === id ? 'bg-white/[0.09] text-foreground' : 'text-muted-foreground hover:text-foreground',
                        )}
                      >
                        {label ?? t(labelKey as never)}
                      </button>
                    ))}
                  </div>

                  {tab === 'upload' ? (
                    <div className="flex flex-col gap-2.5">
                      <button
                        type="button"
                        onClick={() => fileRef.current?.click()}
                        className="glass-card-subtle flex w-full cursor-pointer flex-col items-center gap-1.5 rounded-xl px-4 py-8 text-xs text-muted-foreground hover:bg-white/[0.05] hover:text-foreground"
                      >
                        <ImagePlus size={20} />
                        {t('bots.dialog.uploadHint')}
                        <span className="font-semibold text-foreground">{t('bots.dialog.chooseFile')}</span>
                      </button>
                      {image && (
                        <div className="glass-card-subtle flex items-center justify-between gap-2 rounded-xl px-3 py-2">
                          <span className="flex items-center gap-2 text-xs">
                            <img src={image} alt="" className="h-7 w-7 rounded-md object-cover" />
                            {t('bots.dialog.uploaded')}
                          </span>
                          <button
                            type="button"
                            onClick={() => setImage(null)}
                            className="cursor-pointer text-xs text-muted-foreground hover:text-foreground"
                          >
                            {t('bots.dialog.removeImage')}
                          </button>
                        </div>
                      )}
                    </div>
                  ) : tab === 'ghost' ? (
                    <GhostCustomizer
                      spec={ghostSpec}
                      onChange={setGhostSpec}
                      onRandomize={() => setGhostSpec(randomGhostSpec(createRng()))}
                      onReset={() => setGhostSpec({ ...DEFAULT_GHOST_SPEC })}
                    />
                  ) : (
                    <PixelCustomizer
                      spec={spec}
                      onChange={setSpec}
                      onRandomize={randomize}
                      onReset={() => setSpec({ ...DEFAULT_PIXEL_SPEC })}
                      onDone={() => setStep('identity')}
                    />
                  )}

                  <input
                    ref={fileRef}
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={(e) => { void onUpload(e.target.files?.[0]); e.target.value = ''; }}
                  />
                </div>
              )}

              {step === 'identity' && (
                <div className="flex flex-col gap-3.5">
                  <StepIntro
                    kicker="Step 2 of 5"
                    title="Who is this bot?"
                    sub="Name it and describe what it should do. Clear descriptions make scheduled runs more reliable."
                  />
                  <div className="glass-card-subtle flex flex-col gap-3 rounded-xl p-3.5">
                    <div className="grid gap-3 sm:grid-cols-2">
                      <Field label={`${t('bots.dialog.name')} *`} htmlFor="new-bot-name">
                        <Input
                          id="new-bot-name"
                          value={name}
                          onChange={(e) => onNameChange(e.target.value)}
                          placeholder={t('bots.dialog.namePlaceholder')}
                          autoFocus
                          className="border-0 bg-white/[0.035] focus-visible:border-transparent focus-visible:ring-0"
                        />
                        <FieldError issue={issueFor('name')} />
                      </Field>
                      <Field label={t('bots.dialog.titleField')} htmlFor="new-bot-title">
                        <Input
                          id="new-bot-title"
                          value={title}
                          onChange={(e) => setTitle(e.target.value)}
                          placeholder={t('bots.dialog.titlePlaceholder')}
                          className="border-0 bg-white/[0.035] focus-visible:border-transparent focus-visible:ring-0"
                        />
                      </Field>
                    </div>
                    <Field label={`${t('bots.dialog.description')} *`} htmlFor="new-bot-description">
                      <textarea
                        id="new-bot-description"
                        value={description}
                        onChange={(e) => onDescriptionChange(e.target.value)}
                        rows={4}
                        placeholder={t('bots.dialog.descriptionPlaceholder')}
                        className="min-h-20 w-full resize-none rounded-lg border-0 bg-white/[0.035] px-2.5 py-2 text-sm outline-none placeholder:text-muted-foreground focus-visible:border-transparent focus-visible:ring-0 dark:bg-white/[0.035]"
                      />
                      <FieldError issue={issueFor('objective')} />
                      {detectedSchedule && !scheduleTouched && (
                        <p className="mt-1 flex items-center gap-1.5 text-[11px] text-muted-foreground">
                          <CalendarClock size={11} className="shrink-0" />
                          {t('bots.schedule')}: {detectedSchedule}
                        </p>
                      )}
                    </Field>
                  </div>
                </div>
              )}

              {step === 'brain' && (
                <div className="flex flex-col gap-3.5">
                  <StepIntro
                    kicker="Step 3 of 5"
                    title="How should this bot think?"
                    sub="Pick the engine that powers its runs. You can change this later in Settings."
                  />

                  <div className="grid gap-2">
                    {BRAIN_OPTIONS.map((option) => {
                      const active = draft.kind === option.kind;
                      const Icon = option.icon;
                      return (
                        <button
                          key={option.kind}
                          type="button"
                          onClick={() => {
                            if (option.kind === 'strategy') {
                              setDraft((d) => ({ ...d, kind: 'strategy', trading: { ...d.trading, enabled: true } }));
                            } else {
                              setDraft((d) => ({ ...d, kind: option.kind }));
                            }
                            setIssues((prev) => prev.filter((issue) => issue.field !== 'workflowId' && issue.field !== 'agentId' && issue.field !== 'trading'));
                          }}
                          aria-pressed={active}
                          className={cn(
                            'flex cursor-pointer items-start gap-2.5 rounded-xl p-3 text-left transition-colors',
                            active ? 'bg-white/[0.075]' : 'bg-white/[0.025] hover:bg-white/[0.045]',
                          )}
                        >
                          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-white/[0.05] text-foreground/80">
                            <Icon size={15} />
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="flex items-center gap-1.5 text-[11.5px] font-medium text-foreground">
                              {option.title}
                              {active && <Check size={13} className="text-foreground" />}
                            </span>
                            <span className="mt-0.5 block text-[10px] leading-snug text-muted-foreground">{option.desc}</span>
                          </span>
                        </button>
                      );
                    })}
                  </div>

                  {draft.kind === 'workflow' && (
                    <div className="glass-card-subtle flex flex-col gap-2 rounded-xl p-3">
                      <div className="text-[10.5px] font-medium text-muted-foreground">Saved workflow</div>
                      <select
                        value={draft.workflowId}
                        aria-label="Saved workflow"
                        onChange={(event) => {
                          const workflowId = event.target.value;
                          setDraft((d) => ({ ...d, workflowId }));
                          setIssues((prev) => prev.filter((issue) => issue.field !== 'workflowId'));
                        }}
                        className="h-9 w-full rounded-lg border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:border-ring"
                      >
                        <option value="">Choose a saved workflow…</option>
                        {workflows.map((workflow) => (
                          <option key={workflow.id} value={workflow.id}>
                            {workflow.name} (v{workflow.currentVersion})
                          </option>
                        ))}
                      </select>
                      <p className="text-[10.5px] leading-relaxed text-muted-foreground">
                        Each chat message is passed to the workflow as its trigger input. Scheduled runs use the
                        objective as the input. Workflow bots answer from the graph&apos;s terminal output.
                      </p>
                      <FieldError issue={issueFor('workflowId')} />
                    </div>
                  )}

                  {draft.kind === 'strategy' && (
                    <TradingSetupPanel
                      draft={draft.trading}
                      consent={tradingConsent}
                      issues={tradingCheck.issues}
                      disabled={saving}
                      onChange={(patch) =>
                        setDraft((d) => ({
                          ...d,
                          trading: { ...d.trading, ...patch, enabled: true },
                        }))
                      }
                      onConsent={setTradingConsent}
                      onContext={setTradingContext}
                    />
                  )}

                  {draft.kind === 'agent' && (
                    <div className="glass-card-subtle flex flex-col gap-3 rounded-xl p-3">
                      <div>
                        <div className="mb-1 text-[10.5px] font-medium text-muted-foreground">{t('bots.create.agent')}</div>
                        <Select
                          value={draft.agentId}
                          onValueChange={(v) => {
                            setDraft((d) => ({ ...d, agentId: v ?? d.agentId }));
                            setIssues((prev) => prev.filter((i) => i.field !== 'agentId'));
                          }}
                        >
                          <SelectTrigger className="w-full">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {agentGroups.builtins.length > 0 && (
                              <SelectGroup>
                                <SelectLabel>Built-in</SelectLabel>
                                {agentGroups.builtins.map((choice) => (
                                  <SelectItem key={choice.id} value={choice.id}>{choice.label}</SelectItem>
                                ))}
                              </SelectGroup>
                            )}
                            {agentGroups.presets.length > 0 && (
                              <SelectGroup>
                                <SelectLabel>Your presets</SelectLabel>
                                {agentGroups.presets.map((choice) => (
                                  <SelectItem key={choice.id} value={choice.id}>
                                    {choice.label}
                                    {choice.archived ? ' (archived)' : ''}
                                  </SelectItem>
                                ))}
                              </SelectGroup>
                            )}
                            {agentGroups.unknown.length > 0 && (
                              <SelectGroup>
                                <SelectLabel>Not found</SelectLabel>
                                {agentGroups.unknown.map((choice) => (
                                  <SelectItem key={choice.id} value={choice.id}>{choice.label}</SelectItem>
                                ))}
                              </SelectGroup>
                            )}
                          </SelectContent>
                        </Select>
                        {agentChoicesLoading && (
                          <p className="mt-1 text-[10px] text-muted-foreground">Loading agents…</p>
                        )}
                        {agentChoicesError && (
                          <p className="mt-1 text-[10px] text-amber-300">{agentChoicesError}</p>
                        )}
                        <FieldError issue={issueFor('agentId')} />
                      </div>
                      <BotModelPicker
                        provider={draft.modelProvider}
                        model={draft.model}
                        onChange={(patch) => setDraft((d) => ({ ...d, ...patch }))}
                      />
                      <div className="rounded-lg bg-white/[0.03] p-2.5">
                        <label className="flex items-center justify-between gap-2 text-[11px] font-semibold">
                          Let this agent trade
                          <input
                            type="checkbox"
                            checked={draft.trading.enabled}
                            onChange={(event) =>
                              setDraft((d) => ({
                                ...d,
                                trading: {
                                  ...d.trading,
                                  enabled: event.target.checked,
                                  mode:
                                    event.target.checked && d.trading.mode === 'shadow'
                                      ? 'demo'
                                      : d.trading.mode,
                                },
                              }))
                            }
                          />
                        </label>
                        <p className="mt-1 text-[10.5px] leading-relaxed text-muted-foreground">
                          At L0 the agent proposes orders for your approval. L1 fills a demo account; L2 may fill
                          live under a bot-pinned mandate. The setup below grants that authority once.
                        </p>
                      </div>
                      {draft.trading.enabled && (
                        <TradingSetupPanel
                          draft={draft.trading}
                          consent={tradingConsent}
                          issues={tradingCheck.issues}
                          disabled={saving}
                          brain="agent"
                          onChange={(patch) =>
                            setDraft((d) => ({
                              ...d,
                              trading: { ...d.trading, ...patch, enabled: true },
                            }))
                          }
                          onConsent={setTradingConsent}
                          onContext={setTradingContext}
                        />
                      )}
                      <FieldError issue={issueFor('trading')} />
                    </div>
                  )}
                </div>
              )}

              {step === 'voice' && (
                <div className="flex flex-col gap-3.5">
                  <StepIntro
                    kicker="Step 4 of 5"
                    title="Give it a voice"
                    sub="Pick an archetype, then fine-tune tone, format and group-room role. Nothing is saved until you create the bot."
                  />
                  <div className="glass-card-subtle rounded-xl p-3">
                    <PersonalityEditor
                      value={personality}
                      onChange={setPersonality}
                      investorLikenessId={tab === 'character' ? spec.likenessId : undefined}
                    />
                  </div>
                </div>
              )}

              {step === 'schedule' && (
                <div className="flex flex-col gap-3.5">
                  <StepIntro
                    kicker="Step 5 of 5"
                    title="When should it run?"
                    sub="Choose any trigger the engine supports, tune the timezone and run behaviour, then create the bot."
                  />
                  {detectedSchedule && !scheduleTouched && (
                    <div className="flex items-center gap-2 rounded-xl bg-white/[0.03] px-3 py-2 text-[10.5px] text-muted-foreground">
                      <CalendarClock size={12} className="shrink-0" />
                      Detected from the description: <span className="text-foreground/80">{detectedSchedule}</span>
                    </div>
                  )}
                  <div className="glass-card-subtle rounded-xl p-3.5">
                    <SectionLabel n="01" title={t('bots.dialog.schedule')} />
                    <ScheduleEditor draft={draft} onChange={changeSchedule} />
                    <FieldError issue={issueFor('schedule') ?? issueFor('cron') ?? issueFor('runAt') ?? issueFor('intervalValue')} />
                  </div>
                  <div className="glass-card-subtle rounded-xl p-3.5">
                    <SectionLabel n="02" title={t('bots.behaviour.title')} />
                    <RunBehaviourEditor
                      draft={draft}
                      onChange={(patch) => setDraft((d) => ({ ...d, ...patch }))}
                    />
                  </div>
                </div>
              )}
            </div>

            <div className="lg:sticky lg:top-0">
              <CreateBotPreview
                tab={tab}
                ghostSpec={ghostSpec}
                spec={spec}
                image={image}
                name={name}
                title={title}
                description={description}
                draft={draft}
                personality={personality}
                workflowName={workflowName}
              />
            </div>
          </div>

          {error && (
            <div className="mt-3 rounded-lg border border-rose-500/30 bg-rose-500/5 px-3 py-2 text-xs text-rose-300">
              {error}
            </div>
          )}
        </div>

        <DialogFooter className="mx-0 mb-0 flex shrink-0 items-center justify-between gap-2 rounded-b-2xl border-t border-white/[0.07] bg-white/[0.02] px-5 py-3">
          <div className="flex min-w-[72px]">
            {stepIndex > 0 && (
              <Button type="button" variant="ghost" size="sm" className="cursor-pointer gap-1.5" onClick={goBack} disabled={saving}>
                <ArrowLeft size={13} /> Back
              </Button>
            )}
          </div>
          <span className="font-mono text-[10px] text-muted-foreground/70">
            Step {stepIndex + 1} of {WIZARD_STEPS.length}
          </span>
          <div className="flex items-center gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={() => onOpenChange(false)} disabled={saving}>
              {t('bots.dialog.cancel')}
            </Button>
            {stepIndex < WIZARD_STEPS.length - 1 ? (
              <Button type="button" size="sm" className="cursor-pointer gap-1.5" onClick={goNext}>
                Next · {WIZARD_STEPS[stepIndex + 1].label}
                <ArrowRight size={13} />
              </Button>
            ) : (
              <Button
                type="button"
                size="sm"
                className="cursor-pointer gap-1.5"
                onClick={() => void create()}
                disabled={saving}
              >
                {saving ? t('bots.dialog.creating') : (
                  <>
                    <Bot size={14} /> {t('bots.dialog.create')}
                  </>
                )}
              </Button>
            )}
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function StepIntro({ kicker, title, sub }: { kicker: string; title: string; sub: string }) {
  return (
    <div>
      <div className="mb-1 font-mono text-[9.5px] text-muted-foreground/70">{kicker}</div>
      <h3 className="text-sm font-semibold text-foreground">{title}</h3>
      <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">{sub}</p>
    </div>
  );
}

function SectionLabel({ n, title }: { n: string; title: string }) {
  return (
    <div className="mb-2 flex items-center gap-2 text-[10.5px] font-semibold text-foreground/90">
      <span className="font-mono text-[9.5px] font-normal text-muted-foreground/70">{n}</span>
      {title}
      <span className="h-px flex-1 bg-white/[0.07]" />
    </div>
  );
}

function Field({ label, htmlFor, children }: { label: string; htmlFor: string; children: React.ReactNode }) {
  return (
    <div>
      <label htmlFor={htmlFor} className="mb-1 block text-xs font-medium text-muted-foreground">
        {label}
      </label>
      {children}
    </div>
  );
}

function FieldError({ issue }: { issue?: DraftIssue }) {
  if (!issue) return null;
  return <p className="mt-1 text-xs text-rose-300">{issue.message}</p>;
}
