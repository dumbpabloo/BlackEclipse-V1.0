import React from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle as UiCardTitle,
} from '@/components/ui/card';
import { TabBar } from '@/components/ui/tab-bar';
import {
  CardTitle as HomeCardTitle,
  ChangeText,
  Eyebrow,
  HomeCard,
  Pill,
  StatTile,
} from '@/components/screens/dashboard/home-primitives';
import { ML_CHART_DEFINITIONS } from '../shared/ml-charts';
import {
  PYTHON_CHART_KIND_DEFINITIONS,
  PYTHON_SCENE_MARK_DEFINITIONS,
  QUANT_CHART_DEFINITIONS,
} from '../shared/python-charts';
import { PLOTLY_CHART_DEFINITIONS } from '../shared/plotly-charts';
import { MlChartScenario } from './ml-chart-scenarios';

function ScenarioHeader({ title, note }: { title: string; note: string }) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div>
        <p className="text-[11px] font-medium tracking-normal text-white/45">Preview fixture · not live data</p>
        <h1 className="mt-1 text-xl font-medium text-foreground">{title}</h1>
      </div>
      <p className="max-w-md text-right text-xs text-muted-foreground">{note}</p>
    </div>
  );
}

function ButtonShowcase() {
  const variants = ['default', 'outline', 'secondary', 'ghost', 'destructive', 'link'] as const;
  const sizes = ['lg', 'default', 'sm', 'xs'] as const;
  return (
    <div className="space-y-6">
      <ScenarioHeader
        title="Button — every variant"
        note="Real ui/button.tsx. The wrapper carries the cva context so Studio edits the exact variant string."
      />
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {variants.map((variant) => (
          <div
            key={variant}
            data-ecs-context={JSON.stringify({ variant, size: 'default' })}
            className="flex items-center justify-between gap-3 rounded-xl border border-white/10 bg-white/[0.025] px-4 py-3"
          >
            <span className="text-xs text-muted-foreground">{variant}</span>
            <Button variant={variant}>Open workflow</Button>
          </div>
        ))}
      </div>
      <div className="rounded-2xl border border-white/10 bg-white/[0.025] p-4">
        <p className="mb-3 text-xs font-medium text-muted-foreground">Sizes</p>
        <div className="flex flex-wrap items-center gap-3">
          {sizes.map((size) => (
            <div key={size} data-ecs-context={JSON.stringify({ variant: 'default', size })}>
              <Button size={size}>Run analysis</Button>
            </div>
          ))}
          {(['icon', 'icon-sm', 'icon-xs'] as const).map((size) => (
            <div key={size} data-ecs-context={JSON.stringify({ variant: 'outline', size })}>
              <Button size={size} aria-label={`${size} action`}>
                +
              </Button>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function CardsAndTabs() {
  const [tab, setTab] = React.useState('overview');
  return (
    <div className="space-y-6">
      <ScenarioHeader
        title="Card & TabBar"
        note="The real Card family and TabBar. The active pill in TabBar is driven by Eclipse brand tokens."
      />
      <div className="flex flex-wrap items-start gap-5">
        <Card className="w-[330px]">
          <CardHeader>
            <UiCardTitle>Risk brief</UiCardTitle>
            <CardDescription>Concentration and drawdown summary</CardDescription>
            <CardAction>
              <Pill tone="bullish">Healthy</Pill>
            </CardAction>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="flex items-baseline justify-between">
              <span className="text-xs text-muted-foreground">Margin usage</span>
              <span className="text-sm font-medium tabular-nums text-foreground">18.4%</span>
            </div>
            <div className="h-1.5 overflow-hidden rounded-full bg-white/10">
              <div className="h-full w-[18%] rounded-full bg-primary" />
            </div>
            <p className="text-xs leading-relaxed text-muted-foreground">
              Preview fixture values. Edit the card radius, padding, title size or border token from the right panel.
            </p>
          </CardContent>
          <CardFooter className="justify-between">
            <span className="text-[11px] text-muted-foreground">Updated 4m ago</span>
            <Button size="sm" variant="outline">Review</Button>
          </CardFooter>
        </Card>

        <div className="min-w-[300px] flex-1 space-y-4">
          <TabBar
            items={[
              { id: 'overview', label: 'Overview' },
              { id: 'positions', label: 'Positions' },
              { id: 'risk', label: 'Risk' },
              { id: 'journal', label: 'Journal' },
            ]}
            activeId={tab}
            onChange={setTab}
          />
          <TabBar
            variant="subtle"
            items={[
              { id: 'all', label: 'All' },
              { id: 'open', label: 'Open' },
              { id: 'closed', label: 'Closed' },
            ]}
            activeId={tab === 'risk' ? 'open' : 'all'}
            onChange={() => {}}
          />
          <Card className="glass-card overflow-hidden border-white/10">
            <CardContent className="pt-0">
              <p className="text-sm font-medium text-foreground">Glass tier preview</p>
              <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                A real Card element using the frosted glass recipe over the Studio backdrop. Try the checkerboard toggle to
                verify the blur instead of trusting computed styles.
              </p>
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}

function GlassAtelier() {
  const [tab, setTab] = React.useState('signals');
  return (
    <div className="space-y-6">
      <ScenarioHeader
        title="Glass Atelier"
        note="Real HomeCard, Card, TabBar, Input and Button over a high-contrast backdrop. Checkerboard reveals whether the frost is real."
      />
      <div className="grid gap-5 lg:grid-cols-[1.35fr_1fr]">
        <HomeCard accent>
          <HomeCardTitle
            eyebrow="Preview fixture · portfolio"
            title="Concentration risk"
            right={
              <div className="flex items-center gap-2">
                <Pill tone="bullish">Preview</Pill>
                <Button size="sm" variant="ghost">Details</Button>
              </div>
            }
          />
          <div className="mt-4 grid gap-3 sm:grid-cols-3">
            <StatTile label="Equity" value="$128,430.00" sub="Preview fixture" tone="neutral" />
            <StatTile label="Today" value="$1,284.10" sub="+1.01% preview" tone="bullish" />
            <StatTile label="Drawdown" value="−2.4%" sub="From peak · preview" tone="bearish" />
          </div>
          <div className="mt-4 flex items-center justify-between border-t border-white/10 pt-3">
            <div className="text-xs text-muted-foreground">
              Largest position <span className="text-foreground">34.2%</span> of book (preview)
            </div>
            <ChangeText value={1.01} />
          </div>
        </HomeCard>

        <div className="space-y-4">
          <HomeCard className="rounded-2xl p-4 md:p-5">
            <Eyebrow>Preview fixture · watchlist</Eyebrow>
            <div className="mt-2 flex items-center justify-between">
              <div>
                <p className="text-sm font-medium text-foreground">Momentum radar</p>
                <p className="mt-0.5 text-xs text-muted-foreground">Three names above their 20-day trend (preview)</p>
              </div>
              <Pill tone="neutral">3 / 8</Pill>
            </div>
          </HomeCard>
          <TabBar
            items={[
              { id: 'signals', label: 'Signals' },
              { id: 'alerts', label: 'Alerts' },
              { id: 'notes', label: 'Notes' },
            ]}
            activeId={tab}
            onChange={setTab}
          />
          <div className="flex gap-2">
            <Input placeholder="Filter preview instruments…" aria-label="Filter preview instruments" />
            <Button>Apply</Button>
          </div>
        </div>
      </div>
    </div>
  );
}

function DashboardCard() {
  return (
    <div className="space-y-6">
      <ScenarioHeader
        title="Dashboard glass card"
        note="The real HomeCard composition from home-primitives.tsx. Edits map to HomeCard, CardTitle, Pill and StatTile source."
      />
      <HomeCard accent className="max-w-3xl rounded-3xl p-4 md:p-5">
        <HomeCardTitle
          eyebrow="Preview fixture · market weather"
          title="Leadership is narrowing"
          right={
            <div className="flex items-center gap-2">
              <Pill tone="neutral">Neutral</Pill>
              <Button size="sm" variant="outline">Inspect</Button>
            </div>
          }
        />
        <div className="mt-4 grid gap-3 sm:grid-cols-3">
          <StatTile label="Breadth" value="54%" sub="Above 50-day average · preview" />
          <StatTile label="Volatility" value="17.8" sub="20-day realized · preview" />
          <StatTile label="Leaders" value="Technology" sub="Relative strength · preview" />
        </div>
        <div className="mt-4 flex items-center justify-between rounded-xl bg-white/[0.025] px-3 py-2.5">
          <div className="min-w-0">
            <p className="truncate text-xs text-muted-foreground">Portfolio pulse</p>
            <p className="mt-0.5 flex items-center gap-2 text-sm font-medium text-foreground">
              +0.82% today <ChangeText value={0.82} />
            </p>
          </div>
          <Button size="sm">Open brief</Button>
        </div>
      </HomeCard>
    </div>
  );
}

function InputsAndActions() {
  return (
    <div className="space-y-6">
      <ScenarioHeader
        title="Inputs & actions"
        note="Real Input, Button and Card. Useful for focus rings, border tokens, height and spacing work."
      />
      <Card className="max-w-xl">
        <CardHeader>
          <UiCardTitle>Add a watchlist note</UiCardTitle>
          <CardDescription>Preview fixtures only — nothing is saved.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-foreground" htmlFor="ecs-preview-symbol">Instrument</label>
            <Input id="ecs-preview-symbol" placeholder="e.g. NVDA" defaultValue="NVDA" />
          </div>
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-foreground" htmlFor="ecs-preview-note">Thesis</label>
            <Input id="ecs-preview-note" placeholder="What are you watching?" />
            <p className="text-[11px] text-muted-foreground">Keep it to one actionable sentence.</p>
          </div>
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-muted-foreground" htmlFor="ecs-preview-disabled">Disabled example</label>
            <Input id="ecs-preview-disabled" placeholder="Unavailable in preview" disabled />
          </div>
        </CardContent>
        <CardFooter className="justify-end gap-2">
          <Button variant="ghost">Cancel</Button>
          <Button variant="outline">Save draft</Button>
          <Button>Save note</Button>
        </CardFooter>
      </Card>
    </div>
  );
}

export const SCENARIO_COMPONENTS: Record<string, React.ComponentType> = {
  'surfaces/glass-atelier': GlassAtelier,
  'dashboard/home-card': DashboardCard,
  'primitives/buttons': ButtonShowcase,
  'primitives/cards-tabs': CardsAndTabs,
  'primitives/inputs': InputsAndActions,
  ...Object.fromEntries(
    [
      ...ML_CHART_DEFINITIONS,
      ...QUANT_CHART_DEFINITIONS,
      ...PYTHON_CHART_KIND_DEFINITIONS,
      ...PYTHON_SCENE_MARK_DEFINITIONS,
      ...PLOTLY_CHART_DEFINITIONS,
    ].map((definition) => [
      definition.scenarioId,
      function MlChartScenarioRoute() {
        return <MlChartScenario definition={definition} />;
      },
    ]),
  ),
};
