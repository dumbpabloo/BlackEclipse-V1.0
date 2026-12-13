import { describe, expect, it } from 'vitest';
import { applyChartControls, buildEclipseChartOption } from './eclipse-chart';

describe('buildEclipseChartOption', () => {
  it('builds a line chart option with categories and unit formatter', () => {
    const opt = buildEclipseChartOption({
      title: '90D Return',
      chartType: 'line',
      categories: ['D1', 'D2', 'D3'],
      series: [{ name: 'AAPL', data: [1, 2, 3] }],
      unit: '%',
    });
    expect(opt.series).toHaveLength(1);
    expect((opt.series as Array<{ type: string }>)[0].type).toBe('line');
  });

  it('builds a candlestick chart option with scaled yAxis', () => {
    const opt = buildEclipseChartOption({
      chartType: 'candlestick',
      categories: ['2026-12-01'],
      series: [{ name: 'BTC', data: [[100, 110, 95, 108]] }],
    });
    expect((opt.series as Array<{ type: string }>)[0].type).toBe('candlestick');
    expect((opt.yAxis as { scale?: boolean }).scale).toBe(true);
  });

  it('builds a pie chart option from category labels and numeric values', () => {
    const opt = buildEclipseChartOption({
      chartType: 'pie',
      categories: ['Equities', 'Cash'],
      series: [{ name: 'Allocation', data: [70, 30] }],
    });
    const pie = (opt.series as Array<{ type: string; data: Array<{ name: string; value: number }> }>)[0];
    expect(pie.type).toBe('pie');
    expect(pie.data).toEqual([
      { name: 'Equities', value: 70 },
      { name: 'Cash', value: 30 },
    ]);
  });

  it('applies scale, shift, sma_window, threshold, and log_scale controls live', () => {
    const res = applyChartControls(
      [{ name: 'Equity', data: [10, 20, 30, 40] }],
      [
        { id: 'lev', label: 'Leverage', kind: 'slider', defaultValue: 1, effect: 'scale' },
        { id: 'sma', label: 'SMA', kind: 'slider', defaultValue: 2, effect: 'sma_window' },
        { id: 'th', label: 'Target', kind: 'slider', defaultValue: 50, effect: 'threshold' },
        { id: 'log', label: 'Log', kind: 'toggle', defaultValue: false, effect: 'log_scale' },
      ],
      { lev: 2, sma: 2, th: 60, log: true },
    );
    expect(res.series[0].data).toEqual([20, 40, 60, 80]);
    expect(res.series[1].name).toBe('Equity SMA(2)');
    expect(res.series[1].data).toEqual([null, 30, 50, 70]);
    expect(res.threshold).toBe(60);
    expect(res.logScale).toBe(true);
  });

  it('builds ML ROC, Confusion Matrix (normalized), and Feature Importance (Top-K SHAP) charts', () => {
    const roc = buildEclipseChartOption({
      chartType: 'roc_curve',
      series: [{ name: 'Model A (AUC 0.91)', data: [[0, 0], [0.2, 0.85], [1, 1]] }],
    });
    expect((roc.series as unknown[]).length).toBe(2); // model + diagonal baseline

    const cm = buildEclipseChartOption(
      {
        chartType: 'confusion_matrix',
        categories: ['Neg', 'Pos'],
        series: [{ name: 'CM', data: [[0, 0, 80], [1, 0, 20], [0, 1, 10], [1, 1, 90]] }],
        controls: [{ id: 'norm', label: 'Normalize', kind: 'toggle', defaultValue: true, effect: 'normalize' }],
      },
      { norm: true },
    );
    const cmData = (cm.series as Array<{ data: Array<[number, number, number]> }>)[0].data;
    expect(cmData[0][2]).toBe(80);
    expect(cmData[3][2]).toBe(90);

    const shap = buildEclipseChartOption(
      {
        chartType: 'feature_importance',
        categories: ['Momentum', 'Vol', 'Size', 'Carry'],
        series: [{ name: 'SHAP', data: [0.42, -0.31, 0.12, -0.05] }],
        controls: [{ id: 'k', label: 'Top K', kind: 'slider', defaultValue: 2, effect: 'top_k' }],
      },
      { k: 2 },
    );
    expect((shap.yAxis as { data: string[] }).data).toEqual(['Vol', 'Momentum']);
  });

  it('builds Quant Equity+Drawdown and Correlation Matrix with |r| masking', () => {
    const eq = buildEclipseChartOption({
      chartType: 'equity_drawdown',
      categories: ['D1', 'D2'],
      series: [
        { name: 'Equity', data: [100, 105] },
        { name: 'Drawdown', data: [0, -2.5] },
      ],
    });
    expect((eq.grid as unknown[]).length).toBe(2);

    const corr = buildEclipseChartOption(
      {
        chartType: 'correlation_matrix',
        categories: ['SPY', 'TLT'],
        series: [{ name: 'Corr', data: [[0, 0, 1], [0, 1, -0.15]] }],
        controls: [{ id: 'r', label: 'Min |r|', kind: 'slider', defaultValue: 0.3, effect: 'min_abs_r' }],
      },
      { r: 0.3 },
    );
    const corrData = (corr.series as Array<{ data: Array<[number, number, number]> }>)[0].data;
    expect(corrData[1][2]).toBe(0);
  });
});
