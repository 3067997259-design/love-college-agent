import { z } from 'zod'
import { placeSceneLayoutSchema } from '../../src/shared/world-scenes'

const shape = placeSceneLayoutSchema.shape
/** Authoring geometry before images exist. Private to maintainer tools, never an installed PlaceSceneLayout. */
export const placeBlueprintSchema = z.strictObject({ ...shape, stage: z.literal('blueprint'),
  backgrounds: z.array(shape.backgrounds.element.omit({ asset: true })).length(3),
  detailSlots: z.array(shape.detailSlots.element.extend({ variants: z.array(shape.detailSlots.element.shape.variants.element.omit({ asset: true })).min(1).max(16) })).max(4),
}).superRefine((blueprint, ctx) => {
  // Reuse all WB09 geometric/cross-reference rules. This sentinel exists only in validation,
  // never in a saved blueprint, image archive, public asset binding or adoption claim.
  const sentinel = { kind: 'builtin', id: 'lca.validation.only', sha256: '0'.repeat(64) }
  const geometry = Object.fromEntries(Object.entries(blueprint).filter(([key]) => key !== 'stage'))
  const checked = placeSceneLayoutSchema.safeParse({ ...geometry, backgrounds: blueprint.backgrounds.map(row => ({ ...row, asset: sentinel })),
    detailSlots: blueprint.detailSlots.map(row => ({ ...row, variants: row.variants.map(variant => ({ ...variant, asset: sentinel })) })) })
  if (!checked.success) for (const issue of checked.error.issues) ctx.addIssue({ code: 'custom', path: issue.path, message: issue.message })
})
export const productionLayoutSchema = z.union([placeSceneLayoutSchema, placeBlueprintSchema])
