import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { guardExpensiveMutation } from '@/lib/api-guard';
import { runAgent } from '@/lib/agent/loop';
import { OpenAICompatibleProvider } from '@/lib/agent/openai-provider';
import { rowToEvent, upgradeEventLocation } from '@/lib/investor-eye/state';
import {
  ASK_AI_SYSTEM_PROMPT, buildAskPrompt, citationsFor, selectAskEvents,
  toAskContextEvents, type AskAiRequestContext,
} from '@/lib/investor-eye/ask-ai';

export const dynamic = 'force-dynamic';
export const maxDuration = 90;

/**
 * POST /api/investor-eye/ask   body:
 *   { question, windowHours?, iso2?, portfolioWeights? }
 *
 * AI Analyst mode. The server builds the event context itself (the browser
 * cannot inject "evidence"), then runs the shared read-only agent with the
 * Investor Eye tools. Citations are resolved back to real event ids; invented
 * [E#] references are dropped. 503 when no LLM is configured.
 */
export async function POST(request: Request) {
  const blocked = guardExpensiveMutation(request, 'investor-eye-ask', { limit: 12, windowMs: 5 * 60_000 });
  if (blocked) {
    return NextResponse.json(blocked.body, { status: blocked.status, headers: blocked.headers });
  }

  try {
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const question = typeof body.question === 'string' ? body.question.trim().slice(0, 800) : '';
    if (!question) return NextResponse.json({ error: 'question is required' }, { status: 400 });

    const windowHours = Math.max(1, Math.min(24 * 30, Number(body.windowHours) || 24));
    const iso2 = typeof body.iso2 === 'string' && /^[A-Za-z]{2}$/.test(body.iso2)
      ? body.iso2.toUpperCase()
      : null;
    const rawWeights = Array.isArray(body.portfolioWeights) ? body.portfolioWeights : [];
    const portfolioWeights = rawWeights
      .map((w) => w as { iso2?: unknown; name?: unknown; weight?: unknown })
      .filter((w) => typeof w.iso2 === 'string' && Number.isFinite(Number(w.weight)))
      .slice(0, 12)
      .map((w) => ({
        iso2: String(w.iso2).toUpperCase().slice(0, 2),
        name: String(w.name ?? w.iso2).slice(0, 60),
        weight: Math.max(0, Math.min(1, Number(w.weight))),
      }));

    const provider = new OpenAICompatibleProvider();
    if (!(await provider.isConfiguredAsync())) {
      return NextResponse.json(
        { error: 'no LLM provider configured', hint: 'Configure a provider in Settings → AI / LLM.' },
        { status: 503 },
      );
    }

    const since = new Date(Date.now() - windowHours * 3_600_000);
    const rows = await prisma.geopoliticalEvent.findMany({
      where: { publishedAt: { gte: since } },
      orderBy: { publishedAt: 'desc' },
      take: 400,
    });
    const events = selectAskEvents(
      rows.map((row) => upgradeEventLocation(rowToEvent(row))),
      { iso2, limit: 30 },
    );
    const contextEvents = toAskContextEvents(events);
    const ctx: AskAiRequestContext = { question, windowHours, iso2, portfolioWeights };

    const result = await runAgent(
      provider,
      ASK_AI_SYSTEM_PROMPT,
      buildAskPrompt(ctx, contextEvents),
      { maxIterations: 8 },
    );

    const citations = citationsFor(result.answer, contextEvents);
    return NextResponse.json({
      success: true,
      mode: 'ai',
      answer: result.answer,
      citations,
      toolCalls: result.toolCalls,
      toolErrors: result.toolErrors,
      observedEvents: contextEvents.length,
      generatedAt: new Date().toISOString(),
      disclaimer: 'AI-generated from the supplied records and read-only tools. Not verified, not a forecast, not advice.',
    });
  } catch (err) {
    console.error('[api/investor-eye/ask] error:', err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'AI answer failed' },
      { status: 500 },
    );
  }
}
