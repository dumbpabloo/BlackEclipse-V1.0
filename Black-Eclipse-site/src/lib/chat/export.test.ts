import { describe, expect, it } from 'vitest';
import type { Conversation } from './chat-organization';
import { conversationToJson, conversationToMarkdown, exportFilename } from './export';

const sample: Conversation = {
  id: 'conv_1',
  title: 'NVDA Q3 Research / Margin Check',
  timestamp: 1700000000000,
  messages: [
    { id: 'm1', role: 'user', content: 'Summarize NVDA gross margin.' },
    { id: 'm2', role: 'assistant', content: 'Gross margin was 74.6%.', status: 'completed', durationMs: 1200 },
  ],
};

describe('conversation export', () => {
  it('builds a safe filename', () => {
    expect(exportFilename(sample, 'md')).toBe('eclipse-nvda-q3-research-margin-check.md');
    expect(exportFilename({ title: '!!!' }, 'json')).toBe('eclipse-conversation.json');
  });

  it('exports markdown with roles and message content', () => {
    const md = conversationToMarkdown(sample);
    expect(md).toContain('# NVDA Q3 Research / Margin Check');
    expect(md).toContain('## User');
    expect(md).toContain('Summarize NVDA gross margin.');
    expect(md).toContain('## Eclipse');
    expect(md).toContain('Gross margin was 74.6%.');
  });

  it('exports valid JSON preserving metadata', () => {
    const parsed = JSON.parse(conversationToJson(sample));
    expect(parsed.id).toBe('conv_1');
    expect(parsed.messageCount).toBe(2);
    expect(parsed.messages[1].durationMs).toBe(1200);
  });
});
