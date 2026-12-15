// Preview-only stand-in for Eclipse's Python chart engine client.
//
// Eclipse Component Studio renders components in an isolated preview document that
// never calls the app's backend. Components that normally ask `/api/harness/charts`
// for a matplotlib picture still mount here; this shim turns their fixture spec into
// a deterministic inline SVG picture plus a matching Plotly figure so the real
// component chrome and chart surface are visible in previews and gallery thumbnails.
// It is explicitly a preview fixture, never live or verified market data.

export interface ChartSpec {
  kind: string;
  title?: string;
  subtitle?: string;
  categories?: string[];
  series?: Array<{ name: string; data: unknown[]; color?: string }>;
  labels?: string[];
  values?: number[];
  points?: Array<{ x: number; y: number }>;
  candles?: Array<{ open: number; high: number; low: number; close: number }>;
  panels?: Array<Record<string, unknown>>;
  [key: string]: unknown;
}

export class ChartRenderError extends Error {
  readonly code?: string;
  constructor(message: string, code?: string) {
    super(message);
    this.name = 'ChartRenderError';
    this.code = code;
  }
}

export function isRetryableChartError(): boolean {
  return false;
}

function numericSeries(spec: ChartSpec): number[] {
  const series = Array.isArray(spec.series) ? spec.series : [];
  for (const entry of series) {
    const data = Array.isArray(entry.data) ? entry.data : [];
    const nums = data.map((point) => {
      if (typeof point === 'number' && Number.isFinite(point)) return point;
      if (Array.isArray(point)) {
        const last = point.filter((n) => typeof n === 'number' && Number.isFinite(n)).pop();
        return typeof last === 'number' ? last : 0;
      }
      return 0;
    });
    if (nums.length >= 2) return nums;
  }
  if (Array.isArray(spec.values)) return spec.values.map(Number).filter(Number.isFinite);
  return [12, 18, 15, 24, 21, 30, 27, 36];
}

function labelsFor(spec: ChartSpec, values: number[]): string[] {
  if (Array.isArray(spec.categories) && spec.categories.length) return spec.categories.map(String);
  if (Array.isArray(spec.labels) && spec.labels.length) return spec.labels.map(String);
  return values.map((_, i) => `P${i + 1}`);
}

