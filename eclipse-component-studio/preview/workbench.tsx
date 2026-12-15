import React from 'react';
import type { ComponentPropHint } from '../shared/types';
import { refreshRuntimeLayers } from './runtime';
import { renderChartStory } from './chart-stories';

interface WorkbenchProps {
  componentName: string;
  file: string;
  moduleUrl: string;
  hints: ComponentPropHint[];
  propsInferred: boolean;
  thumbMode?: boolean;
  onStageReady?: () => void;
}

type BoundaryState = { error: Error | null };

export class PreviewBoundary extends React.Component<{ children: React.ReactNode; resetKey: string; onError?: (error: Error) => void }, BoundaryState> {
  state: BoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): BoundaryState {
    return { error };
  }

  componentDidCatch(error: Error) {
    this.props.onError?.(error);
  }

  componentDidUpdate(prev: { resetKey: string }) {
    if (prev.resetKey !== this.props.resetKey && this.state.error) this.setState({ error: null });
  }

  render() {
    if (this.state.error) {
      return (
        <div className="rounded-2xl border border-[rgba(255,200,87,0.28)] bg-[rgba(255,200,87,0.06)] p-5">
          <p className="text-sm font-medium text-[#ffe1a6]">This component needs props or app context that ECS could not seed</p>
          <p className="mt-1.5 text-xs leading-relaxed text-[#d8c7a2]">
            The module imported and the component threw while rendering. Nothing was faked or replaced with a mockup. Use the curated scenarios for components that need providers, or edit the source directly.
          </p>
          <p className="mt-3 font-mono-ui text-[10px] text-[#b8a988]">{this.state.error.message}</p>
        </div>
      );
    }
    return this.props.children;
  }
}

const FORM_CONTROL = /^(Input|Textarea|Select|Checkbox|Radio|Switch|Slider|Image|Icon|Avatar|Progress|Meter|Spinner|Skeleton|Canvas|Chart|Logo|Toggle|Combobox)/i;
const OPTIONAL_STRING_FILL = /^(title|label|eyebrow|sub|subtitle|description|desc|hint|placeholder|caption|value|text|message|emptyText|emptyLabel|helper|helperText|tooltip|side|align|position|heading|kicker)$/i;

function nodeSample(name: string): string {
  if (name === 'children') return 'Preview content';
  if (/title|heading/i.test(name)) return 'Preview title';
  if (/label|eyebrow|kicker/i.test(name)) return 'Preview label';
  if (/sub|desc/i.test(name)) return 'Supporting preview text';
  if (name === 'right' || name === 'action' || name === 'actions') return 'Preview';
  return 'Preview';
}

function stringSample(name: string): string {
  const map: Record<string, string> = {
    children: 'Preview content',
    title: 'Preview title',
    label: 'Preview label',
    eyebrow: 'Preview',
    sub: 'Preview detail',
    subtitle: 'Preview subtitle',
    description: 'Preview description',
    desc: 'Preview description',
    text: 'Preview text',
    message: 'Preview message',
    placeholder: 'Preview input',
    value: '128.40',
    name: 'preview',
    id: 'preview',
    href: '#',
    caption: 'Preview caption',
    emptyText: 'Nothing here yet',
    helper: 'Preview helper text',
    helperText: 'Preview helper text',
    heading: 'Preview heading',
    status: 'ready',
    state: 'ready',
    tone: 'info',
    kind: 'demo',
    mode: 'demo',
    raw: 'preview',
    grade: 'A',
    risk: 'low',
    severity: 'info',
    intent: 'info',
    category: 'preview',
    type: 'preview',
    format: 'text',
    color: '#a3ff4a',
    position: 'right',
    side: 'right',
    align: 'left',
    direction: 'row',
    provider: 'preview',
    source: 'preview',
    target: 'preview',
    symbol: 'NVDA',
    code: 'PRV',
    channel: 'preview',
    layout: 'grid',
  };
  return map[name] ?? (/email/i.test(name) ? 'preview@example.com' : 'Preview');
}

