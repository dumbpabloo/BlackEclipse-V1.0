import type { EditSpec, PropertyKey } from '../shared/types';
import type { ComputedStyle } from './types';

/** Parse/build helpers shared by the Inspector's shadow builder and CSS copy/paste. */

export interface BoxShadowParts {
  inset: boolean;
  x: number;
  y: number;
  blur: number;
  spread: number;
  color: string;
  alpha: number;
}

export const DEFAULT_BOX_SHADOW: BoxShadowParts = { inset: false, x: 0, y: 8, blur: 24, spread: 0, color: '#000000', alpha: 35 };

function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const clean = hex.trim().replace(/^#/, '');
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean.padEnd(6, '0').slice(0, 6);
  return {
    r: Number.parseInt(full.slice(0, 2), 16) || 0,
    g: Number.parseInt(full.slice(2, 4), 16) || 0,
    b: Number.parseInt(full.slice(4, 6), 16) || 0,
  };
}

function rgbToHex(r: number, g: number, b: number): string {
  return `#${[r, g, b].map((n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0')).join('')}`;
}

export function parseBoxShadow(value: string | undefined): BoxShadowParts | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed || /^(none|sm|2xs|xs|md|lg|xl|2xl)$/i.test(trimmed)) return null;
  const inset = /(^|\s)inset(\s|$)/i.test(trimmed);
  let rest = trimmed.replace(/(^|\s)inset(\s|$)/gi, ' ').trim();
  let color = DEFAULT_BOX_SHADOW.color;
  let alpha = DEFAULT_BOX_SHADOW.alpha;
  const rgbMatch = /rgba?\(([^)]+)\)/i.exec(rest);
  const hexMatch = /#[0-9a-f]{3,8}\b/i.exec(rest);
  if (rgbMatch) {
    const parts = rgbMatch[1].split(/[,\s/]+/).filter(Boolean).map(Number);
    if (parts.length >= 3 && parts.slice(0, 3).every(Number.isFinite)) {
      color = rgbToHex(parts[0], parts[1], parts[2]);
      if (parts.length >= 4 && Number.isFinite(parts[3])) alpha = Math.round(Math.max(0, Math.min(1, parts[3])) * 100);
    }
    rest = rest.replace(rgbMatch[0], ' ');
  } else if (hexMatch) {
    color = hexMatch[0].length === 4 ? `#${hexMatch[0].slice(1).split('').map((c) => c + c).join('')}` : hexMatch[0].slice(0, 7);
    rest = rest.replace(hexMatch[0], ' ');
  }
  const lengths = [...rest.matchAll(/-?\d*\.?\d+px/gi)].map((m) => Number.parseFloat(m[0])).filter(Number.isFinite);
  if (lengths.length < 2) return null;
  return {
    inset,
    x: lengths[0] ?? 0,
    y: lengths[1] ?? 0,
    blur: lengths[2] ?? 0,
    spread: lengths[3] ?? 0,
    color,
    alpha,
  };
}

export function buildBoxShadow(parts: BoxShadowParts): string {
  const { r, g, b } = hexToRgb(parts.color);
  const alpha = Math.max(0, Math.min(1, parts.alpha / 100));
  const alphaText = Number(alpha.toFixed(2));
  const prefix = parts.inset ? 'inset ' : '';
  return `${prefix}${parts.x}px ${parts.y}px ${parts.blur}px ${parts.spread}px rgba(${r}, ${g}, ${b}, ${alphaText})`;
}

export const BACKGROUND_IMAGE_PRESETS: Array<{ id: string; label: string; value: string }> = [
  { id: 'lime', label: 'Lime wash', value: 'linear-gradient(135deg, rgba(163, 255, 74, 0.16), transparent 62%)' },
  { id: 'blue', label: 'Blue wash', value: 'linear-gradient(135deg, rgba(114, 185, 255, 0.16), transparent 62%)' },
  { id: 'graphite', label: 'Graphite', value: 'linear-gradient(180deg, rgba(255, 255, 255, 0.06), rgba(255, 255, 255, 0))' },
];

const PX_KEYS: Array<[keyof ComputedStyle, string]> = [
  ['paddingTop', 'padding-top'],
  ['paddingRight', 'padding-right'],
  ['paddingBottom', 'padding-bottom'],
  ['paddingLeft', 'padding-left'],
  ['marginTop', 'margin-top'],
  ['marginRight', 'margin-right'],
  ['marginBottom', 'margin-bottom'],
  ['marginLeft', 'margin-left'],
];

