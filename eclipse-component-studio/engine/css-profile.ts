import type { TokenInfo } from '../shared/types';
import { SEMANTIC_COLOR_TOKENS } from './scales';

export interface CssProfile {
  spacingPx: number;
  radiusPx: number;
  tokens: TokenInfo[];
  colorTokens: TokenInfo[];
  recipes: Array<{ name: string; tier: string; blur: string; tint: string; lightOverride: boolean; line: number }>;
  varByName: Record<string, string>;
}

const TOKEN_LABELS: Record<string, string> = {
  primary: 'Primary',
  'primary-foreground': 'Primary ink',
  foreground: 'Foreground',
  'muted-foreground': 'Muted text',
  card: 'Card',
  'card-foreground': 'Card ink',
  background: 'Background',
  secondary: 'Secondary',
  'secondary-foreground': 'Secondary ink',
  muted: 'Muted',
  accent: 'Accent surface',
  'accent-foreground': 'Accent ink',
  destructive: 'Destructive',
  'destructive-foreground': 'Destructive ink',
  border: 'Border',
  input: 'Input',
  ring: 'Focus ring',
  sidebar: 'Sidebar',
  'sidebar-foreground': 'Sidebar ink',
  'sidebar-primary': 'Sidebar primary',
  'sidebar-accent': 'Sidebar accent',
  'sidebar-border': 'Sidebar border',
  'chart-1': 'Chart 1',
  'chart-2': 'Chart 2',
  'chart-3': 'Chart 3',
  'chart-4': 'Chart 4',
  'chart-5': 'Chart 5',
};

function blockContent(css: string, selectorPattern: string): string | null {
  const re = new RegExp(`(?:^|\\n)\\s*${selectorPattern}\\s*\\{`, 'm');
  const match = re.exec(css);
  if (!match) return null;
  let depth = 0;
  const start = match.index + match[0].length;
  for (let i = start; i < css.length; i += 1) {
    const ch = css[i];
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      if (depth === 0) return css.slice(start, i);
      depth -= 1;
    }
  }
  return null;
}

function parseVars(block: string | null): Record<string, string> {
  const vars: Record<string, string> = {};
  if (!block) return vars;
  for (const match of block.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
    vars[match[1]] = match[2].trim();
  }
  return vars;
}

function remToPx(value: string | undefined, fallback: number): number {
  if (!value) return fallback;
  const match = /^(-?\d*\.?\d+)(rem|px)?$/.exec(value.trim());
  if (!match) return fallback;
  const n = Number(match[1]);
  if (match[2] === 'px') return n;
  return n * 16;
}

function lineOf(css: string, index: number): number {
  return css.slice(0, index).split('\n').length;
}

export function parseCssProfile(css: string): CssProfile {
  const rootVars = parseVars(blockContent(css, ':root'));
  const darkVars = parseVars(blockContent(css, '\\.dark'));
  const themeVars = parseVars(blockContent(css, '@theme\\s+inline'));
  const merged: Record<string, string> = { ...rootVars, ...darkVars, ...themeVars, ...rootVars };
  // Dark is the shipped default for Eclipse; prefer .dark values where present.
  Object.assign(merged, darkVars);

  const spacingPx = remToPx(rootVars['--spacing'], 16);
  const radiusPx = remToPx(rootVars['--radius'], 8);

  const tokens: TokenInfo[] = [];
  const colorTokens: TokenInfo[] = [];
  for (const name of SEMANTIC_COLOR_TOKENS) {
    const value = merged[`--${name}`] ?? '';
    const token: TokenInfo = {
      name,
      label: TOKEN_LABELS[name] ?? name,
      value,
      kind: 'color',
      source: 'css',
    };
    tokens.push(token);
    colorTokens.push(token);
  }
  for (let i = 1; i <= 5; i += 1) {
    // Chart colors are already included in SEMANTIC_COLOR_TOKENS; this loop is kept intentionally empty.
  }
  const extra: Array<[string, TokenInfo['kind'], string]> = [
    ['brand', 'color', 'Brand (RGB triplet)'],
    ['brand-accent', 'color', 'Brand accent (RGB triplet)'],
    ['bullish', 'color', 'Bullish'],
    ['bearish', 'color', 'Bearish'],
    ['radius', 'radius', 'Base radius'],
    ['spacing', 'spacing', 'Spacing unit'],
    ['font-sans', 'font', 'UI font stack'],
    ['font-mono', 'font', 'Mono font stack'],
  ];
  for (const [name, kind, label] of extra) {
    const value = merged[`--${name}`] ?? '';
    if (value) tokens.push({ name, label, value, kind, source: 'css' });
  }

  const recipes: CssProfile['recipes'] = [];
  const recipeDefs: Array<[string, string]> = [
    ['glass-card', 'Default card / panel'],
    ['glass-card-subtle', 'Small tiles / chips'],
    ['glass-card-strong', 'Large overlays / modals'],
    ['glass-drawer', 'Large side drawers'],
    ['glass-tooltip', 'Tooltips / small popovers'],
    ['glass-button', 'Toolbar buttons'],
  ];
  for (const [name, tier] of recipeDefs) {
    const escaped = name.replace(/-/g, '\\-');
    const re = new RegExp(`(?:^|\\n)\\.${escaped}\\s*\\{`, 'm');
    const match = re.exec(css);
    if (!match) continue;
    const block = blockContent(css, `\\.${escaped}`);
    if (!block) continue;
    const blur = /backdrop-filter\s*:\s*([^;]+);/.exec(block)?.[1]?.trim() ?? '';
    const bg = /background(?:-color)?\s*:\s*([^;]+);/.exec(block)?.[1]?.trim() ?? '';
    recipes.push({
      name,
      tier,
      blur,
      tint: bg,
      lightOverride: new RegExp(`html:not\\(\\.dark\\)\\s+\\.${escaped}\\s*\\{`).test(css),
      line: lineOf(css, match.index + match[0].indexOf('.')),
    });
  }

  return { spacingPx, radiusPx, tokens, colorTokens, recipes, varByName: merged };
}
