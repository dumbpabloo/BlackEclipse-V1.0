'use client';

import { Fragment, ReactNode, memo, useMemo, useRef } from 'react';
import { ExternalLink, Globe, Play } from '@/lib/icons';
import { useNotebook } from './notebook-provider';
import { InlinePythonCell } from './inline-python-cell';
import { cn } from '@/lib/utils';
import {
  BlockNode,
  InlineNode,
  collectLinks,
  extractHost,
  inlineText,
  isLinkOnly,
  isNegativeValue,
  isNumericText,
  isSourceHeading,
  isUnavailableText,
  headingSizeClass,
  isUrlText,
  parseMarkdown,
  parseMarkdownStream,
  type MarkdownParseCache,
  tableToTsv,
} from '@/lib/chat/markdown';
import { resolveColumnAlignFromCells } from '@/lib/response/table-presentation';
import { CopyButton } from './copy-button';
import { tokenizeLine, type Language, type Token } from '@/lib/code/highlight';
import { MathFormula } from '@/lib/chat/math';
import { RESPONSE_FENCE_LANGUAGE } from '@/lib/response/fence-check';
import { ResponseFenceLazy as ResponseFence } from '@/components/response/response-fence-lazy';
import { MermaidBlock } from '@/components/response/mermaid-block';
import { InteractiveBlock } from '@/components/response/interactive-block';
import { interactiveBlock } from '@/lib/response/blocks/interactive';
import { StreamingAppPreview } from './streaming-app-preview';

const FENCE_TOKEN_CLASS: Record<Token['kind'], string> = {
  plain: '',
  keyword: 'text-sky-700 dark:text-sky-300',
  string: 'text-amber-700 dark:text-amber-200',
  number: 'text-violet-700 dark:text-violet-300',
  comment: 'text-muted-foreground/65 italic',
  literal: 'text-emerald-700 dark:text-emerald-300',
};

const FENCE_LANGUAGE_MAP: Record<string, Language> = {
  ts: 'ts', tsx: 'ts', typescript: 'ts', js: 'ts', jsx: 'ts', javascript: 'ts', mjs: 'ts', cjs: 'ts',
  py: 'py', python: 'py', pyi: 'py',
  go: 'go', golang: 'go',
  rust: 'rust', rs: 'rust',
  java: 'java', kt: 'java', kotlin: 'java',
  c: 'c', h: 'c', cc: 'c', cpp: 'c', cxx: 'c',
  json: 'json', jsonc: 'json',
  css: 'css', scss: 'css', sass: 'css', less: 'css',
  html: 'html', htm: 'html', xml: 'html', svg: 'html',
  sh: 'shell', bash: 'shell', zsh: 'shell', shell: 'shell', ps1: 'shell', powershell: 'shell', cmd: 'shell', bat: 'shell',
  sql: 'sql', postgres: 'sql', sqlite: 'sql',
  md: 'md', markdown: 'md',
};

function fenceLanguage(raw?: string | null): Language {
  if (!raw) return 'plain';
  return FENCE_LANGUAGE_MAP[raw.trim().toLowerCase()] ?? 'plain';
}

function HighlightedCode({ value, language }: { value: string; language: Language }) {
  if (language === 'plain') return <>{value}</>;
  const lines = value.split('\n');
  return (
    <>
      {lines.map((line, li) => (
        <Fragment key={li}>
          {tokenizeLine(line, language).map((token, ti) => (
            <span key={ti} className={FENCE_TOKEN_CLASS[token.kind]}>{token.text}</span>
          ))}
          {li < lines.length - 1 ? '\n' : null}
        </Fragment>
      ))}
    </>
  );
}

// A complete app the model wrote in a code fence renders LIVE, not as code.
// This is the reliability path: models often answer "here's the code" with an
// ```html fence instead of the `interactive` block. Both entries land in the
// same sandboxed renderer, so the preview is identical.
const APP_FENCE_LANGUAGES = new Set(['html', 'htm', 'xhtml', 'svg', 'eclipse-app']);

// A fenced app can ask for a real series without the block envelope:
//   <!--eclipse-dataset {"symbol":"AAPL","range":"6mo","interval":"1d"}-->
// It is stripped from the document and handed to the host as `dataset`.
const DATASET_DIRECTIVE_RE = /^\s*<!--\s*eclipse-dataset\s*:?\s*(\{[\s\S]*?\})\s*-->/i;

