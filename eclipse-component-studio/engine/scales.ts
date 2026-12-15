import type { PropertyKey } from '../shared/types';

export interface UtilityRule {
  property: PropertyKey;
  label: string;
  group: string;
  kind: 'spacing' | 'size' | 'fontSize' | 'fontWeight' | 'lineHeight' | 'letterSpacing' | 'color' | 'borderWidth' | 'radius' | 'shadow' | 'opacity' | 'keyword' | 'image' | 'blur' | 'offset' | 'zIndex' | 'none';
  prefix: string;
  keywords?: string[];
  colorType?: 'text' | 'bg' | 'border';
  placeholder?: string;
}

export const UTILITY_RULES: UtilityRule[] = [
  { property: 'padding', label: 'Padding', group: 'Spacing', kind: 'spacing', prefix: 'p' },
  { property: 'paddingX', label: 'Padding X', group: 'Spacing', kind: 'spacing', prefix: 'px' },
  { property: 'paddingY', label: 'Padding Y', group: 'Spacing', kind: 'spacing', prefix: 'py' },
  { property: 'paddingTop', label: 'Padding top', group: 'Spacing', kind: 'spacing', prefix: 'pt' },
  { property: 'paddingRight', label: 'Padding right', group: 'Spacing', kind: 'spacing', prefix: 'pr' },
  { property: 'paddingBottom', label: 'Padding bottom', group: 'Spacing', kind: 'spacing', prefix: 'pb' },
  { property: 'paddingLeft', label: 'Padding left', group: 'Spacing', kind: 'spacing', prefix: 'pl' },
  { property: 'margin', label: 'Margin', group: 'Spacing', kind: 'spacing', prefix: 'm' },
  { property: 'marginX', label: 'Margin X', group: 'Spacing', kind: 'spacing', prefix: 'mx' },
  { property: 'marginY', label: 'Margin Y', group: 'Spacing', kind: 'spacing', prefix: 'my' },
  { property: 'marginTop', label: 'Margin top', group: 'Spacing', kind: 'spacing', prefix: 'mt' },
  { property: 'marginRight', label: 'Margin right', group: 'Spacing', kind: 'spacing', prefix: 'mr' },
  { property: 'marginBottom', label: 'Margin bottom', group: 'Spacing', kind: 'spacing', prefix: 'mb' },
  { property: 'marginLeft', label: 'Margin left', group: 'Spacing', kind: 'spacing', prefix: 'ml' },
  { property: 'gap', label: 'Gap', group: 'Spacing', kind: 'spacing', prefix: 'gap' },
  { property: 'gapX', label: 'Column gap', group: 'Spacing', kind: 'spacing', prefix: 'gap-x' },
  { property: 'gapY', label: 'Row gap', group: 'Spacing', kind: 'spacing', prefix: 'gap-y' },
  { property: 'width', label: 'Width', group: 'Dimensions', kind: 'size', prefix: 'w', keywords: ['auto', 'full', 'fit', 'min', 'max', 'screen', 'svw', 'dvw'], placeholder: 'auto or 320px' },
  { property: 'height', label: 'Height', group: 'Dimensions', kind: 'size', prefix: 'h', keywords: ['auto', 'full', 'fit', 'min', 'max', 'screen', 'svh', 'dvh'], placeholder: 'auto or 200px' },
  { property: 'minWidth', label: 'Min width', group: 'Dimensions', kind: 'size', prefix: 'min-w', keywords: ['0', 'full', 'fit', 'min', 'max'], placeholder: '0 or 240px' },
  { property: 'minHeight', label: 'Min height', group: 'Dimensions', kind: 'size', prefix: 'min-h', keywords: ['0', 'full', 'fit', 'min', 'max', 'screen', 'svh', 'dvh'], placeholder: '0 or 120px' },
  { property: 'maxWidth', label: 'Max width', group: 'Dimensions', kind: 'size', prefix: 'max-w', keywords: ['none', 'full', 'fit', 'min', 'max', 'prose', 'screen-sm', 'screen-md', 'screen-lg', 'screen-xl', 'screen-2xl'], placeholder: 'none or 480px' },
  { property: 'maxHeight', label: 'Max height', group: 'Dimensions', kind: 'size', prefix: 'max-h', keywords: ['none', 'full', 'fit', 'min', 'max', 'screen', 'svh', 'dvh'], placeholder: 'none or 320px' },
  { property: 'fontSize', label: 'Font size', group: 'Typography', kind: 'fontSize', prefix: 'text', placeholder: '14px' },
  { property: 'fontWeight', label: 'Font weight', group: 'Typography', kind: 'fontWeight', prefix: 'font' },
  { property: 'fontFamily', label: 'Font family', group: 'Typography', kind: 'keyword', prefix: 'font', keywords: ['sans', 'mono', 'heading', 'serif'] },
  { property: 'lineHeight', label: 'Line height', group: 'Typography', kind: 'lineHeight', prefix: 'leading', keywords: ['none', 'tight', 'snug', 'normal', 'relaxed', 'loose'], placeholder: '1.4 or 20px' },
  { property: 'letterSpacing', label: 'Letter spacing', group: 'Typography', kind: 'letterSpacing', prefix: 'tracking', keywords: ['tighter', 'tight', 'normal', 'wide', 'wider', 'widest'], placeholder: '0px' },
  { property: 'textColor', label: 'Text color', group: 'Typography', kind: 'color', prefix: 'text', colorType: 'text' },
  { property: 'textAlign', label: 'Text align', group: 'Typography', kind: 'keyword', prefix: 'text', keywords: ['left', 'center', 'right', 'justify', 'start', 'end'] },
  { property: 'textTransform', label: 'Text transform', group: 'Typography', kind: 'keyword', prefix: '', keywords: ['uppercase', 'lowercase', 'capitalize', 'normal-case'] },
  { property: 'textDecoration', label: 'Text decoration', group: 'Typography', kind: 'keyword', prefix: '', keywords: ['underline', 'overline', 'line-through', 'no-underline'] },
  { property: 'fontStyle', label: 'Font style', group: 'Typography', kind: 'keyword', prefix: '', keywords: ['italic', 'not-italic'] },
  { property: 'whiteSpace', label: 'White space', group: 'Typography', kind: 'keyword', prefix: 'whitespace', keywords: ['normal', 'nowrap', 'pre', 'pre-wrap', 'pre-line', 'break-spaces'] },
  { property: 'backgroundColor', label: 'Background', group: 'Fill', kind: 'color', prefix: 'bg', colorType: 'bg' },
  { property: 'backgroundImage', label: 'Background image', group: 'Fill', kind: 'image', prefix: 'bg', placeholder: 'linear-gradient(…)' },
  { property: 'borderWidth', label: 'Border width', group: 'Border', kind: 'borderWidth', prefix: 'border', placeholder: '1px' },
  { property: 'borderColor', label: 'Border color', group: 'Border', kind: 'color', prefix: 'border', colorType: 'border' },
  { property: 'borderStyle', label: 'Border style', group: 'Border', kind: 'keyword', prefix: 'border', keywords: ['solid', 'dashed', 'dotted', 'double', 'none', 'hidden'] },
  { property: 'borderRadius', label: 'Radius', group: 'Border', kind: 'radius', prefix: 'rounded', placeholder: '16px' },
  { property: 'borderRadiusTop', label: 'Radius top', group: 'Border', kind: 'radius', prefix: 'rounded-t', placeholder: '16px' },
  { property: 'borderRadiusRight', label: 'Radius right', group: 'Border', kind: 'radius', prefix: 'rounded-r', placeholder: '16px' },
  { property: 'borderRadiusBottom', label: 'Radius bottom', group: 'Border', kind: 'radius', prefix: 'rounded-b', placeholder: '16px' },
  { property: 'borderRadiusLeft', label: 'Radius left', group: 'Border', kind: 'radius', prefix: 'rounded-l', placeholder: '16px' },
  { property: 'boxShadow', label: 'Shadow', group: 'Effects', kind: 'shadow', prefix: 'shadow', keywords: ['none', '2xs', 'xs', 'sm', 'md', 'lg', 'xl', '2xl'] },
  { property: 'textShadow', label: 'Text shadow', group: 'Effects', kind: 'shadow', prefix: 'text-shadow', keywords: ['none', 'xs', 'sm', 'md', 'lg'] },
  { property: 'blur', label: 'Blur', group: 'Effects', kind: 'blur', prefix: 'blur', keywords: ['none', 'xs', 'sm', 'md', 'lg', 'xl', '2xl', '3xl'], placeholder: 'none or 4px' },
  { property: 'backdropBlur', label: 'Backdrop blur', group: 'Effects', kind: 'blur', prefix: 'backdrop-blur', keywords: ['none', 'xs', 'sm', 'md', 'lg', 'xl', '2xl', '3xl'], placeholder: 'none or 8px' },
  { property: 'opacity', label: 'Opacity', group: 'Effects', kind: 'opacity', prefix: 'opacity', placeholder: '0-100' },
  { property: 'position', label: 'Position', group: 'Layout', kind: 'keyword', prefix: '', keywords: ['static', 'relative', 'absolute', 'fixed', 'sticky'] },
  { property: 'top', label: 'Top', group: 'Layout', kind: 'offset', prefix: 'top', placeholder: 'auto or 12px' },
  { property: 'right', label: 'Right', group: 'Layout', kind: 'offset', prefix: 'right', placeholder: 'auto or 12px' },
  { property: 'bottom', label: 'Bottom', group: 'Layout', kind: 'offset', prefix: 'bottom', placeholder: 'auto or 12px' },
  { property: 'left', label: 'Left', group: 'Layout', kind: 'offset', prefix: 'left', placeholder: 'auto or 12px' },
  { property: 'zIndex', label: 'Z index', group: 'Layout', kind: 'zIndex', prefix: 'z', placeholder: 'auto or 10' },
  { property: 'overflow', label: 'Overflow', group: 'Layout', kind: 'keyword', prefix: 'overflow', keywords: ['visible', 'hidden', 'clip', 'auto', 'scroll'] },
  { property: 'display', label: 'Display', group: 'Layout', kind: 'keyword', prefix: '', keywords: ['block', 'inline-block', 'inline', 'flex', 'inline-flex', 'grid', 'inline-grid', 'hidden', 'contents'] },
  { property: 'flexDirection', label: 'Direction', group: 'Layout', kind: 'keyword', prefix: 'flex', keywords: ['row', 'row-reverse', 'col', 'col-reverse'] },
  { property: 'alignItems', label: 'Align items', group: 'Layout', kind: 'keyword', prefix: 'items', keywords: ['start', 'center', 'end', 'stretch', 'baseline'] },
  { property: 'justifyContent', label: 'Justify', group: 'Layout', kind: 'keyword', prefix: 'justify', keywords: ['start', 'center', 'end', 'between', 'around', 'evenly', 'stretch'] },
  { property: 'flexWrap', label: 'Wrap', group: 'Layout', kind: 'keyword', prefix: 'flex', keywords: ['wrap', 'nowrap', 'wrap-reverse'] },
  { property: 'gridTemplateColumns', label: 'Grid columns', group: 'Layout', kind: 'keyword', prefix: 'grid-cols', keywords: ['1', '2', '3', '4', '5', '6', 'none'] },
  { property: 'objectFit', label: 'Object fit', group: 'Layout', kind: 'keyword', prefix: 'object', keywords: ['contain', 'cover', 'fill', 'none', 'scale-down'] },
];

