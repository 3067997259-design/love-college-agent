import { z } from 'zod'
import { artifactCacheKeySchema, artifactProviderBindingSchema, artifactRefSchema } from './artifact-providers'
import { contentMediaUrlSchema } from './content-packs'
import { EXTENSION_ERRORS, extensionHashSchema, extensionIdSchema, extensionLabelSchema, extensionTimeSchema } from './extension-contract'
import type { WorldItemRecord } from './world'
import { placeBelongsToPack, worldIdSchema, worldPackIdSchema, worldPlaceIdSchema, worldVersionSchema } from './world-schema'

/** WB09 data contracts. Parsing a record never grants generation or adoption permission. */
const id = extensionIdSchema
const hash = extensionHashSchema
const distinct = <T>(rows: T[]) => new Set(rows).size === rows.length
const unique = <T extends { id: string }>(rows: T[]) => distinct(rows.map(row => row.id))
const number = z.number().finite().min(0).max(1)
const text = z.string().min(1).max(1000)
export const sceneRectSchema = z.strictObject({ x: number, y: number, width: number.positive(), height: number.positive() })
  .refine(rect => rect.x + rect.width <= 1 && rect.y + rect.height <= 1, 'scene-region-outside-canvas')
export type SceneRect = z.infer<typeof sceneRectSchema>
export const sceneContains = (outer: SceneRect, inner: SceneRect) => inner.x >= outer.x && inner.y >= outer.y
  && inner.x + inner.width <= outer.x + outer.width + 1e-9 && inner.y + inner.height <= outer.y + outer.height + 1e-9
export const sceneImageRefSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('builtin'), id: worldPackIdSchema, sha256: hash }),
  z.strictObject({ kind: z.literal('file'), id: worldPackIdSchema, sha256: hash }),
  z.strictObject({ kind: z.literal('artifact'), ref: artifactRefSchema }),
])
export const sceneLocationSchema = z.strictObject({ worldId: worldIdSchema, placeId: worldPlaceIdSchema,
  packId: worldPackIdSchema, packVersion: worldVersionSchema, layoutId: id, layoutVersion: worldVersionSchema })