const POSITIVE_BOOLEAN = /^(active|open|defaultOpen|isOpen|show|visible|expanded|enabled|live|interactive|sortable|filterable|approved|ready|loaded|mounted|inViewOnly|has[A-Z]\w*)$/;
const NEGATIVE_BOOLEAN = /^(disabled|busy|loading|pending|saving|submitting|hidden|collapsed|compact|error|failed|invalid|readonly|readOnly|muted|inactive|isLoading|isPending|isDisabled|hasError)$/i;
const STRINGISH_UNKNOWN = /^(status|state|tone|kind|mode|raw|variant|label|title|text|name|type|message|subtitle|placeholder|format|grade|risk|severity|intent|category|color|colour|position|side|align|direction|provider|source|target|symbol|code|channel|layout|href|url|path)$/i;

function booleanSample(name: string, optional: boolean): boolean | undefined {
  if (NEGATIVE_BOOLEAN.test(name)) return optional ? undefined : false;
  if (POSITIVE_BOOLEAN.test(name)) return true;
  // Required flags such as hasSaved/hasResult/approved should reveal the component's
  // main content in a preview; only negative state stays off.
  return optional ? undefined : true;
}

function numberSample(name: string): number {
  if (/score|progress|percent|pct/i.test(name)) return 64;
  if (/count|total|max|limit/i.test(name)) return 3;
  if (/size|height|width/i.test(name)) return 200;
  return 128.4;
}

function pickEnum(values: string[], name: string): string {
  const preferences = name === 'size' ? ['md', 'default', 'sm'] : name === 'variant' ? ['default', 'outline', 'secondary', 'primary'] : name === 'tone' ? ['neutral', 'default', 'bullish', 'info'] : ['default', 'neutral', 'md', 'solid', 'normal'];
  for (const candidate of preferences) if (values.includes(candidate)) return candidate;
  return values.find((v) => !['none', 'danger', 'destructive', 'disabled'].includes(v)) ?? values[0] ?? 'default';
}

function arraySample(name: string, arrayOf?: ComponentPropHint['arrayOf']): unknown[] {
  if (arrayOf === 'string') return ['Overview', 'Positions', 'Risk'];
  if (arrayOf === 'number') return [12, 34, 56];
  if (arrayOf === 'boolean') return [true, false];
  if (name === 'items') {
    return [
      { id: 'overview', label: 'Overview' },
      { id: 'positions', label: 'Positions' },
      { id: 'risk', label: 'Risk' },
    ];
  }
  if (name === 'options') {
    return [
      { value: 'overview', label: 'Overview' },
      { value: 'positions', label: 'Positions' },
    ];
  }
  if (name === 'columns') {
    return [
      { key: 'name', label: 'Name' },
      { key: 'value', label: 'Value' },
    ];
  }
  return [
    { id: 'one', name: 'Preview', label: 'Preview', value: 'Preview' },
    { id: 'two', name: 'Second', label: 'Second', value: 'Second' },
  ];
}

export function buildPreviewProps(componentName: string, hints: ComponentPropHint[]): Record<string, unknown> {
  const props: Record<string, unknown> = {};
  let hasChildren = false;
  for (const hint of hints) {
    if (hint.name === 'className' || hint.name === 'style' || hint.name === 'key' || hint.name === 'ref') continue;
    if (hint.hint === 'function') {
      // Returning a readable string makes formatter/translator callbacks render something
      // instead of crashing on undefined; event handlers simply ignore the return value.
      props[hint.name] = () => 'Preview';
      continue;
    }
    if (hint.name === 'children') {
      props.children = nodeSample('children');
      hasChildren = true;
      continue;
    }
    switch (hint.hint) {
      case 'string':
        if (!hint.optional || OPTIONAL_STRING_FILL.test(hint.name)) props[hint.name] = stringSample(hint.name);
        break;
      case 'number':
        if (!hint.optional) props[hint.name] = numberSample(hint.name);
        break;
      case 'boolean': {
        const value = booleanSample(hint.name, hint.optional);
        if (value !== undefined) props[hint.name] = value;
        break;
      }
      case 'enum':
        props[hint.name] = pickEnum(hint.values ?? [], hint.name);
        break;
      case 'node':
        if (!hint.optional || hint.name === 'children') {
          props[hint.name] = nodeSample(hint.name);
          hasChildren = true;
        }
        break;
      case 'array':
        if (!hint.optional || hint.name === 'items' || hint.name === 'options') props[hint.name] = arraySample(hint.name, hint.arrayOf);
        break;
      case 'unknown':
        if (!hint.optional) {
          if (hint.name === 'anchor' && typeof document !== 'undefined') props[hint.name] = document.createElement('div');
          else if (STRINGISH_UNKNOWN.test(hint.name)) props[hint.name] = stringSample(hint.name);
          else props[hint.name] = {};
        }
        break;
      default:
        break;
    }
  }
  // DOM-style wrappers expose no explicit props contract. Give them readable children so
  // their real default layout is visible in the stage.
  if (!hasChildren && !FORM_CONTROL.test(componentName)) props.children = 'Preview content';
  if (/^Input$/i.test(componentName) || /^Textarea$/i.test(componentName)) {
    props.placeholder = 'Preview input';
    if (/^Input$/i.test(componentName)) props.defaultValue = 'NVDA';
  }
  return props;
}

