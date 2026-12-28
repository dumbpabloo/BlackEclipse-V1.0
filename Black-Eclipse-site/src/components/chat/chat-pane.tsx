'use client';

// ── ChatPane — one independently stateful Eclipse chat surface ────────────────
// Extracted from the SPA shell so split view can render two or four of them at
// once. Everything conversation-scoped (run, queue, session files, project
// binding, attachments, quote, goal watch) lives HERE and is keyed by the
// conversation id, so panes never share composer state.
//
// The shell still owns the transcript store (conversations + persistence) and
// the harness turn pipeline; this component receives those as callbacks. That
// keeps one implementation of a turn, not a second chat stack.

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  buildUserTurn,
} from '@/lib/chat/paste';
import { DEFAULT_QUOTE_PROMPT, turnTextForHarness } from '@/lib/chat/quote';
import { draftTextForQueue } from '@/lib/chat/message-queue';
import { readChatDraft, writeChatDraft } from '@/lib/chat/draft-store';
import { mergeAttachmentChips, useSession } from '@/lib/chat/use-session';
import { useContextPicker } from '@/lib/chat/use-context-picker';
import { useProjectBinding } from '@/lib/chat/use-project-binding';
import { useMessageQueue } from '@/lib/chat/use-message-queue';
import { useChatConversationActions } from '@/lib/chat/use-chat-conversation-actions';
import { useChatMessageActions } from '@/lib/chat/use-chat-message-actions';
import { useSessionQueueDrain } from '@/lib/chat/use-session-queue-drain';
import type { Conversation } from '@/lib/chat/chat-organization';
import type { FileRef } from '@/lib/chat/file-sources';
import type { Message, MessageQuote } from '@/types/chat';
import type { MentionTarget } from '@/lib/bots/mentions';
import { useAgentRun } from '@/lib/agent/use-agent-run';
import {
  postApprovalDecision,
  postClarificationAnswer,
  requestRunResume,
} from '@/lib/harness/approval-client';
import { turnText, type AssistantTurn } from '@/lib/agent/response-model';
import { useChatModel } from '@/lib/agent/use-chat-model';
import { useReasoningEffort } from '@/lib/agent/use-reasoning-effort';
import { searchWorkspaceFiles } from '@/lib/harness/clients/code-browser';
import { useGoalRunning } from '@/lib/harness/use-goal-running';
import { useGoalWatch, type GoalTurnActivity, type GoalVerdictLine } from '@/lib/harness/use-goal-verdict-watch';
import { pauseGoal } from '@/lib/harness/clients/autonomy-browser';
import { notifyGoalsChanged } from '@/lib/harness/goals-events';
import {
  goalActivitySink as makeGoalActivitySink,
  goalVerdictSink as makeGoalVerdictSink,
  type GoalTranscriptTarget,
} from '@/lib/harness/goal-transcript-io';
import { useForwardWheelScroll } from '@/hooks/use-forward-wheel-scroll';
import { CHAT_FOCUS_EVENT } from '@/hooks/use-chat-focus-keybind';
import { sound } from '@/lib/sounds';
import { cn } from '@/lib/utils';
import { conversationHasCode } from '@/lib/chat/code-session';
import { useWorkbenchStore } from '@/lib/workbench/store';
import { CornersOut, X } from '@/lib/icons';
import { EmptyState } from './empty-state';
import { ChatHistory } from './chat-history';
import { ChatInput, type AttachmentChip } from './chat-input';
import { ApprovalCard } from './approval-card';
import { ClarificationCard } from './clarification-card';
import { ChatFooter } from './chat-footer';
import { NotebookButton, NotebookProvider } from './notebook-provider';
import { AttachmentPreview } from './attachment-preview';
import { GoalBar } from './goal-bar';
import { ResearchBar } from './research-bar';

/** Window event the shell uses to seed the focused composer (deep links). */
export const CHAT_DRAFT_EVENT = 'be:chat-draft';
/** Window event for quoting a passage from a non-chat screen into the chat. */
export const CHAT_QUOTE_EVENT = 'be:chat-quote';