const artDaypart = z.enum(['day', 'evening', 'night'])
const anchor = z.strictObject({ id, role: z.enum(['character', 'detail', 'object', 'window', 'foreground']), region: sceneRectSchema })
export const placeSceneLayoutSchema = z.strictObject({
  schemaVersion: z.literal(1), location: sceneLocationSchema,
  canvas: z.strictObject({ width: z.number().int().min(1).max(8192), height: z.number().int().min(1).max(8192) }),
  camera: z.strictObject({ id, frame: z.enum(['wide', 'medium-wide', 'medium']), angle: z.enum(['front', 'three-quarter-left', 'three-quarter-right']), elevation: z.enum(['eye-level', 'raised']) }),
  anchors: z.array(anchor).min(1).max(32).refine(unique),
  protectedRegions: z.array(z.strictObject({ id, region: sceneRectSchema, reason: z.enum(['face', 'ribbon', 'clothes', 'structure']) })).max(32).refine(unique),
  layers: z.array(z.strictObject({ id, order: z.number().int().min(0).max(32), occludes: z.array(id).max(32).refine(distinct) })).min(1).max(32).refine(unique),
  views: z.array(z.strictObject({ id: z.enum(['book', 'mini', 'history']), crop: sceneRectSchema,
    width: z.number().int().min(1).max(8192), height: z.number().int().min(1).max(8192), fit: z.literal('contain'),
    safeAnchorIds: z.array(id).min(1).max(32).refine(distinct) })).length(3).refine(unique),
  backgrounds: z.array(z.strictObject({ id, daypart: artDaypart, asset: sceneImageRefSchema, lighting: z.enum(['ambient', 'baked-night']), depictsCharacter: z.boolean() })).length(3).refine(unique),
  detailSlots: z.array(z.strictObject({ id, anchorId: id, region: sceneRectSchema, layerId: id,
    variants: z.array(z.strictObject({ id, detailTemplateId: worldPlaceIdSchema, asset: sceneImageRefSchema })).min(1).max(16).refine(unique) })).max(4).refine(unique),
}).superRefine((layout, ctx) => {
  const anchors = new Map(layout.anchors.map(row => [row.id, row])), layers = new Set(layout.layers.map(row => row.id))
  if (!placeBelongsToPack(layout.location.placeId, layout.location.packId)) ctx.addIssue({ code: 'custom', message: 'scene-place-namespace' })
  if (layout.backgrounds.some(row => row.lighting !== (row.daypart === 'night' ? 'baked-night' : 'ambient'))) ctx.addIssue({ code: 'custom', message: 'scene-lighting-mismatch' })
  if (!distinct(layout.layers.map(row => row.order)) || !distinct(layout.backgrounds.map(row => row.daypart))) ctx.addIssue({ code: 'custom', message: 'duplicate-scene-order-or-daypart' })
  for (const view of layout.views) for (const name of view.safeAnchorIds) {
    const target = anchors.get(name)
    if (!target || !sceneContains(view.crop, target.region)) ctx.addIssue({ code: 'custom', message: 'scene-crop-cuts-safe-anchor' })
  }
  for (const layer of layout.layers) if (layer.occludes.some(name => !anchors.has(name))) ctx.addIssue({ code: 'custom', message: 'unknown-occlusion-anchor' })
  for (const slot of layout.detailSlots) {
    const target = anchors.get(slot.anchorId)
    if (!target || !sceneContains(target.region, slot.region) || !layers.has(slot.layerId)) ctx.addIssue({ code: 'custom', message: 'invalid-scene-slot' })
    for (const protectedRegion of layout.protectedRegions) {
      const a = slot.region, b = protectedRegion.region
      if (a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height) ctx.addIssue({ code: 'custom', message: 'scene-slot-overlaps-protected-region' })
    }
  }
})
export type PlaceSceneLayout = z.infer<typeof placeSceneLayoutSchema>

const variant = z.strictObject({ slotId: id, variantId: id })
const variants = z.array(variant).max(4).refine(rows => distinct(rows.map(row => row.slotId)))
const common = { schemaVersion: z.literal(1), location: sceneLocationSchema, backgroundId: id, daypart: artDaypart,
  layoutHash: hash, promptVersion: worldVersionSchema, worldEffect: z.literal('none') }
export const bookmarkPaperSchema = z.enum(['ivory-rounded', 'brown-pressed', 'grey-punched'])
export type BookmarkPaper = z.infer<typeof bookmarkPaperSchema>
export const bookmarkAppearanceSchema = z.strictObject({ paper: bookmarkPaperSchema, version: hash })
export type BookmarkAppearance = z.infer<typeof bookmarkAppearanceSchema>

/** Maps canonical bookstore bookmark appearance text to its Tier 0 paper variant. */
export function bookmarkPaper(item: WorldItemRecord): BookmarkPaper | undefined {
  if (item.kind !== 'lca.place.bookstore.bookmark' || item.source.packId !== 'lca.place.bookstore' ||
    item.worldId !== 'local' || item.authority !== 'local-rule' || item.instance?.templateId !== item.kind) return
  switch (item.instance.appearance) {
    case '米白纸面有细细的纤维，顶端剪成圆角。': return 'ivory-rounded'
    case '浅褐色的窄纸条，边沿略有压痕。': return 'brown-pressed'
    case '淡灰纸面很平整，一端留着小小的圆孔。': return 'grey-punched'
  }
}
export const sceneBriefSchema = z.discriminatedUnion('kind', [
  z.strictObject({ ...common, kind: z.literal('place-board'), variants }),
  z.strictObject({ ...common, kind: z.literal('visit-scene'), visitId: id, depictsCharacter: z.literal(false),
    detailFactIds: z.array(id).max(32).refine(distinct), eventFactIds: z.array(id).max(64).refine(distinct),
    variants: z.array(variant.extend({ factId: id })).max(4).refine(rows => distinct(rows.map(row => row.slotId))),
    items: z.array(z.strictObject({ instanceId: id, eventId: id, anchorId: id, bookmark: bookmarkAppearanceSchema.optional() })).max(16).refine(rows => distinct(rows.map(row => row.instanceId))) }),
])
export type SceneBrief = z.infer<typeof sceneBriefSchema>