/** Curated sample compositions for the highest-traffic primitives. The rendered
 * elements are still the real Eclipse components, so anchors and edits work the same. */
export function renderStory(
  componentName: string,
  file: string,
  Component: React.ComponentType<Record<string, unknown>>,
  exports?: Record<string, unknown>,
) {
  const B = Component as React.ComponentType<Record<string, unknown> & { children?: React.ReactNode }>;
  const baseUiStory = renderBaseUiStory(file, exports);
  if (baseUiStory) return baseUiStory;
  const chartStory = renderChartStory(componentName, file, Component as AnyComponent);
  if (chartStory) return chartStory;
  if (file === 'src/components/ui/button.tsx') {
    return (
      <div className="flex w-full max-w-[470px] flex-col gap-4">
        <div className="flex flex-wrap items-center gap-2.5">
          <B>Run analysis</B>
          <B variant="outline">Review</B>
          <B variant="secondary">Save draft</B>
          <B variant="ghost">Cancel</B>
          <B variant="destructive">Delete</B>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <B size="sm">Small action</B>
          <B size="xs" variant="outline">Extra small</B>
          <B size="lg">Large action</B>
          <B variant="link">Text link</B>
        </div>
      </div>
    );
  }
  if (file === 'src/components/ui/input.tsx' && componentName === 'Input') {
    return (
      <div className="flex w-full max-w-[380px] flex-col gap-3.5">
        <div className="space-y-1.5">
          <span className="text-xs font-medium text-foreground">Instrument</span>
          <B placeholder="e.g. NVDA" defaultValue="NVDA" />
        </div>
        <div className="space-y-1.5">
          <span className="text-xs font-medium text-foreground">Thesis</span>
          <B placeholder="What are you watching?" />
        </div>
        <div className="space-y-1.5">
          <span className="text-xs font-medium text-muted-foreground">Disabled example</span>
          <B placeholder="Unavailable" disabled />
        </div>
      </div>
    );
  }
  if (file === 'src/components/ui/label.tsx' && componentName === 'Label') {
    return (
      <div className="flex flex-col gap-3">
        <B>Watchlist note</B>
        <B className="text-muted-foreground">Supporting label</B>
      </div>
    );
  }
  if (file === 'src/components/ui/skeleton.tsx' && componentName === 'Skeleton') {
    return (
      <div className="flex w-full max-w-[360px] flex-col gap-3">
        <B className="h-3 w-24" />
        <B className="h-6 w-56" />
        <B className="h-24 w-full rounded-xl" />
      </div>
    );
  }
  if (file === 'src/components/ui/tab-bar.tsx' && componentName === 'TabBar') {
    return (
      <div className="w-full max-w-[440px] space-y-4">
        <B items={[{ id: 'overview', label: 'Overview' }, { id: 'positions', label: 'Positions' }, { id: 'risk', label: 'Risk' }]} activeId="overview" onChange={() => undefined} />
        <B variant="subtle" items={[{ id: 'all', label: 'All' }, { id: 'open', label: 'Open' }, { id: 'closed', label: 'Closed' }]} activeId="open" onChange={() => undefined} />
      </div>
    );
  }
  if (file === 'src/components/screens/dashboard/home-primitives.tsx' && componentName === 'HomeCard') {
    return (
      <div className="flex w-full max-w-[500px] flex-col gap-4">
        <B accent>
          <p className="text-[11px] font-medium text-white/45">Preview fixture · portfolio</p>
          <p className="mt-1 text-base font-medium text-foreground">Concentration risk</p>
          <p className="mt-1 text-xs text-muted-foreground">Largest position is 34.2% of the book (preview).</p>
        </B>
        <B>
          <p className="text-[11px] font-medium text-white/45">Preview fixture · watchlist</p>
          <p className="mt-1 text-sm font-medium text-foreground">Momentum radar</p>
          <p className="mt-1 text-xs text-muted-foreground">Three names above their 20-day trend (preview).</p>
        </B>
      </div>
    );
  }
  return null;
}

