const DESCRIPTIONS: Record<string, string> = {
  Button: 'Primary, outline, secondary, ghost, destructive and link actions with sizes and icon variants',
  Card: 'Base card surface with header, content, footer and action slots',
  CardHeader: 'Header row for a card with title, description and action slots',
  CardTitle: 'Card header title — also the dashboard variant with eyebrow and trailing slot',
  CardDescription: 'Muted supporting text under a card title',
  CardContent: 'Main content region of a card',
  CardFooter: 'Footer row for card actions or metadata',
  CardAction: 'Top-right action slot inside a card header',
  Input: 'Single-line text input with focus, invalid and disabled states',
  Label: 'Accessible form label that aligns with inputs and disabled groups',
  Select: 'Dropdown select trigger with a portalled option list',
  Separator: 'Horizontal or vertical hairline divider',
  Skeleton: 'Quiet loading placeholder block',
  SkeletonBlock: 'Card-sized loading surface',
  SkeletonHeader: 'Page header loading placeholder',
  Avatar: 'Circular user or workspace image with fallback support',
  AvatarImage: 'Image element inside an avatar',
  AvatarFallback: 'Initials or icon shown while an avatar image loads',
  Tabs: 'Accessible tab list, trigger and content primitives',
  TabBar: 'Eclipse frosted tab strip in glass and subtle variants',
  Tooltip: 'Portalled hover and focus tooltip built on the glass tooltip recipe',
  Dialog: 'Modal dialog with overlay, header, footer and close control',
  Sheet: 'Edge-anchored sheet panel for secondary tasks',
  DropdownMenu: 'Portalled menu with items, checkboxes, radios and submenus',
  ScrollArea: 'Custom scroll container with a thin styled scrollbar',
  Pagination: 'Page navigation with previous, next and page links',
  ErrorBoundary: 'React error boundary that renders a fallback instead of crashing',
  GlobalLoader: 'Full-surface loading state for route or app boot',
  TopLoader: 'Thin top progress indicator',
  DesktopOnlyNotice: 'Notice shown when a surface requires the desktop app',
  HomeCard: 'Frosted dashboard card surface with an optional accent hairline',
  Eyebrow: 'Small muted label above a dashboard card title',
  Pill: 'Compact status chip with semantic tone and dot',
  StatTile: 'Metric tile with label, value and supporting sub-line',
  ChangeText: 'Signed percentage or change value with directional icon and tone',
  AreaSpark: 'Small SVG area sparkline for inline trend context',
  HealthRing: 'Circular score ring for health or completion metrics',
  SplitBar: 'Horizontal segmented proportion bar',
  WeightBar: 'Thin weighted allocation bar',
  DivergingBarRow: 'Row with a baseline-diverging horizontal bar',
  ComponentMeter: 'Compact labelled meter for a single metric',
  SectorDonut: 'SVG donut chart for sector allocation, with an unavailable state',
  UnavailableNote: 'Muted note describing why data is unavailable',
  SymbolChip: 'Compact ticker chip with an icon or monogram',
  DualSpark: 'Paired sparkline for comparing two series',
  Aurora: 'Ambient aurora background surface driven by theme tokens',
  AsciiLoader: 'ASCII-art loading animation for terminal-style states',
};

const NAME_WORDS: Record<string, string> = {
  Ai: 'AI',
  Api: 'API',
  Csv: 'CSV',
  Html: 'HTML',
  Id: 'ID',
  Json: 'JSON',
  Mcp: 'MCP',
  Pdf: 'PDF',
  Pnl: 'P&L',
  Rsi: 'RSI',
  Sdk: 'SDK',
  Svg: 'SVG',
  Ui: 'UI',
  Url: 'URL',
};

export function humanizeComponentName(name: string): string {
  const spaced = name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/([a-zA-Z])(\d)/g, '$1 $2')
    .split(/\s+/)
    .filter(Boolean);
  return spaced.map((word) => NAME_WORDS[word] ?? word.toLowerCase()).join(' ');
}

function kindLabel(kind: 'primitive' | 'screen' | 'layout' | 'other', file: string): string {
  if (kind === 'primitive') return `UI primitive in ${file.replace('src/components/', '')}`;
  if (kind === 'screen') return `Screen component in ${file.replace('src/components/screens/', '').split('/')[0]}`;
  if (kind === 'layout') return `Layout or chrome component in ${file.replace('src/components/', '')}`;
  return `Component in ${file.replace('src/components/', '')}`;
}

/**
 * One-line card copy. Curated entries describe the real role of Eclipse primitives;
 * everything else gets a quiet, truthful fallback derived from its name and location.
 */
export function describeComponent(input: { name: string; kind: 'primitive' | 'screen' | 'layout' | 'other'; file: string; slot?: string }): string {
  const curated = DESCRIPTIONS[input.name];
  if (curated) return curated;
  const human = humanizeComponentName(input.name);
  const titled = human.charAt(0).toUpperCase() + human.slice(1);
  return `${titled} — ${kindLabel(input.kind, input.file)}${input.slot ? ` · ${input.slot}` : ''}`;
}
