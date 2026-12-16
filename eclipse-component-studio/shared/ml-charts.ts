/**
 * The Python ML Figure Kit vocabulary (python/harness/ml/figures.py).
 *
 * Every figure Eclipse's Python ML engine can compute for a stored run is
 * listed here with a deterministic preview fixture spec so Component Studio can
 * render all of them with the real ResponseChart/Plotly surface. This mirrors
 * `FIGURE_CATALOG` in figures.py — keep the two lists in sync when a figure is
 * added there. These are clearly synthetic demo numbers, not model results.
 */

export interface MlChartMark {
  type: string;
  name?: string;
  x?: Array<number | string>;
  y?: Array<number | string | null | number[]>;
  data?: Array<number | string | null | number[]>;
  values?: number[];
  lower?: Array<number | null>;
  upper?: Array<number | null>;
  sizes?: Array<number | null>;
  z?: Array<number | null>;
  matrix?: number[][];
  rowLabels?: string[];
  colLabels?: string[];
  labels?: string[];
  parents?: string[];
  colors?: Array<string | null>;
  sources?: number[];
  targets?: number[];
  weights?: number[];
  color?: string;
  style?: 'solid' | 'dashed' | 'dotted';
  width?: number;
  bins?: number;
  label?: string;
  stack?: string;
  value?: number;
  max?: number;
}

export interface MlChartPanel {
  title?: string;
  xLabel?: string;
  yLabel?: string;
  marks: MlChartMark[];
  valueFormat?: 'percent' | 'currency' | 'compact' | 'r' | 'number';
  logScale?: boolean;
  height?: number;
}

export interface MlChartDefinition {
  /** Canonical figure name from python/harness/ml/figures.py FIGURE_CATALOG (or Python chart kind). */
  figure: string;
  scenarioId: string;
  title: string;
  task: 'regression' | 'classification' | 'quant' | 'chart-kind' | string;
  description: string;
  panels: MlChartPanel[];
}

const BLUE = '#3b82f6';
const AMBER = '#f59e0b';
const VIOLET = '#8b5cf6';
const ROSE = '#f43f5e';
const TEAL = '#14b8a6';

const PRED = Array.from({ length: 24 }, (_, i) => Number((0.08 + i * 0.038 + Math.sin(i * 1.4) * 0.03).toFixed(4)));
const RESIDUAL = Array.from({ length: 24 }, (_, i) => Number((Math.sin(i * 1.7) * 0.11 + Math.cos(i * 0.6) * 0.05).toFixed(4)));
const ACTUAL = PRED.map((value, i) => Number((value + RESIDUAL[i]).toFixed(4)));
const RESIDUAL_VALUES = ACTUAL.map((value, i) => Number((value - PRED[i]).toFixed(4)));
const TARGET_VALUES = Array.from({ length: 42 }, (_, i) =>
  Number((Math.sin(i * 0.9) * 0.8 + Math.cos(i * 0.37) * 0.35 + (i % 5 - 2) * 0.08).toFixed(3)),
);
const ROC_FPR = [0, 0.02, 0.05, 0.09, 0.14, 0.21, 0.3, 0.42, 0.56, 0.73, 1];
const ROC_TPR = [0, 0.18, 0.34, 0.48, 0.61, 0.72, 0.8, 0.87, 0.92, 0.96, 1];
const CAL_PRED = [0.05, 0.15, 0.25, 0.35, 0.45, 0.55, 0.65, 0.75, 0.85, 0.95];
const CAL_OBS = [0.04, 0.13, 0.22, 0.3, 0.38, 0.47, 0.55, 0.63, 0.72, 0.8];
const FOLD_LABELS = ['Fold 1', 'Fold 2', 'Fold 3', 'Fold 4', 'Fold 5'];
const FOLD_VALUES = [0.31, 0.28, 0.36, 0.33, 0.3];
const FOLD_MEAN = Number((FOLD_VALUES.reduce((sum, value) => sum + value, 0) / FOLD_VALUES.length).toFixed(3));
const FEATURE_LABELS = ['momentum_20d', 'volume_z', 'rsi_14', 'volatility_20d', 'spread_bps', 'earnings_surprise', 'sector_rel'];
const FEATURE_VALUES = [0.142, 0.118, 0.096, 0.081, 0.064, 0.052, 0.039];
const CONFUSION_MATRIX = [
  [42, 5, 1],
  [6, 38, 4],
  [1, 5, 41],
];
const CLASS_LABELS = ['Down', 'Flat', 'Up'];