type AnyComponent = React.ComponentType<Record<string, unknown> & { children?: React.ReactNode }>;

/**
 * Base UI primitives export context-dependent parts (SelectItem, DialogTitle, …)
 * that throw when mounted alone. Compose each family from its real exported siblings
 * so those components get an honest open-state preview instead of an error tile.
 */
function renderBaseUiStory(file: string, exports?: Record<string, unknown>): React.ReactNode {
  if (!exports) return null;
  const E = exports as Record<string, AnyComponent>;
  if (file.endsWith('/ui/select.tsx') && E.Select && E.SelectTrigger && E.SelectValue && E.SelectContent && E.SelectItem) {
    const Select = E.Select as React.ComponentType<Record<string, unknown> & { children?: React.ReactNode }>;
    return (
      <div className="w-full max-w-[360px]">
        <Select open value="preview">
          <E.SelectTrigger className="w-full justify-between">
            <E.SelectValue placeholder="Preview option" />
          </E.SelectTrigger>
          <E.SelectContent>
            {E.SelectGroup ? (
              <E.SelectGroup>
                {E.SelectLabel ? <E.SelectLabel>Preview group</E.SelectLabel> : null}
                <E.SelectItem value="preview">Preview option</E.SelectItem>
                <E.SelectItem value="second">Second option</E.SelectItem>
              </E.SelectGroup>
            ) : (
              <E.SelectItem value="preview">Preview option</E.SelectItem>
            )}
          </E.SelectContent>
        </Select>
      </div>
    );
  }
  if (file.endsWith('/ui/dropdown-menu.tsx') && E.DropdownMenu && E.DropdownMenuTrigger && E.DropdownMenuContent && E.DropdownMenuItem) {
    return (
      <div className="w-full max-w-[360px]">
        <E.DropdownMenu open>
          <E.DropdownMenuTrigger className="rounded-lg border border-white/12 px-3 py-1.5 text-xs">Preview menu</E.DropdownMenuTrigger>
          <E.DropdownMenuContent>
            {E.DropdownMenuGroup ? (
              <E.DropdownMenuGroup>
                {E.DropdownMenuLabel ? <E.DropdownMenuLabel>Preview group</E.DropdownMenuLabel> : null}
                <E.DropdownMenuItem>Run analysis</E.DropdownMenuItem>
                <E.DropdownMenuItem>Save draft</E.DropdownMenuItem>
                {E.DropdownMenuSeparator ? <E.DropdownMenuSeparator /> : null}
                <E.DropdownMenuItem>Review</E.DropdownMenuItem>
              </E.DropdownMenuGroup>
            ) : (
              <E.DropdownMenuItem>Run analysis</E.DropdownMenuItem>
            )}
          </E.DropdownMenuContent>
        </E.DropdownMenu>
      </div>
    );
  }
  if (file.endsWith('/ui/dialog.tsx') && E.Dialog && E.DialogContent && E.DialogTitle) {
    return (
      <E.Dialog open onOpenChange={() => undefined}>
        <E.DialogContent>
          {E.DialogHeader ? (
            <E.DialogHeader>
              <E.DialogTitle>Preview dialog</E.DialogTitle>
              {E.DialogDescription ? <E.DialogDescription>Supporting preview text for the dialog layout.</E.DialogDescription> : null}
            </E.DialogHeader>
          ) : (
            <E.DialogTitle>Preview dialog</E.DialogTitle>
          )}
          {E.DialogFooter ? (
            <E.DialogFooter>
              {E.DialogClose ? <E.DialogClose className="rounded-lg border border-white/12 px-3 py-1.5 text-xs">Cancel</E.DialogClose> : null}
            </E.DialogFooter>
          ) : null}
        </E.DialogContent>
      </E.Dialog>
    );
  }
  if (file.endsWith('/ui/sheet.tsx') && E.Sheet && E.SheetContent && E.SheetTitle) {
    return (
      <E.Sheet open onOpenChange={() => undefined}>
        <E.SheetContent side="right">
          {E.SheetHeader ? (
            <E.SheetHeader>
              <E.SheetTitle>Preview sheet</E.SheetTitle>
              {E.SheetDescription ? <E.SheetDescription>Supporting preview text for the sheet layout.</E.SheetDescription> : null}
            </E.SheetHeader>
          ) : (
            <E.SheetTitle>Preview sheet</E.SheetTitle>
          )}
        </E.SheetContent>
      </E.Sheet>
    );
  }
  if (file.endsWith('/ui/tabs.tsx') && E.Tabs && E.TabsList && E.TabsTrigger && E.TabsContent) {
    return (
      <div className="w-full max-w-[420px]">
        <E.Tabs defaultValue="overview">
          <E.TabsList>
            <E.TabsTrigger value="overview">Overview</E.TabsTrigger>
            <E.TabsTrigger value="positions">Positions</E.TabsTrigger>
            <E.TabsTrigger value="risk">Risk</E.TabsTrigger>
          </E.TabsList>
          <E.TabsContent value="overview" className="pt-3 text-xs text-white/70">Preview content for the selected tab.</E.TabsContent>
        </E.Tabs>
      </div>
    );
  }
  if (file.endsWith('/ui/tooltip.tsx') && E.TooltipProvider && E.Tooltip && E.TooltipTrigger && E.TooltipContent) {
    return (
      <E.TooltipProvider>
        <E.Tooltip open>
          <E.TooltipTrigger className="rounded-lg border border-white/12 px-3 py-1.5 text-xs">Preview trigger</E.TooltipTrigger>
          <E.TooltipContent>Preview tooltip</E.TooltipContent>
        </E.Tooltip>
      </E.TooltipProvider>
    );
  }
  return null;
}

