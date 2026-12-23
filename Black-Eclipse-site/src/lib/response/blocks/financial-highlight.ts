// ── `financial_chart` per-bar highlight schema ────────────────────────────────
//
// One bar to recolour on a live financial chart. `index` addresses the fetched
// series 0-based; `time` matches a bar's date/category label (or epoch ms).
// Colours are hex so no arbitrary style string reaches the renderer.

import { z } from 'zod';

export const FINANCIAL_CHART_HIGHLIGHT_MAX = 200;

const financialHexColor = z
  .string()
  .regex(/^#[0-9a-fA-F]{3,8}$/, 'must be a hex colour such as #ffffff');

export const financialChartHighlightSchema = z
  .object({
    index: z.number().int().min(0).optional(),
    time: z.union([z.string().max(80), z.number().finite()]).optional(),
    color: financialHexColor,
    borderColor: financialHexColor.optional(),
    label: z.string().max(500).optional(),
  })
  .strict();

export type FinancialChartHighlight = z.infer<typeof financialChartHighlightSchema>;