function finitePx(n: unknown): string | null {
  return typeof n === 'number' && Number.isFinite(n) ? `${Math.round(n * 100) / 100}px` : null;
}

function isTransparentColor(value: string): boolean {
  const v = value.replace(/\s+/g, '').toLowerCase();
  return !v || v === 'transparent' || v === 'rgba(0,0,0,0)';
}

function computedDisplayToCss(display: string): string {
  return display === 'hidden' ? 'none' : display;
}

function computedFlexDirectionToCss(value: string): string {
  return value === 'col' ? 'column' : value === 'col-reverse' ? 'column-reverse' : value;
}

/** Copyable CSS declarations for the currently selected element's computed design style. */
export function computedStyleToCss(computed: ComputedStyle): string {
  const lines: string[] = [];
  const push = (property: string, value: string | null | undefined): void => {
    if (value == null) return;
    const text = String(value).trim();
    if (!text) return;
    lines.push(`${property}: ${text};`);
  };

  const padding = [computed.paddingTop, computed.paddingRight, computed.paddingBottom, computed.paddingLeft];
  if (padding.every((n) => Number.isFinite(n))) {
    if (padding.every((n) => Math.abs(n - padding[0]) < 0.01)) push('padding', finitePx(padding[0]));
    else push('padding', padding.map((n) => finitePx(n)).join(' '));
  }
  const margin = [computed.marginTop, computed.marginRight, computed.marginBottom, computed.marginLeft];
  if (margin.every((n) => Number.isFinite(n))) {
    if (margin.every((n) => Math.abs(n - margin[0]) < 0.01)) push('margin', finitePx(margin[0]));
    else push('margin', margin.map((n) => finitePx(n)).join(' '));
  }
  if (Number.isFinite(computed.gap) || Number.isFinite(computed.rowGap)) {
    const col = Number.isFinite(computed.gap) ? computed.gap : 0;
    const row = Number.isFinite(computed.rowGap) ? computed.rowGap : col;
    if (Math.abs(col - row) < 0.01) push('gap', finitePx(row));
    else {
      push('column-gap', finitePx(col));
      push('row-gap', finitePx(row));
    }
  }

  // Typography
  push('font-size', finitePx(computed.fontSize));
  if (Number.isFinite(computed.fontWeight) && computed.fontWeight > 0) push('font-weight', String(computed.fontWeight));
  push('font-family', computed.fontFamily);
  if (Number.isFinite(computed.lineHeight) && computed.lineHeight > 0) push('line-height', finitePx(computed.lineHeight));
  if (Number.isFinite(computed.letterSpacing)) push('letter-spacing', finitePx(computed.letterSpacing));
  if (computed.textTransform && computed.textTransform !== 'none') push('text-transform', computed.textTransform);
  if (computed.textAlign) push('text-align', computed.textAlign);
  if (computed.color) push('color', computed.color);
  if (computed.textDecoration && computed.textDecoration !== 'none') push('text-decoration-line', computed.textDecoration);
  if (computed.fontStyle && computed.fontStyle !== 'normal') push('font-style', computed.fontStyle);
  if (computed.whiteSpace && computed.whiteSpace !== 'normal') push('white-space', computed.whiteSpace);

  // Fill & glass
  if (computed.backgroundColor && !isTransparentColor(computed.backgroundColor)) push('background-color', computed.backgroundColor);
  if (computed.backgroundImage && computed.backgroundImage !== 'none') push('background-image', computed.backgroundImage);
  push('backdrop-filter', /^blur\([^)]+\)$/i.test(computed.backdropFilter ?? '') ? computed.backdropFilter : null);

  // Border & radius
  if (computed.borderTopWidth > 0) {
    push('border-width', finitePx(computed.borderTopWidth));
    if (computed.borderStyle && computed.borderStyle !== 'none') push('border-style', computed.borderStyle);
    if (computed.borderColor) push('border-color', computed.borderColor);
  }
  const radii = [computed.borderRadiusTop, computed.borderRadiusRight, computed.borderRadiusBottom, computed.borderRadiusLeft];
  if (radii.every((n) => Number.isFinite(n))) {
    if (radii.every((n) => Math.abs(n - radii[0]) < 0.01)) push('border-radius', finitePx(radii[0]));
    else {
      push('border-top-left-radius', finitePx(radii[0]));
      push('border-top-right-radius', finitePx(radii[1]));
      push('border-bottom-right-radius', finitePx(radii[2]));
      push('border-bottom-left-radius', finitePx(radii[3]));
    }
  }

  // Effects
  if (computed.boxShadow && computed.boxShadow !== 'none') push('box-shadow', computed.boxShadow);
  if (computed.textShadow && computed.textShadow !== 'none') push('text-shadow', computed.textShadow);
  if (Number.isFinite(computed.opacity) && computed.opacity < 100) push('opacity', String(Number((computed.opacity / 100).toFixed(2))));
  if (computed.filter && computed.filter !== 'none') push('filter', computed.filter);

  // Layout
  if (computed.display) push('display', computedDisplayToCss(computed.display));
  const flexish = /flex|grid/.test(computed.display ?? '');
  if (flexish && computed.flexDirection) push('flex-direction', computedFlexDirectionToCss(computed.flexDirection));
  if (flexish && computed.alignItems) push('align-items', computed.alignItems);
  if (flexish && computed.justifyContent) push('justify-content', computed.justifyContent);
  if (/flex/.test(computed.display ?? '') && computed.flexWrap && computed.flexWrap !== 'nowrap') push('flex-wrap', computed.flexWrap);
  if (/grid/.test(computed.display ?? '') && computed.gridTemplateColumns && computed.gridTemplateColumns !== 'none') push('grid-template-columns', computed.gridTemplateColumns);
  if (computed.objectFit && computed.objectFit !== 'fill') push('object-fit', computed.objectFit);
  if (computed.position && computed.position !== 'static') {
    push('position', computed.position);
    for (const side of ['top', 'right', 'bottom', 'left'] as const) {
      const value = computed[side];
      if (value && value !== 'auto') push(side, value);
    }
  }
  if (computed.zIndex && computed.zIndex !== 'auto') push('z-index', computed.zIndex);
  if (computed.overflowX && computed.overflowX !== 'visible') push('overflow', computed.overflowX);
  return lines.join('\n');
}