/** Reusable adopted boards contain no owner, event or visit-specific data. */
export const placeBoardCacheKeySchema = z.strictObject({ namespace: z.literal('place-board'), location: sceneLocationSchema,
  layoutHash: hash, backgroundId: id, daypart: artDaypart, variants, compositionVersion: worldVersionSchema, assetsHash: hash })
/** Wrap IM02's cache identity rather than inventing another provider or scope identity. */
export const visitSceneCacheKeySchema = z.strictObject({ namespace: z.literal('visit-scene'), location: sceneLocationSchema,
  artifact: artifactCacheKeySchema, authorizedBriefHash: hash, eventFactIds: z.array(id).max(64).refine(distinct), layoutHash: hash,
}).refine(value => value.artifact.namespace === 'world-scene' && value.artifact.scope.worldId === value.location.worldId, 'scene-cache-authority-mismatch')
export const sceneCacheKeySchema = z.discriminatedUnion('namespace', [placeBoardCacheKeySchema, visitSceneCacheKeySchema])
export type SceneCacheKey = z.infer<typeof sceneCacheKeySchema>
export function sceneCacheKeyForBrief(briefInput: SceneBrief, context:
  | { kind: 'place-board'; assetsHash: string; compositionVersion: string }
  | { kind: 'visit-scene'; artifact: z.infer<typeof artifactCacheKeySchema>; authorizedBriefHash: string }): SceneCacheKey {
  const brief = sceneBriefSchema.parse(briefInput)
  if (brief.kind === 'place-board' && context.kind === 'place-board') return placeBoardCacheKeySchema.parse({ namespace: 'place-board', location: brief.location,
    layoutHash: brief.layoutHash, backgroundId: brief.backgroundId, daypart: brief.daypart,
    variants: [...brief.variants].sort((a, b) => a.slotId < b.slotId ? -1 : a.slotId > b.slotId ? 1 : 0),
    assetsHash: context.assetsHash, compositionVersion: context.compositionVersion })
  if (brief.kind !== 'visit-scene' || context.kind !== 'visit-scene' || context.artifact.visitId !== brief.visitId) throw new Error('SCENE_CACHE_VISIT_MISMATCH')
  return visitSceneCacheKeySchema.parse({ namespace: 'visit-scene', location: brief.location, layoutHash: brief.layoutHash,
    artifact: context.artifact, authorizedBriefHash: context.authorizedBriefHash, eventFactIds: [...brief.eventFactIds].sort() })
}
export const sceneArtifactSchema = z.strictObject({ schemaVersion: z.literal(1), artifact: artifactRefSchema,
  briefHash: hash, layoutHash: hash, cache: sceneCacheKeySchema, mime: z.enum(['image/png', 'image/webp', 'image/jpeg']),
  width: z.number().int().min(1).max(8192), height: z.number().int().min(1).max(8192), usage: z.literal('illustration'), worldEffect: z.literal('none'),
}).refine(value => value.layoutHash === value.cache.layoutHash && (value.cache.namespace !== 'visit-scene' || value.briefHash === value.cache.authorizedBriefHash), 'scene-artifact-identity-mismatch')
export type SceneArtifact = z.infer<typeof sceneArtifactSchema>

