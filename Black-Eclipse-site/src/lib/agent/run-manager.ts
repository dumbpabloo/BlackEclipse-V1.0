// ── Conversation-scoped run manager ─────────────────────────────────────────
//
// The chat used to own exactly one `useAgentRun` instance, so starting a second
// conversation was impossible while the first was still streaming. The manager
// owns the streams instead: one run per conversation, many conversations at
// once. It lives outside React so a run survives unmounting/switching the chat
// surface, and every stream writes to the conversation that started it.
//
// It is deliberately NOT a second agent backend: it drives the same
// `getAgentProvider().chat` transport, the same typed events and the same
// recovery endpoints the hook used.

'use client';

import { mergeAnalysisResult } from './analysis-merge';
import {
  attachRunStream,
  ChatRequestError,
  forgetActiveRun,
  getRunSnapshot,
  loadActiveRun,
  recoverRun,
  rememberActiveRun,
  getAgentProvider,
} from './registry';
import type { ChatMessage } from './types';
import type { HarnessUiEvent } from './events';
import type { AssistantTurn, PendingApproval, PendingClarification } from './response-model';
import { emptyTurn } from './response-model';
import { reduceUiTurnEvent } from '@/lib/ui-runtime';
import { mergeCapabilityBuild, type CapabilityBuildView } from '@/lib/harness/capability-types';
import { endActivity, initialActivityState, startActivity } from './activity-reducer';
import {
  applyDelegationEvent,
  dropProvisionalDelegation,
  startProvisionalDelegation,
} from './delegation-reducer';
import { ALERT_NOTIFY_EVENT } from '@/lib/alerts/browser-notifier';
import {
  postApprovalDecision,
  postClarificationAnswer,
  type ApprovalDecisionResult,
} from '@/lib/harness/approval-client';
import { beginDesktopActivity } from '@/lib/desktop/activity';
import { isViewerFocused } from '@/lib/notifications/focus';
import { useNotificationsStore } from '@/lib/notifications/store';
import { getUiFocus } from '@/lib/ui-engineering/ui-focus';
import { bindRunChat, unbindRunChat, setFocusedChat } from './run-focus';
import { openReportsForRun } from '@/lib/artifacts/report-open';
import type { ActivityState } from './activity-reducer';
import {
  PENDING_RUN,
  currentTabId,
  getSharedRun,
  putSharedRun,
  publishTabEvent,
  removeSharedRun,
  subscribeTabEvents,
  withChatStartLock,
  type SharedRun,
  type TabEvent,
} from './tab-coordinator';

/** The key used before a conversation id exists (a brand-new chat). */
const NEW_CHAT = '__new__';

export interface StartRunArgs {
  /** Conversation turns BEFORE the new user message (role + content). */
  history: { role: 'user' | 'assistant'; content: string }[];
  /** The new user prompt. */
  userText: string;
  /** Workspace/session id, so the run's output is persisted server-side. */
  chatId?: string;
  /** The composer's model choice for this turn (overrides the saved model). */
  model?: string;
  /** The composer's per-question reasoning-effort override. */
  reasoningEffort?: import('./reasoning').ReasoningLevel;
  /** The composer's per-session presentation modes. */
  planMode?: import('./plan-mode').PlanMode;
  quantMode?: import('./quant-mode').QuantMode;
  choicesMode?: import('./choices-mode').ChoicesMode;
  /** This turn's challenge stance: balanced / red_team / direct. */
  challengeStance?: import('./challenge-stance').ChallengeStance;
  /** This turn's YOLO-mode preference: auto-approve routine single-use approvals. */
  yoloMode?: import('./yolo-mode').YoloMode;
  /**
   * Continue this existing (failed) run from its checkpoint instead of starting
   * a new run. Used by Retry so a timeout resumes the work already done.
   */
  resumeRunId?: string;
  /** Per-run turn sink. Called even when the conversation is not on screen. */
  onTurn?: (turn: AssistantTurn) => void;
  /** Fired once the run reaches a terminal state. */
  onDone?: (turn: AssistantTurn) => void;
}

export interface RunSnapshot {
  chatId: string | null;
  turn: AssistantTurn;
  active: boolean;
  runId: string | null;
}

interface LiveRun {
  chatId: string;
  controller: AbortController;
  turn: AssistantTurn;
  activityState: ActivityState;
  snapshot: RunSnapshot;
  active: boolean;
  runId: string | null;
  onTurn?: (turn: AssistantTurn) => void;
  onDone?: (turn: AssistantTurn) => void;
  raf: number | null;
  releaseActivity: (() => void) | null;
  /** An owner starts the run; a follower only watches the shared run. */
  owner: boolean;
  /**
   * Whether THIS run started in YOLO mode. Fixed at start so toggling `/yolo`
   * mid-run never hides an approval the runtime is actually waiting on.
   */
  yoloMode: boolean;
  lastBroadcastAt?: number;
  /**
   * The next non-empty delta begins a NEW model step, so it needs a paragraph
   * break before it. Every step streams its own narration; without this the
   * last sentence of one step welds onto the first of the next
   * ("…in one pass.Now I'll create…").
   */
  stepBreak?: boolean;
  resolve?: (turn: AssistantTurn) => void;
  followerTimer?: ReturnType<typeof setInterval> | null;
}

