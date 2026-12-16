'use client';

import { ChatInput, type AttachmentChip } from './chat-input';
import { CHART_EXAMPLES, PLOTLY_CHART_COUNT, PYTHON_CHART_KINDS, PYTHON_SCENE_MARKS } from '@/lib/response/chart-catalog';
import type { ChatModelState } from '@/lib/agent/use-chat-model';
import type { ReasoningEffortState } from '@/lib/agent/use-reasoning-effort';
import type { MentionTarget } from '@/lib/bots/mentions';

interface EmptyStateProps {
  query: string;
  setQuery: (val: string) => void;
  onSend: (e: React.FormEvent) => void;
  /** Run a `!` shell command instead of sending a prompt (see `ChatInput`). */
  onRunShell?: (command: string) => void | Promise<void>;
  /** Retained for call-site compatibility; the landing shows only the composer. */
  onViewMarketOverview?: () => void;
  /** Opens the document picker — the composer "+" attaches context. */
  onAttach?: () => void;
  /** Opens the image/photo picker — the composer "+" images action. */
  onAttachImage?: () => void;
  /** Attached documents shown as visible chips above the composer. */
  attachments?: AttachmentChip[];
  onRemoveAttachment?: (name: string) => void;
  /** Open an attachment so its content can be read before sending. */
  onOpenAttachment?: (name: string) => void;
  /** The conversation this landing composer belongs to (per-session modes). */
  scopeKey?: string | null;
  /** The assistant is working (rare here, but keeps the composer consistent). */
  busy?: boolean;
  onCancel?: () => void;
  /** The composer's real model selector state. */
  modelState?: ChatModelState;
  /** The composer's per-question reasoning-effort state. */
  effortState?: ReasoningEffortState;
  /** Bots + group chats the user can `@`-mention from the composer. */
  mentionTargets?: MentionTarget[];
  /** Async project-file search for the composer's `@` palette. */
  searchProjectFiles?: (query: string) => Promise<import('@/lib/chat/file-sources').FileRef[]>;
  /** Attach a project file chosen from the `@` palette. */
  onReferenceFile?: (ref: import('@/lib/chat/file-sources').FileRef) => void;
  /** A paste too big for the composer becomes an attached document. */
  onPasteText?: (text: string) => void;
  /** Only the focused split pane answers the global `/` focus broadcast. */
  focusActive?: boolean;
}

/**
 * The chat landing surface: nothing but the composer, full width. The eclipse
 * background is painted by the chat tab container, so this stays transparent.
 */
export function EmptyState({ query, setQuery, onSend, onRunShell, onAttach, onAttachImage, attachments, onRemoveAttachment, onOpenAttachment, scopeKey, busy, onCancel, modelState, effortState, mentionTargets, searchProjectFiles, onReferenceFile, onPasteText, focusActive }: EmptyStateProps) {
  return (
    <div className="flex-1 flex flex-col items-center justify-end w-full px-4 md:px-6 pb-2 z-10 relative">
      <div
        className="animate-fade-in-up w-full mx-auto max-w-full md:max-w-[80%]"
        data-chat-composer
      >
        <div className="mb-2 flex flex-wrap items-center justify-center gap-1.5" data-chart-discovery>
          <span
            className="text-[10px] text-muted-foreground/55"
            title={`${PYTHON_CHART_KINDS.length} chart kinds · ${PYTHON_SCENE_MARKS.length} scene marks · ${PLOTLY_CHART_COUNT} Plotly recipes`}
          >
            Charts · {PLOTLY_CHART_COUNT} Plotly types
          </span>
          {CHART_EXAMPLES.slice(0, 6).map((example) => (
            <button
              key={example.label}
              type="button"
              onClick={() => setQuery(example.prompt)}
              className="rounded-full border border-border/40 px-2 py-0.5 text-[10px] text-muted-foreground/70 transition-colors hover:bg-accent hover:text-foreground"
              title={`Try: ${example.prompt}`}
            >
              {example.label}
            </button>
          ))}
        </div>
        <ChatInput
          query={query}
          setQuery={setQuery}
          onSend={onSend}
          onRunShell={onRunShell}
          onAttach={onAttach}
          onAttachImage={onAttachImage}
          attachments={attachments}
          onRemoveAttachment={onRemoveAttachment}
          onOpenAttachment={onOpenAttachment}
          scopeKey={scopeKey}
          busy={busy}
          onCancel={onCancel}
          modelState={modelState}
          effortState={effortState}
          mentionTargets={mentionTargets}
          searchProjectFiles={searchProjectFiles}
          onReferenceFile={onReferenceFile}
          onPasteText={onPasteText}
          focusActive={focusActive}
        />
      </div>
    </div>
  );
}