function colorToCss(value: string): string {
  const token = /^token:([a-z0-9-]+)(?:\/(\d{1,3}))?$/i.exec(value.trim());
  if (!token) return value;
  const [, name, percent] = token;
  if (percent) return `color-mix(in oklab, var(--${name}) ${Math.max(0, Math.min(100, Number(percent)))}%, transparent)`;
  return `var(--${name})`;
}

function lengthToCss(value: string, unit = 'px'): string {
  const v = value.trim();
  if (/^-?\d*\.?\d+$/.test(v)) return Math.abs(Number(v)) < 0.0001 ? '0' : `${v}${unit}`;
  if (v === '0') return '0';
  return v;
}

const FONT_SIZE_PX: Record<string, string> = { xs: '12px', sm: '14px', base: '16px', lg: '18px', xl: '20px', '2xl': '24px', '3xl': '30px', '4xl': '36px', '5xl': '48px', '6xl': '60px' };
const WEIGHT_NUM: Record<string, string> = { thin: '100', extralight: '200', light: '300', normal: '400', medium: '500', semibold: '600', bold: '700', extrabold: '800', black: '900' };
const LEADING_MAP: Record<string, string> = { none: '1', tight: '1.25', snug: '1.375', normal: '1.5', relaxed: '1.625', loose: '2' };
const TRACKING_MAP: Record<string, string> = { tighter: '-0.05em', tight: '-0.025em', normal: '0', wide: '0.025em', wider: '0.05em', widest: '0.1em' };
const BLUR_MAP: Record<string, string> = { none: '0px', xs: '4px', sm: '8px', md: '12px', lg: '16px', xl: '24px', '2xl': '40px', '3xl': '64px' };

function sizeKeywordToCss(property: PropertyKey, value: string): string {
  const v = value.trim().toLowerCase();
  if (v === 'auto') return 'auto';
  if (v === 'full') return '100%';
  if (v === 'fit') return 'fit-content';
  if (v === 'min') return 'min-content';
  if (v === 'max') return 'max-content';
  if (v === 'screen') {
    if (property === 'width' || property === 'minWidth' || property === 'maxWidth') return '100vw';
    return '100vh';
  }
  if (/^(sv|dv)(w|h)$/.test(v)) return `100${v}`;
  if (v === 'none') return 'none';
  if (/^-?\d+(\.\d+)?%$/.test(v)) return v;
  return lengthToCss(value);
}