const EMPTY_TURN = emptyTurn();
const EMPTY_SNAPSHOT: RunSnapshot = {
  chatId: null,
  turn: EMPTY_TURN,
  active: false,
  runId: null,
};

type Listener = () => void;

function keyFor(chatId: string | null | undefined, tabId = ''): string {
  if (chatId && chatId.length > 0) return chatId;
  // A brand-new, unsaved chat has no id yet. It must still be unique PER TAB:
  // one shared '__new__' key made a second tab's fresh chat attach to the first
  // tab's run (and believe it was busy), so only one of them ever ran.
  return tabId ? `${NEW_CHAT}:${tabId}` : NEW_CHAT;
}

/**
 * Whether the runtime auto-approves this approval request in YOLO mode. Kept in
 * lockstep with `mcp/approvals.py::_yolo_auto_approvable`: money guardrails
 * (typed confirmation / challenge) and critical-risk requests are never
 * auto-approved, so their cards must still surface.
 */
function isYoloAutoApproved(approval: PendingApproval): boolean {
  if (approval.kind === 'money_guardrail' || approval.kind === 'clarification') return false;
  if (approval.challenge) return false;
  if ((approval.risk ?? '').toLowerCase() === 'critical') return false;
  return true;
}

function announceCompletedRun(
  text: string,
  runId: string | null,
  chatId: string,
  focusedChatId: string | null,
): void {
  if (typeof window === 'undefined') return;
  const watchingThisChat =
    useNotificationsStore.getState().activeTab === 'chat' && focusedChatId === chatId;
  if (watchingThisChat && isViewerFocused()) return;
  const body = text.trim();
  if (!body) return;
  window.dispatchEvent(
    new CustomEvent(ALERT_NOTIFY_EVENT, {
      detail: {
        id: runId ? `run-done:${runId}` : undefined,
        title: 'Reply ready',
        body: body.length > 140 ? `${body.slice(0, 140)}…` : body,
        tab: 'chat',
        kind: 'agent',
        sound: 'taskdone',
      },
    }),
  );
}

class RunManager {
  private runs = new Map<string, LiveRun>();
  private listeners = new Set<Listener>();
  private chatListeners = new Map<string, Set<Listener>>();
  private lifecycleListeners = new Set<Listener>();
  private focusedChatId: string | null = null;
  private readonly tabId = currentTabId();

  constructor() {
    // Same-origin follower updates. A snapshot is broadcast by the owner; a
    // follower applies it without ever starting a second run.
    subscribeTabEvents((event) => this.onTabEvent(event));
  }

  subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Subscribe to updates for ONE conversation only (avoids waking other split panes). */
  subscribeChat = (chatId: string | null | undefined, listener: Listener): (() => void) => {
    const key = keyFor(chatId, this.tabId);
    let set = this.chatListeners.get(key);
    if (!set) {
      set = new Set();
      this.chatListeners.set(key, set);
    }
    set.add(listener);
    return () => {
      const current = this.chatListeners.get(key);
      if (!current) return;
      current.delete(listener);
      if (current.size === 0) this.chatListeners.delete(key);
    };
  };

  /** Subscribes to start/finish only (never to token deltas). */
  subscribeLifecycle = (listener: Listener): (() => void) => {
    this.lifecycleListeners.add(listener);
    return () => this.lifecycleListeners.delete(listener);
  };

  /** Stable key of conversations with a live run, for sidebar indicators. */
  getActiveKey = (): string =>
    [...this.runs.values()]
      .filter((run) => run.active && run.chatId !== NEW_CHAT)
      .map((run) => run.chatId)
      .sort()
      .join('|');

  private notifyLifecycle(): void {
    for (const listener of this.lifecycleListeners) {
      try {
        listener();
      } catch {
        /* a broken subscriber must not stop the others */
      }
    }
  }

  /** Stable snapshot for `useSyncExternalStore`. */
  get(chatId: string | null | undefined): RunSnapshot {
    const run = this.runs.get(keyFor(chatId, this.tabId));
    return run ? run.snapshot : EMPTY_SNAPSHOT;
  }

  hasActive(chatId: string | null | undefined): boolean {
    const run = this.runs.get(keyFor(chatId, this.tabId));
    return Boolean(run?.active);
  }

  /** Busy locally OR by another tab. Queue drains must respect both. */
  isBusy(chatId: string | null | undefined): boolean {
    if (this.hasActive(chatId)) return true;
    const shared = getSharedRun(chatId);
    return Boolean(shared && shared.ownerTabId !== this.tabId);
  }

  /** Tell the Agent Workspace which conversation's run it should project. */
  focus(chatId: string | null | undefined): void {
    if (!chatId) return;
    this.focusedChatId = chatId;
    setFocusedChat(chatId);
    const shared = getSharedRun(chatId);
    if (shared && shared.ownerTabId !== this.tabId && shared.runId !== PENDING_RUN) {
      void this.attach(chatId, shared.runId, undefined, undefined);
    }
  }