export function ComponentWorkbench({ componentName, file, moduleUrl, hints, propsInferred, thumbMode = false, onStageReady }: WorkbenchProps) {
  const [state, setState] = React.useState<{ Component: React.ComponentType<Record<string, unknown>> | null; exports: Record<string, unknown> | null; error: string | null; loading: boolean }>({ Component: null, exports: null, error: null, loading: true });
  const stageRef = React.useRef<HTMLDivElement>(null);
  const [emptyNote, setEmptyNote] = React.useState(false);
  const [stageChecked, setStageChecked] = React.useState(false);
  const [boundaryError, setBoundaryError] = React.useState<Error | null>(null);

  React.useEffect(() => {
    let cancelled = false;
    setState({ Component: null, exports: null, error: null, loading: true });
    setEmptyNote(false);
    setStageChecked(false);
    setBoundaryError(null);
    import(/* @vite-ignore */ moduleUrl)
      .then((mod: Record<string, unknown>) => {
        if (cancelled) return;
        const candidate = (mod[componentName] ?? mod.default) as unknown;
        if (typeof candidate !== 'function') {
          setState({ Component: null, exports: null, error: `Export "${componentName}" was not found in ${file}.`, loading: false });
          return;
        }
        setState({ Component: candidate as React.ComponentType<Record<string, unknown>>, exports: mod, error: null, loading: false });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setState({ Component: null, exports: null, error: error instanceof Error ? error.message : String(error), loading: false });
      });
    return () => {
      cancelled = true;
    };
  }, [componentName, file, moduleUrl]);

  const props = React.useMemo(() => buildPreviewProps(componentName, hints), [componentName, hints]);
  const story = state.Component ? renderStory(componentName, file, state.Component, state.exports ?? undefined) : null;

  React.useEffect(() => {
    if (state.loading || state.error) return;
    // Settle as soon as the component's first frame is painted instead of waiting on a
    // fixed timer. Most components are synchronous; only empty/async ones get the short
    // second check so the editor and thumbnail pipeline stay immediate.
    let cancelled = false;
    let fallback = 0;
    const settle = () => {
      if (cancelled) return;
      refreshRuntimeLayers();
      const anchors = stageRef.current?.querySelectorAll('[data-ecs-source]').length ?? 0;
      if (anchors > 0) {
        setEmptyNote(false);
        setStageChecked(true);
        return;
      }
      fallback = window.setTimeout(() => {
        if (cancelled) return;
        refreshRuntimeLayers();
        const later = stageRef.current?.querySelectorAll('[data-ecs-source]').length ?? 0;
        setEmptyNote(later === 0);
        setStageChecked(true);
      }, 140);
    };
    const frame = window.requestAnimationFrame(() => window.requestAnimationFrame(settle));
    return () => {
      cancelled = true;
      window.cancelAnimationFrame(frame);
      window.clearTimeout(fallback);
    };
  }, [state.loading, state.error, state.Component]);

  const Component = state.Component;
  const fileTitle = file.split('/').pop() ?? file;
  const readyState = state.loading ? 'loading' : state.error || boundaryError ? 'error' : !stageChecked ? 'loading' : emptyNote ? 'empty' : 'ready';
  const readyCallback = React.useRef(onStageReady);
  readyCallback.current = onStageReady;
  const announced = React.useRef(false);
  React.useEffect(() => {
    if (thumbMode || readyState === 'loading' || announced.current) return;
    announced.current = true;
    readyCallback.current?.();
  }, [readyState, thumbMode]);

  if (thumbMode) {
    return (
      <div ref={stageRef} className="ecs-thumb-stage" data-ecs-thumb-stage data-ecs-thumb-ready={readyState}>
        {state.loading ? (
          <span className="text-xs text-white/40">Rendering preview…</span>
        ) : state.error || boundaryError ? (
          <div className="px-6 text-center">
            <p className="text-sm font-medium text-white/70">{componentName}</p>
            <p className="mt-1 text-[11px] text-white/40">Needs props or app context to render</p>
          </div>
        ) : Component ? (
          <PreviewBoundary resetKey={`${componentName}:${moduleUrl}`} onError={(error) => setBoundaryError(error)}>
            {story ?? <Component {...props} />}
          </PreviewBoundary>
        ) : null}
      </div>
    );
  }

  return (
    <div>
      <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-[11px] font-medium tracking-normal text-white/45">All components · Live from Eclipse source</p>
          <h1 className="mt-1 flex flex-wrap items-center gap-2 text-xl font-medium text-foreground">
            {componentName}
            <span className="rounded-md border border-white/12 bg-white/[0.05] px-1.5 py-0.5 text-[10px] font-normal text-white/55">auto preview</span>
          </h1>
          <p className="mt-1 font-mono-ui text-[10px] text-white/40">
            {file}:{state.loading ? '…' : ''}
          </p>
        </div>
        <p className="max-w-md text-right text-xs text-muted-foreground">
          {propsInferred
            ? 'Props were seeded from the component\'s TypeScript prop types. Click any rendered element to edit its real source classes.'
            : 'This component has an open DOM/variant prop contract. ECS mounted it with minimal seeded children; click what rendered to edit it.'}
        </p>
      </div>

      <div ref={stageRef} className="rounded-2xl border border-white/10 bg-black/20 p-5 md:p-6">
        {state.loading ? (
          <div className="flex min-h-[120px] items-center justify-center gap-2 text-xs text-white/50">Importing {fileTitle} from Eclipse source…</div>
        ) : state.error ? (
          <div className="rounded-xl border border-[rgba(255,107,107,0.28)] bg-[rgba(255,107,107,0.06)] p-4 text-xs leading-relaxed text-[#ffc2c2]">
            <p className="font-medium">Could not load {componentName} in the fixture harness</p>
            <p className="mt-1.5 break-words">{state.error}</p>
          </div>
        ) : Component ? (
          <PreviewBoundary resetKey={`${componentName}:${moduleUrl}`} onError={(error) => setBoundaryError(error)}>
            {story ?? <Component {...props} />}
          </PreviewBoundary>
        ) : null}
        {emptyNote && !state.loading && !state.error ? (
          <div className="mt-4 rounded-xl border border-dashed border-white/15 px-3 py-3 text-[11px] leading-relaxed text-white/55">
            {componentName} mounted without throwing, but rendered no anchored elements with the auto-seeded props. It likely needs an open state, a trigger, data, or app context to show UI. The curated scenarios on the Screens tab cover the stateful surfaces.
          </div>
        ) : null}
      </div>

      {state.Component && hints.length > 0 && !story ? (
        <div className="mt-4 rounded-xl border border-white/10 bg-black/20 px-4 py-3">
          <p className="text-[10px] font-medium text-white/45">Seeded preview props</p>
          <pre className="mt-1.5 overflow-x-auto font-mono-ui text-[10px] leading-relaxed text-white/65">{JSON.stringify(props, null, 2)}</pre>
        </div>
      ) : null}
    </div>
  );
}
