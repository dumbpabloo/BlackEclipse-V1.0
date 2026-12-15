export type PropertyKey =
  | 'padding'
  | 'paddingX'
  | 'paddingY'
  | 'paddingTop'
  | 'paddingRight'
  | 'paddingBottom'
  | 'paddingLeft'
  | 'margin'
  | 'marginX'
  | 'marginY'
  | 'marginTop'
  | 'marginRight'
  | 'marginBottom'
  | 'marginLeft'
  | 'gap'
  | 'gapX'
  | 'gapY'
  | 'width'
  | 'height'
  | 'minWidth'
  | 'minHeight'
  | 'maxWidth'
  | 'maxHeight'
  | 'fontSize'
  | 'fontWeight'
  | 'fontFamily'
  | 'lineHeight'
  | 'letterSpacing'
  | 'textColor'
  | 'textAlign'
  | 'textTransform'
  | 'whiteSpace'
  | 'backgroundColor'
  | 'borderWidth'
  | 'borderColor'
  | 'borderStyle'
  | 'borderRadius'
  | 'borderRadiusTop'
  | 'borderRadiusRight'
  | 'borderRadiusBottom'
  | 'borderRadiusLeft'
  | 'boxShadow'
  | 'opacity'
  | 'overflow'
  | 'display'
  | 'flexDirection'
  | 'alignItems'
  | 'justifyContent'
  | 'flexWrap'
  | 'gridTemplateColumns'
  | 'textShadow'
  | 'backgroundImage'
  | 'blur'
  | 'backdropBlur'
  | 'position'
  | 'top'
  | 'right'
  | 'bottom'
  | 'left'
  | 'zIndex'
  | 'fontStyle'
  | 'textDecoration'
  | 'objectFit';

export interface EditSpec {
  property: PropertyKey;
  value: string;
  /** Tailwind variant stack without trailing colon, e.g. "hover", "md", "dark", "md:hover". Empty = base. */
  variant?: string;
}

export type GuardrailSeverity = 'error' | 'warning' | 'info';

export interface GuardrailIssue {
  rule: string;
  severity: GuardrailSeverity;
  message: string;
  property?: PropertyKey;
  className?: string;
}

export interface TokenInfo {
  name: string;
  label: string;
  value: string;
  kind: 'color' | 'radius' | 'font' | 'shadow' | 'spacing' | 'other';
  source: 'css' | 'ts';
}

export interface TargetSiteInfo {
  id: string;
  label: string;
  kind: 'literal' | 'cn-arg' | 'cva-base' | 'cva-variant' | 'cva-size';
  classes: string[];
  text: string;
  file: string;
  start: number;
  end: number;
  line: number;
  column: number;
}

export interface TargetInfo {
  key: string;
  instanceId: string;
  anchor: string;
  file: string;
  tag: string;
  line: number;
  column: number;
  componentName: string | null;
  /** Friendly DOM-derived name shown in the Inspector (e.g. "Card Header", "Button"). */
  displayName?: string;
  owners: string[];
  siteKind: 'literal' | 'cn' | 'cva' | 'unsupported';
  siteSummary: string;
  editable: boolean;
  reason?: string;
  context: { variant?: string; size?: string } | null;
  usageCount: number;
  sourceClasses: string[];
  sites: TargetSiteInfo[];
}

export interface PreviewInstruction {
  instanceId: string;
  anchor: string;
  className: string;
}

export interface TargetState {
  key: string;
  info: TargetInfo;
  edits: EditSpec[];
  previewClassName: string;
  issues: GuardrailIssue[];
  changeSummary: string[];
  code: TargetCode;
}

export interface TargetCode {
  file: string;
  sites: Array<{
    id: string;
    label: string;
    line: number;
    before: string;
    after: string;
    changed: boolean;
  }>;
  diff: string;
  snippetBefore: string;
  snippetAfter: string;
}

export interface ChangeSet {
  status: 'ready' | 'needs-review' | 'blocked' | 'clean';
  targetCount: number;
  fileCount: number;
  errors: number;
  warnings: number;
  files: Array<{
    file: string;
    changes: number;
    before: string;
    after: string;
    diff: string;
  }>;
}

export interface Handoff {
  markdown: string;
  changeSet: ChangeSet;
}

export interface SessionState {
  id: string;
  scenarioId: string;
  activeKey: string | null;
  targets: TargetState[];
  preview: PreviewInstruction[];
  previewCss: string;
  handoff: Handoff;
  canUndo: boolean;
  canRedo: boolean;
  totalEdits: number;
  undoLabel: string | null;
  redoLabel: string | null;
}

export interface IncomingTarget {
  anchor: string;
  instanceId: string;
  classes: string[];
  tag: string;
  text?: string;
  displayName?: string;
  ecsContext?: Record<string, string> | null;
}

export interface ComponentPropHint {
  name: string;
  optional: boolean;
  hint: 'string' | 'number' | 'boolean' | 'node' | 'enum' | 'array' | 'function' | 'unknown';
  /** Element kind for an array prop when the source type reveals it. */
  arrayOf?: 'string' | 'number' | 'boolean' | 'object';
  sample?: string;
  values?: string[];
}

export interface ComponentSummary {
  name: string;
  file: string;
  line: number;
  exports: string[];
  kind: 'primitive' | 'screen' | 'layout' | 'other';
  usageCount: number;
  hasCva: boolean;
  slots: string[];
  editableTargets: number;
  client: boolean;
  /** Inferred from the component's props type. Used only to seed a readable live preview. */
  props: ComponentPropHint[];
  /** True when ECS could not infer a props contract (DOM ComponentProps, VariantProps, untyped). */
  propsInferred: boolean;
  /** One-line, truthful card description (curated or fallback from name + location). */
  description: string;
  /** Present on synthetic library entries that represent a Python-computed chart figure/kind. */
  mlFigure?: string;
  /** Preview scenario id that renders this Python chart (e.g. ml/charts/roc or quant/charts/equity). */
  mlScenarioId?: string;
  /** cva variant groups in this file, e.g. [{name:"variant",values:6},{name:"size",values:8}]. */
  cvaGroups: Array<{ name: string; values: number }>;
}

export interface IndexSummary {
  root: string;
  fingerprint: string;
  baseRevision: string;
  indexedAt: string;
  filesParsed: number;
  tsxFiles: number;
  guiFiles: number;
  editableTargets: number;
  cvaComponents: number;
  components: number;
  primitives: number;
  tokenCount: number;
  recipeCount: number;
  colorTokens: TokenInfo[];
  tokens: TokenInfo[];
  recipes: Array<{ name: string; tier: string; blur: string; tint: string; lightOverride: boolean; line: number }>;
  spacingPx: number;
  radiusPx: number;
  topComponents: ComponentSummary[];
  indexMs: number;
}

export interface ScenarioSummary {
  id: string;
  title: string;
  group: string;
  description: string;
  components: string[];
  actions?: Array<{ id: string; label: string }>;
}

export interface PreviewStatus {
  running: boolean;
  url: string;
  error?: string;
}