export interface ChatPaneProps {
  /** Stable pane identity; also the draft scope before a conversation exists. */
  paneId: string;
  conversationId: string | null;
  focused: boolean;
  /** Shown in the slim pane chrome while split. */
  title?: string;
  chrome?: boolean;
  conversations: Conversation[];
  conversationsRef: { current: Conversation[] };
  mentionTargets: MentionTarget[];
  /** True while THIS pane's delegated `@mention` turn owns the runtime slot. */
  delegationBusy: boolean;
  /** A `@mention` turn started by another pane must not turn this composer busy. */
  onFocus: () => void;
  onConversationChange: (id: string | null) => void;
  onAddMessage: (chatId: string | null, message: Message) => string;
  onDispatchTurn: (chatId: string, userText: string, message: Message) => Promise<void>;
  onSaveConversations: (conversations: Conversation[]) => void;
  onHydrateConversation: (chatId: string) => Promise<Message[]>;
  onAbortDelegation: () => boolean;
  onDecideDelegation: (approve: boolean, remember?: boolean, approvalId?: string) => Promise<boolean>;
  onGoalFind: (chatId: string, id: string) => Message | undefined;
  onGoalWrite: (chatId: string, message: Message, persist: boolean) => void;
  onOpenCanvas: (message: { id: string; content?: string; response?: { title?: string } }) => void;
  onViewMarketOverview: () => void;
  canvasMessageId?: string | null;
  onMaximize?: () => void;
  onRemove?: () => void;
}

