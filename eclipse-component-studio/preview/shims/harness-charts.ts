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

function titleCase(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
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
      const candles = (Array.isArray(mark.matrix) ? mark.matrix : Array.isArray(mark.y) ? mark.y : []) as unknown as number[][];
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
      const colors = Array.isArray(mark.colors) && mark.colors.length
        ? mark.colors
        : values.map((_, i) => palette[i % palette.length]);
      traces.push({
        type: 'treemap',
        name: mark.name || 'Treemap',
        labels: labels.map(String).slice(0, values.length),
        parents: parents.map(String).slice(0, values.length),
        values,
        textinfo: 'label+value',
        marker: { line: { color: '#0f172a', width: 2 }, colors },
      });
      continue;
    }
    if (type === 'sunburst' || type === 'icicle') {
      const labels = (Array.isArray(mark.labels) ? mark.labels : xRaw) as Array<string | number>;
      const values = asNumberArray(mark.values ?? mark.y ?? mark.data);
      const parents = (Array.isArray(mark.parents) ? mark.parents : labels.map(() => '')) as string[];
      traces.push({
        type,
        name: mark.name || titleCase(type),
        labels: labels.map(String).slice(0, values.length),
        parents: parents.map(String).slice(0, values.length),
        values,
        textinfo: 'label+value',
      });
      continue;
    }
    if (type === 'funnelarea') {
      const labels = (Array.isArray(mark.labels) ? mark.labels : xRaw) as Array<string | number>;
      const values = asNumberArray(mark.values ?? mark.y ?? mark.data);
      traces.push({
        type: 'funnelarea',
        name: mark.name || 'Funnel area',
        labels: labels.map(String),
        values,
        textinfo: 'label+percent',
        marker: { line: { color: '#0f172a', width: 1 } },
      });
      continue;
    }
    if (type === 'funnel') {
      const labels = (Array.isArray(mark.labels) ? mark.labels : xRaw) as Array<string | number>;
      const values = asNumberArray(mark.values ?? mark.y ?? mark.data);
      traces.push({
        type: 'funnel',
        name: mark.name || 'Funnel',
        y: labels.map(String),
        x: values,
        marker: { color },
      });
      continue;
    }
    if (type === 'sankey') {
      const labels = (Array.isArray(mark.labels) ? mark.labels : []) as string[];
      traces.push({
        type: 'sankey',
        name: mark.name || 'Sankey',
        node: { label: labels.map(String), pad: 12, thickness: 16, line: { color: '#0f172a', width: 1 } },
        link: {
          source: Array.isArray(mark.sources) ? mark.sources : [],
          target: Array.isArray(mark.targets) ? mark.targets : [],
          value: Array.isArray(mark.weights) ? mark.weights : [],
          line: { color: 'rgba(15,23,42,0.2)', width: 0.5 },
        },
      });
      continue;
    }
    if (type === 'surface' || type === 'isosurface' || type === 'volume') {
      const matrix = (Array.isArray(mark.matrix) ? mark.matrix : []) as number[][];
      traces.push({
        type: 'surface',
        name: mark.name || titleCase(type),
        z: matrix,
        x: Array.isArray(mark.x) ? mark.x : undefined,
        y: Array.isArray(mark.y) ? mark.y : undefined,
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
    if (type === 'scatter3d') {
      traces.push({
        type: 'scatter3d',
        mode: 'markers',
        name: mark.name || '3D points',
        x: Array.isArray(mark.x) ? mark.x : [],
        y: yRaw,
        z: Array.isArray(mark.z) ? mark.z : [],
        marker: { color: typeof mark.color === 'string' ? mark.color : color, size: 5 },
      });
      continue;
    }
    if (type === 'mesh3d') {
      const matrix = (Array.isArray(mark.matrix) ? mark.matrix : []) as number[][];
      const fx: number[] = [];
      const fy: number[] = [];
      const fz: number[] = [];
      matrix.forEach((row, yi) => row.forEach((value, xi) => { fx.push(xi); fy.push(yi); fz.push(Number(value) || 0); }));
      traces.push({ type: 'mesh3d', name: mark.name || 'Mesh', x: fx, y: fy, z: fz, opacity: 0.85 });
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
      const samples = asNumberArray(mark.values ?? mark.y ?? mark.data);
      traces.push({
        type: type === 'box' ? 'box' : 'violin',
        name: mark.name || 'Distribution',
        y: samples,
        marker: { color },
        line: { color },
        ...(type === 'violin' ? { box: { visible: true }, meanline: { visible: true } } : {}),
      });
      continue;
    }
    if (type === 'band') {
      const lower = asNumberArray(mark.lower);
      const upper = asNumberArray(mark.upper);
      const count = Math.min(lower.length, upper.length);
      const bx = Array.from({ length: count }, (_, i) => i);
      traces.push({
        type: 'scatter', mode: 'lines', name: `${mark.name || 'band'} lower`,
        x: bx, y: lower.slice(0, count), line: { width: 0 }, hoverinfo: 'skip', showlegend: false,
      });
      traces.push({
        type: 'scatter', mode: 'lines', name: mark.name || 'band',
        x: bx, y: upper.slice(0, count), line: { width: 0 },
        fill: 'tonexty', fillcolor: `${color}33`,
      });
      continue;
    }
    if (type === 'label') {
      traces.push({
        type: 'scatter', mode: 'text', name: mark.name || 'Label',
        x: xRaw, y: yRaw.map((value) => Number(value) || 0),
        text: Array.isArray(mark.label) ? mark.label : [String(mark.label || mark.name || 'label')],
        textposition: 'middle center',
        textfont: { color, size: 12 },
        showlegend: false,
      });
      continue;
    }
    if (type === 'errorbar') {
      const ys = yRaw.map((value) => Number(value) || 0);
      const lower = asNumberArray(mark.lower);
      const upper = asNumberArray(mark.upper);
      const count = Math.min(xRaw.length, ys.length, lower.length || ys.length, upper.length || ys.length);
      traces.push({
        type: 'scatter', mode: 'markers', name: mark.name || 'Error bars',
        x: xRaw.slice(0, count), y: ys.slice(0, count),
        marker: { color, size: 6 },
        error_y: {
          type: 'data', symmetric: false,
          array: ys.slice(0, count).map((v, i) => Math.max(0, (upper[i] ?? v) - v)),
          arrayminus: ys.slice(0, count).map((v, i) => Math.max(0, v - (lower[i] ?? v))),
          color,
        },
      });
      continue;
    }
    if (type === 'ridge') {
      const offset = Number(mark.width) || 0;
      const ys = yRaw.map((value) => (Number(value) || 0) + offset);
      traces.push({
        type: 'scatter', mode: 'lines', name: mark.name || 'Ridge',
        x: xRaw, y: ys, line: { color, width: 1.5 },
        fill: 'tozeroy', fillcolor: `${color}55`,
      });
      continue;
    }
    if (type === 'stem') {
      const ys = yRaw.map((value) => Number(value) || 0);
      const sx: Array<number | string | null> = [];
      const sy: Array<number | null> = [];
      xRaw.forEach((xv, i) => { sx.push(xv, xv, null); sy.push(0, ys[i] ?? 0, null); });
      traces.push({ type: 'scatter', mode: 'lines', x: sx, y: sy, line: { color, width: 1.5 }, showlegend: false, hoverinfo: 'skip' });
      traces.push({
        type: 'scatter', mode: 'markers', name: mark.name || 'Stem',
        x: xRaw, y: ys, marker: { color, size: 7 },
      });
      continue;
    }
    if (type === 'venn') {
      const labels = (Array.isArray(mark.labels) ? mark.labels : ['A', 'B', 'C']) as string[];
      const values = asNumberArray(mark.values ?? mark.y ?? mark.data);
      const count = Math.max(1, Math.min(3, values.length || labels.length));
      const vx = [-0.5, 0.5, 0].slice(0, count);
      const vy = [0, 0, 0.6].slice(0, count);
      traces.push({
        type: 'scatter', mode: 'markers+text', name: mark.name || 'Venn',
        x: vx, y: vy, text: labels.slice(0, count), textposition: 'middle center',
        marker: { color, size: 110, opacity: 0.4 }, showlegend: false,
      });
      continue;
    }
    if (type === 'density' || type === 'ecdf') {
      if (type === 'ecdf') {
        const sorted = asNumberArray(mark.values ?? mark.y ?? mark.data).sort((a, b) => a - b);
        const ey = sorted.map((_, i) => (i + 1) / Math.max(1, sorted.length));
        traces.push({ type: 'scatter', mode: 'lines', name: mark.name || 'ECDF', x: sorted, y: ey, line: { color, width: 2, shape: 'hv' } });
      } else {
        const ys = asNumberArray(mark.values ?? mark.y ?? mark.data);
        const xs = Array.isArray(mark.x) && mark.x.length ? mark.x : ys.map((_, i) => i);
        traces.push({ type: 'scatter', mode: 'lines', name: mark.name || 'Density', x: xs, y: ys, line: { color, width: 2, shape: 'spline' }, fill: 'tozeroy', fillcolor: `${color}22` });
      }
      continue;
    }
    if (type === 'histogram2d' || type === 'hexbin') {
      const hx = Array.isArray(mark.x) ? mark.x : [];
      const hy = yRaw;
      const matrix = Array.isArray(mark.matrix) ? (mark.matrix as number[][]) : [];
      if (matrix.length) {
        traces.push({ type: 'heatmap', name: mark.name || titleCase(type), z: matrix, colorscale: 'Viridis', showscale: false });
      } else {
        traces.push({ type: 'histogram2d', name: mark.name || titleCase(type), x: hx, y: hy, colorscale: 'Viridis', showscale: false });
      }
      continue;
    }
    if (type === 'contour' || type === 'image') {
      const matrix = Array.isArray(mark.matrix) ? (mark.matrix as number[][]) : [];
      traces.push({ type: type === 'contour' ? 'contour' : 'heatmap', name: mark.name || titleCase(type), z: matrix, colorscale: 'Viridis', showscale: false });
      continue;
    }
    if (type === 'splom' || type === 'parcoords') {
      const matrix = Array.isArray(mark.matrix) ? (mark.matrix as number[][]) : [];
      const cols = matrix.length ? matrix[0].map((_, i) => matrix.map((row) => row[i])) : [];
      const dimensions = cols.map((values, i) => ({ label: `dim ${i + 1}`, values }));
      traces.push({
        type: type === 'splom' ? 'splom' : 'parcoords',
        name: mark.name || titleCase(type),
        dimensions,
        ...(type === 'parcoords' ? { line: { color } } : { marker: { color, size: 5 } }),
      });
      continue;
    }
    if (type === 'gantt') {
      const labels = (Array.isArray(mark.labels) ? mark.labels : Array.isArray(mark.x) ? mark.x : yRaw.map((_, i) => `Task ${i + 1}`)) as Array<string | number>;
      const starts = asNumberArray(mark.lower);
      traces.push({
        type: 'bar', orientation: 'h', name: mark.name || 'Gantt',
        y: labels, x: yRaw.map((value) => Number(value) || 0),
        base: starts.length ? starts : undefined,
        marker: { color, opacity: 0.82 },
      });
      continue;
    }
    if (type === 'streamgraph' || type === 'carpet') {
      const ys = yRaw.map((value) => Number(value) || 0);
      traces.push({
        type: 'scatter', mode: 'lines', name: mark.name || titleCase(type),
        x: xRaw, y: ys, line: { color, width: 1.5 },
        fill: 'tozeroy', fillcolor: `${color}55`,
      });
      continue;
    }
    if (type === 'choropleth') {
      traces.push({
        type: 'choropleth', name: mark.name || 'Choropleth',
        locations: (Array.isArray(mark.labels) ? mark.labels : []).map(String),
        z: asNumberArray(mark.values ?? mark.y ?? mark.data),
        colorscale: 'Viridis', showscale: false,
        marker: { line: { color: '#0f172a', width: 0.5 } },
      });
      continue;
    }
    if (type === 'scattergeo' || type === 'densitymap') {
      traces.push({
        type: 'scattergeo', mode: 'markers', name: mark.name || titleCase(type),
        lat: asNumberArray(mark.y),
        lon: asNumberArray(mark.x),
        text: (Array.isArray(mark.labels) ? mark.labels : []).map(String),
        marker: { color, size: 8, opacity: 0.85 },
      });
      continue;
    }
    if (type === 'quiver') {
      const xs = asNumberArray(mark.x);
      const ys = asNumberArray(mark.y);
      const dx = asNumberArray(mark.lower);
      const dy = asNumberArray(mark.upper);
      const count = Math.min(xs.length, ys.length, dx.length, dy.length);
      const sx: Array<number | null> = [];
      const sy: Array<number | null> = [];
      for (let i = 0; i < count; i += 1) {
        sx.push(xs[i], xs[i] + dx[i], null);
        sy.push(ys[i], ys[i] + dy[i], null);
      }
      traces.push({ type: 'scatter', mode: 'lines', x: sx, y: sy, line: { color, width: 1.4 }, name: mark.name || 'Vectors', showlegend: false });
      traces.push({ type: 'scatter', mode: 'markers', x: xs.slice(0, count), y: ys.slice(0, count), marker: { color, size: 5 }, name: mark.name || 'Quiver' });
      continue;
    }
    if (type === 'barpolar') {
      const labels = (Array.isArray(mark.labels) ? mark.labels : Array.isArray(mark.x) ? mark.x : []) as Array<string | number>;
      const values = asNumberArray(mark.values ?? mark.y ?? mark.data);
      traces.push({
        type: 'barpolar', name: mark.name || 'Bar polar',
        r: values, theta: labels.length ? labels.map(String) : values.map((_, i) => String(i)),
        marker: { color }, opacity: 0.85,
      });
      continue;
    }
    if (type === 'parcats') {
      const matrix = Array.isArray(mark.matrix) ? (mark.matrix as (string | number)[][]) : [];
      const labels = (Array.isArray(mark.labels) ? mark.labels : []) as string[];
      const cols = matrix.length ? matrix[0].map((_, i) => matrix.map((row) => row[i])) : [];
      const dimensions = cols.length
        ? cols.map((values, i) => ({ label: labels[i] || `dim ${i + 1}`, values }))
        : [{ label: 'category', values: labels }];
      traces.push({ type: 'parcats', name: mark.name || 'Parallel categories', dimensions, line: { color, shape: 'hspline' } });
      continue;
    }
    if (type === 'chord' || type === 'network') {
      const labels = (Array.isArray(mark.labels) ? mark.labels : []) as string[];
      const n = Math.max(1, labels.length);
      const nx = labels.map((_, i) => 0.5 + 0.38 * Math.cos((2 * Math.PI * i) / n));
      const ny = labels.map((_, i) => 0.5 + 0.38 * Math.sin((2 * Math.PI * i) / n));
      const lx: Array<number | null> = [];
      const ly: Array<number | null> = [];
      const sources = Array.isArray(mark.sources) ? mark.sources as number[] : [];
      const targets = Array.isArray(mark.targets) ? mark.targets as number[] : [];
      sources.forEach((s, i) => {
        const t = targets[i];
        if (s == null || t == null || s >= n || t >= n) return;
        lx.push(nx[s], nx[t], null);
        ly.push(ny[s], ny[t], null);
      });
      traces.push({ type: 'scatter', mode: 'markers+text', name: mark.name || titleCase(type), x: nx, y: ny, text: labels, textposition: 'middle center', marker: { color, size: 36, opacity: 0.8 }, showlegend: false });
      if (lx.length) traces.push({ type: 'scatter', mode: 'lines', x: lx, y: ly, line: { color, width: 1.2 }, opacity: 0.4, showlegend: false, hoverinfo: 'skip' });
      continue;
    }
    if (type === 'ternary') {
      const rows = Array.isArray(mark.matrix) ? (mark.matrix as number[][]) : [];
      traces.push({
        type: 'scatterternary', mode: 'markers', name: mark.name || 'Ternary',
        a: rows.map((row) => Number(row[0]) || 0),
        b: rows.map((row) => Number(row[1]) || 0),
        c: rows.map((row) => Number(row[2]) || 0),
        marker: { color, size: 9 },
      });
      continue;
    }
    if (type === 'kpi' || type === 'gauge') {
      const value = Number(Array.isArray(mark.y) ? mark.y[0] : mark.value ?? 0) || 0;
      traces.push({
        type: 'indicator',
        mode: type === 'gauge' ? 'gauge+number' : 'number',
        value,
        title: { text: String(mark.label || mark.name || '') },
        gauge: type === 'gauge' ? { axis: { range: [0, Number(mark.max) || 100] }, bar: { color } } : undefined,
        number: { font: { color } },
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
  const traceTypes = new Set(traces.map((trace) => String(trace.type || '')));
  const hasHeatmap = traceTypes.has('heatmap') || traceTypes.has('contour');
  const hasCategoryAxis = traceTypes.has('bar') || traceTypes.has('candlestick') || traceTypes.has('waterfall') || traceTypes.has('funnel') || categoryX.length > 0;
  const hasPolar = traceTypes.has('scatterpolar') || traceTypes.has('barpolar');
  const hasIndicator = traceTypes.has('indicator');
  const hasTreemap = traceTypes.has('treemap') || traceTypes.has('sunburst') || traceTypes.has('icicle');
  const has3d = traceTypes.has('surface') || traceTypes.has('scatter3d') || traceTypes.has('mesh3d');
  const hasPie = traceTypes.has('pie') || traceTypes.has('funnelarea');
  const hasGeo = traceTypes.has('choropleth') || traceTypes.has('scattergeo');
  const hasTernary = traceTypes.has('scatterternary');
  const hasDomainOnly = traces.length > 0 && Array.from(traceTypes).every((t) => ['pie', 'treemap', 'sunburst', 'icicle', 'funnel', 'funnelarea', 'sankey', 'indicator', 'parcoords', 'parcats', 'splom'].includes(t));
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
  if (has3d) {
    layout.scene = {
      xaxis: { title: { text: String(panel.xLabel || 'x') }, gridcolor: 'rgba(255,255,255,0.1)', color: '#94a3b8' },
      yaxis: { title: { text: String(panel.yLabel || 'y') }, gridcolor: 'rgba(255,255,255,0.1)', color: '#94a3b8' },
      zaxis: { title: { text: 'z' }, gridcolor: 'rgba(255,255,255,0.1)', color: '#94a3b8' },
      aspectmode: 'cube',
      dragmode: 'turntable',
      camera: { eye: { x: 1.45, y: 1.45, z: 1.05 } },
    };
  }
  if (hasIndicator) {
    layout.margin = { l: 16, r: 16, t: 34, b: 10 };
    delete layout.xaxis;
    delete layout.yaxis;
  }
  if (hasTreemap || hasPie || hasDomainOnly) {
    layout.margin = { l: 12, r: 12, t: 34, b: 10 };
    delete layout.xaxis;
    delete layout.yaxis;
  }
  if (hasGeo) {
    layout.geo = {
      bgcolor: 'rgba(0,0,0,0)',
      showland: true, landcolor: '#1e293b',
      showocean: true, oceancolor: '#0f172a',
      showcoastlines: true, coastlinecolor: '#475569',
      projection: { type: 'natural earth' },
    };
    delete layout.xaxis;
    delete layout.yaxis;
  }
  if (hasTernary) {
    layout.ternary = {
      bgcolor: 'rgba(0,0,0,0)',
      aaxis: { gridcolor: 'rgba(255,255,255,0.12)' },
      baxis: { gridcolor: 'rgba(255,255,255,0.12)' },
      caxis: { gridcolor: 'rgba(255,255,255,0.12)' },
    };
    delete layout.xaxis;
    delete layout.yaxis;
  }
  if (hasPolar) {
    layout.polar = layout.polar ?? {
      bgcolor: 'rgba(0,0,0,0)',
      radialaxis: { visible: true, gridcolor: 'rgba(255,255,255,0.15)', tickfont: { size: 9, color: '#94a3b8' } },
      angularaxis: { gridcolor: 'rgba(255,255,255,0.15)', tickfont: { size: 9, color: '#cbd5e1' } },
    };
    delete layout.xaxis;
    delete layout.yaxis;
  }
  if (has3d) {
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