function fixtureSvg(spec: ChartSpec, values: number[], labels: string[]): string {
  const width = 900;
  const height = 500;
  const left = 70;
  const right = 35;
  const top = 70;
  const bottom = 55;
  const plotW = width - left - right;
  const plotH = height - top - bottom;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const color = '#38bdf8';
  const title = (spec.title || 'Preview chart').replace(/[<>&"]/g, '');
  const subtitle = (spec.subtitle || 'Eclipse Component Studio · preview fixture').replace(/[<>&"]/g, '');

  let marks = '';
  if (spec.kind === 'bar' || spec.kind === 'stackedBar' || spec.kind === 'histogram') {
    const slot = plotW / Math.max(1, values.length);
    const barW = Math.max(4, slot * 0.62);
    marks = values
      .map((v, i) => {
        const x = left + i * slot + (slot - barW) / 2;
        const y = top + plotH - ((v - min) / span) * plotH;
        const h = Math.max(2, top + plotH - y);
        return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" rx="4" fill="${color}" fill-opacity="0.78"/>`;
      })
      .join('');
  } else if (spec.kind === 'pie' || spec.kind === 'donut') {
    const cx = width / 2;
    const cy = height / 2 + 10;
    const r = 150;
    const total = values.reduce((sum, v) => sum + Math.max(0, v), 0) || 1;
    const palette = ['#38bdf8', '#a78bfa', '#34d399', '#fbbf24', '#f472b6'];
    let angle = -Math.PI / 2;
    marks = values
      .map((v, i) => {
        const slice = (Math.max(0, v) / total) * Math.PI * 2;
        const end = angle + slice;
        const x1 = cx + Math.cos(angle) * r;
        const y1 = cy + Math.sin(angle) * r;
        const x2 = cx + Math.cos(end) * r;
        const y2 = cy + Math.sin(end) * r;
        const large = slice > Math.PI ? 1 : 0;
        angle = end;
        return `<path d="M${cx} ${cy} L${x1.toFixed(1)} ${y1.toFixed(1)} A${r} ${r} 0 ${large} 1 ${x2.toFixed(1)} ${y2.toFixed(1)} Z" fill="${palette[i % palette.length]}" fill-opacity="0.85"/>`;
      })
      .join('');
  } else {
    const points = values.map((v, i) => {
      const x = left + (i / Math.max(1, values.length - 1)) * plotW;
      const y = top + plotH - ((v - min) / span) * plotH;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    });
    marks = `<polyline points="${points.join(' ')}" fill="none" stroke="${color}" stroke-width="5" stroke-linejoin="round" stroke-linecap="round"/>`;
    if (spec.kind === 'area') {
      marks += `<polygon points="${left},${top + plotH} ${points.join(' ')} ${left + plotW},${top + plotH}" fill="${color}" fill-opacity="0.18"/>`;
    }
    marks += values
      .map((v, i) => {
        const x = left + (i / Math.max(1, values.length - 1)) * plotW;
        const y = top + plotH - ((v - min) / span) * plotH;
        return `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="6" fill="${color}"/>`;
      })
      .join('');
  }

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
<rect width="${width}" height="${height}" fill="#0f1115"/>
<text x="${left}" y="34" fill="#f1f5f9" font-family="system-ui,sans-serif" font-size="22" font-weight="600">${title}</text>
<text x="${left}" y="56" fill="#94a3b8" font-family="system-ui,sans-serif" font-size="13">${subtitle}</text>
<line x1="${left}" y1="${top + plotH}" x2="${left + plotW}" y2="${top + plotH}" stroke="rgba(148,163,184,0.25)"/>
${marks}
<text x="${left}" y="${height - 16}" fill="#64748b" font-family="system-ui,sans-serif" font-size="12">${labels.slice(0, 1)[0] ?? ''} · preview data</text>
</svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function plotlyFigure(spec: ChartSpec, values: number[], labels: string[]): { data: Array<Record<string, unknown>>; layout: Record<string, unknown> } {
  const color = '#38bdf8';
  let data: Array<Record<string, unknown>>;
  if (spec.kind === 'pie' || spec.kind === 'donut') {
    data = [{ type: 'pie', labels: labels.slice(0, values.length), values, hole: spec.kind === 'donut' ? 0.45 : 0, textinfo: 'none' }];
  } else if (spec.kind === 'bar' || spec.kind === 'stackedBar' || spec.kind === 'histogram') {
    data = [{ type: 'bar', x: labels.slice(0, values.length), y: values, marker: { color } }];
  } else if (spec.kind === 'scatter') {
    data = [{ type: 'scatter', mode: 'markers', x: labels.slice(0, values.length), y: values, marker: { color, size: 9 } }];
  } else {
    data = [{ type: spec.kind === 'area' ? 'scatter' : 'scatter', mode: 'lines+markers', x: labels.slice(0, values.length), y: values, line: { color, width: 3 }, marker: { color, size: 5 }, fill: spec.kind === 'area' ? 'tozeroy' : 'none', fillcolor: 'rgba(56,189,248,0.16)' }];
  }
  return {
    data,
    layout: {
      title: { text: spec.title || 'Preview chart', font: { color: '#f1f5f9', size: 15 } },
      paper_bgcolor: 'rgba(0,0,0,0)',
      plot_bgcolor: 'rgba(0,0,0,0)',
      font: { color: '#cbd5e1', size: 11 },
      margin: { l: 46, r: 18, t: 42, b: 36 },
      xaxis: {
        type: spec.kind === 'scatter' ? 'linear' : 'category',
        gridcolor: 'rgba(255,255,255,0.06)',
        zerolinecolor: 'rgba(255,255,255,0.1)',
      },
      yaxis: { gridcolor: 'rgba(255,255,255,0.06)', zerolinecolor: 'rgba(255,255,255,0.1)' },
      showlegend: false,
    },
  };
}

function asNumberArray(input: unknown): number[] {
  if (!Array.isArray(input)) return [];
  return input
    .map((value) => (typeof value === 'number' ? value : Array.isArray(value) ? Number(value[value.length - 1]) : Number(value)))
    .map((value) => (Number.isFinite(value) ? value : 0));
}

function sceneFallbackValues(spec: ChartSpec): number[] {
  const panels = Array.isArray(spec.panels) ? spec.panels : [];
  const marks = (panels[0]?.marks ?? []) as Array<Record<string, unknown>>;
  for (const mark of marks) {
    const type = String(mark.type || '');
    if (type === 'rule') continue;
    if (Array.isArray(mark.matrix)) {
      const rows = mark.matrix as number[][];
      return rows.flat().map(Number);
    }
    const values = asNumberArray(mark.values ?? mark.y ?? mark.data);
    if (values.length >= 2) return values;
  }
  return numericSeries(spec);
}

export function scenePlotlyFigure(spec: ChartSpec): { data: Array<Record<string, unknown>>; layout: Record<string, unknown> } {
  const panels = (Array.isArray(spec.panels) ? spec.panels : []) as Array<Record<string, unknown>>;
  const panel = panels[0] ?? {};
  const marks = (Array.isArray(panel.marks) ? panel.marks : []) as Array<Record<string, unknown>>;
  const palette = ['#3b82f6', '#f59e0b', '#8b5cf6', '#14b8a6', '#f43f5e'];
  let colorIndex = 0;
  const nextColor = (mark: Record<string, unknown>) =>
    typeof mark.color === 'string' && mark.color ? mark.color : palette[colorIndex++ % palette.length];

  const numericX: number[] = [];
  const categoryX: Array<string | number> = [];
  for (const mark of marks) {
    if (Array.isArray(mark.x) && mark.x.length) {
      if (mark.x.every((value) => typeof value === 'number' && Number.isFinite(value))) {
        numericX.push(...(mark.x as number[]));
      } else {
        categoryX.push(...(mark.x as Array<string | number>));
      }
    } else if (Array.isArray(mark.labels)) {
      categoryX.push(...(mark.labels as Array<string | number>));
    } else if (String(mark.type || '') === 'bar' && Array.isArray(mark.y)) {
      categoryX.push(...mark.y.map((_, index) => `#${index + 1}`));
    }
  }
  const xExtent = (): Array<number | string> => {
    if (numericX.length >= 2) return [Math.min(...numericX), Math.max(...numericX)];
    if (categoryX.length >= 2) return [categoryX[0], categoryX[categoryX.length - 1]];
    return [0, 1];
  };

  const traces: Array<Record<string, unknown>> = [];
  const annotations: Array<Record<string, unknown>> = [];
  for (const mark of marks) {
    const type = String(mark.type || 'line');
    const color = nextColor(mark);
    const yRaw = (Array.isArray(mark.y) ? mark.y : Array.isArray(mark.data) ? mark.data : []) as Array<number | string | null>;
    const xRaw = (Array.isArray(mark.x)
      ? mark.x
      : Array.isArray(mark.labels)
        ? mark.labels
        : yRaw.map((_, index) => index)) as Array<number | string>;

    if (type === 'pie' || type === 'donut') {
      const labels = (Array.isArray(mark.labels) ? mark.labels : xRaw) as Array<string | number>;
      const values = asNumberArray(mark.values ?? mark.y ?? mark.data);
      traces.push({
        type: 'pie',
        name: mark.name || 'Allocation',
        labels: labels.slice(0, values.length),
        values,
        hole: type === 'donut' ? 0.45 : 0,
        textinfo: 'none',
        marker: { line: { color: '#0f172a', width: 2 } },
      });
      continue;
    }
    if (type === 'candlestick') {
      const candles = (Array.isArray(mark.y) ? mark.y : []) as unknown as number[][];
      traces.push({
        type: 'candlestick',
        name: mark.name || 'Candles',
        x: xRaw,
        open: candles.map((c) => Number(c[0]) || 0),
        high: candles.map((c) => Number(c[1]) || 0),
        low: candles.map((c) => Number(c[2]) || 0),
        close: candles.map((c) => Number(c[3]) || 0),
        increasing: { line: { color: '#34d399' }, fillcolor: '#34d399' },
        decreasing: { line: { color: '#fb7185' }, fillcolor: '#fb7185' },
      });
      continue;
    }
    if (type === 'waterfall') {
      const labels = (Array.isArray(mark.x) ? mark.x : yRaw.map((_, i) => `#${i + 1}`)) as Array<string | number>;
      const values = yRaw.map((value) => (typeof value === 'number' ? value : Number(value) || 0));
      traces.push({
        type: 'waterfall',
        name: mark.name || 'Waterfall',
        x: labels,
        y: values,
        measure: values.map((_, i) => (i === 0 ? 'absolute' : i === values.length - 1 ? 'total' : 'relative')),
        increasing: { marker: { color: '#34d399' } },
        decreasing: { marker: { color: '#fb7185' } },
        totals: { marker: { color } },
      });
      continue;
    }
    if (type === 'radar') {
      const labels = (Array.isArray(mark.labels) ? mark.labels : Array.isArray(mark.x) ? mark.x : []) as Array<string | number>;
      const values = asNumberArray(mark.y ?? mark.values ?? mark.data);
      const close = <T,>(list: T[]): T[] => (list.length > 0 ? [...list, list[0]] : list);
      traces.push({
        type: 'scatterpolar',
        mode: 'lines',
        fill: 'toself',
        fillcolor: `${color}22`,
        line: { color, width: 2 },
        name: mark.name || 'Profile',
        r: close(values),
        theta: close(labels.map(String)),
      });
      continue;
    }
    if (type === 'gauge') {
      const value = Number(mark.value ?? (Array.isArray(mark.y) ? mark.y[0] : 0)) || 0;
      const max = Number(mark.max) || 1;
      traces.push({
        type: 'pie',
        name: mark.name || 'Gauge',
        labels: ['Value', 'Remaining'],
        values: [value, Math.max(0, max - value)],
        hole: 0.68,
        rotation: 90,
        direction: 'clockwise',
        sort: false,
        textinfo: 'none',
        showlegend: false,
        marker: { colors: [color, 'rgba(255,255,255,0.08)'], line: { color: '#0f172a', width: 0 } },
      });
      annotations.push({
        text: `<b>${value}</b>`,
        showarrow: false,
        font: { color: '#f1f5f9', size: 28 },
        x: 0.5,
        y: 0.5,
        xref: 'paper',
        yref: 'paper',
      });
      continue;
    }
    if (type === 'treemap') {
      const labels = (Array.isArray(mark.labels) ? mark.labels : xRaw) as Array<string | number>;
      const values = asNumberArray(mark.values ?? mark.y ?? mark.data);
      const parents = (Array.isArray(mark.parents) ? mark.parents : labels.map(() => '')) as string[];
      traces.push({
        type: 'treemap',
        name: mark.name || 'Treemap',
        labels: labels.map(String).slice(0, values.length),
        parents: parents.map(String).slice(0, values.length),
        values,
        textinfo: 'label+value',
        marker: { line: { color: '#0f172a', width: 2 }, colors: palette },
      });
      continue;
    }
    if (type === 'surface') {
      const matrix = (Array.isArray(mark.matrix) ? mark.matrix : []) as number[][];
      traces.push({
        type: 'surface',
        name: mark.name || 'Surface',
        z: matrix,
        colorscale: [
          [0, '#0f172a'],
          [0.45, '#075985'],
          [0.75, '#0284c7'],
          [1, '#38bdf8'],
        ],
        showscale: false,
      });
      continue;
    }
    if (type === 'rule') {
      const [x0, x1] = xExtent();
      const ruleValues = (Array.isArray(mark.y) ? mark.y : [0]).map(Number).filter(Number.isFinite);
      for (const value of ruleValues) {
        traces.push({
          type: 'scatter',
          mode: 'lines',
          name: mark.name || 'rule',
          x: [x0, x1],
          y: [value, value],
          line: { color, width: Number(mark.width) || 1.4, dash: mark.style === 'dotted' ? 'dot' : 'dash' },
          hoverinfo: 'skip',
          showlegend: false,
        });
      }
      continue;
    }
    if (type === 'histogram') {
      const values = asNumberArray(mark.values ?? mark.y ?? mark.data);
      traces.push({
        type: 'histogram',
        name: mark.name || 'Values',
        x: values,
        nbinsx: Number(mark.bins) || 10,
        marker: { color, opacity: 0.78, line: { color: 'rgba(15,23,42,0.5)', width: 1 } },
      });
      continue;
    }
    if (type === 'heatmap') {
      const matrix = Array.isArray(mark.matrix) ? (mark.matrix as number[][]) : [];
      const rowLabels = (Array.isArray(mark.rowLabels) ? mark.rowLabels : matrix.map((_, i) => String(i))) as string[];
      const colLabels = (Array.isArray(mark.colLabels) ? mark.colLabels : matrix[0]?.map((_, i) => String(i)) ?? []) as string[];
      traces.push({
        type: 'heatmap',
        name: mark.name || 'Matrix',
        z: matrix,
        x: colLabels,
        y: rowLabels,
        colorscale: [
          [0, '#0f172a'],
          [0.45, '#075985'],
          [0.75, '#0284c7'],
          [1, '#38bdf8'],
        ],
        showscale: false,
        text: matrix.map((row) => row.map((value) => String(value))),
        texttemplate: '%{text}',
        textfont: { color: '#f8fafc', size: 11 },
        xgap: 3,
        ygap: 3,
      });
      continue;
    }
    if (type === 'bar') {
      const labels = (Array.isArray(mark.x) ? mark.x : Array.isArray(mark.labels) ? mark.labels : yRaw.map((_, i) => `#${i + 1}`)) as Array<string | number>;
      traces.push({
        type: 'bar',
        name: mark.name || 'Series',
        x: labels,
        y: yRaw.map((value) => (typeof value === 'number' ? value : Number(value) || 0)),
        marker: { color, opacity: 0.85 },
      });
      continue;
    }
    if (type === 'scatter' || type === 'regression') {
      const xs = xRaw.map((value) => (typeof value === 'number' ? value : Number(value)));
      const ys = yRaw.map((value) => (typeof value === 'number' ? value : Number(value) || 0));
      traces.push({
        type: 'scatter',
        mode: 'markers',
        name: mark.name || 'Points',
        x: xs,
        y: ys,
        marker: { color, size: 6, opacity: 0.85 },
      });
      if (type === 'regression') {
        const points = xs.map((x, i) => [x, ys[i]] as [number, number]).filter(([x, y]) => Number.isFinite(x) && Number.isFinite(y));
        if (points.length >= 2) {
          const n = points.length;
          const meanX = points.reduce((sum, [x]) => sum + x, 0) / n;
          const meanY = points.reduce((sum, [, y]) => sum + y, 0) / n;
          const denom = points.reduce((sum, [x]) => sum + (x - meanX) ** 2, 0) || 1;
          const slope = points.reduce((sum, [x, y]) => sum + (x - meanX) * (y - meanY), 0) / denom;
          const intercept = meanY - slope * meanX;
          const minX = Math.min(...points.map(([x]) => x));
          const maxX = Math.max(...points.map(([x]) => x));
          traces.push({
            type: 'scatter',
            mode: 'lines',
            name: `${mark.name || 'Fit'} fit`,
            x: [minX, maxX],
            y: [intercept + slope * minX, intercept + slope * maxX],
            line: { color, width: 2 },
            showlegend: false,
          });
        }
      }
      continue;
    }
    if (type === 'box' || type === 'violin') {
      traces.push({
        type: type === 'box' ? 'box' : 'violin',
        name: mark.name || 'Distribution',
        y: yRaw.map((value) => (typeof value === 'number' ? value : Number(value) || 0)),
        marker: { color },
        line: { color },
      });
      continue;
    }
    // line / area / any other drawable mark
    const xs = xRaw.map((value) => (typeof value === 'number' ? value : String(value)));
    const ys = yRaw.map((value) => (typeof value === 'number' ? value : Number(value) || 0));
    traces.push({
      type: 'scatter',
      mode: 'lines',
      name: mark.name || 'Series',
      x: xs,
      y: ys,
      line: {
        color,
        width: Number(mark.width) || 2,
        dash: mark.style === 'dashed' ? 'dash' : mark.style === 'dotted' ? 'dot' : 'solid',
      },
      ...(type === 'area' ? { fill: 'tozeroy', fillcolor: `${color}22` } : {}),
    });
  }

  const title = String(panel.title || spec.title || 'Preview chart');
  const hasHeatmap = traces.some((trace) => trace.type === 'heatmap');
  const hasCategoryAxis = traces.some((trace) => trace.type === 'bar' || trace.type === 'candlestick' || trace.type === 'waterfall') || categoryX.length > 0;
  const hasPolar = traces.some((trace) => trace.type === 'scatterpolar');
  const hasIndicator = traces.some((trace) => trace.type === 'indicator');
  const hasTreemap = traces.some((trace) => trace.type === 'treemap');
  const hasSurface = traces.some((trace) => trace.type === 'surface');
  const hasPie = traces.some((trace) => trace.type === 'pie');
  const layout: Record<string, unknown> = {
    title: { text: title, font: { color: '#f1f5f9', size: 14 }, x: 0.02, xanchor: 'left' },
    paper_bgcolor: 'rgba(0,0,0,0)',
    plot_bgcolor: 'rgba(0,0,0,0)',
    font: { color: '#cbd5e1', size: 10 },
    margin: { l: 58, r: 26, t: 46, b: hasHeatmap || hasCategoryAxis ? 58 : 46 },
    xaxis: {
      title: { text: String(panel.xLabel || ''), font: { size: 10, color: '#94a3b8' } },
      type: hasCategoryAxis && !hasHeatmap ? 'category' : undefined,
      gridcolor: 'rgba(255,255,255,0.06)',
      zerolinecolor: 'rgba(255,255,255,0.12)',
      automargin: true,
    },
    yaxis: {
      title: { text: String(panel.yLabel || ''), font: { size: 10, color: '#94a3b8' } },
      gridcolor: 'rgba(255,255,255,0.06)',
      zerolinecolor: 'rgba(255,255,255,0.12)',
      automargin: true,
      ...(hasHeatmap ? { autorange: 'reversed' } : {}),
    },
    showlegend: false,
  };
  if (marks.some((mark) => Boolean(mark.stack))) layout.barmode = 'stack';
  if (hasPolar) {
    layout.polar = {
      bgcolor: 'rgba(0,0,0,0)',
      radialaxis: { visible: true, range: [0, 1], gridcolor: 'rgba(255,255,255,0.15)', tickfont: { size: 9, color: '#94a3b8' } },
      angularaxis: { gridcolor: 'rgba(255,255,255,0.15)', tickfont: { size: 9, color: '#cbd5e1' } },
    };
  }
  if (annotations.length > 0) layout.annotations = annotations;
  if (hasSurface) {
    layout.scene = {
      xaxis: { title: { text: String(panel.xLabel || '') }, gridcolor: 'rgba(255,255,255,0.1)', color: '#94a3b8' },
      yaxis: { title: { text: String(panel.yLabel || '') }, gridcolor: 'rgba(255,255,255,0.1)', color: '#94a3b8' },
      zaxis: { title: { text: 'score' }, gridcolor: 'rgba(255,255,255,0.1)', color: '#94a3b8' },
      camera: { eye: { x: 1.45, y: 1.45, z: 1.05 } },
    };
  }
  if (hasIndicator) {
    layout.margin = { l: 16, r: 16, t: 34, b: 10 };
    delete layout.xaxis;
    delete layout.yaxis;
  }
  if (hasTreemap || hasPie) {
    layout.margin = { l: 12, r: 12, t: 34, b: 10 };
    delete layout.xaxis;
    delete layout.yaxis;
  }
  if (hasPolar || hasSurface) {
    delete layout.xaxis;
    delete layout.yaxis;
  }
  return { data: traces, layout };
}

export async function renderChart(spec: ChartSpec) {
  const isScene = Array.isArray(spec.panels) && spec.panels.length > 0;
  const values = isScene ? sceneFallbackValues(spec) : numericSeries(spec);
  const labels = labelsFor(spec, values);
  const src = fixtureSvg(spec, values, labels);
  const chart = isScene ? scenePlotlyFigure(spec) : plotlyFigure(spec, values, labels);
  const bytes = src.length;
  const label = spec.title || 'Preview chart';
  const figure = {
    kind: spec.kind,
    label,
    isEvidence: false as const,
    artifact: 'preview-chart.svg',
    artifactId: null,
    sha256: 'preview-fixture',
    bytes,
    width: 900,
    height: 500,
    theme: 'eclipse-dark' as const,
    title: spec.title ?? null,
    series: (spec.series ?? []).map((entry) => ({ name: entry.name || 'Series', points: entry.data?.length ?? values.length })),
    summary: 'Preview fixture chart rendered in Eclipse Component Studio.',
  };
  return {
    figure,
    chart,
    artifact: {
      id: null,
      name: 'preview-chart.svg',
      bytes,
      sha256: 'preview-fixture',
      downloadUrl: null,
    },
    image: { mimeType: 'image/svg+xml', data: src },
  };
}

export function chartImageSrc(rendered: { artifact?: { id?: string | null }; image?: { mimeType?: string; data?: string } }): string | null {
  if (rendered.image?.data) return rendered.image.data;
  return null;
}