// A ```mermaid fence is a diagram, not code. `mermaid-block` lazy-imports the
// heavy `mermaid` package inside its own effect (so the library is still only
// fetched when a diagram appears); importing the small wrapper statically avoids
// a redundant chunk-load failure path around it.

interface MarkdownProps {
  content: string;
  className?: string;
  /** Tighter spacing + smaller type for the floating ChatDock. */
  compact?: boolean;
  /**
   * True while the assistant turn is still streaming. Lets an in-progress
   * `eclipse-response` fence show a composing placeholder rather than an error.
   */
  streaming?: boolean;
  /** Called when a response `controls` block submits — re-enters the agent loop. */
  onFollowup?: (prompt: string) => void;
  /**
   * Secondary tone for interim narration streamed while a run is still working.
   * It is progress, not the answer, so it must not read at answer prominence.
   */
  muted?: boolean;
}


function PythonInlineBlock({
  code,
  onFollowup,
  fallback,
}: {
  code: string;
  onFollowup?: (prompt: string) => void;
  fallback: ReactNode;
}) {
  const notebook = useNotebook();
  if (!notebook || !notebook.chatId) return <>{fallback}</>;
  return <InlinePythonCell code={code} onAskAgent={onFollowup} />;
}

export function renderInline(nodes: InlineNode[]): ReactNode[] {
  return nodes.map((node, i) => {
    switch (node.type) {
      case 'text': {
        // An explicit "unavailable" marker reads as a muted chip, never as a
        // value — the same honesty rule as the market-data layer.
        if (isUnavailableText(node.value)) {
          return (
            <span
              key={i}
              className="rounded border border-border/50 bg-accent/20 px-1.5 py-0.5 text-[0.8em] font-medium tracking-wide text-muted-foreground/80"
              title="Data not available from the source"
            >
              {node.value.trim()}
            </span>
          );
        }
        return <Fragment key={i}>{node.value}</Fragment>;
      }
      case 'math':
        return <MathFormula key={i} value={node.value} display={node.display} />;
      case 'strong':
        return (
          <strong key={i} className="font-semibold text-foreground">
            {renderInline(node.children)}
          </strong>
        );
      case 'em':
        return <em key={i}>{renderInline(node.children)}</em>;
      case 'del':
        return (
          <del key={i} className="opacity-70">
            {renderInline(node.children)}
          </del>
        );
      case 'code':
        // A code span that is ONLY a web address is still a destination the
        // reader wants to open (models often fence a URL in backticks).
        if (isUrlText(node.value)) {
          const text = node.value.trim();
          const href = /^www\./i.test(text) ? `https://${text}` : text;
          return (
            <a
              key={i}
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              title={href}
              className="inline-flex items-baseline gap-0.5 break-all rounded-md bg-accent/40 py-0.5 font-mono text-[0.85em] text-primary underline underline-offset-2 ring-1 ring-white/10 ring-inset hover:opacity-80 dark:ring-white/5"
            >
              {text}
              <ExternalLink size="0.8em" className="translate-y-px shrink-0 opacity-60" />
            </a>
          );
        }
        // No horizontal padding or layout border here: selection highlights
        // only the text run, so extra inline width shows as a dark gap inside
        // the highlight band. The hairline is an inset ring (no layout width).
        return (
          <code
            key={i}
            className="rounded-md bg-accent/40 py-0.5 font-mono text-[0.85em] text-foreground/90 ring-1 ring-white/10 ring-inset dark:ring-white/5"
          >
            {node.value}
          </code>
        );
      case 'link': {
        const host = extractHost(node.href);
        return (
          <a
            key={i}
            href={node.href}
            target="_blank"
            rel="noopener noreferrer"
            title={host ? `${node.href}` : node.href}
            className="group/link inline-flex items-baseline gap-0.5 break-words text-primary underline underline-offset-2 transition-opacity hover:opacity-80"
          >
            {renderInline(node.children)}
            {host && (
              <ExternalLink
                size="0.8em"
                className="translate-y-px shrink-0 opacity-60 transition-opacity group-hover/link:opacity-100"
              />
            )}
          </a>
        );
      }
    }
  });
}

/**
 * A paragraph that is just one or more destinations (a bare URL line, a
 * `[title](url)` on its own, or a row of links) renders as a card, so every
 * source in an answer is visibly clickable instead of a run of plain text.
 */
