import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { PythonChart } from './python-chart';
import { EclipseChart, eclipseChartSpec } from './eclipse-chart';
import { ComputedFigureView } from '@/components/response/computed-figure';
import { financialChartStarterSource } from '@/components/response/financial-chart';

describe('chart Open in Notebook actions and proportions', () => {
  it('PythonChart shows an explicit Open in Notebook action for a chart', () => {
    const html = renderToStaticMarkup(
      <PythonChart
        spec={{
          kind: 'line',
          categories: ['A', 'B'],
          series: [{ name: 'S', data: [1, 2] }],
        } as never}
        title="Return path"
        height={460}
      />,
    );
    expect(html).toContain('Open in Notebook');
    expect(html).toContain('Return path');
  });

  it('ComputedFigureView exposes Open in Notebook with taller defaults', () => {
    const html = renderToStaticMarkup(
      <ComputedFigureView
        title="Seaborn diagnostic"
        imageSrc="/api/artifacts/a/download?inline=1"
        code="plt.plot([1, 2])"
        onEditCode={() => {}}
      />,
    );
    expect(html).toContain('Open in Notebook');
    expect(html).toContain('max-h-[540px]');
    expect(html).toContain('Seaborn diagnostic');
  });

  it('financial chart starter source names the symbol/timeframe and stays honest', () => {
    const source = financialChartStarterSource({
      symbol: 'aapl',
      timeframe: '1D',
      market: 'US',
    } as never);
    expect(source).toContain('AAPL');
    expect(source).toContain('1D');
    expect(source).toContain('eclipse_chart_theme');
    expect(source).toContain('UNAVAILABLE');
  });
});


describe('EclipseChart Open in Notebook', () => {
  it('renders the action on the native chat chart and builds a spec', () => {
    const props = {
      title: 'Revenue',
      chartType: 'bar' as const,
      categories: ['Q1', 'Q2'],
      series: [{ name: 'Sales', data: [10, 12] }],
    };
    const html = renderToStaticMarkup(<EclipseChart {...props} />);
    expect(html).toContain('Open in Notebook');
    expect(eclipseChartSpec(props)).toMatchObject({ kind: 'bar', categories: ['Q1', 'Q2'] });
  });
});
