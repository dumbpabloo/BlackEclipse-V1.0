import type { EditSpec, GuardrailIssue } from '../shared/types';
import { splitClassToken } from './class-engine';

const GLASS_CLASSES = new Set(['glass-card', 'glass-card-subtle', 'glass-card-strong', 'glass-drawer', 'glass-tooltip', 'glass-button']);
const WIDE_TRACKING = new Set(['tracking-wide', 'tracking-wider', 'tracking-widest']);

function rawBase(raw: string): string {
  return splitClassToken(raw).base;
}

function fontSizePx(base: string): number | null {
  if (!base.startsWith('text-')) return null;
  const rest = base.slice(5);
  const arbitrary = /^\[(-?\d*\.?\d+)(px|rem|em)\]$/.exec(rest);
  if (arbitrary) {
    const n = Number(arbitrary[1]);
    if (arbitrary[2] === 'px') return n;
    return n * 16;
  }
  const named: Record<string, number> = { xs: 12, sm: 14, base: 16, lg: 18, xl: 20, '2xl': 24, '3xl': 30 };
  return named[rest] ?? null;
}

export function runGuardrails(args: { classes: string[]; tag: string; edits: EditSpec[]; existingGlass?: boolean }): GuardrailIssue[] {
  const issues: GuardrailIssue[] = [];
  const bases = args.classes.map(rawBase);
  const hasGlass = bases.some((b) => GLASS_CLASSES.has(b)) || Boolean(args.existingGlass);
  const isCardOrButton = args.tag === 'button' || hasGlass || bases.some((b) => ['card', 'rounded-xl', 'rounded-2xl', 'rounded-3xl'].includes(b));

  for (const raw of args.classes) {
    const base = rawBase(raw);
    const [variantPart, ...rest] = [base];
    void variantPart;
    void rest;
    // Use the raw token for variant-aware checks below.
    const rawWithoutImportant = raw.replace(/^!/, '').replace(/!$/, '');
    const variants = splitClassToken(raw).variants;

    if (hasGlass && (base.startsWith('backdrop-blur') || rawWithoutImportant.includes('-webkit-backdrop-filter'))) {
      issues.push({
        rule: 'glass/no-double-blur',
        severity: 'error',
        message: 'Glass classes already apply backdrop-filter. Adding a backdrop-blur utility double-blurs the surface and hides the frost.',
        className: raw,
      });
    }

    if (base === 'transition-all') {
      issues.push({
        rule: 'motion/named-only',
        severity: 'error',
        message: 'Do not use transition-all. Use transition-colors or an explicit property list.',
        className: raw,
      });
    }

    if ((variants.includes('hover') || variants.includes('focus')) && /^scale-/.test(base) && isCardOrButton) {
      issues.push({
        rule: 'motion/no-hover-scale-surface',
        severity: 'error',
        message: 'Eclipse cards and buttons do not use hover:scale. Use a color, border, or elevation change instead.',
        className: raw,
      });
    }

    if (/^animate-/.test(base) && variants.length > 0 && hasGlass) {
      issues.push({
        rule: 'glass/no-persisting-animation',
        severity: 'warning',
        message: 'Animations on an ancestor of a glass surface can create a backdrop root and flatten the frost. Use animation-fill-mode: backwards or animate a sibling.',
        className: raw,
      });
    }

    if (base === 'uppercase') {
      issues.push({
        rule: 'type/no-uppercase',
        severity: 'warning',
        message: 'Eclipse labels are sentence case; all-caps labels were removed in the un-slop pass.',
        className: raw,
      });
    }

    if (WIDE_TRACKING.has(base) || /^tracking-\[/.test(base)) {
      issues.push({
        rule: 'type/no-wide-tracking',
        severity: 'warning',
        message: 'Avoid wide tracking on interface labels. Keep tracking-normal; wide tracking is only for large display type.',
        className: raw,
      });
    }

    if (base === 'font-serif') {
      issues.push({
        rule: 'type/no-font-serif',
        severity: 'warning',
        message: 'font-serif resolves to the same sans stack in Eclipse. Use an explicit vendored display family or leave the default.',
        className: raw,
      });
    }

    if (base === 'animate-fade-in' || base === 'animate-fade-in-up') {
      // Eclipse's own classes use `backwards`; keep the guardrail quiet for them.
    }

    if (hasGlass && /^rounded-/.test(base) && args.edits.some((e) => e.property === 'borderRadius')) {
      issues.push({
        rule: 'glass/radius-recipe',
        severity: 'info',
        message: 'Glass recipes are tuned for the card radius. Large radius changes are allowed; verify the inset highlight still reads correctly.',
        className: raw,
      });
    }

    if (/(^|:)(bg|text|border)-\[#b4ff42\]/.test(raw) || /(^|:)text-\[#ff3e3e\]/.test(raw)) {
      issues.push({
        rule: 'token/prefer-token',
        severity: 'warning',
        message: 'This literal matches an Eclipse brand token. Prefer bg-primary / text-primary or the destructive/bearish token so theme changes follow.',
        className: raw,
      });
    }

    const size = base.startsWith('text-') ? fontSizePx(base) : null;
    if (size != null && size < 10) {
      issues.push({
        rule: 'type/min-size',
        severity: 'error',
        message: `Font size ${size}px is below Eclipse's 10px minimum for interface text. Use fewer rows, not smaller type.`,
        className: raw,
      });
    }
  }

  // Deduplicate by rule + className so repeated checks stay readable.
  const seen = new Set<string>();
  return issues.filter((issue) => {
    const key = `${issue.rule}:${issue.className ?? ''}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