function scenarioId(name: string): string {
  return `ml/charts/${name}`;
}

export const ML_CHART_DEFINITIONS: MlChartDefinition[] = [
  {
    figure: 'predicted_vs_actual',
    scenarioId: scenarioId('predicted_vs_actual'),
    title: 'Predicted vs actual (out of sample)',
    task: 'regression',
    description: 'Out-of-sample predictions against actual values with the identity line and fit (Python ML Figure Kit).',
    panels: [
      {
        title: 'Predicted vs actual',
        xLabel: 'predicted',
        yLabel: 'actual',
        marks: [
          { type: 'regression', name: 'Out-of-sample', x: PRED, y: ACTUAL, color: BLUE },
          {
            type: 'line',
            name: 'Perfect prediction',
            x: [Math.min(...PRED, ...ACTUAL), Math.max(...PRED, ...ACTUAL)],
            y: [Math.min(...PRED, ...ACTUAL), Math.max(...PRED, ...ACTUAL)],
            color: AMBER,
            style: 'dashed',
            width: 1.5,
          },
        ],
      },
    ],
  },
  {
    figure: 'residuals',
    scenarioId: scenarioId('residuals'),
    title: 'Residuals vs prediction',
    task: 'regression',
    description: 'Residual (actual minus predicted) against prediction with the zero reference line.',
    panels: [
      {
        title: 'Residual vs prediction',
        xLabel: 'predicted',
        yLabel: 'actual − predicted',
        marks: [
          { type: 'scatter', name: 'Residual', x: PRED, y: RESIDUAL_VALUES, color: VIOLET },
          { type: 'rule', name: 'zero', y: [0], color: AMBER, style: 'dashed' },
        ],
      },
    ],
  },
  {
    figure: 'residual_distribution',
    scenarioId: scenarioId('residual_distribution'),
    title: 'Residual distribution',
    task: 'regression',
    description: 'Histogram of out-of-sample residuals with the zero reference line.',
    panels: [
      {
        title: 'Residual distribution',
        xLabel: 'actual − predicted',
        yLabel: 'count',
        marks: [
          { type: 'histogram', name: 'Residual', values: RESIDUAL_VALUES, bins: 7, color: TEAL },
          { type: 'rule', name: 'zero', y: [0], color: AMBER, style: 'dashed' },
        ],
      },
    ],
  },
  {
    figure: 'fold_metrics',
    scenarioId: scenarioId('fold_metrics'),
    title: 'Metric by fold',
    task: 'regression',
    description: 'Fold-by-fold metric bars with the mean reference line.',
    panels: [
      {
        title: 'R² by fold',
        yLabel: 'R²',
        marks: [
          { type: 'bar', name: 'R²', x: FOLD_LABELS, y: FOLD_VALUES, color: BLUE },
          { type: 'rule', name: `mean ${FOLD_MEAN}`, y: [FOLD_MEAN], color: AMBER, style: 'dashed' },
        ],
      },
    ],
  },
  {
    figure: 'feature_importance',
    scenarioId: scenarioId('feature_importance'),
    title: 'Feature importance',
    task: 'regression',
    description: 'Permutation or split-based feature importance for the trained model.',
    panels: [
      {
        title: 'Feature importance (permutation)',
        yLabel: 'drop in quality',
        marks: [{ type: 'bar', name: 'importance', x: FEATURE_LABELS, y: FEATURE_VALUES, color: VIOLET }],
      },
    ],
  },
  {
    figure: 'target_distribution',
    scenarioId: scenarioId('target_distribution'),
    title: 'Target distribution',
    task: 'regression',
    description: 'Out-of-sample target distribution (histogram for regression, class bars for classification).',
    panels: [
      {
        title: 'Target distribution (out of sample)',
        xLabel: 'target',
        yLabel: 'count',
        marks: [{ type: 'histogram', name: 'target', values: TARGET_VALUES, bins: 9, color: TEAL }],
      },
    ],
  },
  {
    figure: 'confusion_matrix',
    scenarioId: scenarioId('confusion_matrix'),
    title: 'Confusion matrix',
    task: 'classification',
    description: 'Classification confusion matrix across actual and predicted classes.',
    panels: [
      {
        title: 'Confusion matrix (out of sample)',
        xLabel: 'predicted',
        yLabel: 'actual',
        marks: [
          {
            type: 'heatmap',
            name: 'rows',
            matrix: CONFUSION_MATRIX,
            rowLabels: CLASS_LABELS,
            colLabels: CLASS_LABELS,
          },
        ],
      },
    ],
  },
  {
    figure: 'roc',
    scenarioId: scenarioId('roc'),
    title: 'ROC curve (out of sample)',
    task: 'classification',
    description: 'Out-of-sample ROC curve with AUC title and chance diagonal.',
    panels: [
      {
        title: 'ROC (AUC = 0.891)',
        xLabel: 'false positive rate',
        yLabel: 'true positive rate',
        marks: [
          { type: 'line', name: 'ROC', x: ROC_FPR, y: ROC_TPR, color: BLUE, width: 2 },
          { type: 'line', name: 'chance', x: [0, 1], y: [0, 1], color: AMBER, style: 'dashed', width: 1.5 },
        ],
      },
    ],
  },
  {
    figure: 'calibration',
    scenarioId: scenarioId('calibration'),
    title: 'Calibration curve',
    task: 'classification',
    description: 'Observed frequency against predicted probability with the perfectly calibrated diagonal.',
    panels: [
      {
        title: 'Calibration (out of sample)',
        xLabel: 'predicted probability',
        yLabel: 'observed frequency',
        marks: [
          { type: 'line', name: 'observed', x: CAL_PRED, y: CAL_OBS, color: BLUE, width: 2 },
          { type: 'line', name: 'perfectly calibrated', x: [0, 1], y: [0, 1], color: AMBER, style: 'dashed', width: 1.5 },
        ],
      },
    ],
  },
  // Additional ML evaluation chart types drawable by the Python chart engine's scene contract
  // (the client ECharts ML vocabulary that the Python scene marks can render 1:1).
  {
    figure: 'pr_curve',
    scenarioId: scenarioId('pr_curve'),
    title: 'Precision-recall curve',
    task: 'classification',
    description: 'Precision against recall for the positive class with a chance baseline.',
    panels: [
      {
        title: 'Precision-recall curve',
        xLabel: 'Recall',
        yLabel: 'Precision',
        marks: [
          { type: 'line', name: 'PR', x: [0, 0.1, 0.2, 0.35, 0.5, 0.65, 0.8, 0.9, 1], y: [1, 0.98, 0.94, 0.88, 0.8, 0.7, 0.58, 0.48, 0.38], color: BLUE, width: 2 },
          { type: 'line', name: 'Baseline', x: [0, 1], y: [0.5, 0.5], color: AMBER, style: 'dashed', width: 1.5 },
        ],
      },
    ],
  },
  {
    figure: 'lift_gain',
    scenarioId: scenarioId('lift_gain'),
    title: 'Lift / gain curve',
    task: 'classification',
    description: 'Cumulative gain against sample fraction compared with the diagonal baseline.',
    panels: [
      {
        title: 'Cumulative gain',
        xLabel: 'Sample Fraction',
        yLabel: 'Cumulative Gain',
        marks: [
          { type: 'line', name: 'Gain', x: [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1], y: [0, 0.29, 0.51, 0.66, 0.77, 0.85, 0.9, 0.94, 0.97, 0.99, 1], color: BLUE, width: 2 },
          { type: 'line', name: 'Baseline', x: [0, 1], y: [0, 1], color: AMBER, style: 'dashed', width: 1.5 },
        ],
      },
    ],
  },
  {
    figure: 'threshold_sweep',
    scenarioId: scenarioId('threshold_sweep'),
    title: 'Threshold sweep',
    task: 'classification',
    description: 'Precision, recall and F1 across decision thresholds.',
    panels: [
      {
        title: 'Metrics by decision threshold',
        xLabel: 'threshold',
        yLabel: 'score',
        marks: [
          { type: 'line', name: 'Precision', x: ['0.1', '0.2', '0.3', '0.4', '0.5', '0.6', '0.7', '0.8', '0.9'], y: [0.42, 0.51, 0.59, 0.66, 0.72, 0.78, 0.83, 0.87, 0.9], color: BLUE, width: 2 },
          { type: 'line', name: 'Recall', x: ['0.1', '0.2', '0.3', '0.4', '0.5', '0.6', '0.7', '0.8', '0.9'], y: [0.94, 0.9, 0.84, 0.76, 0.66, 0.55, 0.43, 0.3, 0.17], color: VIOLET, width: 2 },
          { type: 'line', name: 'F1', x: ['0.1', '0.2', '0.3', '0.4', '0.5', '0.6', '0.7', '0.8', '0.9'], y: [0.58, 0.65, 0.69, 0.71, 0.69, 0.65, 0.57, 0.45, 0.29], color: TEAL, width: 2 },
        ],
      },
    ],
  },
  {
    figure: 'learning_curve',
    scenarioId: scenarioId('learning_curve'),
    title: 'Learning curve',
    task: 'regression',
    description: 'Training and validation score as the training-set size grows.',
    panels: [
      {
        title: 'Learning curve',
        xLabel: 'training rows',
        yLabel: 'score',
        marks: [
          { type: 'line', name: 'Training score', x: ['20', '40', '60', '80', '100'], y: [0.92, 0.88, 0.86, 0.85, 0.84], color: BLUE, width: 2 },
          { type: 'line', name: 'Validation score', x: ['20', '40', '60', '80', '100'], y: [0.48, 0.61, 0.69, 0.73, 0.76], color: AMBER, width: 2 },
        ],
      },
    ],
  },
  {
    figure: 'box_plot',
    scenarioId: scenarioId('box_plot'),
    title: 'Box plot',
    task: 'regression',
    description: 'Distribution of validation scores across folds.',
    panels: [
      {
        title: 'Validation score by fold',
        yLabel: 'score',
        marks: [
          { type: 'box', name: 'Fold 1', y: [0.31, 0.33, 0.35, 0.37, 0.4, 0.41, 0.44], color: BLUE },
          { type: 'box', name: 'Fold 2', y: [0.24, 0.26, 0.28, 0.3, 0.32, 0.33, 0.34], color: VIOLET },
          { type: 'box', name: 'Fold 3', y: [0.32, 0.34, 0.36, 0.38, 0.39, 0.41, 0.43], color: TEAL },
          { type: 'box', name: 'Fold 4', y: [0.28, 0.3, 0.31, 0.33, 0.35, 0.37, 0.38], color: AMBER },
        ],
      },
    ],
  },
  {
    figure: 'qq_plot',
    scenarioId: scenarioId('qq_plot'),
    title: 'Q-Q plot',
    task: 'regression',
    description: 'Sample quantiles against theoretical quantiles with the reference diagonal.',
    panels: [
      {
        title: 'Normal Q-Q plot',
        xLabel: 'Theoretical Quantiles',
        yLabel: 'Sample Quantiles',
        marks: [
          {
            type: 'scatter',
            name: 'Quantiles',
            x: [-2, -1.6, -1.2, -0.9, -0.6, -0.3, 0, 0.3, 0.6, 0.9, 1.2, 1.6, 2],
            y: [-2.1, -1.7, -1.25, -0.95, -0.62, -0.34, 0.02, 0.27, 0.66, 0.84, 1.28, 1.55, 2.12],
            color: VIOLET,
          },
          { type: 'line', name: 'Reference', x: [-2, 2], y: [-2, 2], color: AMBER, style: 'dashed', width: 1.5 },
        ],
      },
    ],
  },
];

export const ML_CHART_GROUP = 'Machine Learning Charts';
export const ML_CHART_DEFINITION_BY_FIGURE = new Map(ML_CHART_DEFINITIONS.map((entry) => [entry.figure, entry]));
export const ML_CHART_DEFINITION_BY_SCENARIO = new Map(ML_CHART_DEFINITIONS.map((entry) => [entry.scenarioId, entry]));

export function mlChartBlock(definition: MlChartDefinition) {
  return {
    type: 'chart' as const,
    chartType: 'auto' as const,
    title: definition.title,
    source: 'Eclipse ML engine — computed · ECS preview fixture',
    series: [],
    panels: definition.panels as unknown as Array<Record<string, unknown>>,
    legend: true,
    zoom: false,
    smooth: false,
    stacked: false,
    description: `Preview fixture · ${definition.task} · Python ML Figure Kit`,
  };
}

// Keep unused palette colors available for future figure fixtures without lint noise.
void ROSE;