export const characterFaceFidelitySchema = z.enum(['matches-expression-sheet', 'narrowed-or-drifted', 'not-visible', 'uncertain'])
export type CharacterFaceFidelity = z.infer<typeof characterFaceFidelitySchema>
export const characterPoseNaturalnessSchema = z.enum(['natural-lived-in', 'stiff-symmetric', 'not-visible', 'uncertain'])
export type CharacterPoseNaturalness = z.infer<typeof characterPoseNaturalnessSchema>
export const spatialSurfaceRelationSchema = z.enum(['coherent-with-camera', 'flattened-toward-viewer', 'not-visible', 'uncertain'])
export type SpatialSurfaceRelation = z.infer<typeof spatialSurfaceRelationSchema>

/** Observations contain no pass/adopt field; recognition is not a fact or an authority. */
export const sceneObservationSchema = z.strictObject({ schemaVersion: z.literal(1), id, imageHash: hash, atMs: extensionTimeSchema,
  observer: z.discriminatedUnion('kind', [z.strictObject({ kind: z.literal('model'), model: id, requestId: id }), z.strictObject({ kind: z.literal('human'), alias: id })]),
  visiblePeople: z.number().int().min(0).max(32).nullable(), identity: z.enum(['consistent', 'different', 'uncertain', 'not-visible']),
  adultAppearance: z.enum(['adult', 'childlike', 'uncertain', 'not-visible']),
  faceProportionFidelity: characterFaceFidelitySchema.optional(),
  poseNaturalness: characterPoseNaturalnessSchema.optional(),
  ribbonScreenSide: z.enum(['left', 'right', 'not-visible', 'uncertain']), facing: z.enum(['left', 'right', 'front', 'back', 'uncertain']),
  bookOrientation: z.enum(['toward-reader', 'away-from-reader', 'not-visible', 'uncertain']),
  surfaceRelation: spatialSurfaceRelationSchema.optional(),
  hands: z.enum(['coherent', 'anomaly', 'not-visible', 'uncertain']), perspective: z.enum(['coherent', 'anomaly', 'uncertain']),
  light: z.enum(['consistent', 'inconsistent', 'uncertain']), readableText: z.enum(['visible', 'absent', 'uncertain']),
  notes: z.array(text).max(16),
})
// A separate reader reports what it sees, without receiving expected answers.
export const sceneInspectionSchema = sceneObservationSchema.extend({
  observer: z.strictObject({ kind: z.literal('model'), model: id, requestId: id }),
  daypart: z.enum(['day', 'evening', 'night', 'uncertain']),
  bookmarks: z.array(bookmarkPaperSchema).max(16).nullable(),
  continuity: z.enum(['consistent', 'different', 'uncertain']),
})
export type SceneInspection = z.infer<typeof sceneInspectionSchema>
export type SceneObservation = z.infer<typeof sceneObservationSchema>
export const sceneReviewPolicySchema = z.strictObject({ version: worldVersionSchema, depictsCharacter: z.boolean(),
  expectedRibbonScreenSide: z.enum(['left', 'right', 'not-visible']), expectedFacing: z.enum(['left', 'right', 'front', 'back']),
  bookRequired: z.boolean(), requireCharacterFidelityGates: z.boolean().optional() })
  .refine(rule => !rule.depictsCharacter ? rule.expectedRibbonScreenSide === 'not-visible'
    : rule.expectedFacing === 'front' ? rule.expectedRibbonScreenSide === 'right'
      : rule.expectedFacing === 'back' ? rule.expectedRibbonScreenSide === 'left'
        : rule.expectedFacing !== 'left' || rule.expectedRibbonScreenSide !== 'not-visible', 'ribbon-canon-mismatch')
  .refine(rule => rule.depictsCharacter || !rule.requireCharacterFidelityGates, 'character-gates-without-character')
