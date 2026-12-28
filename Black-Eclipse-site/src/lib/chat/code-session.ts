// ── Code-session classifier ─────────────────────────────────────────────────
//
// One deterministic answer to "did Eclipse write or run code in this
// conversation?". The Notebook workbench is conversation-scoped in data but the
// workbench panel itself is app-global, so its UI is gated on this predicate.
// Normal financial chat, news and explanations must never surface it.

import type { Message } from '@/types/chat';
import { extractPythonBlocks } from './quant-intent';

const CODE_FILE_RE = /\.(?:py|pyw|ipynb|ts|tsx|js|jsx|mjs|cjs|rs|go|java|kt|cs|cpp|cc|c|h|rb|php|swift|sh|bash|ps1|sql|html|css|scss|vue|svelte|json|ya?ml|toml)$/i;

const CODE_ACTIVITY_RE = /^(?:notebook_cell|analysis_run|execute_python|python_chart|scaffold_kit|capability_(?:build|request)|code_|fs_(?:write|patch|edit)|workspace_(?:write|patch|edit))/i;

function isCodeActivityName(name: string): boolean {
  return CODE_ACTIVITY_RE.test(name);
}

/** Whether one assistant turn is evidence of real code work. */
export function messageHasCode(message: Message): boolean {
  if (message.role !== 'assistant') return false;

  if (message.notebookCells && message.notebookCells.length > 0) return true;
  if (message.analysis != null) return true;
  if (message.codeVerification != null) return true;
  if (message.autonomy != null) return true;
  if (message.capability != null || message.capabilityBuild != null) return true;

  if (message.changes?.some((change) => CODE_FILE_RE.test(change.path) || (change.from ? CODE_FILE_RE.test(change.from) : false))) {
    return true;
  }

  if (message.activities?.some((activity) => isCodeActivityName(activity.name))) return true;

  if (message.content && extractPythonBlocks(message.content).length > 0) return true;

  return false;
}

/** True when any turn in the conversation involved code Eclipse wrote or ran. */
export function conversationHasCode(messages: ReadonlyArray<Message>): boolean {
  return messages.some(messageHasCode);
}