  /** Every conversation currently streaming — used for sidebar indicators. */
  activeChatIds(): string[] {
    return [...this.runs.values()].filter((run) => run.active).map((run) => run.chatId);
  }

  private notify(chatId?: string | null): void {
    if (chatId !== undefined) {
      const key = keyFor(chatId, this.tabId);
      const scoped = this.chatListeners.get(key);
      if (scoped) {
        for (const listener of scoped) {
          try {
            listener();
          } catch {
            /* a broken subscriber must not stop the others */
          }
        }
      }
    } else {
      for (const scoped of this.chatListeners.values()) {
        for (const listener of scoped) {
          try {
            listener();
          } catch {
            /* a broken subscriber must not stop the others */
          }
        }
      }
    }
    for (const listener of this.listeners) {
      try {
        listener();
      } catch {
        /* a broken subscriber must not stop the others */
      }
    }
  }

  private setSnapshot(run: LiveRun): void {
    run.snapshot = {
      chatId: run.chatId,
      turn: run.turn,
      active: run.active,
      runId: run.runId,
    };
  }

  private broadcastSnapshot(run: LiveRun, immediate = false): void {
    if (!run.owner || !run.runId) return;
    const now = Date.now();
    if (!immediate && now - (run.lastBroadcastAt ?? 0) < 180) return;
    run.lastBroadcastAt = now;
    if (run.active) {
      putSharedRun({
        chatId: run.chatId,
        runId: run.runId,
        ownerTabId: this.tabId,
        at: now,
        status: run.turn.status,
      });
    } else {
      removeSharedRun(run.chatId, run.runId);
    }
    publishTabEvent({
      type: 'run.snapshot',
      chatId: run.chatId,
      runId: run.runId,
      ownerTabId: this.tabId,
      turn: run.turn,
    });
  }

  private publish(run: LiveRun, immediate: boolean): void {
    const emit = () => {
      run.raf = null;
      this.setSnapshot(run);
      this.notify(run.chatId);
      this.broadcastSnapshot(run, immediate);
      run.onTurn?.(run.turn);
    };
    if (immediate) {
      if (run.raf != null) {
        cancelAnimationFrame(run.raf);
        run.raf = null;
      }
      emit();
      return;
    }
    if (run.raf == null) {
      run.raf = requestAnimationFrame(emit);
    }
  }

  private emit(run: LiveRun, immediate: boolean): void {
    if (typeof requestAnimationFrame === 'undefined') {
      this.setSnapshot(run);
      this.notify(run.chatId);
      this.broadcastSnapshot(run, immediate);
      run.onTurn?.(run.turn);
      return;
    }
    this.publish(run, immediate);
  }