export type SceneReviewPolicy = z.infer<typeof sceneReviewPolicySchema>
export function assessSceneObservation(observation: SceneObservation, policy: SceneReviewPolicy) {
  const row = sceneObservationSchema.parse(observation), rule = sceneReviewPolicySchema.parse(policy)
  const reject: string[] = [], uncertain: string[] = []
  if (row.visiblePeople === null) uncertain.push('people-unknown')
  else if (row.visiblePeople !== (rule.depictsCharacter ? 1 : 0)) reject.push('people-count')
  if (rule.depictsCharacter) {
    if (row.identity === 'different' || row.adultAppearance === 'childlike') reject.push('character-identity')
    if (row.identity !== 'consistent' || row.adultAppearance !== 'adult') uncertain.push('character-uncertain')
    if (row.faceProportionFidelity === 'narrowed-or-drifted') reject.push('face-proportion-drift')
    else if (row.faceProportionFidelity !== undefined ? row.faceProportionFidelity !== 'matches-expression-sheet' : rule.requireCharacterFidelityGates)
      uncertain.push('face-proportion-uncertain')
    if (row.poseNaturalness === 'stiff-symmetric') reject.push('stiff-military-pose')
    else if (row.poseNaturalness !== undefined ? row.poseNaturalness !== 'natural-lived-in' : rule.requireCharacterFidelityGates)
      uncertain.push('pose-naturalness-uncertain')
    if (row.ribbonScreenSide === 'uncertain' || row.facing === 'uncertain') uncertain.push('orientation-uncertain')
    else if (row.ribbonScreenSide !== rule.expectedRibbonScreenSide || row.facing !== rule.expectedFacing) reject.push('orientation-mismatch')
    // Existing probe did not establish reliable automatic orientation recognition.
    if (row.observer.kind === 'model') uncertain.push('human-character-check-required')
  }
  if (row.bookOrientation === 'away-from-reader' || rule.bookRequired && row.bookOrientation === 'not-visible') reject.push('book-orientation')
  if (row.bookOrientation === 'uncertain') uncertain.push('book-orientation')
  if (row.surfaceRelation === 'flattened-toward-viewer') reject.push('surface-perspective-flattened')
  else if (row.surfaceRelation === 'uncertain') uncertain.push('surface-perspective-uncertain')
  if (row.hands === 'anomaly' || row.perspective === 'anomaly' || row.light === 'inconsistent' || row.readableText === 'visible') reject.push('visible-defect')
  if ([row.hands, row.perspective, row.light, row.readableText].includes('uncertain')) uncertain.push('observation-uncertain')
  return { state: reject.length ? 'reject' as const : uncertain.length ? 'needs-human' as const : 'eligible-for-human-adoption' as const, reasons: [...reject, ...uncertain] }
}
/** Host-recorded explicit human decision for exact bytes. Not supplied by VLM or inferred from a filename. */
export const sceneAdoptionSchema = z.strictObject({ schemaVersion: z.literal(1), id, imageHash: hash, briefHash: hash, layoutHash: hash,
  decision: z.enum(['adopt', 'reject']), reviewerAlias: id, observationIds: z.array(id).min(1).max(32).refine(distinct), atMs: extensionTimeSchema })
export type SceneAdoption = z.infer<typeof sceneAdoptionSchema>

const moneyCurrency = z.string().regex(/^[A-Z]{3}$/)
const positiveMicros = z.number().int().positive().safe()
const nonNegativeMicros = z.number().int().nonnegative().safe()
const dayKey = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)

/** D5 user-selected daily ceiling for runtime scenery-only vignettes. */
export const worldSceneLimitSchema = z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.literal('count'), dailyCalls: z.number().int().min(1).max(10000) }),
  z.strictObject({
    mode: z.literal('cost'),
    dailyMaximum: z.strictObject({ currency: moneyCurrency, micros: positiveMicros }),
    costPerImageMicros: positiveMicros,
  }).refine(value => value.costPerImageMicros <= value.dailyMaximum.micros, 'scene-cost-exceeds-daily-maximum'),
  z.strictObject({ mode: z.literal('unlimited') }),
])
export type WorldSceneLimitConfig = z.infer<typeof worldSceneLimitSchema>