function LinkCards({ links, compact }: { links: { href: string; label: string }[]; compact: boolean }) {
  return (
    <div className={cn('my-1 grid gap-2', links.length > 1 && !compact ? 'sm:grid-cols-2' : 'grid-cols-1')}>
      {links.map((link, i) => {
        const host = extractHost(link.href);
        const label = link.label.trim() || host || link.href;
        return (
          <a
            key={i}
            href={link.href}
            target="_blank"
            rel="noopener noreferrer"
            title={link.href}
            className={cn(
              'glass-card group/link flex items-start gap-3 rounded-xl border border-white/10 text-left transition-colors hover:border-primary/40 hover:bg-primary/[0.04]',
              compact ? 'p-2.5' : 'p-3',
            )}
          >
            <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
              <Globe size="1em" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13px] font-medium text-foreground group-hover/link:text-primary">
                {label}
              </span>
              {host && (
                <span className="block truncate text-[11px] text-muted-foreground/70">{host}</span>
              )}
              <span className="mt-0.5 block truncate font-mono text-[10.5px] text-muted-foreground/50">
                {link.href}
              </span>
            </span>
            <ExternalLink
              size="0.9em"
              className="mt-1 shrink-0 text-muted-foreground/50 transition-colors group-hover/link:text-primary"
            />
          </a>
        );
      })}
    </div>
  );
}

/**
 * Renders the assistant Markdown subset as real elements. Deliberately styled
 * with the frosted-glass tokens and generous vertical rhythm so full-width
 * agent replies read like a document rather than a bubble.
 */
export function Markdown({ content, className, compact = false, streaming = false, onFollowup, muted = false }: MarkdownProps) {
  // A settled turn is parsed once per content change. A streaming turn parses
  // only the part after the last completed block, so already-written prose is
  // returned by identity and its memoized `Block` never re-renders — the turn
  // stays smooth as the answer grows instead of degrading toward the end.
  const cacheRef = useRef<MarkdownParseCache | null>(null);
  const blocks = useMemo(() => {
    if (!streaming) {
      cacheRef.current = null;
      return parseMarkdown(content);
    }
    const parsed = parseMarkdownStream(cacheRef.current, content);
    cacheRef.current = parsed.cache;
    return parsed.blocks;
  }, [content, streaming]);

  return (
    <div
      className={cn(
        'break-words',
        muted ? 'text-muted-foreground/85' : 'text-foreground',
        compact ? 'space-y-2.5 leading-relaxed chat-prose-size-compact' : 'space-y-3.5 leading-[1.72] chat-prose-size',
        className,
      )}
    >
      {blocks.map((block, i) => (
        <Block
          key={i}
          block={block}
          compact={compact}
          streaming={streaming && i === blocks.length - 1}
          onFollowup={onFollowup}
        />
      ))}
    </div>
  );
}