function offsetToCss(value: string): string {
  const v = value.trim().toLowerCase();
  if (v === 'auto') return 'auto';
  if (v === 'full') return '100%';
  if (/^-?\d+(\.\d+)?%$/.test(v)) return v;
  return lengthToCss(value);
}

/**
 * CSS declarations for a base (non-variant) semantic edit. The preview runtime applies these
 * as inline `!important` overrides on top of the compiled Tailwind classes, so legacy Eclipse
 * global `!important` rules cannot swallow an Inspector change or leave the wrong text color.
 */
export function editsToInlineStyle(edits: EditSpec[]): Record<string, string> {
  const map = new Map<string, string>();
  for (const edit of edits) {
    if (edit.variant) continue;
    const raw = edit.value.trim();
    if (!raw) continue;
    const entries: Array<[string, string]> = [];
    const spacing = (prefix: string, value: string): string => {
      const v = value.trim().toLowerCase();
      if (v === 'auto') return 'auto';
      if (/^-?\d+(\.\d+)?%$/.test(v)) return v;
      return lengthToCss(value);
    };
    switch (edit.property) {
      case 'padding': entries.push(['padding', spacing('padding', raw)]); break;
      case 'paddingX': entries.push(['padding-left', spacing('padding', raw)], ['padding-right', spacing('padding', raw)]); break;
      case 'paddingY': entries.push(['padding-top', spacing('padding', raw)], ['padding-bottom', spacing('padding', raw)]); break;
      case 'paddingTop': entries.push(['padding-top', spacing('padding', raw)]); break;
      case 'paddingRight': entries.push(['padding-right', spacing('padding', raw)]); break;
      case 'paddingBottom': entries.push(['padding-bottom', spacing('padding', raw)]); break;
      case 'paddingLeft': entries.push(['padding-left', spacing('padding', raw)]); break;
      case 'margin': entries.push(['margin', spacing('margin', raw)]); break;
      case 'marginX': entries.push(['margin-left', spacing('margin', raw)], ['margin-right', spacing('margin', raw)]); break;
      case 'marginY': entries.push(['margin-top', spacing('margin', raw)], ['margin-bottom', spacing('margin', raw)]); break;
      case 'marginTop': entries.push(['margin-top', spacing('margin', raw)]); break;
      case 'marginRight': entries.push(['margin-right', spacing('margin', raw)]); break;
      case 'marginBottom': entries.push(['margin-bottom', spacing('margin', raw)]); break;
      case 'marginLeft': entries.push(['margin-left', spacing('margin', raw)]); break;
      case 'gap': entries.push(['gap', spacing('gap', raw)]); break;
      case 'gapX': entries.push(['column-gap', spacing('gap', raw)]); break;
      case 'gapY': entries.push(['row-gap', spacing('gap', raw)]); break;
      case 'width': entries.push(['width', sizeKeywordToCss('width', raw)]); break;
      case 'height': entries.push(['height', sizeKeywordToCss('height', raw)]); break;
      case 'minWidth': entries.push(['min-width', sizeKeywordToCss('minWidth', raw)]); break;
      case 'minHeight': entries.push(['min-height', sizeKeywordToCss('minHeight', raw)]); break;
      case 'maxWidth': entries.push(['max-width', sizeKeywordToCss('maxWidth', raw)]); break;
      case 'maxHeight': entries.push(['max-height', sizeKeywordToCss('maxHeight', raw)]); break;
      case 'fontSize': entries.push(['font-size', FONT_SIZE_PX[raw.toLowerCase()] ?? lengthToCss(raw)]); break;
      case 'fontWeight': entries.push(['font-weight', WEIGHT_NUM[raw.toLowerCase()] ?? raw]); break;
      case 'fontFamily': {
        const v = raw.toLowerCase();
        const family = v === 'mono' ? 'var(--font-mono)' : v === 'heading' ? 'var(--font-heading)' : v === 'serif' ? 'var(--font-serif)' : 'var(--font-sans)';
        entries.push(['font-family', family]);
        break;
      }
      case 'lineHeight': {
        const v = raw.toLowerCase();
        if (LEADING_MAP[v]) entries.push(['line-height', LEADING_MAP[v]]);
        else if (/^\d*\.?\d+$/.test(raw)) entries.push(['line-height', Number(raw) < 5 ? raw : `${raw}px`]);
        else entries.push(['line-height', raw]);
        break;
      }
      case 'letterSpacing': entries.push(['letter-spacing', TRACKING_MAP[raw.toLowerCase()] ?? lengthToCss(raw)]); break;
      case 'textColor': entries.push(['color', colorToCss(raw)]); break;
      case 'textAlign': entries.push(['text-align', raw]); break;
      case 'textTransform': entries.push(['text-transform', raw === 'normal-case' ? 'none' : raw]); break;
      case 'textDecoration': entries.push(['text-decoration-line', raw === 'no-underline' ? 'none' : raw]); break;
      case 'fontStyle': entries.push(['font-style', raw === 'not-italic' ? 'normal' : raw]); break;
      case 'whiteSpace': entries.push(['white-space', raw]); break;
      case 'backgroundColor': entries.push(['background-color', colorToCss(raw)]); break;
      case 'backgroundImage': entries.push(['background-image', raw]); break;
      case 'borderWidth': entries.push(['border-width', lengthToCss(raw)]); break;
      case 'borderColor': entries.push(['border-color', colorToCss(raw)]); break;
      case 'borderStyle': entries.push(['border-style', raw]); break;
      case 'borderRadius': entries.push(['border-radius', raw === 'full' ? '9999px' : raw === 'none' ? '0' : lengthToCss(raw)]); break;
      case 'borderRadiusTop': {
        const v = raw === 'full' ? '9999px' : raw === 'none' ? '0' : lengthToCss(raw);
        entries.push(['border-top-left-radius', v], ['border-top-right-radius', v]);
        break;
      }
      case 'borderRadiusRight': {
        const v = raw === 'full' ? '9999px' : raw === 'none' ? '0' : lengthToCss(raw);
        entries.push(['border-top-right-radius', v], ['border-bottom-right-radius', v]);
        break;
      }
      case 'borderRadiusBottom': {
        const v = raw === 'full' ? '9999px' : raw === 'none' ? '0' : lengthToCss(raw);
        entries.push(['border-bottom-right-radius', v], ['border-bottom-left-radius', v]);
        break;
      }
      case 'borderRadiusLeft': {
        const v = raw === 'full' ? '9999px' : raw === 'none' ? '0' : lengthToCss(raw);
        entries.push(['border-top-left-radius', v], ['border-bottom-left-radius', v]);
        break;
      }
      case 'boxShadow': {
        const v = raw.toLowerCase();
        if (v === 'none') entries.push(['box-shadow', 'none']);
        else if (/^(2xs|xs|sm|md|lg|xl|2xl)$/.test(v)) entries.push(['box-shadow', `var(--shadow-${v})`]);
        else entries.push(['box-shadow', raw]);
        break;
      }
      case 'textShadow': {
        const v = raw.toLowerCase();
        if (v === 'none') entries.push(['text-shadow', 'none']);
        else if (!/^(xs|sm|md|lg)$/.test(v)) entries.push(['text-shadow', raw]);
        break;
      }
      case 'blur': entries.push(['filter', `blur(${BLUR_MAP[raw.toLowerCase()] ?? lengthToCss(raw)})`]); break;
      case 'backdropBlur': entries.push(['backdrop-filter', `blur(${BLUR_MAP[raw.toLowerCase()] ?? lengthToCss(raw)})`]); break;
      case 'opacity': {
        const n = Number.parseFloat(raw);
        if (Number.isFinite(n)) entries.push(['opacity', String(Math.max(0, Math.min(1, n > 1 ? n / 100 : n)))]);
        break;
      }
      case 'overflow': entries.push(['overflow', raw]); break;
      case 'display': entries.push(['display', raw === 'hidden' ? 'none' : raw]); break;
      case 'flexDirection': entries.push(['flex-direction', raw === 'col' ? 'column' : raw === 'col-reverse' ? 'column-reverse' : raw]); break;
      case 'alignItems': entries.push(['align-items', raw === 'start' ? 'flex-start' : raw === 'end' ? 'flex-end' : raw]); break;
      case 'justifyContent': {
        const mapValue: Record<string, string> = { start: 'flex-start', end: 'flex-end', between: 'space-between', around: 'space-around', evenly: 'space-evenly' };
        entries.push(['justify-content', mapValue[raw] ?? raw]);
        break;
      }
      case 'flexWrap': entries.push(['flex-wrap', raw]); break;
      case 'gridTemplateColumns': entries.push(['grid-template-columns', raw === 'none' ? 'none' : `repeat(${raw}, minmax(0, 1fr))`]); break;
      case 'position': entries.push(['position', raw]); break;
      case 'top': entries.push(['top', offsetToCss(raw)]); break;
      case 'right': entries.push(['right', offsetToCss(raw)]); break;
      case 'bottom': entries.push(['bottom', offsetToCss(raw)]); break;
      case 'left': entries.push(['left', offsetToCss(raw)]); break;
      case 'zIndex': entries.push(['z-index', raw]); break;
      case 'objectFit': entries.push(['object-fit', raw]); break;
      default: break;
    }
    for (const [prop, value] of entries) map.set(prop, value);
  }
  return Object.fromEntries(map);
}