  private applyEvent(run: LiveRun, event: HarnessUiEvent): void {
    const t = run.turn;
    switch (event.kind) {
      case 'status': {
        t.status = event.status;
        // A new model step (planning) or a tool boundary ends the current text
        // run. The next delta then starts a fresh paragraph.
        if (event.status === 'planning' && t.text.trim()) run.stepBreak = true;
        this.emit(run, true);
        break;
      }
      case 'delta': {
        if (t.status !== 'streaming') t.status = 'streaming';
        t.statusNote = undefined;
        if (run.stepBreak) {
          run.stepBreak = false;
          if (event.text.trim() && t.text.trim() && !t.text.endsWith('\n')) {
            t.text += '\n\n';
          }
        }
        t.text += event.text;
        this.emit(run, false);
        break;
      }
      case 'notice': {
        t.statusNote = event.text;
        this.emit(run, true);
        break;
      }
      case 'activity_start': {
        startActivity(run.activityState, event.item);
        t.activities = [...run.activityState.activities];
        // A wait/retry notice describes the PREVIOUS model call; once a tool
        // starts running (or an informational activity arrives) it is stale.
        t.statusNote = undefined;
        if (event.item.status === 'running' && t.status !== 'awaiting_approval') {
          t.status = 'tool_running';
        }
        if (t.text.trim()) run.stepBreak = true;
        if (event.item.name === 'delegate') {
          t.delegations = startProvisionalDelegation(t.delegations ?? [], event.item.id);
        }
        this.emit(run, true);
        break;
      }
      case 'activity_end': {
        if (event.name === 'delegate') {
          t.delegations = dropProvisionalDelegation(t.delegations ?? []);
        }
        endActivity(run.activityState, {
          id: event.id,
          name: event.name,
          status: event.status,
          durationMs: event.durationMs,
          code: event.code,
          summary: event.summary,
          card: event.card,
        });
        t.activities = [...run.activityState.activities];
        if (t.text.trim()) run.stepBreak = true;
        if (event.name === 'eclipse_report' && run.runId) void openReportsForRun(run.runId);
        this.emit(run, true);
        break;
      }
      case 'changes': {
        const byPath = new Map(t.changes.map((c) => [c.path, c] as const));
        for (const item of event.items) {
          const previous = byPath.get(item.path);
          const toolCallIds = [
            ...(previous?.toolCallIds ?? []),
            ...(item.toolCallIds ?? []),
          ].filter((id, index, all) => Boolean(id) && all.indexOf(id) === index);
          byPath.set(item.path, {
            ...item,
            ...(toolCallIds.length > 0 ? { toolCallIds } : {}),
            edits: previous ? (previous.edits ?? 1) + 1 : 1,
          });
        }
        t.changes = [...byPath.values()];
        this.emit(run, true);
        break;
      }
      case 'final': {
        t.delegations = dropProvisionalDelegation(t.delegations ?? []);
        if (event.output) t.finalText = event.output;
        if (event.research) t.research = event.research;
        if (event.memory) t.memory = event.memory;
        if (event.runId) t.runId = event.runId;
        if (event.model) t.model = { model: event.model, provider: event.provider ?? null };
        if (event.codeVerification) t.codeVerification = event.codeVerification;
        if (event.autonomy !== undefined) t.autonomy = event.autonomy;
        if (event.capability) t.capability = event.capability;
        if (event.vision) t.vision = event.vision;
        if (event.documents) t.documents = event.documents;
        if (event.images) t.images = event.images;
        if (event.video) t.video = event.video;
        if (event.ui) t.ui = event.ui;
        if (event.goalId) t.goalId = event.goalId;
        t.pendingApproval = undefined;
        t.pendingClarification = undefined;
        t.statusNote = undefined;
        if (event.error) {
          t.error = { code: event.errorCode, message: event.error };
          t.status = 'error';
        } else {
          // The authoritative terminal frame says this run did NOT fail. Drop a
          // stale error left by a transient frame (e.g. the stream's synthetic
          // `INCOMPLETE_STREAM` closing frame arriving just before this final
          // one) — otherwise a finished answer keeps an error card over it.
          t.error = undefined;
          t.status = 'completed';
        }
        t.done = true;
        if (!event.error) {
          announceCompletedRun(
            event.output || t.text,
            t.runId ?? null,
            run.chatId,
            this.focusedChatId,
          );
        }
        if (t.runId ?? run.runId) void openReportsForRun(t.runId ?? run.runId);
        this.emit(run, true);
        break;
      }
      case 'error': {
        t.delegations = dropProvisionalDelegation(t.delegations ?? []);
        t.error = { code: event.code, message: event.message };
        t.status = 'error';
        t.pendingApproval = undefined;
        t.pendingClarification = undefined;
        t.statusNote = undefined;
        t.done = true;
        if (run.runId) void openReportsForRun(run.runId);
        this.emit(run, true);
        break;
      }
      case 'approval_request': {
        // YOLO mode auto-approves routine single-use requests server-side, so a
        // card or alert for one would be a lie/flicker. Money guardrails
        // (challenge) and critical-risk approvals are never auto-approved and
        // still surface the card.
        if (run.yoloMode && isYoloAutoApproved(event.approval)) break;
        t.pendingApproval = event.approval;
        t.status = 'awaiting_approval';
        this.emit(run, true);
        if (typeof window !== 'undefined') {
          const grant = event.approval.grantPattern ? ' You can also allow it always.' : '';
          window.dispatchEvent(
            new CustomEvent(ALERT_NOTIFY_EVENT, {
              detail: {
                id: `approval:${event.approval.id}`,
                title: 'Approval needed',
                body: `${event.approval.title}.${grant}`,
                tab: 'chat',
                kind: 'approval',
                sound: 'notification',
              },
            }),
          );
        }
        break;
      }
      case 'approval_resolved': {
        if (!event.id || t.pendingApproval?.id === event.id) t.pendingApproval = undefined;
        this.emit(run, true);
        break;
      }
      case 'clarification_request': {
        t.pendingClarification = event.clarification;
        t.status = 'awaiting_approval';
        this.emit(run, true);
        if (typeof window !== 'undefined') {
          window.dispatchEvent(
            new CustomEvent(ALERT_NOTIFY_EVENT, {
              detail: {
                id: `clarification:${event.clarification.id}`,
                title: 'Eclipse has a question',
                body: event.clarification.question,
                tab: 'chat',
                kind: 'approval',
                sound: 'notification',
              },
            }),
          );
        }
        break;
      }
      case 'clarification_answered': {
        if (!event.id || t.pendingClarification?.id === event.id) t.pendingClarification = undefined;
        this.emit(run, true);
        break;
      }
      case 'analysis': {
        t.analysis = mergeAnalysisResult(t.analysis, event.result);
        this.emit(run, true);
        break;
      }
      case 'acquisition': {
        t.acquisition = event.manifest;
        this.emit(run, true);
        break;
      }
      case 'notebook_cell': {
        const existing = t.notebookCells ?? [];
        const idx = existing.findIndex((c) => c.id === event.cell.id);
        t.notebookCells =
          idx === -1
            ? [...existing, event.cell]
            : existing.map((c, i) => (i === idx ? { ...c, ...event.cell } : c));
        this.emit(run, true);
        break;
      }
      case 'capability': {
        t.capabilityBuild = mergeCapabilityBuild(
          t.capabilityBuild as CapabilityBuildView | undefined,
          event.view,
          event.phase,
        );
        this.emit(run, true);
        break;
      }
      case 'response_plan': {
        t.responsePlan = event.plan;
        this.emit(run, true);
        break;
      }
      case 'visual_published': {
        const existing = t.visuals ?? [];
        const nextVisual = event.visual;
        t.visuals = existing.some((v) => v.attachmentId === nextVisual.attachmentId)
          ? existing.map((v) => (v.attachmentId === nextVisual.attachmentId ? nextVisual : v))
          : [...existing, nextVisual];
        this.emit(run, true);
        break;
      }
      case 'ui_tool_call_start':
      case 'ui_tool_call_args':
      case 'ui_tool_call_end':
      case 'ui_tool_call_result':
      case 'ui_activity_snapshot':
      case 'ui_activity_delta':
      case 'ui_state_snapshot':
      case 'ui_state_delta':
      case 'ui_suggestions': {
        // Out-of-band Intelligent UI events stream native tool cards and
        // activity surfaces into the turn. Argument deltas are live-only, so
        // they update without persisting a snapshot on every chunk.
        const next = reduceUiTurnEvent(t, event);
        Object.assign(t, next);
        this.emit(run, event.kind !== 'ui_tool_call_args');
        break;
      }
      case 'delegation_start':
      case 'delegation_progress':
      case 'delegation_child':
      case 'delegation_done': {
        t.delegations = applyDelegationEvent(t.delegations ?? [], event);
        this.emit(run, true);
        break;
      }
    }
  }