export function ChatPane({
  paneId,
  conversationId,
  focused,
  title,
  chrome = false,
  conversations,
  conversationsRef,
  mentionTargets,
  delegationBusy,
  onFocus,
  onConversationChange,
  onAddMessage,
  onDispatchTurn,
  onSaveConversations,
  onHydrateConversation,
  onAbortDelegation,
  onDecideDelegation,
  onGoalFind,
  onGoalWrite,
  onOpenCanvas,
  onViewMarketOverview,
  canvasMessageId,
  onMaximize,
  onRemove,
}: ChatPaneProps) {
  // Restore the draft for this tab. Inactive desktop tabs unmount ChatPane;
  // without persistence, switching tabs silently wiped the composer text.
  const [query, setQuery] = useState(() => readChatDraft(paneId));
  useEffect(() => {
    writeChatDraft(paneId, query);
  }, [paneId, query]);
  const [sessionRefresh, setSessionRefresh] = useState(0);
  const [composerEl, setComposerEl] = useState<HTMLDivElement | null>(null);
  // The composer FLOATS over the transcript. Its height is not a constant
  // (goal bar, queued messages, attachments, session row and voice mode all
  // grow it), so the scroll padding is MEASURED. A hardcoded 132px let a taller
  // composer sit on top of the last chart: the bottom of the answer could never
  // be scrolled clear of it.
  const [composerHeight, setComposerHeight] = useState(132);
  const [draggingFiles, setDraggingFiles] = useState(false);
  const dragDepthRef = useRef(0);
  const scrollRef = useRef<HTMLDivElement>(null);

  const conversationIdRef = useRef<string | null>(conversationId);
  conversationIdRef.current = conversationId;

  // Latest callbacks for the long-lived goal sinks.
  const propsRef = useRef({ onGoalFind, onGoalWrite });
  propsRef.current = { onGoalFind, onGoalWrite };

  const messages = useMemo(
    () => conversations.find((conversation) => conversation.id === conversationId)?.messages ?? [],
    [conversations, conversationId],
  );
  const codeConversation = useMemo(() => conversationHasCode(messages), [messages]);

  const chatModel = useChatModel();
  const reasoningEffort = useReasoningEffort();
  const messageQueue = useMessageQueue(conversationId);
  // A chat surface only drains ITS conversation's prompts. `items` spans every
  // chat, so handing the whole queue to a pane's drain would let pane A flush
  // pane B's attachments through the wrong session controller.
  const paneQueue = useMemo(
    () => ({
      ...messageQueue,
      items: messageQueue.items.filter((item) => (item.chatId ?? null) === conversationId),
    }),
    [messageQueue, conversationId],
  );
  const sessionController = useSession(conversationId, sessionRefresh);
  const projectBinding = useProjectBinding(conversationId);
  const contextPicker = useContextPicker({ controller: sessionController, chatId: conversationId });

  // Keep the transcript's bottom padding equal to the composer's real height,
  // so the final chart/table can always scroll clear of the floating panel.
  useEffect(() => {
    if (!composerEl) return;
    const measure = () => {
      const next = Math.ceil(composerEl.getBoundingClientRect().height);
      if (next > 0) setComposerHeight((prev) => (prev === next ? prev : next));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(composerEl);
    return () => observer.disconnect();
  }, [composerEl]);
  // A reload/switch reattaches the conversation's live run. The original
  // `runAgent` sink lived in the unmounted tab, so the persisted placeholder
  // must be filled from the reattached turn — otherwise the chat spins forever
  // with no output and no way to stop it.
  const applyReattachedTurn = useCallback((turn: AssistantTurn) => {
    const chatId = conversationIdRef.current;
    if (!chatId) return;
    const current = conversationsRef.current;
    const idx = current.findIndex((c) => c.id === chatId);
    if (idx === -1) return;
    const chat = current[idx];
    let msgIndex = turn.runId
      ? chat.messages.findIndex((m) => m.role === 'assistant' && m.runId === turn.runId)
      : -1;
    if (msgIndex === -1) {
      for (let i = chat.messages.length - 1; i >= 0; i -= 1) {
        const m = chat.messages[i];
        if (
          m.role === 'assistant' &&
          m.status != null &&
          m.status !== 'completed' &&
          m.status !== 'error' &&
          m.status !== 'cancelled' &&
          (!m.runId || m.runId === turn.runId)
        ) {
          msgIndex = i;
          break;
        }
      }
    }
    if (msgIndex === -1) return;
    const existing = chat.messages[msgIndex];
    const nextMessage: Message = {
      ...existing,
      content: turnText(turn),
      status: turn.status,
      statusNote: turn.statusNote,
      activities: turn.activities,
      changes: turn.changes,
      delegations: turn.delegations,
      research: turn.research,
      vision: turn.vision,
      images: turn.images,
      documents: turn.documents,
      memory: turn.memory,
      video: turn.video,
      codeVerification: turn.codeVerification,
      autonomy: turn.autonomy,
      capability: turn.capability,
      capabilityBuild: turn.capabilityBuild,
      analysis: turn.analysis,
      notebookCells: turn.notebookCells,
      acquisition: turn.acquisition,
      responsePlan: turn.responsePlan,
      runId: turn.runId ?? existing.runId,
      model: turn.model,
      error: turn.error,
      pendingApproval: turn.pendingApproval,
      pendingClarification: turn.pendingClarification,
      visuals: turn.visuals,
      uiToolCalls: turn.uiToolCalls,
      uiActivities: turn.uiActivities,
      uiSharedState: turn.uiSharedState,
      uiSuggestions: turn.uiSuggestions,
    };
    const nextMessages = chat.messages.map((m, i) => (i === msgIndex ? nextMessage : m));
    const nextConversations = current.map((c, i) => (i === idx ? { ...c, messages: nextMessages } : c));
    conversationsRef.current = nextConversations;
    onSaveConversations(nextConversations);
  }, [conversationsRef, onSaveConversations]);

  const agentRun = useAgentRun({
    chatId: conversationId ?? undefined,
    focus: focused,
    onTurn: applyReattachedTurn,
    seedText: (runId) => {
      const chat = conversationsRef.current.find((c) => c.id === conversationIdRef.current);
      const existing = chat?.messages.find((m) => m.role === 'assistant' && m.runId === runId);
      return existing?.content;
    },
  });
  const goalRun = useGoalRunning(conversationId);
  const goalActive = goalRun.running;
  const agentBusy = agentRun.active || delegationBusy;

  // Open the Notebook once, when Eclipse starts producing code in this live
  // turn. Historical code conversations stay untouched until the user opens
  // the notebook themselves, and plain chats never see it at all.
  const liveCodeRef = useRef<{ chatId: string | null; hasCode: boolean }>({
    chatId: conversationId,
    hasCode: codeConversation,
  });
  useEffect(() => {
    const previous = liveCodeRef.current;
    if (previous.chatId !== conversationId) {
      liveCodeRef.current = { chatId: conversationId, hasCode: codeConversation };
      return;
    }
    liveCodeRef.current = { chatId: conversationId, hasCode: codeConversation };
    if (!previous.hasCode && codeConversation && agentRun.active && focused && conversationId) {
      useWorkbenchStore.getState().openView('notebook');
    }
  }, [codeConversation, conversationId, agentRun.active, focused]);

  // A finished run re-lists the session's output files on the bar.
  const wasActive = useRef(agentRun.active);
  useEffect(() => {
    if (wasActive.current && !agentRun.active) setSessionRefresh((key) => key + 1);
    wasActive.current = agentRun.active;
  }, [agentRun.active]);

  // Live `/goal` steps and verdicts write into THIS conversation's card.
  const goalTargetRef = useRef<GoalTranscriptTarget>({
    chatId: () => conversationIdRef.current,
    find: (chatId, id) => propsRef.current.onGoalFind(chatId, id),
    write: (chatId, message, persist) => propsRef.current.onGoalWrite(chatId, message, persist),
  });
  const goalActivitySink = useRef(makeGoalActivitySink(goalTargetRef.current));
  const goalVerdictSink = useRef(makeGoalVerdictSink(goalTargetRef.current));
  useGoalWatch(conversationId, {
    onVerdict: goalVerdictSink as { current: ((line: GoalVerdictLine) => void) | null },
    onActivity: goalActivitySink as { current: ((snapshot: GoalTurnActivity) => void) | null },
  });

  // Visible attachment chips: pending uploads + the session's saved context.
  const attachmentChips = useMemo<AttachmentChip[]>(() => {
    const pending = sessionController.pending.map((pendingFile) => ({
      name: pendingFile.name,
      origin: pendingFile.meta?.origin ?? ('upload' as const),
      sourcePath: pendingFile.meta?.sourcePath ?? null,
      rootLabel: pendingFile.meta?.rootLabel ?? null,
      bytes: pendingFile.bytes,
    }));
    const hidden = sessionController.hiddenAttachmentNames;
    const saved = (sessionController.session?.files ?? [])
      .filter((file) => file.kind === 'context' && !hidden.has(file.name))
      .map((file) => ({
        name: file.name,
        origin: file.origin ?? ('upload' as const),
        sourcePath: file.sourcePath ?? null,
        rootLabel: file.rootLabel ?? null,
        bytes: file.bytes,
      }));
    return mergeAttachmentChips(pending, saved);
  }, [sessionController.pending, sessionController.session, sessionController.hiddenAttachmentNames]);

  const reservedAttachmentNames = useMemo(
    () => messages.flatMap((message) => message.attachments?.map((attachment) => attachment.name) ?? []),
    [messages],
  );

  const searchProjectFiles = useCallback(async (text: string): Promise<FileRef[]> => {
    const result = await searchWorkspaceFiles(text, projectBinding.rootId, 8);
    return result.files.map((file) => ({
      ...file,
      bytes: file.bytes ?? undefined,
      rootId: projectBinding.rootId,
      rootLabel: projectBinding.label,
    }));
  }, [projectBinding.rootId, projectBinding.label]);

  const handleRemoveAttachment = (name: string) => {
    if (sessionController.pending.some((pending) => pending.name === name)) {
      sessionController.removePending(name);
      return;
    }
    const file = sessionController.session?.files.find((entry) => entry.kind === 'context' && entry.name === name);
    if (file) void sessionController.removeFile(file);
  };

  // Append a user turn to this pane's conversation, creating one on the first
  // send. The pane adopts the created id; the shell binds the tab to it.
  const addUserMessage = useCallback((message: Message): string => {
    const target = conversationIdRef.current;
    const chatId = onAddMessage(target, message);
    // A new chat, or a target that vanished and was recreated, must bind the
    // pane/tab to the id the message actually landed in.
    if (!target || chatId !== target) onConversationChange(chatId);
    return chatId;
  }, [onAddMessage, onConversationChange]);

  const messageActions = useChatMessageActions({
    conversationsRef,
    activeConversationIdRef: conversationIdRef,
    save: onSaveConversations,
    setMessages: () => undefined,
    addUserMessage,
    dispatch: onDispatchTurn,
  });

  const conversationActions = useChatConversationActions({
    conversationsRef,
    activeConversationIdRef: conversationIdRef,
    save: onSaveConversations,
    setActiveConversationId: onConversationChange,
    setMessages: () => undefined,
    isBusy: () => agentRun.active || delegationBusy || goalActive,
    queueSize: () => messageQueue.sizeFor(conversationIdRef.current),
    onSessionCloned: () => setSessionRefresh((key) => key + 1),
  });
  const { pendingQuote, clearQuote, acceptQuote } = conversationActions;

  // A quote belongs to one conversation; switching panes/conversations drops it.
  useEffect(() => { clearQuote(); }, [conversationId, clearQuote]);

  const drainQueueRef = useSessionQueueDrain({
    messageQueue: paneQueue,
    addMessageToChat: onAddMessage,
    dispatchTurn: onDispatchTurn,
    sessionController,
    blocked: () => delegationBusy || goalActive,
    conversationExists: (id) => conversationsRef.current.some((conversation) => conversation.id === id),
    revision: `${agentRun.active}:${goalActive}:${conversations.length}`,
  });

  const handleSend = async (event?: React.FormEvent) => {
    if (event) event.preventDefault();
    const typed = query.trim();
    const sizeQueued = messageQueue.sizeFor(conversationIdRef.current);

    if (agentBusy || goalActive || sizeQueued > 0) {
      const quote = pendingQuote;
      const queuedText = draftTextForQueue(typed, { quote, attachmentCount: attachmentChips.length });
      if (!queuedText) return;
      if (messageQueue.enqueue(queuedText, quote ?? undefined, undefined, attachmentChips.length)) {
        setQuery('');
        clearQuote();
        sound.tick();
      }
      return;
    }

    const quote = pendingQuote;
    const prompt = typed || (quote ? DEFAULT_QUOTE_PROMPT : '');
    const claimedPastes = sessionController.claimPastedAttachments();
    const pastedNames = new Set(claimedPastes.map((paste) => paste.name));
    // Show EVERY attached file as a card inside the user's message bubble —
    // not only pasted text. The session file stays openable from that card.
    const sentFiles = attachmentChips
      .filter((chip) => !pastedNames.has(chip.name))
      .map((chip) => ({
        name: chip.name,
        origin: chip.origin ?? ('upload' as const),
        sourcePath: chip.sourcePath ?? null,
        rootLabel: chip.rootLabel ?? null,
        bytes: chip.bytes ?? null,
      }));
    const userMessage = buildUserTurn(prompt, claimedPastes, attachmentChips.length > 0, sentFiles);
    if (!userMessage) return;
    if (quote) userMessage.quote = quote;
    sessionController.closePreview();
    setQuery('');
    clearQuote();

    const chatId = addUserMessage(userMessage);
    // The files are now sent with this turn: clear the chips above the composer
    // (they stay on disk as conversation context / in Session files).
    sessionController.markAttachmentsSent();
    try {
      await sessionController.flushPending(chatId);
    } catch {
      // A failed flush must not block the send; the session bar reports it.
    }
    await sessionController.flushAttachments();
    await onDispatchTurn(chatId, turnTextForHarness(userMessage), userMessage);
  };

  const handleFollowup = (prompt: string) => {
    const text = prompt.trim();
    if (!text || agentBusy) return;
    const userMessage: Message = { id: Date.now().toString(), role: 'user', content: text };
    const chatId = addUserMessage(userMessage);
    void onDispatchTurn(chatId, text, userMessage);
  };

  const handleComposerStop = () => {
    if (!agentBusy && goalRun.goal) {
      void pauseGoal(goalRun.goal.id, 'chat composer').finally(notifyGoalsChanged);
      return;
    }
    sound.tick();
    if (onAbortDelegation()) return;
    agentRun.cancel();
  };

  const handleQueueRunNow = (id: string) => {
    messageQueue.promote(id);
    if (agentBusy) handleComposerStop();
  };

  const pendingApprovalMessage = useMemo(
    () => [...messages].reverse().find((message) => message.role === 'assistant' && message.pendingApproval),
    [messages],
  );
  const pendingClarificationMessage = useMemo(
    () => [...messages].reverse().find((message) => message.role === 'assistant' && message.pendingClarification),
    [messages],
  );
  const pendingApproval = agentRun.turn.pendingApproval ?? pendingApprovalMessage?.pendingApproval;
  const pendingClarification = agentRun.turn.pendingClarification ?? pendingClarificationMessage?.pendingClarification;

  // Clear/restore a persisted pending card on its transcript message. After a
  // runtime restart there is no live turn in the manager, so the card lives on
  // the restored message; deciding it must remove that copy (and restore it if
  // the decision POST fails).
  const patchPendingOnMessage = useCallback(
    (
      messageId: string,
      patch: Partial<Pick<Message, 'pendingApproval' | 'pendingClarification'>>,
    ) => {
      const chatId = conversationIdRef.current;
      if (!chatId) return;
      const updated = conversationsRef.current.map((conversation) =>
        conversation.id === chatId
          ? {
              ...conversation,
              messages: conversation.messages.map((message) =>
                message.id === messageId ? { ...message, ...patch } : message,
              ),
            }
          : conversation,
      );
      conversationsRef.current = updated;
      onSaveConversations(updated);
    },
    [conversationsRef, onSaveConversations],
  );

  const handleApprovalDecision = useCallback(
    async (approve: boolean, remember?: boolean) => {
      const active = agentRun.turn.pendingApproval;
      if (active) {
        const result = await agentRun.decide(approve, remember);
        if (result.resumeRequired && result.runId) {
          requestRunResume(result.runId, conversationIdRef.current ?? undefined);
        }
        return;
      }
      const message = pendingApprovalMessage;
      const persisted = message?.pendingApproval;
      if (!message || !persisted) return;
      if (message.author) {
        await onDecideDelegation(approve, remember, persisted.id);
        return;
      }
      patchPendingOnMessage(message.id, { pendingApproval: undefined });
      try {
        const result = await postApprovalDecision(persisted.id, approve, remember);
        if (result.resumeRequired && result.runId) {
          requestRunResume(result.runId, conversationIdRef.current ?? undefined);
        }
      } catch {
        patchPendingOnMessage(message.id, { pendingApproval: persisted });
      }
    },
    [agentRun, pendingApprovalMessage, onDecideDelegation, patchPendingOnMessage],
  );

  const handleClarificationAnswer = useCallback(
    async (value: string) => {
      const active = agentRun.turn.pendingClarification;
      if (active) {
        const result = await agentRun.answer(value);
        if (result.resumeRequired && result.runId) {
          requestRunResume(result.runId, conversationIdRef.current ?? undefined);
        }
        return;
      }
      const message = pendingClarificationMessage;
      const persisted = message?.pendingClarification;
      if (!message || !persisted) return;
      patchPendingOnMessage(message.id, { pendingClarification: undefined });
      try {
        const result = await postClarificationAnswer(persisted.id, value);
        if (result.resumeRequired && result.runId) {
          requestRunResume(result.runId, conversationIdRef.current ?? undefined);
        }
      } catch {
        patchPendingOnMessage(message.id, { pendingClarification: persisted });
      }
    },
    [agentRun, pendingClarificationMessage, patchPendingOnMessage],
  );

  // Deep-link prompts are seeded into the FOCUSED pane's composer.
  useEffect(() => {
    const onDraft = (event: Event) => {
      if (!focused) return;
      const text = (event as CustomEvent<{ text?: string }>).detail?.text;
      if (typeof text !== 'string') return;
      setQuery(text);
      requestAnimationFrame(() => window.dispatchEvent(new CustomEvent(CHAT_FOCUS_EVENT)));
    };
    const onQuote = (event: Event) => {
      if (!focused) return;
      const quote = (event as CustomEvent<MessageQuote>).detail;
      if (quote) acceptQuote(quote);
    };
    window.addEventListener(CHAT_DRAFT_EVENT, onDraft);
    window.addEventListener(CHAT_QUOTE_EVENT, onQuote);
    return () => {
      window.removeEventListener(CHAT_DRAFT_EVENT, onDraft);
      window.removeEventListener(CHAT_QUOTE_EVENT, onQuote);
    };
  }, [focused, acceptQuote]);

  useForwardWheelScroll(scrollRef, messages.length > 0);

  const scopeKey = conversationId ?? `__pane__${paneId}`;

  const hasDraggedFiles = (event: React.DragEvent) =>
    Array.from(event.dataTransfer?.types ?? []).includes('Files');

  const handleDragEnter = (event: React.DragEvent) => {
    if (!hasDraggedFiles(event)) return;
    event.preventDefault();
    dragDepthRef.current += 1;
    setDraggingFiles(true);
  };

  const handleDragOver = (event: React.DragEvent) => {
    if (!hasDraggedFiles(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  };

  const handleDragLeave = (event: React.DragEvent) => {
    if (!hasDraggedFiles(event)) return;
    event.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setDraggingFiles(false);
  };

  const handleDrop = (event: React.DragEvent) => {
    if (!hasDraggedFiles(event)) return;
    event.preventDefault();
    dragDepthRef.current = 0;
    setDraggingFiles(false);
    const files = event.dataTransfer?.files;
    if (files && files.length > 0) {
      void sessionController.uploadFiles(files);
    }
  };

  return (
    <div
      data-pane-id={paneId}
      data-keyboard-scope={focused ? 'Chat' : undefined}
      onPointerDownCapture={() => { if (!focused) onFocus(); }}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      className="relative flex h-full min-h-0 w-full min-w-0 flex-col overflow-hidden"
    >
      {draggingFiles && (
        <div
          aria-live="polite"
          className="pointer-events-none absolute inset-3 z-50 flex items-center justify-center rounded-3xl border-2 border-dashed border-primary/60 glass-card-subtle"
        >
          <span className="rounded-full bg-primary/15 px-4 py-2 text-xs font-medium text-primary">
            Drop files to attach to this chat
          </span>
        </div>
      )}
      {chrome && (
        <div className="flex h-8 shrink-0 items-center gap-2 border-b border-white/[0.06] bg-white/[0.015] px-3">
          <span className="min-w-0 flex-1 truncate text-[11px] font-medium text-muted-foreground">
            {title || 'Chat'}
          </span>
          {onMaximize && (
            <button
              type="button"
              aria-label="Show this chat alone"
              title="Show this chat alone"
              onClick={onMaximize}
              className="grid h-5 w-5 place-items-center rounded text-muted-foreground/70 transition-colors hover:bg-white/10 hover:text-foreground"
            >
              <CornersOut size={12} />
            </button>
          )}
          {onRemove && (
            <button
              type="button"
              aria-label="Remove pane from split view"
              title="Remove from split view (tab stays open)"
              onClick={onRemove}
              className="grid h-5 w-5 place-items-center rounded text-muted-foreground/70 transition-colors hover:bg-white/10 hover:text-foreground"
            >
              <X size={11} />
            </button>
          )}
        </div>
      )}

      <NotebookProvider chatId={conversationId} codeEnabled={codeConversation} onAskAgent={handleFollowup}>
        <div
          className={cn(
            'w-full flex-1 flex flex-col items-center justify-between pt-2 md:pt-4 relative min-w-0 min-h-0 transition-[padding] duration-500 ease-out',
          )}
          style={{ fontFamily: 'var(--chat-font, var(--font-sans))' }}
        >
          {messages.length === 0 ? (
            <div className="flex-1 flex w-full flex-col items-center min-h-0">
              <EmptyState
                query={query}
                setQuery={setQuery}
                onSend={handleSend}
                onRunShell={messageActions.runShell}
                onViewMarketOverview={onViewMarketOverview}
                onAttach={contextPicker.open}
                onAttachImage={contextPicker.openImages}
                attachments={attachmentChips}
                onRemoveAttachment={handleRemoveAttachment}
                onOpenAttachment={sessionController.openAttachment}
                onPasteText={(text) => void sessionController.attachText(text, reservedAttachmentNames)}
                busy={agentBusy || goalActive}
                onCancel={handleComposerStop}
                scopeKey={scopeKey}
                modelState={chatModel}
                effortState={reasoningEffort}
                mentionTargets={mentionTargets}
                searchProjectFiles={searchProjectFiles}
                onReferenceFile={sessionController.attachProjectFile}
                focusActive={focused}
              />
              <div className="w-full px-4 md:px-6">
                <div className="mx-auto w-full min-w-0 max-w-full md:max-w-[80%]">
                  <div className="flex min-w-0 items-center justify-end gap-2 empty:hidden">
                    <ChatFooter session={sessionController} chatId={conversationId ?? undefined} className="flex-1" />
                    <NotebookButton />
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <div className="flex-1 flex flex-col items-center w-full min-h-0 relative z-10 overflow-hidden justify-between transition-[max-width] duration-500 ease-out">
              <ChatHistory
                messages={messages}
                sourceThreadId={conversationId ?? undefined}
                onEditMessage={messageActions.edit}
                onResendMessage={messageActions.resend}
                onRetryMessage={messageActions.retry}
                onOpenAttachment={sessionController.openAttachment}
                onFeedback={messageActions.feedback}
                onQuote={acceptQuote}
                onFollowup={handleFollowup}
                onOpenCanvas={onOpenCanvas}
                canvasMessageId={canvasMessageId ?? null}
                scrollRef={scrollRef}
                bottomInset={composerHeight + 16}
              />
              <div
                className="absolute inset-x-0 bottom-0 z-30 w-full mx-auto px-4 md:px-6 group pb-2 max-w-full md:max-w-[80%]"
                ref={setComposerEl}
              >
                {conversationId ? <GoalBar sessionId={conversationId} /> : null}
                {conversationId ? <ResearchBar sessionId={conversationId} /> : null}
                <ChatInput
                  query={query}
                  setQuery={setQuery}
                  onSend={handleSend}
                  onRunShell={messageActions.runShell}
                  placeholder="Ask a follow-up..."
                  showProvider={false}
                  modelState={chatModel}
                  effortState={reasoningEffort}
                  busy={agentBusy || goalActive}
                  onCancel={handleComposerStop}
                  scopeKey={scopeKey}
                  onAttach={contextPicker.open}
                  onAttachImage={contextPicker.openImages}
                  attaching={sessionController.busy}
                  attachments={attachmentChips}
                  onRemoveAttachment={handleRemoveAttachment}
                  onOpenAttachment={sessionController.openAttachment}
                  quote={pendingQuote}
                  onClearQuote={clearQuote}
                  onPasteText={(text) => void sessionController.attachText(text, reservedAttachmentNames)}
                  mentionTargets={mentionTargets}
                  searchProjectFiles={searchProjectFiles}
                  onReferenceFile={sessionController.attachProjectFile}
                  queued={messageQueue.items.filter((item) => (item.chatId ?? null) === conversationId)}
                  onQueueEdit={messageQueue.update}
                  onQueueRemove={messageQueue.remove}
                  onQueueMove={messageQueue.move}
                  onQueueRunNow={handleQueueRunNow}
                  onQueueClear={() => messageQueue.clear(conversationId)}
                  focusActive={focused}
                  autoFocus={focused}
                />
                {pendingApproval && (
                  <ApprovalCard
                    approval={pendingApproval}
                    anchor={composerEl}
                    onDecide={handleApprovalDecision}
                  />
                )}
                {pendingClarification && (
                  <ClarificationCard
                    clarification={pendingClarification}
                    anchor={composerEl}
                    onAnswer={handleClarificationAnswer}
                  />
                )}
                <AttachmentPreview preview={sessionController.preview} onClose={sessionController.closePreview} />
                <ChatFooter session={sessionController} chatId={conversationId ?? undefined} />
              </div>
            </div>
          )}
          {contextPicker.host}
        </div>
      </NotebookProvider>
    </div>
  );
}