export const worldSceneImageTargetSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('service') }),
  z.strictObject({ kind: z.literal('provider'), provider: artifactProviderBindingSchema }),
])
export type WorldSceneImageTarget = z.infer<typeof worldSceneImageTargetSchema>

export const worldSceneTargetOptionSchema = z.strictObject({
  key: z.string().min(1).max(200),
  label: extensionLabelSchema,
  target: worldSceneImageTargetSchema,
  available: z.boolean(),
})
export type WorldSceneTargetOption = z.infer<typeof worldSceneTargetOptionSchema>

export const worldSceneSettingsViewSchema = z.strictObject({
  enabled: z.boolean(),
  revision: z.number().int().nonnegative(),
  target: worldSceneImageTargetSchema.nullable(),
  limit: worldSceneLimitSchema.nullable(),
  availableTargets: z.array(worldSceneTargetOptionSchema).max(64),
  usageToday: z.strictObject({
    dayKey,
    reservedCalls: z.number().int().nonnegative(),
    reservedMicros: z.strictObject({ currency: moneyCurrency, micros: nonNegativeMicros }).nullable(),
  }),
}).refine(value => !value.enabled || (value.target !== null && value.limit !== null), 'scene-settings-incomplete')
export type WorldSceneSettingsView = z.infer<typeof worldSceneSettingsViewSchema>

export const worldSceneVignetteStatusSchema = z.enum(['idle', 'generating', 'ready', 'failed', 'outcome_unknown', 'static-fallback'])
export type WorldSceneVignetteStatus = z.infer<typeof worldSceneVignetteStatusSchema>

/** Safe book vignette projection. Contains no filesystem paths, keys, chat text, or raw prompts. */
export const worldSceneVignetteViewSchema = z.strictObject({
  visitId: extensionIdSchema,
  worldId: worldIdSchema,
  placeId: worldPlaceIdSchema,
  dayKey,
  daypart: z.enum(['day', 'evening', 'night']),
  status: worldSceneVignetteStatusSchema,
  bookmark: bookmarkAppearanceSchema.optional(),
  generationId: extensionIdSchema.nullable(),
  taskId: extensionIdSchema.nullable(),
  artifact: artifactRefSchema.nullable(),
  viewToken: extensionIdSchema.nullable(),
  hidden: z.boolean(),
  historical: z.boolean().optional(),
  fallbackAssetKey: z.string().min(1).max(160).nullable(),
  fallbackMediaUrl: contentMediaUrlSchema.nullable().optional(),
  sourceLabel: extensionLabelSchema,
  canRegenerate: z.boolean(),
  error: z.enum(EXTENSION_ERRORS).nullable(),
}).refine(value => !value.historical || !value.canRegenerate, 'historical-vignette-cannot-regenerate')
export type WorldSceneVignetteView = z.infer<typeof worldSceneVignetteViewSchema>

export const worldScenesViewSchema = z.strictObject({
  settings: worldSceneSettingsViewSchema,
  items: z.array(worldSceneVignetteViewSchema).max(64),
})
export type WorldScenesView = z.infer<typeof worldScenesViewSchema>

export const worldSceneCommandSchema = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('world.scenes.configure'),
    expectedRevision: z.number().int().nonnegative(),
    enabled: z.boolean(),
    target: worldSceneImageTargetSchema.nullable(),
    limit: worldSceneLimitSchema.nullable(),
  }).refine(value => !value.enabled || (value.target !== null && value.limit !== null), 'scene-settings-incomplete'),
  z.strictObject({
    type: z.literal('world.scenes.regenerate'),
    visitId: extensionIdSchema,
  }),
])
export type WorldSceneCommand = z.infer<typeof worldSceneCommandSchema>