const Block = memo(function Block({
  block,
  compact,
  streaming,
  onFollowup,
  listDepth = 0,
}: {
  block: BlockNode;
  compact: boolean;
  streaming: boolean;
  onFollowup?: (prompt: string) => void;
  listDepth?: number;
}) {
  switch (block.type) {
    case 'paragraph':
      if (isLinkOnly(block.children)) {
        return <LinkCards links={collectLinks(block.children)} compact={compact} />;
      }
      return <p className="whitespace-pre-wrap">{renderInline(block.children)}</p>;

    case 'math':
      return <MathFormula value={block.value} display />;

    case 'heading': {
      const Tag = (`h${block.level}`) as 'h1';
      // A heading that introduces sources/references reads as a quiet section
      // label rather than another loud title competing with the prose.
      const sourceSection = isSourceHeading(inlineText(block.children));
      return (
        <Tag
          className={cn(
            'tracking-tight text-foreground first:pt-0',
            sourceSection
              ? 'text-[0.8em] font-medium tracking-normal text-muted-foreground/70'
              : headingSizeClass(block.level, compact),
          )}
        >
          {renderInline(block.children)}
        </Tag>
      );
    }

    case 'code':
      // An `eclipse-response` fence is not code — it is the structured response
      // engine's entry point. Everything else is a normal code block.
      if (block.language === RESPONSE_FENCE_LANGUAGE) {
        return <ResponseFence source={block.value} streaming={streaming} compact={compact} onFollowup={onFollowup} />;
      }
      // A ```mermaid fence is a diagram, not code. Render it once the turn has
      // settled; while streaming, leave the fence as text so a half-written
      // definition never flashes a parse error.
      if (block.language === 'mermaid' && !streaming && block.value.trim()) {
        return <MermaidBlock diagram={block.value} />;
      }
      // Still streaming: show a debounced live preview of what has arrived.
      if (
        streaming &&
        block.value.trim().length >= 120 &&
        APP_FENCE_LANGUAGES.has((block.language ?? '').toLowerCase())
      ) {
        return (
          <StreamingAppPreview
            source={block.value}
            language={(block.language ?? '').toLowerCase()}
            compact={compact}
          />
        );
      }
      // An HTML/SVG app fence becomes a live sandboxed preview once the turn has
      // settled. A `svg` fence is wrapped so it centres like a figure.
      if (
        !streaming &&
        block.value.trim() &&
        APP_FENCE_LANGUAGES.has((block.language ?? '').toLowerCase())
      ) {
        let source =
          block.language?.toLowerCase() === 'svg'
            ? `<div style="display:flex;align-items:center;justify-content:center;min-height:100%">${block.value}</div>`
            : block.value;
        let dataset: unknown;
        const directive = DATASET_DIRECTIVE_RE.exec(source);
        if (directive) {
          try {
            dataset = JSON.parse(directive[1]);
            source = source.slice(directive[0].length).trimStart();
          } catch {
            dataset = undefined;
          }
        }
        const base = { type: 'interactive' as const, html: source, height: 460 };
        let parsed = interactiveBlock.safeParse(dataset ? { ...base, dataset } : base);
        if (!parsed.success && dataset) parsed = interactiveBlock.safeParse(base);
        if (parsed.success) {
          return <InteractiveBlock block={parsed.data} onFollowup={onFollowup} />;
        }
      }
      const highlightLang = fenceLanguage(block.language);
      const codePre = (
        <div className="group/code glass-card-subtle overflow-hidden rounded-xl border border-white/10 dark:border-white/5">
          <div className="flex items-center justify-between gap-2 border-b border-white/[0.06] bg-white/[0.02] px-3 py-1">
            <span className="font-mono text-[10px] text-muted-foreground/75">
              {block.language || 'text'}
            </span>
            <CopyButton
              value={block.value}
              label={block.language ? `${block.language} code` : 'code'}
              className="hover-reveal bg-transparent opacity-70 transition-opacity hover:opacity-100 focus:opacity-100"
            />
          </div>
          <pre className="overflow-x-auto p-3 text-[0.85em]">
            {block.language === 'diff' ? (
              <code className="font-mono block">
                {block.value.split('\n').map((line, i) => (
                  <span
                    key={i}
                    className={cn(
                      'block',
                      line.startsWith('+') && !line.startsWith('+++') && 'bg-emerald-500/10 text-emerald-300',
                      line.startsWith('-') && !line.startsWith('---') && 'bg-rose-500/10 text-rose-300',
                      (line.startsWith('@@') ) && 'text-sky-300/80',
                    )}
                  >
                    {line || ' '}
                  </span>
                ))}
              </code>
            ) : (
              <code className="font-mono">
                <HighlightedCode value={block.value} language={highlightLang} />
              </code>
            )}
          </pre>
        </div>
      );
      return codePre;

    case 'blockquote':
      return (
        <blockquote className="space-y-2 rounded-r-lg border-l-2 border-primary/50 bg-accent/15 py-1.5 pl-3.5 pr-3 text-foreground/85">
          {block.children.map((child, i) => (
            <Block key={i} block={child} compact={compact} streaming={streaming} onFollowup={onFollowup} />
          ))}
        </blockquote>
      );

    case 'hr':
      return <hr className="border-white/10 dark:border-white/5" />;

    case 'table': {
      // ONE alignment per column, shared by the header and every body cell.
      // Alignment is inferred from the DATA, never from the model's `:---:`
      // delimiter row: models emit those markers inconsistently, so honouring
      // them made the same table centre, left or right between answers. Explicit
      // alignment still wins in the structured contract (DataTableBlock), where
      // the app — not the model — chooses it.
      const columnAlign = block.header.map((_, ci) =>
        resolveColumnAlignFromCells(block.rows.map((row) => inlineText(row[ci] ?? []))),
      );
      return (
        <div className="group/table my-1 w-full">
          <div className="w-full overflow-x-auto pb-1">
            <table className="w-full border-collapse text-left">
              <thead>
                {/* A quiet tinted header strip + hairline: the table still reads
                    as part of the reply, but the header row is legible and
                    clearly distinguished from the body. */}
                <tr>
                  {block.header.map((cell, ci) => (
                    <th
                      key={ci}
                      className="border-b border-white/15 bg-black/[0.03] px-3 pb-2 pt-3 text-[1.05em] font-semibold tracking-tight text-foreground dark:border-white/15 dark:bg-white/[0.04]"
                      style={{ textAlign: columnAlign[ci] }}
                    >
                      {renderInline(cell)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {block.rows.map((row, ri) => (
                  <tr key={ri} className="border-b border-white/[0.06] transition-colors hover:bg-accent/15 last:border-0">
                    {row.map((cell, ci) => {
                      const text = inlineText(cell);
                      const numeric = isNumericText(text);
                      const negative = numeric && isNegativeValue(text);
                      return (
                        <td
                          key={ci}
                          className={cn(
                            'px-3 py-2.5 align-top break-words',
                            negative ? 'text-rose-500 dark:text-rose-400/90' : 'text-foreground/90',
                            numeric && 'tabular-nums',
                          )}
                          style={{ textAlign: columnAlign[ci] }}
                        >
                          {renderInline(cell)}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="hover-reveal mt-1 flex justify-end opacity-0 transition-opacity group-hover/table:opacity-100 focus-within:opacity-100">
            <CopyButton value={tableToTsv(block.header, block.rows)} label="table data" />
          </div>
        </div>
      );
    }

    case 'list': {
      const List = block.ordered ? 'ol' : 'ul';
      // A list whose items are (almost) just links is a source/reference list:
      // render it with the host shown, so a bare URL never floats unlabelled.
      const allLinks = block.items.map(collectLinks);
      const isSourceList =
        block.items.length > 0 &&
        allLinks.every((links, i) => links.length > 0 && inlineText(block.items[i]).trim() === links.map((l) => l.label).join(''));
      if (isSourceList) {
        return (
          <List className="space-y-1.5 pl-0 list-none">
            {block.items.map((item, i) => {
              const links = allLinks[i];
              const nested = block.sublists?.[i];
              return (
                <li key={i} className="flex flex-col gap-0.5 border-l-2 border-border/40 pl-3">
                  {links.map((l, li) => {
                    const host = extractHost(l.href);
                    return (
                      <a
                        key={li}
                        href={l.href}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="group/src inline-flex items-baseline gap-1 text-primary underline underline-offset-2 hover:opacity-80"
                      >
                        <span className="truncate">{l.label || host || l.href}</span>
                        {host && l.label && (
                          <span className="shrink-0 text-[0.8em] text-muted-foreground/60">{host}</span>
                        )}
                        <ExternalLink size="0.75em" className="shrink-0 opacity-60 transition-opacity group-hover/src:opacity-100" />
                      </a>
                    );
                  })}
                  {nested && nested.length > 0 && (
                    <div className="mt-1 space-y-1">
                      {nested.map((child, ci) => (
                        <Block
                          key={ci}
                          block={child}
                          compact={compact}
                          streaming={streaming}
                          onFollowup={onFollowup}
                          listDepth={listDepth + 1}
                        />
                      ))}
                    </div>
                  )}
                </li>
              );
            })}
          </List>
        );
      }
      const markerClass = block.ordered
        ? 'list-decimal'
        : listDepth === 0
          ? 'list-disc'
          : listDepth === 1
            ? 'list-[circle]'
            : 'list-[square]';
      return (
        <List
          start={block.ordered && block.start && block.start > 1 ? block.start : undefined}
          className={cn(
            compact ? 'space-y-1.5 pl-5' : 'space-y-2 pl-5',
            markerClass,
          )}
        >
          {block.items.map((item, i) => {
            const nested = block.sublists?.[i];
            return (
              <li key={i} className="pl-0.5">
                {renderInline(item)}
                {nested && nested.length > 0 && (
                  <div className="mt-1.5 space-y-1.5">
                    {nested.map((child, ci) => (
                      <Block
                        key={ci}
                        block={child}
                        compact={compact}
                        streaming={streaming}
                        onFollowup={onFollowup}
                        listDepth={listDepth + 1}
                      />
                    ))}
                  </div>
                )}
              </li>
            );
          })}
        </List>
      );
    }
  }
});