export interface SkippedDeclaration {
  property: string;
  reason: string;
}

export interface ParsedCss {
  edits: EditSpec[];
  skipped: SkippedDeclaration[];
}

function splitTopLevel(value: string, separator: ';' | '\n' | 'whitespace'): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let start = 0;
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i];
    if (quote) {
      if (ch === quote && value[i - 1] !== '\\') quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '(') depth += 1;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    const isSep = depth === 0 && ((separator === ';' ? ch === ';' : separator === '\n' ? ch === '\n' : /\s/.test(ch)));
    if (isSep) {
      const piece = value.slice(start, i).trim();
      if (piece) out.push(piece);
      start = i + 1;
    }
  }
  const tail = value.slice(start).trim();
  if (tail) out.push(tail);
  return out;
}

function cleanCssValue(value: string): string {
  return value.replace(/!important/gi, '').trim();
}

function makeEdit(property: PropertyKey, value: string, variant?: string): EditSpec {
  return { property, value, variant: variant || undefined };
}

function looksTransparent(value: string): boolean {
  const v = value.replace(/\s+/g, '').toLowerCase();
  return v === 'transparent' || v === 'rgba(0,0,0,0)' || v === 'none';
}

function boxShorthand(parts: string[]): { top: string; right: string; bottom: string; left: string } | null {
  // Re-join function values that contain spaces (already kept by splitTopLevel).
  if (parts.length === 1) return { top: parts[0], right: parts[0], bottom: parts[0], left: parts[0] };
  if (parts.length === 2) return { top: parts[0], right: parts[1], bottom: parts[0], left: parts[1] };
  if (parts.length === 3) return { top: parts[0], right: parts[1], bottom: parts[2], left: parts[1] };
  if (parts.length === 4) return { top: parts[0], right: parts[1], bottom: parts[2], left: parts[3] };
  return null;
}

