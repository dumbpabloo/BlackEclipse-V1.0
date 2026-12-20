// ── Conversation export (Markdown / JSON) ────────────────────────────────────
// Pure formatters + browser download trigger so any chat menu can export a
// thread cleanly without pulling in extra dependencies.

import type { Conversation } from './chat-organization';

export type ConversationExportFormat = 'md' | 'json';

function safeSlug(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return slug || 'conversation';
}

export function exportFilename(conversation: Pick<Conversation, 'title'>, format: ConversationExportFormat): string {
  return `eclipse-${safeSlug(conversation.title)}.${format}`;
}

export function conversationToMarkdown(conversation: Conversation): string {
  const lines: string[] = [
    `# ${conversation.title || 'Untitled conversation'}`,
    '',
    `Exported: ${new Date().toISOString()}`,
    '',
  ];

  for (const msg of conversation.messages) {
    const roleLabel = msg.role === 'user' ? 'User' : (msg.author?.name || 'Eclipse');
    lines.push(`## ${roleLabel}`);
    lines.push('');
    if (msg.quote?.text) {
      for (const qLine of msg.quote.text.split('\n')) {
        lines.push(`> ${qLine}`);
      }
      lines.push('');
    }
    if (msg.shell) {
      lines.push(`\`\`\`sh\n$ ${msg.shell.command}\n\`\`\``);
      if (msg.shell.stdout?.trim()) lines.push(`\`\`\`\n${msg.shell.stdout.trimEnd()}\n\`\`\``);
      if (msg.shell.stderr?.trim()) lines.push(`\`\`\`\n${msg.shell.stderr.trimEnd()}\n\`\`\``);
      lines.push('');
      continue;
    }
    if (msg.error?.message) {
      lines.push(`**Error${msg.error.code ? ` (${msg.error.code})` : ''}:** ${msg.error.message}`);
      lines.push('');
    }
    if (msg.content) {
      lines.push(msg.content);
      lines.push('');
    }
  }

  return lines.join('\n').trimEnd() + '\n';
}

export function conversationToJson(conversation: Conversation): string {
  return JSON.stringify(
    {
      id: conversation.id,
      title: conversation.title,
      exportedAt: new Date().toISOString(),
      messageCount: conversation.messages.length,
      messages: conversation.messages.map((m) => ({
        id: m.id,
        role: m.role,
        content: m.content,
        ...(m.author ? { author: m.author } : {}),
        ...(m.model ? { model: m.model } : {}),
        ...(m.durationMs != null ? { durationMs: m.durationMs } : {}),
        ...(m.status ? { status: m.status } : {}),
        ...(m.error ? { error: m.error } : {}),
        ...(m.quote ? { quote: m.quote } : {}),
        ...(m.shell ? { shell: m.shell } : {}),
        ...(m.attachments ? { attachments: m.attachments } : {}),
        ...(m.feedback ? { feedback: m.feedback } : {}),
      })),
    },
    null,
    2,
  ) + '\n';
}

export function downloadConversation(conversation: Conversation, format: ConversationExportFormat): void {
  if (typeof document === 'undefined' || typeof URL === 'undefined') return;
  const body = format === 'json' ? conversationToJson(conversation) : conversationToMarkdown(conversation);
  const mime = format === 'json' ? 'application/json;charset=utf-8' : 'text/markdown;charset=utf-8';
  const blob = new Blob([body], { type: mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = exportFilename(conversation, format);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