  async start(args: StartRunArgs): Promise<AssistantTurn> {
    const chatId = args.chatId && args.chatId.length > 0 ? args.chatId : keyFor(args.chatId, this.tabId);
    const key = keyFor(chatId, this.tabId);
    const existing = this.runs.get(key);
    if (existing?.active) return existing.turn;

    // A run started by another tab: attach instead of starting a second one.
    const shared = getSharedRun(chatId);
    if (shared && shared.ownerTabId !== this.tabId && shared.runId !== PENDING_RUN) {
      return this.attach(chatId, shared.runId, args.onTurn, args.onDone);
    }

    // Two attempts cover the tiny window where the previous owner has finished
    // and released its record but the lock has not been re-observed yet.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const locked = await withChatStartLock(chatId, () => this.startOwned(args, chatId));
      if (locked.acquired) return locked.value as AssistantTurn;

      const theirs = await this.waitForSharedRun(chatId);
      if (theirs) return this.attach(chatId, theirs.runId, args.onTurn, args.onDone);
    }
    return existing?.turn ?? emptyTurn();
  }

  private async startOwned(args: StartRunArgs, chatId: string): Promise<AssistantTurn> {
    const key = keyFor(chatId, this.tabId);
    const controller = new AbortController();
    const run: LiveRun = {
      chatId,
      controller,
      turn: emptyTurn(),
      activityState: initialActivityState(),
      snapshot: EMPTY_SNAPSHOT,
      active: true,
      runId: null,
      onTurn: args.onTurn,
      onDone: args.onDone,
      raf: null,
      releaseActivity: beginDesktopActivity(),
      owner: true,
      yoloMode: args.yoloMode === 'on',
    };
    run.turn.status = 'queued';
    this.runs.set(key, run);
    this.setSnapshot(run);
    this.notify(run.chatId);
    this.notifyLifecycle();
    args.onTurn?.(run.turn);

    const messages: ChatMessage[] = [
      ...args.history.map((m) => ({ role: m.role, content: m.content })),
      { role: 'user' as const, content: args.userText },
    ];

    try {
      const reply = await getAgentProvider().chat(messages, undefined, {
        chatId: args.chatId,
        model: args.model,
        reasoningEffort: args.reasoningEffort,
        planMode: args.planMode,
        quantMode: args.quantMode,
        choicesMode: args.choicesMode,
        challengeStance: args.challengeStance,
        yoloMode: args.yoloMode,
        resumeRunId: args.resumeRunId,
        uiContext: getUiFocus(),
        signal: controller.signal,
        onRunId: (id) => {
          run.runId = id;
          bindRunChat(id, chatId);
          rememberActiveRun(id, args.chatId);
          putSharedRun({
            chatId,
            runId: id,
            ownerTabId: this.tabId,
            at: Date.now(),
            status: 'running',
          });
          publishTabEvent({
            type: 'run.started',
            chatId,
            runId: id,
            ownerTabId: this.tabId,
          });
          // A heartbeat independent of rAF: a hidden owner tab must not look
          // dead to a follower (background frames are suspended).
          run.followerTimer = setInterval(() => {
            if (!run.active || !run.runId) return;
            this.broadcastSnapshot(run, true);
          }, 5_000);
          this.emit(run, true);
        },
        onEvent: (event) => this.applyEvent(run, event),
      });

      const t = run.turn;
      if (!t.done) {
        if (reply) {
          t.finalText = reply;
          t.status = 'completed';
        } else {
          t.status = 'cancelled';
        }
        t.done = true;
      }
    } catch (err) {
      const t = run.turn;
      if (controller.signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
        t.status = 'cancelled';
      } else {
        t.status = 'error';
        const code = err instanceof ChatRequestError ? err.code : undefined;
        t.error = {
          message: err instanceof Error ? err.message : String(err),
          ...(code ? { code } : {}),
        };
      }
      t.done = true;
    } finally {
      run.active = false;
      run.releaseActivity?.();
      run.releaseActivity = null;
      if (run.followerTimer) {
        clearInterval(run.followerTimer);
        run.followerTimer = null;
      }
      if (run.runId) {
        unbindRunChat(run.runId);
        forgetActiveRun(run.runId);
        removeSharedRun(chatId, run.runId);
      }
      this.setSnapshot(run);
      this.notify(run.chatId);
      // Final snapshot first: a follower must see the answer before `done`.
      this.broadcastSnapshot(run, true);
      if (run.runId) {
        publishTabEvent({
          type: 'run.done',
          chatId,
          runId: run.runId,
          ownerTabId: this.tabId,
          status: run.turn.status,
        });
      }
      this.notifyLifecycle();
      run.onTurn?.(run.turn);
      run.onDone?.(run.turn);
      if (run.runId) void openReportsForRun(run.runId);
    }

    return run.turn;
  }

  private async waitForSharedRun(chatId: string): Promise<SharedRun | null> {
    for (let i = 0; i < 20; i += 1) {
      const shared = getSharedRun(chatId);
      if (shared && shared.runId !== PENDING_RUN) return shared;
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
    const last = getSharedRun(chatId);
    return last && last.runId !== PENDING_RUN ? last : null;
  }

  /**
   * Watch a run owned by another tab. Broadcast snapshots provide live tokens;
   * polling is the fallback when the owner tab disappears.
   */
  attach(
    chatId: string,
    runId: string,
    onTurn?: (turn: AssistantTurn) => void,
    onDone?: (turn: AssistantTurn) => void,
  ): Promise<AssistantTurn> {
    const key = keyFor(chatId, this.tabId);
    const existing = this.runs.get(key);
    if (existing?.active) return Promise.resolve(existing.turn);

    const run: LiveRun = {
      chatId,
      controller: new AbortController(),
      turn: emptyTurn(),
      activityState: initialActivityState(),
      snapshot: EMPTY_SNAPSHOT,
      active: true,
      runId,
      onTurn,
      onDone,
      raf: null,
      releaseActivity: beginDesktopActivity(),
      owner: false,
      followerTimer: null,
      yoloMode: false,
    };
    run.turn.status = 'streaming';
    this.runs.set(key, run);
    this.setSnapshot(run);
    this.notify(run.chatId);
    this.notifyLifecycle();

    const done = new Promise<AssistantTurn>((resolve) => {
      run.resolve = resolve;
    });
    void this.followShared(run);
    return done;
  }

  private async followShared(run: LiveRun): Promise<void> {
    while (run.active && run.runId) {
      try {
        const snapshot = await getRunSnapshot(run.runId, run.controller.signal);
        if (!run.active) return;
        const status = typeof snapshot?.status === 'string' ? snapshot.status : '';
        if (status === 'completed' || status === 'failed' || status === 'cancelled' || status === 'interrupted') {
          const output = typeof snapshot?.output === 'string' ? snapshot.output : '';
          if (output) run.turn.finalText = output;
          if (status === 'completed') {
            run.turn.status = 'completed';
          } else if (status === 'cancelled') {
            run.turn.status = 'cancelled';
          } else {
            const err = snapshot?.error;
            const message =
              typeof err === 'string'
                ? err
                : err && typeof err === 'object' && typeof (err as { message?: unknown }).message === 'string'
                  ? (err as { message: string }).message
                  : status === 'interrupted'
                    ? 'The runtime restarted while this run was in flight.'
                    : `The run was ${status} before an answer was produced.`;
            run.turn.status = 'error';
            run.turn.error = {
              message,
              ...(err && typeof err === 'object' && typeof (err as { code?: unknown }).code === 'string'
                ? { code: (err as { code: string }).code }
                : {}),
            };
          }
          run.turn.done = true;
          this.finishFollower(run);
          return;
        }
        if (status && run.turn.status !== 'awaiting_approval') run.turn.status = 'streaming';
        this.emit(run, true);
      } catch {
        /* a transient poll failure is not the run's terminal state */
      }
      await new Promise((resolve) => setTimeout(resolve, 1500));
    }
  }

  private finishFollower(run: LiveRun): void {
    if (!run.active) return;
    run.active = false;
    run.releaseActivity?.();
    run.releaseActivity = null;
    this.setSnapshot(run);
    this.notify(run.chatId);
    this.notifyLifecycle();
    if (run.runId) void openReportsForRun(run.runId);
    run.onTurn?.(run.turn);
    run.onDone?.(run.turn);
    run.resolve?.(run.turn);
  }

  private onTabEvent(event: TabEvent): void {
    if (event.ownerTabId === this.tabId) return;
    const key = keyFor(event.chatId, this.tabId);
    const run = this.runs.get(key);
    if (event.type === 'run.started') {
      if (!run && event.chatId === this.focusedChatId) {
        void this.attach(event.chatId, event.runId);
      }
      return;
    }
    if (!run || run.owner || run.runId !== event.runId) return;
    if (event.type === 'run.snapshot') {
      run.turn = event.turn;
      this.setSnapshot(run);
      this.notify(run.chatId);
      run.onTurn?.(run.turn);
      return;
    }
    if (event.type === 'run.done' && run.active) {
      removeSharedRun(event.chatId, event.runId);
      this.finishFollower(run);
    }
  }

  /**
   * Settle a follower/reattached run locally as cancelled. A follower does not
   * own the stream, but the UI must still stop immediately when the user hits
   * Pause — waiting for a poll to observe the runtime's cancellation made the
   * old session look stuck with no way out.
   */
  private settleCancelled(run: LiveRun, chatId: string | null | undefined, runId: string | null | undefined): void {
    if (!run.active) return;
    run.active = false;
    run.turn.status = 'cancelled';
    run.turn.error = undefined;
    run.turn.pendingApproval = undefined;
    run.turn.pendingClarification = undefined;
    run.turn.statusNote = undefined;
    run.turn.done = true;
    run.releaseActivity?.();
    run.releaseActivity = null;
    if (run.followerTimer) {
      clearInterval(run.followerTimer);
      run.followerTimer = null;
    }
    if (run.raf != null) {
      cancelAnimationFrame(run.raf);
      run.raf = null;
    }
    if (runId && runId !== PENDING_RUN) {
      unbindRunChat(runId);
      forgetActiveRun(runId);
      removeSharedRun(chatId ?? '', runId);
    }
    this.setSnapshot(run);
    this.notify(run.chatId);
    this.notifyLifecycle();
    run.onTurn?.(run.turn);
    run.onDone?.(run.turn);
    run.resolve?.(run.turn);
  }

  cancel(chatId: string | null | undefined): void {
    const run = this.runs.get(keyFor(chatId, this.tabId));
    const shared = getSharedRun(chatId);
    const runId = run?.runId ?? shared?.runId;
    if (run?.active && !run.owner) {
      // A follower does not own the stream: stop locally now and ask the
      // runtime to cancel too (best-effort; the UI no longer waits on it).
      run.controller.abort();
      this.settleCancelled(run, chatId, runId);
      if (runId && runId !== PENDING_RUN) {
        void fetch(`/api/harness/runs/${encodeURIComponent(runId)}/cancel`, {
          method: 'POST',
        }).catch(() => undefined);
      }
      return;
    }
    if (!run || !run.active) {
      if (runId && runId !== PENDING_RUN) {
        void fetch(`/api/harness/runs/${encodeURIComponent(runId)}/cancel`, {
          method: 'POST',
        }).catch(() => undefined);
      }
      return;
    }
    run.controller.abort();
    if (runId && runId !== PENDING_RUN) {
      void fetch(`/api/harness/runs/${encodeURIComponent(runId)}/cancel`, {
        method: 'POST',
      }).catch(() => undefined);
    }
  }

  async decide(
    chatId: string | null | undefined,
    approve: boolean,
    remember = false,
  ): Promise<ApprovalDecisionResult> {
    const run = this.runs.get(keyFor(chatId, this.tabId));
    const pending: PendingApproval | undefined = run?.turn.pendingApproval;
    if (!run || !pending) return { resumeRequired: false };
    run.turn.pendingApproval = undefined;
    if (run.turn.status === 'awaiting_approval') run.turn.status = 'tool_running';
    this.emit(run, true);
    try {
      return await postApprovalDecision(pending.id, approve, remember);
    } catch {
      if (!run.turn.done) {
        run.turn.pendingApproval = pending;
        run.turn.status = 'awaiting_approval';
        this.emit(run, true);
      }
      return { resumeRequired: false };
    }
  }

  async answer(chatId: string | null | undefined, value: string): Promise<ApprovalDecisionResult> {
    const run = this.runs.get(keyFor(chatId, this.tabId));
    const pending: PendingClarification | undefined = run?.turn.pendingClarification;
    if (!run || !pending) return { resumeRequired: false };
    run.turn.pendingClarification = undefined;
    if (run.turn.status === 'awaiting_approval') run.turn.status = 'tool_running';
    this.emit(run, true);
    try {
      return await postClarificationAnswer(pending.id, value);
    } catch {
      if (!run.turn.done) {
        run.turn.pendingClarification = pending;
        run.turn.status = 'awaiting_approval';
        this.emit(run, true);
      }
      return { resumeRequired: false };
    }
  }

  reset(chatId: string | null | undefined): void {
    const key = keyFor(chatId, this.tabId);
    const run = this.runs.get(key);
    if (run) {
      run.controller.abort();
      run.releaseActivity?.();
      run.releaseActivity = null;
      if (run.followerTimer) clearInterval(run.followerTimer);
      if (run.runId) unbindRunChat(run.runId);
      if (run.owner && run.runId) removeSharedRun(chatId ?? '', run.runId);
      if (run.raf != null) cancelAnimationFrame(run.raf);
      this.runs.delete(key);
      this.notify(chatId);
      this.notifyLifecycle();
    }
  }

  /**
   * Reattach to a run that is still executing after a reload/switch. One
   * recovery per conversation; a terminal record is discarded.
   */
  reattach(
    chatId: string | null | undefined,
    onTurn?: (turn: AssistantTurn) => void,
    seedText?: (runId: string) => string | undefined,
  ): void {
    if (!chatId) return;
    const key = keyFor(chatId, this.tabId);
    if (this.runs.has(key)) return;
    const record = loadActiveRun(chatId);
    if (!record || Date.now() - record.at > 10 * 60_000) return;

    const controller = new AbortController();
    const run: LiveRun = {
      chatId,
      controller,
      turn: emptyTurn(),
      activityState: initialActivityState(),
      snapshot: EMPTY_SNAPSHOT,
      active: true,
      runId: record.runId,
      onTurn,
      raf: null,
      releaseActivity: beginDesktopActivity(),
      owner: false,
      yoloMode: false,
    };
    run.turn.status = 'streaming';
    run.turn.runId = record.runId;
    // Deltas are transient, so a replayed stream only carries durable events.
    // Carry the narration already on screen into the live turn; the next delta
    // continues after it instead of replacing it with a blank transcript.
    const seeded = seedText?.(record.runId);
    if (seeded) run.turn.text = seeded;
    bindRunChat(record.runId, chatId);
    this.runs.set(key, run);
    this.setSnapshot(run);
    this.notify(run.chatId);
    this.notifyLifecycle();
    run.onTurn?.(run.turn);

    void (async () => {
      try {
        const snapshot = await getRunSnapshot(record.runId, controller.signal).catch(() => null);
        if (!run.active) return;
        const status = typeof snapshot?.status === 'string' ? snapshot.status : '';
        const snapshotError = snapshot?.error;
        const errorMessage =
          typeof snapshotError === 'string'
            ? snapshotError
            : snapshotError && typeof snapshotError === 'object' && typeof (snapshotError as { message?: unknown }).message === 'string'
              ? (snapshotError as { message: string }).message
              : '';
        const errorCode =
          snapshotError && typeof snapshotError === 'object' && typeof (snapshotError as { code?: unknown }).code === 'string'
            ? (snapshotError as { code: string }).code
            : undefined;
        if (!status) {
          forgetActiveRun(record.runId);
          run.turn.status = 'error';
          run.turn.error = {
            code: 'RUN_UNAVAILABLE',
            message: 'This run is no longer available in the agent runtime.',
          };
          run.turn.done = true;
          return;
        }
        if (status === 'completed') {
          const output = typeof snapshot?.output === 'string' ? snapshot.output : '';
          run.turn.finalText = output;
          run.turn.status = 'completed';
          run.turn.done = true;
          return;
        }
        if (status === 'cancelled') {
          run.turn.status = 'cancelled';
          run.turn.done = true;
          return;
        }
        if (status === 'failed' || status === 'interrupted') {
          run.turn.status = 'error';
          run.turn.error = {
            message:
              errorMessage ||
              (status === 'interrupted'
                ? 'The runtime restarted while this run was in flight.'
                : 'The run failed before an answer was produced.'),
            ...(errorCode ? { code: errorCode } : {}),
          };
          run.turn.done = true;
          return;
        }
        // Still executing: follow the runtime stream so output appears live
        // instead of silently polling until the run finishes.
        run.turn.status = 'streaming';
        this.emit(run, true);
        const output = await attachRunStream(record.runId, {
          signal: controller.signal,
          onEvent: (event) => this.applyEvent(run, event),
        });
        if (!run.active) return;
        if (!run.turn.done) {
          run.turn.finalText = output;
          run.turn.status = 'completed';
          run.turn.done = true;
        }
      } catch (err) {
        if (!run.active) return;
        if (controller.signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
          run.turn.status = 'cancelled';
          run.turn.error = undefined;
        } else {
          run.turn.status = 'error';
          run.turn.error = {
            message: err instanceof Error ? err.message : String(err),
          };
        }
        run.turn.done = true;
      } finally {
        const wasActive = run.active;
        run.active = false;
        run.releaseActivity?.();
        run.releaseActivity = null;
        if (run.followerTimer) {
          clearInterval(run.followerTimer);
          run.followerTimer = null;
        }
        unbindRunChat(record.runId);
        forgetActiveRun(record.runId);
        removeSharedRun(chatId, record.runId);
        this.setSnapshot(run);
        this.notify(run.chatId);
        this.notifyLifecycle();
        if (wasActive) {
          run.onTurn?.(run.turn);
          run.onDone?.(run.turn);
          run.resolve?.(run.turn);
        }
      }
    })();
  }
}

export const runManager = new RunManager();
