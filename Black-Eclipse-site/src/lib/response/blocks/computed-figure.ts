// ── `computed_figure` block schema ───────────────────────────────────────────
//
// A computed figure is NEVER evidence: the schema has no isEvidence=true form,
// and the renderer always labels it computed. `artifact` references a real
// Artifact Center record (id/name/sha); `url` is restricted to the same-origin
// artifact route so a block can never embed an arbitrary URL. Kept out of
// contract.ts to stay under the source-size ratchet.

import { z } from 'zod';

const idString = z.string().min(1).max(120);
const shortString = z.string().max(500);
const boundedString = z.string().max(20_000);

const computedFigureArtifactSchema = z.object({
  artifactId: idString.optional(),
  name: shortString,
  sha256: shortString.optional(),
  mediaType: shortString.optional(),
  url: z
    .string()
    .max(300)
    .regex(/^\/api\/artifacts\/[A-Za-z0-9_-]+(?:\/download)?(?:\?[A-Za-z0-9_=&%-]*)?$/)
    .optional(),
});

const computedFigurePlotlySchema = z
  .object({
    data: z.array(z.record(z.string(), z.unknown())).max(64),
    layout: z.record(z.string(), z.unknown()).optional(),
  })
  .refine(
    (value) => {
      try {
        return JSON.stringify(value).length <= 600_000;
      } catch {
        return false;
      }
    },
    { message: 'plotly figure payload is too large (max 600000 chars)' },
  );

export const computedFigureBlock = z
  .object({
    type: z.literal('computed_figure'),
    id: idString.optional(),
    title: shortString.optional(),
    caption: shortString.optional(),
    label: shortString.default('computed'),
    source: shortString.optional(),
    artifact: computedFigureArtifactSchema.optional(),
    plotly: computedFigurePlotlySchema.optional(),
    code: boundedString.optional(),
  })
  .refine((block) => Boolean(block.plotly || block.artifact), {
    message: 'a computed_figure needs plotly or an artifact reference',
  });

export type ComputedFigureBlock = z.infer<typeof computedFigureBlock>;