export const RULE_BY_PROPERTY = new Map(UTILITY_RULES.map((rule) => [rule.property, rule]));

export const SPACING_STEPS = [
  0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 5, 6, 7, 8, 9, 10, 11, 12, 14, 16, 20, 24, 28, 32, 36, 40, 44, 48, 52, 56, 60, 64, 72, 80, 96,
];

export const FONT_SIZE_TOKENS: Array<[string, number]> = [
  ['xs', 12],
  ['sm', 14],
  ['base', 16],
  ['lg', 18],
  ['xl', 20],
  ['2xl', 24],
  ['3xl', 30],
  ['4xl', 36],
  ['5xl', 48],
  ['6xl', 60],
];

export const FONT_WEIGHTS: Array<[string, number]> = [
  ['thin', 100],
  ['extralight', 200],
  ['light', 300],
  ['normal', 400],
  ['medium', 500],
  ['semibold', 600],
  ['bold', 700],
  ['extrabold', 800],
  ['black', 900],
];

/** Token colors exposed in the inspector. These are semantic Eclipse tokens, not raw palette shades. */
export const SEMANTIC_COLOR_TOKENS = [
  'primary',
  'primary-foreground',
  'foreground',
  'muted-foreground',
  'card',
  'card-foreground',
  'background',
  'secondary',
  'secondary-foreground',
  'muted',
  'accent',
  'accent-foreground',
  'destructive',
  'destructive-foreground',
  'border',
  'input',
  'ring',
  'sidebar',
  'sidebar-foreground',
  'sidebar-primary',
  'sidebar-accent',
  'sidebar-border',
  'chart-1',
  'chart-2',
  'chart-3',
  'chart-4',
  'chart-5',
];

/** Non-color text utilities so `text-*` conflict removal does not eat font size or alignment. */
export const TEXT_NON_COLOR = new Set([
  'left', 'center', 'right', 'justify', 'start', 'end', 'ellipsis', 'clip', 'wrap', 'nowrap', 'balance', 'pretty',
  'xs', 'sm', 'base', 'lg', 'xl', '2xl', '3xl', '4xl', '5xl', '6xl', '7xl', '8xl', '9xl',
]);

export const BG_NON_COLOR_PREFIXES = ['clip-', 'origin-', 'repeat', 'no-repeat', 'cover', 'contain', 'fixed', 'local', 'scroll', 'center', 'top', 'bottom', 'left', 'right', 'auto', 'blend-', 'gradient', 'linear', 'radial', 'conic', 'none'];

export function formatNumber(n: number): string {
  return Number.isInteger(n) ? String(n) : String(Number(n.toFixed(2)));
}