function parseFontFamily(value: string): string {
  const lower = value.toLowerCase();
  if (/mono|consolas|courier|cascadia|jetbrains/.test(lower)) return 'mono';
  if (/heading|display|outfit|sora|grotesk/.test(lower)) return 'heading';
  if (/georgia|times|palatino/.test(lower) && !/sans-serif/.test(lower)) return 'serif';
  if (/\bserif\b/.test(lower) && !/sans-serif/.test(lower)) return 'serif';
  return 'sans';
}

/** Turn pasted CSS declarations into semantic EditSpecs that the class engine can apply. */
export function cssToEdits(input: string, variant?: string): ParsedCss {
  const edits: EditSpec[] = [];
  const skipped: SkippedDeclaration[] = [];
  const push = (property: PropertyKey, value: string): void => {
    edits.push(makeEdit(property, value, variant));
  };
  const skip = (property: string, reason: string): void => {
    skipped.push({ property, reason });
  };
  if (!input || !input.trim()) return { edits, skipped };
  const text = input.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\r/g, '');
  const declarations = splitTopLevel(text, ';').flatMap((piece) => (piece.includes(':') ? [piece] : splitTopLevel(piece, '\n')));
  for (const rawDeclaration of declarations) {
    const colon = rawDeclaration.indexOf(':');
    if (colon <= 0) {
      skip(rawDeclaration.trim().slice(0, 32), 'not a CSS declaration');
      continue;
    }
    const prop = rawDeclaration.slice(0, colon).trim().toLowerCase().replace(/\s+/g, '-');
    const value = cleanCssValue(rawDeclaration.slice(colon + 1));
    if (!prop || !value) continue;
    if (/^(inherit|initial|unset|revert|revert-layer)$/i.test(value)) {
      skip(prop, `"${value}" is not supported`);
      continue;
    }
    switch (prop) {
      case 'padding':
      case 'margin': {
        const sides = prop === 'padding'
          ? (['paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft'] as const)
          : (['marginTop', 'marginRight', 'marginBottom', 'marginLeft'] as const);
        const values = splitTopLevel(value, 'whitespace');
        const box = boxShorthand(values);
        if (!box) {
          skip(prop, 'box shorthand needs 1–4 values');
          break;
        }
        if (values.length === 1) push(prop, values[0]);
        else {
          push(sides[0], box.top);
          push(sides[1], box.right);
          push(sides[2], box.bottom);
          push(sides[3], box.left);
        }
        break;
      }
      case 'padding-top': push('paddingTop', value); break;
      case 'padding-right': push('paddingRight', value); break;
      case 'padding-bottom': push('paddingBottom', value); break;
      case 'padding-left': push('paddingLeft', value); break;
      case 'margin-top': push('marginTop', value); break;
      case 'margin-right': push('marginRight', value); break;
      case 'margin-bottom': push('marginBottom', value); break;
      case 'margin-left': push('marginLeft', value); break;
      case 'gap': {
        const values = splitTopLevel(value, 'whitespace');
        if (values.length === 1) push('gap', values[0]);
        else if (values.length === 2) {
          push('gapY', values[0]);
          push('gapX', values[1]);
        } else skip(prop, 'gap takes one or two values');
        break;
      }
      case 'row-gap': push('gapY', value); break;
      case 'column-gap': push('gapX', value); break;
      case 'width': push('width', value); break;
      case 'height': push('height', value); break;
      case 'min-width': push('minWidth', value); break;
      case 'min-height': push('minHeight', value); break;
      case 'max-width': push('maxWidth', value); break;
      case 'max-height': push('maxHeight', value); break;
      case 'font-size': push('fontSize', value); break;
      case 'font-weight': push('fontWeight', value); break;
      case 'font-family': push('fontFamily', parseFontFamily(value)); break;
      case 'line-height': push('lineHeight', value === 'normal' ? 'normal' : value); break;
      case 'letter-spacing': push('letterSpacing', value === 'normal' ? '0px' : value); break;
      case 'text-transform': push('textTransform', value === 'none' ? 'normal-case' : value); break;
      case 'text-align': push('textAlign', value); break;
      case 'white-space': push('whiteSpace', value); break;
      case 'color': push('textColor', value); break;
      case 'font-style': push('fontStyle', value === 'normal' ? 'not-italic' : /^oblique/i.test(value) ? 'italic' : value); break;
      case 'text-decoration':
      case 'text-decoration-line': {
        if (/\bnone\b/i.test(value)) push('textDecoration', 'no-underline');
        else if (/\bunderline\b/i.test(value)) push('textDecoration', 'underline');
        else if (/\bline-through\b/i.test(value)) push('textDecoration', 'line-through');
        else if (/\boverline\b/i.test(value)) push('textDecoration', 'overline');
        else skip(prop, 'unsupported text decoration value');
        break;
      }
      case 'background-color': {
        if (looksTransparent(value)) break;
        push('backgroundColor', value);
        break;
      }
      case 'background-image': {
        if (value.toLowerCase() === 'none') push('backgroundImage', 'none');
        else if (/(gradient|url|image-set|element)\(/i.test(value)) push('backgroundImage', value);
        else skip(prop, 'expected a CSS gradient or url(...)');
        break;
      }
      case 'background': {
        if (/(gradient|url|image-set)\(/i.test(value)) push('backgroundImage', value);
        else if (/^[#a-z0-9(),.%\s-]+$/i.test(value) && !/\b(no-repeat|repeat|cover|contain|center|fixed|scroll)\b/i.test(value)) push('backgroundColor', value);
        else skip(prop, 'use background-color or background-image');
        break;
      }
      case 'border':
      case 'border-width':
      case 'border-style':
      case 'border-color': {
        if (prop === 'border-width') { push('borderWidth', value); break; }
        if (prop === 'border-style') { push('borderStyle', value); break; }
        if (prop === 'border-color') {
          if (!looksTransparent(value)) push('borderColor', value);
          break;
        }
        const tokens = splitTopLevel(value, 'whitespace');
        let matched = false;
        for (const token of tokens) {
          if (/^(solid|dashed|dotted|double|none|hidden)$/i.test(token)) { push('borderStyle', token.toLowerCase()); matched = true; }
          else if (/^(0|\d*\.?\d+(px|rem|em))$/i.test(token)) {
            const number = Number.parseFloat(token);
            const px = /rem$/i.test(token) ? number * 16 : /em$/i.test(token) ? number * 16 : number;
            push('borderWidth', `${px}px`);
            matched = true;
          } else if (/^(#[0-9a-f]+|rgba?\(|hsla?\()/i.test(token) || /^[a-z]+$/i.test(token)) {
            if (!/^(thin|medium|thick)$/i.test(token) && token.toLowerCase() !== 'none' && !looksTransparent(token)) {
              push('borderColor', token);
              matched = true;
            }
          }
        }
        if (!matched) skip(prop, 'could not parse border shorthand');
        break;
      }
      case 'border-radius': {
        const values = splitTopLevel(value, 'whitespace');
        if (values.length === 1) push('borderRadius', values[0]);
        else skip(prop, 'per-corner radius shorthand is not supported; use single radius or corner longhands');
        break;
      }
      case 'border-top-left-radius': push('borderRadiusTop', splitTopLevel(value, 'whitespace')[0]); break;
      case 'border-top-right-radius': push('borderRadiusRight', splitTopLevel(value, 'whitespace')[0]); break;
      case 'border-bottom-right-radius': push('borderRadiusBottom', splitTopLevel(value, 'whitespace')[0]); break;
      case 'border-bottom-left-radius': push('borderRadiusLeft', splitTopLevel(value, 'whitespace')[0]); break;
      case 'border-top-width':
      case 'border-right-width':
      case 'border-bottom-width':
      case 'border-left-width':
        skip(prop, 'per-side border widths are not supported yet');
        break;
      case 'box-shadow': push('boxShadow', value.toLowerCase() === 'none' ? 'none' : value); break;
      case 'text-shadow': push('textShadow', value.toLowerCase() === 'none' ? 'none' : value); break;
      case 'opacity': {
        const n = Number.parseFloat(value);
        if (!Number.isFinite(n)) { skip(prop, 'expected a number'); break; }
        push('opacity', String(Math.round(Math.max(0, Math.min(1, n > 1 ? n / 100 : n)) * 100)));
        break;
      }
      case 'filter': {
        const blur = /^\s*blur\(([^)]+)\)\s*$/i.exec(value);
        if (blur) push('blur', blur[1].trim());
        else skip(prop, 'only a single blur(...) filter can be mapped to Tailwind utilities');
        break;
      }
      case 'backdrop-filter':
      case '-webkit-backdrop-filter': {
        const blur = /^\s*blur\(([^)]+)\)\s*$/i.exec(value);
        if (blur) push('backdropBlur', blur[1].trim());
        else skip(prop, 'only a single blur(...) backdrop filter can be mapped');
        break;
      }
      case 'display': push('display', value === 'none' ? 'hidden' : value); break;
      case 'flex-direction': push('flexDirection', value === 'column' ? 'col' : value === 'column-reverse' ? 'col-reverse' : value); break;
      case 'align-items': push('alignItems', value === 'flex-start' ? 'start' : value === 'flex-end' ? 'end' : value === 'normal' ? 'stretch' : value); break;
      case 'justify-content': {
        const map: Record<string, string> = { 'flex-start': 'start', 'flex-end': 'end', 'space-between': 'between', 'space-around': 'around', 'space-evenly': 'evenly', left: 'start', right: 'end', normal: 'start' };
        push('justifyContent', map[value.toLowerCase()] ?? value);
        break;
      }
      case 'flex-wrap': push('flexWrap', value); break;
      case 'grid-template-columns': {
        const lower = value.toLowerCase();
        if (lower === 'none') { push('gridTemplateColumns', 'none'); break; }
        const repeat = /^repeat\(\s*(\d+)\s*,/i.exec(value);
        const count = repeat ? Number(repeat[1]) : splitTopLevel(value, 'whitespace').length;
        if (Number.isInteger(count) && count >= 1 && count <= 6) push('gridTemplateColumns', String(count));
        else skip(prop, 'only grid columns 1–6 or none are supported');
        break;
      }
      case 'overflow':
      case 'overflow-x': push('overflow', value); break;
      case 'position': push('position', value); break;
      case 'top': push('top', value); break;
      case 'right': push('right', value); break;
      case 'bottom': push('bottom', value); break;
      case 'left': push('left', value); break;
      case 'z-index': push('zIndex', value); break;
      case 'object-fit': push('objectFit', value); break;
      default:
        skip(prop, 'property is not mapped to an Eclipse utility');
        break;
    }
  }
  return { edits, skipped };
}
