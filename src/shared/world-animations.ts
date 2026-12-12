import { z } from 'zod'
import { artifactRefSchema } from './artifact-providers'
import { contentMediaUrlSchema } from './content-packs'
import { extensionHashSchema, extensionIdSchema } from './extension-contract'
import { placeBelongsToPack, worldIdSchema, worldPackIdSchema, worldPlaceIdSchema, worldVersionSchema } from './world-schema'
import { sceneContains, sceneRectSchema, type PlaceSceneLayout, type SceneRect } from './world-scenes'

/** AN01 bounded finite animation contracts. Place Packs supply parameters only; zero executable code. */
export const WORLD_ANIMATION_KINDS = ['pendulum', 'light-drift', 'shimmer', 'sprite-sheet', 'webm-clip'] as const
export type WorldAnimationKind = typeof WORLD_ANIMATION_KINDS[number]

export const WORLD_ANIMATION_IMAGE_MIMES = ['image/png', 'image/webp'] as const
export const WORLD_ANIMATION_VIDEO_MIMES = ['video/webm'] as const
export const WORLD_ANIMATION_MEDIA_MIMES = [...WORLD_ANIMATION_IMAGE_MIMES, ...WORLD_ANIMATION_VIDEO_MIMES] as const
export type WorldAnimationImageMime = typeof WORLD_ANIMATION_IMAGE_MIMES[number]
export type WorldAnimationVideoMime = typeof WORLD_ANIMATION_VIDEO_MIMES[number]
export type WorldAnimationMediaMime = typeof WORLD_ANIMATION_MEDIA_MIMES[number]

export const WORLD_ANIMATION_ERROR_CODES = [
  'unknown-animation-kind',
  'prohibited-gif-format',
  'unsupported-media-mime',
  'invalid-animation-parameter',
  'missing-animation-anchor',
  'missing-animation-layer',
  'invalid-occlusion-order',
  'protected-region-unmasked',
  'missing-layer-asset',
  'layout-mismatch',
] as const
export type WorldAnimationErrorCode = typeof WORLD_ANIMATION_ERROR_CODES[number]

export class WorldAnimationValidationError extends Error {
  constructor(readonly code: WorldAnimationErrorCode, message?: string) {
    super(message ? `${code}: ${message}` : code)
    this.name = 'WorldAnimationValidationError'
  }
}

const id = extensionIdSchema
const hash = extensionHashSchema
const assetId = z.string().regex(/^[a-z][a-z0-9.-]{0,63}$/)
const artDaypart = z.enum(['day', 'evening', 'night'])
const surface = z.enum(['book', 'mini'])
const unit = z.number().finite().min(0).max(1)
const hexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/)
const blendMode = z.enum(['screen', 'soft-light', 'normal'])
const distinct = <T>(rows: readonly T[]) => new Set(rows).size === rows.length
const unique = <T extends { id: string }>(rows: readonly T[]) => distinct(rows.map((row) => row.id))
const boundedDim = z.number().int().min(1).max(8192)
const rectsOverlap = (a: SceneRect, b: SceneRect) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
const rectsEqual = (a: SceneRect, b: SceneRect) =>
  Math.abs(a.x - b.x) <= 1e-9 && Math.abs(a.y - b.y) <= 1e-9
  && Math.abs(a.width - b.width) <= 1e-9 && Math.abs(a.height - b.height) <= 1e-9

export const worldAnimationImageMimeSchema = z.enum(WORLD_ANIMATION_IMAGE_MIMES)
export const worldAnimationVideoMimeSchema = z.enum(WORLD_ANIMATION_VIDEO_MIMES)
export const worldAnimationMediaMimeSchema = z.enum(WORLD_ANIMATION_MEDIA_MIMES)

export const animationImageRefSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('builtin'), id: assetId, mime: worldAnimationImageMimeSchema, sha256: hash, width: boundedDim, height: boundedDim }),
  z.strictObject({ kind: z.literal('file'), id: assetId, mime: worldAnimationImageMimeSchema, sha256: hash, width: boundedDim, height: boundedDim }),
  z.strictObject({ kind: z.literal('artifact'), ref: artifactRefSchema, mime: worldAnimationImageMimeSchema, width: boundedDim, height: boundedDim }),
])
export const animationPngRefSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('builtin'), id: assetId, mime: z.literal('image/png'), sha256: hash, width: z.number().int().min(1).max(4096), height: z.number().int().min(1).max(4096) }),
  z.strictObject({ kind: z.literal('file'), id: assetId, mime: z.literal('image/png'), sha256: hash, width: z.number().int().min(1).max(4096), height: z.number().int().min(1).max(4096) }),
  z.strictObject({ kind: z.literal('artifact'), ref: artifactRefSchema, mime: z.literal('image/png'), width: z.number().int().min(1).max(4096), height: z.number().int().min(1).max(4096) }),
])
export const animationWebmRefSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('builtin'), id: assetId, mime: z.literal('video/webm'), sha256: hash, width: boundedDim, height: boundedDim }),
  z.strictObject({ kind: z.literal('file'), id: assetId, mime: z.literal('video/webm'), sha256: hash, width: boundedDim, height: boundedDim }),
  z.strictObject({ kind: z.literal('artifact'), ref: artifactRefSchema, mime: z.literal('video/webm'), width: boundedDim, height: boundedDim }),
])
export const animationMediaRefSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('builtin'), id: assetId, mime: worldAnimationMediaMimeSchema, sha256: hash, width: boundedDim, height: boundedDim }),
  z.strictObject({ kind: z.literal('file'), id: assetId, mime: worldAnimationMediaMimeSchema, sha256: hash, width: boundedDim, height: boundedDim }),
  z.strictObject({ kind: z.literal('artifact'), ref: artifactRefSchema, mime: worldAnimationMediaMimeSchema, width: boundedDim, height: boundedDim }),
])
export type AnimationMediaRef = z.infer<typeof animationMediaRefSchema>

export const animationLocationSchema = z.strictObject({
  worldId: worldIdSchema,
  placeId: worldPlaceIdSchema,
  packId: worldPackIdSchema,
  packVersion: worldVersionSchema,
  layoutId: id,
  layoutVersion: worldVersionSchema,
})

export const animationAnchorSchema = z.strictObject({
  id,
  role: z.enum(['character', 'detail', 'object', 'window', 'foreground', 'environment']),
  region: sceneRectSchema,
})
export type AnimationAnchor = z.infer<typeof animationAnchorSchema>

export const animationProtectedRegionSchema = z.strictObject({
  id,
  region: sceneRectSchema,
  reason: z.enum(['face', 'ribbon', 'clothes', 'structure']),
})

export const animationLayerSchema = z.strictObject({
  id,
  order: z.number().int().min(0).max(32),
  anchorId: id,
  occludes: z.array(id).max(32).refine(distinct),
})
export type AnimationLayer = z.infer<typeof animationLayerSchema>

export const worldAnimationLoopSchema = z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.literal('loop') }),
  z.strictObject({ mode: z.literal('ping-pong') }),
  z.strictObject({ mode: z.literal('loop-crossfade'), crossfadeMs: z.number().int().min(40).max(1000) }),
])
export type WorldAnimationLoop = z.infer<typeof worldAnimationLoopSchema>

export const worldAnimationVisibilityPolicySchema = z.strictObject({
  surfaces: z.array(surface).min(1).max(2).refine(distinct),
  maxFpsBook: z.number().int().min(4).max(30),
  maxFpsMini: z.number().int().min(4).max(24),
  onOccluded: z.enum(['pause', 'static-fallback']),
  onLightsOut: z.enum(['pause', 'static-fallback']),
  onSleeping: z.enum(['pause', 'static-fallback']),
  onReducedMotion: z.literal('static-fallback'),
})
export type WorldAnimationVisibilityPolicy = z.infer<typeof worldAnimationVisibilityPolicySchema>

const pendulumSpecSchema = z.strictObject({
  kind: z.literal('pendulum'),
  pivot: z.strictObject({ x: unit, y: unit }),
  region: sceneRectSchema,
  amplitudeDeg: z.number().finite().gt(0).max(12),
  periodMs: z.number().int().min(1500).max(20000),
  phaseOffset: unit,
  layerAsset: animationImageRefSchema,
  cleanPlateAsset: animationImageRefSchema,
  excludeProtectedRegions: z.literal(true),
})

const lightDriftSpecSchema = z.strictObject({
  kind: z.literal('light-drift'),
  region: sceneRectSchema,
  drift: z.strictObject({
    dx: z.number().finite().min(-0.08).max(0.08),
    dy: z.number().finite().min(-0.08).max(0.08),
  }),
  periodMs: z.number().int().min(2000).max(30000),
  spotCount: z.number().int().min(1).max(24),
  spotRadius: z.number().finite().min(0.008).max(0.18),
  softness: z.number().finite().min(0.1).max(1),
  opacityRange: z.strictObject({
    min: z.number().finite().min(0).max(0.65),
    max: z.number().finite().gt(0).max(0.65),
  }).refine((range) => range.min <= range.max, 'opacity-range-inverted'),
  tintHex: hexColor,
  blendMode,
  seed: z.number().int().min(0).max(1_000_000),
  layerAsset: animationImageRefSchema.optional(),
  excludeProtectedRegions: z.literal(true),
})

const shimmerSpecSchema = z.strictObject({
  kind: z.literal('shimmer'),
  region: sceneRectSchema,
  periodMs: z.number().int().min(1200).max(20000),
  glintCount: z.number().int().min(2).max(48),
  glintRadius: z.number().finite().min(0.003).max(0.06),
  bandAngleDeg: z.number().finite().min(-90).max(90),
  opacityRange: z.strictObject({
    min: z.number().finite().min(0).max(0.75),
    max: z.number().finite().gt(0).max(0.75),
  }).refine((range) => range.min <= range.max, 'opacity-range-inverted'),
  tintHex: hexColor,
  blendMode,
  seed: z.number().int().min(0).max(1_000_000),
  layerAsset: animationImageRefSchema.optional(),
  excludeProtectedRegions: z.literal(true),
})

const spriteSheetSpecBase = {
  kind: z.literal('sprite-sheet'),
  targetRegion: sceneRectSchema,
  columns: z.number().int().min(1).max(8),
  rows: z.number().int().min(1).max(8),
  frameCount: z.number().int().min(2).max(32),
  frameDurationMs: z.number().int().min(80).max(2000),
  characterContourMask: z.enum(['hair-silhouette', 'region-feather']),
}
const withSpriteSheetRules = <T extends z.ZodType<{
  columns: number
  rows: number
  frameCount: number
  sheetAsset: { width: number; height: number }
}>>(schema: T) => schema.superRefine((spec, ctx) => {
  if (spec.frameCount > spec.columns * spec.rows) {
    ctx.addIssue({ code: 'custom', message: 'sprite-frame-count-exceeds-grid' })
  }
  if (spec.sheetAsset.width % spec.columns !== 0 || spec.sheetAsset.height % spec.rows !== 0) {
    ctx.addIssue({ code: 'custom', message: 'sprite-sheet-grid-uneven' })
  }
})
const spriteSheetSpecSchema = withSpriteSheetRules(z.strictObject({
  ...spriteSheetSpecBase,
  sheetAsset: animationPngRefSchema,
}))

const webmClipSpecSchema = z.strictObject({
  kind: z.literal('webm-clip'),
  targetRegion: sceneRectSchema,
  durationMs: z.number().int().min(300).max(15000),
  fps: z.number().int().min(4).max(30),
  characterContourMask: z.enum(['hair-silhouette', 'region-feather', 'alpha-channel']),
  clipAsset: animationWebmRefSchema,
})

export const placeAnimationSpecSchema = z.discriminatedUnion('kind', [
  pendulumSpecSchema,
  lightDriftSpecSchema,
  shimmerSpecSchema,
  spriteSheetSpecSchema,
  webmClipSpecSchema,
])
export type PlaceAnimationSpec = z.infer<typeof placeAnimationSpecSchema>

export const placeAnimationClipSchema = z.strictObject({
  id,
  daypart: artDaypart,
  layerId: id,
  anchorId: id,
  staticFallbackAssetId: assetId,
  compatibleStaticAssetIds: z.array(assetId).max(16).refine(distinct).optional(),
  loop: worldAnimationLoopSchema,
  visibility: worldAnimationVisibilityPolicySchema,
  spec: placeAnimationSpecSchema,
  worldEffect: z.literal('none'),
})
export type PlaceAnimationClip = z.infer<typeof placeAnimationClipSchema>

export const placeAnimationManifestSchema = z.strictObject({
  schemaVersion: z.literal(1),
  location: animationLocationSchema,
  canvas: z.strictObject({ width: boundedDim, height: boundedDim }),
  anchors: z.array(animationAnchorSchema).min(1).max(32).refine(unique),
  protectedRegions: z.array(animationProtectedRegionSchema).max(32).refine(unique),
  layers: z.array(animationLayerSchema).min(1).max(32).refine(unique),
  clips: z.array(placeAnimationClipSchema).min(1).max(64).refine(unique),
})
export type PlaceAnimationManifest = z.infer<typeof placeAnimationManifestSchema>

function preScanAnimationInput(input: unknown): void {
  const seen = new Set<object>()
  const walk = (value: unknown): void => {
    if (!value || typeof value !== 'object') return
    if (seen.has(value)) return
    seen.add(value)
    if (Array.isArray(value)) {
      for (const item of value) walk(item)
      return
    }
    const record = value as Record<string, unknown>
    if (typeof record.mime === 'string') {
      const normalized = record.mime.trim().toLowerCase()
      if (normalized === 'image/gif') {
        throw new WorldAnimationValidationError('prohibited-gif-format', 'image/gif is prohibited')
      }
      if (!WORLD_ANIMATION_MEDIA_MIMES.includes(normalized as WorldAnimationMediaMime)) {
        throw new WorldAnimationValidationError('unsupported-media-mime', `unsupported mime ${record.mime}`)
      }
    }
    if (typeof record.file === 'string' && /\.gif(?:$|[?#])/i.test(record.file.trim())) {
      throw new WorldAnimationValidationError('prohibited-gif-format', `GIF file prohibited: ${record.file}`)
    }
    if (record.spec && typeof record.spec === 'object' && !Array.isArray(record.spec)) {
      const kind = (record.spec as Record<string, unknown>).kind
      if (typeof kind === 'string' && !WORLD_ANIMATION_KINDS.includes(kind as WorldAnimationKind)) {
        throw new WorldAnimationValidationError('unknown-animation-kind', `unknown kind ${kind}`)
      }
    }
    for (const child of Object.values(record)) walk(child)
  }
  walk(input)
}

function collectMediaRefs(spec: PlaceAnimationSpec): AnimationMediaRef[] {
  switch (spec.kind) {
    case 'pendulum': return [spec.layerAsset, spec.cleanPlateAsset]
    case 'light-drift':
    case 'shimmer': return spec.layerAsset ? [spec.layerAsset] : []
    case 'sprite-sheet': return [spec.sheetAsset]
    case 'webm-clip': return [spec.clipAsset]
  }
}

export function validatePlaceAnimationManifest(
  input: unknown,
  options?: { sceneLayout?: PlaceSceneLayout; availableAssetIds?: ReadonlySet<string> },
): PlaceAnimationManifest {
  preScanAnimationInput(input)
  const parsed = placeAnimationManifestSchema.safeParse(input)
  if (!parsed.success) {
    const first = parsed.error.issues[0]
    const message = first ? `${first.path.join('.')}: ${first.message}` : 'invalid manifest'
    throw new WorldAnimationValidationError('invalid-animation-parameter', message)
  }
  const manifest = parsed.data
  if (!placeBelongsToPack(manifest.location.placeId, manifest.location.packId)) {
    throw new WorldAnimationValidationError('layout-mismatch', 'place does not belong to pack')
  }

  const anchors = new Map(manifest.anchors.map((row) => [row.id, row]))
  const layers = new Map(manifest.layers.map((row) => [row.id, row]))

  if (!distinct(manifest.layers.map((row) => row.order))) {
    throw new WorldAnimationValidationError('invalid-occlusion-order', 'duplicate layer order')
  }
  for (const layer of manifest.layers) {
    if (!anchors.has(layer.anchorId)) {
      throw new WorldAnimationValidationError('missing-animation-anchor', layer.anchorId)
    }
    for (const targetId of layer.occludes) {
      if (targetId === layer.id) {
        throw new WorldAnimationValidationError('invalid-occlusion-order', `self occlusion on ${layer.id}`)
      }
      const target = layers.get(targetId)
      if (!target) {
        throw new WorldAnimationValidationError('invalid-occlusion-order', `unknown occluded layer ${targetId}`)
      }
      if (target.order >= layer.order) {
        throw new WorldAnimationValidationError('invalid-occlusion-order', `${layer.id} order ${layer.order} <= ${target.id} order ${target.order}`)
      }
    }
  }

  const characterProtected = manifest.protectedRegions.filter((row) => row.reason !== 'structure')
  const seenDaypartLayer = new Set<string>()

  for (const clip of manifest.clips) {
    const layer = layers.get(clip.layerId)
    if (!layer) {
      throw new WorldAnimationValidationError('missing-animation-layer', clip.layerId)
    }
    const anchor = anchors.get(clip.anchorId)
    if (!anchor) {
      throw new WorldAnimationValidationError('missing-animation-anchor', clip.anchorId)
    }
    if (layer.anchorId !== clip.anchorId) {
      throw new WorldAnimationValidationError('invalid-animation-parameter', `clip ${clip.id} anchor mismatch`)
    }
    const dayLayerKey = `${clip.daypart}:${clip.layerId}`
    if (seenDaypartLayer.has(dayLayerKey)) {
      throw new WorldAnimationValidationError('invalid-occlusion-order', `duplicate clip for ${dayLayerKey}`)
    }
    seenDaypartLayer.add(dayLayerKey)

    if (clip.spec.kind === 'sprite-sheet' || clip.spec.kind === 'webm-clip') {
      if (anchor.role !== 'character') {
        throw new WorldAnimationValidationError('invalid-animation-parameter', `${clip.spec.kind} requires character anchor`)
      }
      if (!sceneContains(anchor.region, clip.spec.targetRegion)) {
        throw new WorldAnimationValidationError('invalid-animation-parameter', `${clip.spec.kind} targetRegion outside anchor`)
      }
      if (clip.spec.kind === 'sprite-sheet' && clip.loop.mode === 'loop-crossfade' && clip.loop.crossfadeMs >= clip.spec.frameDurationMs) {
        throw new WorldAnimationValidationError('invalid-animation-parameter', 'crossfadeMs must be shorter than frameDurationMs')
      }
    } else {
      const specRegion = clip.spec.region
      if (!sceneContains(anchor.region, specRegion)) {
        throw new WorldAnimationValidationError('invalid-animation-parameter', `${clip.spec.kind} region outside anchor`)
      }
      if (clip.spec.kind === 'pendulum' && characterProtected.some((row) => rectsOverlap(specRegion, row.region))) {
        throw new WorldAnimationValidationError('protected-region-unmasked', `pendulum region overlaps protected region on ${clip.id}`)
      }
    }

    if (options?.availableAssetIds) {
      const staticIds = [clip.staticFallbackAssetId, ...(clip.compatibleStaticAssetIds ?? [])]
      for (const staticId of staticIds) {
        if (!options.availableAssetIds.has(staticId)) {
          throw new WorldAnimationValidationError('missing-layer-asset', staticId)
        }
      }
      for (const ref of collectMediaRefs(clip.spec)) {
        if ((ref.kind === 'builtin' || ref.kind === 'file') && !options.availableAssetIds.has(ref.id)) {
          throw new WorldAnimationValidationError('missing-layer-asset', ref.id)
        }
      }
    }
  }

  if (options?.sceneLayout) {
    const scene = options.sceneLayout
    if (
      scene.location.worldId !== manifest.location.worldId
      || scene.location.placeId !== manifest.location.placeId
      || scene.location.packId !== manifest.location.packId
      || scene.location.packVersion !== manifest.location.packVersion
      || scene.canvas.width !== manifest.canvas.width
      || scene.canvas.height !== manifest.canvas.height
    ) {
      throw new WorldAnimationValidationError('layout-mismatch', 'location or canvas differs from scene layout')
    }
    for (const required of scene.protectedRegions) {
      const preserved = manifest.protectedRegions.find((row) => row.id === required.id && row.reason === required.reason && rectsEqual(row.region, required.region))
      if (!preserved) {
        throw new WorldAnimationValidationError('layout-mismatch', `missing scene protected region ${required.id}`)
      }
    }
  }

  return manifest
}

/** Safe renderer media projection: asset lookup key + optional hash-addressed URL + immutable mime/dimensions. */
export const worldAnimationAssetViewSchema = z.strictObject({
  assetKey: z.string().regex(/^[a-z][a-z0-9.-]{0,63}$/),
  mediaUrl: contentMediaUrlSchema.optional(),
  mime: worldAnimationMediaMimeSchema,
  width: boundedDim,
  height: boundedDim,
})
export type WorldAnimationAssetView = z.infer<typeof worldAnimationAssetViewSchema>

export const worldAnimationImageAssetViewSchema = worldAnimationAssetViewSchema.extend({
  mime: worldAnimationImageMimeSchema,
})
export const worldAnimationPngAssetViewSchema = worldAnimationAssetViewSchema.extend({
  mime: z.literal('image/png'),
  width: z.number().int().min(1).max(4096),
  height: z.number().int().min(1).max(4096),
})
export const worldAnimationWebmAssetViewSchema = worldAnimationAssetViewSchema.extend({
  mime: z.literal('video/webm'),
})

export const worldAnimationLayerSpecViewSchema = z.discriminatedUnion('kind', [
  pendulumSpecSchema.omit({ layerAsset: true, cleanPlateAsset: true }).extend({
    layerAsset: worldAnimationImageAssetViewSchema,
    cleanPlateAsset: worldAnimationImageAssetViewSchema,
  }),
  lightDriftSpecSchema.omit({ layerAsset: true }).extend({
    layerAsset: worldAnimationImageAssetViewSchema.optional(),
  }),
  shimmerSpecSchema.omit({ layerAsset: true }).extend({
    layerAsset: worldAnimationImageAssetViewSchema.optional(),
  }),
  withSpriteSheetRules(z.strictObject({
    ...spriteSheetSpecBase,
    sheetAsset: worldAnimationPngAssetViewSchema,
  })),
  webmClipSpecSchema.omit({ clipAsset: true }).extend({
    clipAsset: worldAnimationWebmAssetViewSchema,
  }),
])
export type WorldAnimationLayerSpecView = z.infer<typeof worldAnimationLayerSpecViewSchema>

export const worldAnimationLayerViewSchema = z.strictObject({
  id,
  order: z.number().int().min(0).max(32),
  anchorId: id,
  occludes: z.array(id).max(32).refine(distinct),
  staticFallbackAssetKey: z.string().regex(/^[a-z][a-z0-9.-]{0,63}$/),
  loop: worldAnimationLoopSchema,
  visibility: worldAnimationVisibilityPolicySchema,
  spec: worldAnimationLayerSpecViewSchema,
})
export type WorldAnimationLayerView = z.infer<typeof worldAnimationLayerViewSchema>

export const worldSceneAnimationViewSchema = z.strictObject({
  placeId: worldPlaceIdSchema,
  worldId: worldIdSchema,
  daypart: artDaypart,
  staticAssetKey: z.string().regex(/^[a-z][a-z0-9.-]{0,63}$/),
  canvas: z.strictObject({ width: boundedDim, height: boundedDim }),
  protectedRegions: z.array(sceneRectSchema).max(32),
  layers: z.array(worldAnimationLayerViewSchema).max(4),
  worldEffect: z.literal('none'),
})
export type WorldSceneAnimationView = z.infer<typeof worldSceneAnimationViewSchema>

export type WorldAnimationSurface = z.infer<typeof surface>

export interface WorldAnimationEnvironment {
  surface: WorldAnimationSurface
  activeWindowMode: 'book' | 'mini'
  reducedMotion: boolean
  lightsOut: boolean
  sleeping: boolean
  documentVisible: boolean
  occluded: boolean
  missingLayerIds?: readonly string[]
}

export type WorldAnimationPlaybackReason =
  | 'no-animation'
  | 'reduced-motion'
  | 'surface-disabled'
  | 'missing-layer-asset'
  | 'lights-out'
  | 'sleeping'
  | 'surface-occluded'
  | 'document-hidden'
  | 'active'

export interface WorldAnimationPlaybackDecision {
  mode: 'playing' | 'paused' | 'static-fallback'
  reason: WorldAnimationPlaybackReason
  activeLayers: WorldAnimationLayerView[]
  degradedLayerIds: string[]
  maxFps: number
  staticAssetKey: string | null
}

function degradedIds(all: readonly WorldAnimationLayerView[], active: readonly WorldAnimationLayerView[]): string[] {
  const kept = new Set(active.map((layer) => layer.id))
  return all.filter((layer) => !kept.has(layer.id)).map((layer) => layer.id)
}

export function resolveWorldAnimationPlayback(
  animation: WorldSceneAnimationView | null | undefined,
  env: WorldAnimationEnvironment,
): WorldAnimationPlaybackDecision {
  if (!animation || animation.layers.length === 0) {
    return {
      mode: 'static-fallback',
      reason: 'no-animation',
      activeLayers: [],
      degradedLayerIds: [],
      maxFps: 0,
      staticAssetKey: animation?.staticAssetKey ?? null,
    }
  }
  const allLayers = animation.layers
  if (env.reducedMotion) {
    return {
      mode: 'static-fallback',
      reason: 'reduced-motion',
      activeLayers: [],
      degradedLayerIds: allLayers.map((layer) => layer.id),
      maxFps: 0,
      staticAssetKey: animation.staticAssetKey,
    }
  }
  const surfaceLayers = allLayers.filter((layer) => layer.visibility.surfaces.includes(env.surface))
  if (surfaceLayers.length === 0) {
    return {
      mode: 'static-fallback',
      reason: 'surface-disabled',
      activeLayers: [],
      degradedLayerIds: allLayers.map((layer) => layer.id),
      maxFps: 0,
      staticAssetKey: animation.staticAssetKey,
    }
  }
  const missing = new Set(env.missingLayerIds ?? [])
  const readyLayers = surfaceLayers.filter((layer) => !missing.has(layer.id))
  if (readyLayers.length === 0) {
    return {
      mode: 'static-fallback',
      reason: 'missing-layer-asset',
      activeLayers: [],
      degradedLayerIds: allLayers.map((layer) => layer.id),
      maxFps: 0,
      staticAssetKey: animation.staticAssetKey,
    }
  }
  if (env.lightsOut) {
    const pause = readyLayers.every((layer) => layer.visibility.onLightsOut === 'pause')
    const activeLayers = pause ? readyLayers : []
    return {
      mode: pause ? 'paused' : 'static-fallback',
      reason: 'lights-out',
      activeLayers,
      degradedLayerIds: degradedIds(allLayers, activeLayers),
      maxFps: 0,
      staticAssetKey: animation.staticAssetKey,
    }
  }
  if (env.sleeping) {
    const pause = readyLayers.every((layer) => layer.visibility.onSleeping === 'pause')
    const activeLayers = pause ? readyLayers : []
    return {
      mode: pause ? 'paused' : 'static-fallback',
      reason: 'sleeping',
      activeLayers,
      degradedLayerIds: degradedIds(allLayers, activeLayers),
      maxFps: 0,
      staticAssetKey: animation.staticAssetKey,
    }
  }
  if (env.activeWindowMode !== env.surface || env.occluded) {
    const pause = readyLayers.every((layer) => layer.visibility.onOccluded === 'pause')
    const activeLayers = pause ? readyLayers : []
    return {
      mode: pause ? 'paused' : 'static-fallback',
      reason: 'surface-occluded',
      activeLayers,
      degradedLayerIds: degradedIds(allLayers, activeLayers),
      maxFps: 0,
      staticAssetKey: animation.staticAssetKey,
    }
  }
  if (!env.documentVisible) {
    return {
      mode: 'paused',
      reason: 'document-hidden',
      activeLayers: readyLayers,
      degradedLayerIds: degradedIds(allLayers, readyLayers),
      maxFps: 0,
      staticAssetKey: animation.staticAssetKey,
    }
  }
  const maxFps = Math.min(...readyLayers.map((layer) => env.surface === 'book' ? layer.visibility.maxFpsBook : layer.visibility.maxFpsMini))
  return {
    mode: 'playing',
    reason: 'active',
    activeLayers: readyLayers,
    degradedLayerIds: degradedIds(allLayers, readyLayers),
    maxFps,
    staticAssetKey: animation.staticAssetKey,
  }
}

export function projectWorldSceneAnimation(
  manifest: PlaceAnimationManifest,
  daypart: 'day' | 'evening' | 'night',
  resolvedStaticAssetKey: string,
  resolveAssetKey: (assetIdOrRef: string | AnimationMediaRef) => string | null,
  resolveMediaUrl?: (ref: AnimationMediaRef) => string | undefined,
): WorldSceneAnimationView | null {
  const layerById = new Map(manifest.layers.map((row) => [row.id, row]))
  const clips = manifest.clips
    .filter((clip) => {
      if (clip.daypart !== daypart) return false
      const allowedKeys = [clip.staticFallbackAssetId, ...(clip.compatibleStaticAssetIds ?? [])]
        .map((id) => resolveAssetKey(id))
        .filter((key): key is string => Boolean(key))
      return allowedKeys.includes(resolvedStaticAssetKey)
    })
    .sort((a, b) => (layerById.get(a.layerId)?.order ?? 0) - (layerById.get(b.layerId)?.order ?? 0))
    .slice(0, 4)
  if (clips.length === 0) return null

  const projectMedia = (ref: AnimationMediaRef) => {
    const assetKey = resolveAssetKey(ref)
    if (!assetKey) return null
    const mediaUrl = resolveMediaUrl?.(ref)
    return { assetKey, ...(mediaUrl ? { mediaUrl } : {}), mime: ref.mime, width: ref.width, height: ref.height }
  }
  const layers: WorldAnimationLayerView[] = []
  for (const clip of clips) {
    const layer = layerById.get(clip.layerId)
    if (!layer) continue
    const spec = ((): WorldAnimationLayerSpecView | null => {
      if (clip.spec.kind === 'pendulum') {
        const layerAsset = projectMedia(clip.spec.layerAsset)
        const cleanPlateAsset = projectMedia(clip.spec.cleanPlateAsset)
        if (!layerAsset || !cleanPlateAsset) return null
        return { ...clip.spec, layerAsset: layerAsset as z.infer<typeof worldAnimationImageAssetViewSchema>, cleanPlateAsset: cleanPlateAsset as z.infer<typeof worldAnimationImageAssetViewSchema> }
      }
      if (clip.spec.kind === 'light-drift' || clip.spec.kind === 'shimmer') {
        const { layerAsset: rawLayerAsset, ...rest } = clip.spec
        const layerAsset = rawLayerAsset ? projectMedia(rawLayerAsset) : undefined
        if (rawLayerAsset && !layerAsset) return null
        return layerAsset ? { ...rest, layerAsset: layerAsset as z.infer<typeof worldAnimationImageAssetViewSchema> } : rest
      }
      if (clip.spec.kind === 'sprite-sheet') {
        const sheetAsset = projectMedia(clip.spec.sheetAsset)
        if (!sheetAsset) return null
        return { ...clip.spec, sheetAsset: sheetAsset as z.infer<typeof worldAnimationPngAssetViewSchema> }
      }
      const clipAsset = projectMedia(clip.spec.clipAsset)
      if (!clipAsset) return null
      return { ...clip.spec, clipAsset: clipAsset as z.infer<typeof worldAnimationWebmAssetViewSchema> }
    })()
    if (!spec) continue
    layers.push({
      id: clip.id,
      order: layer.order,
      anchorId: layer.anchorId,
      occludes: [...layer.occludes],
      staticFallbackAssetKey: resolvedStaticAssetKey,
      loop: clip.loop,
      visibility: clip.visibility,
      spec,
    })
  }
  if (layers.length === 0) return null
  return worldSceneAnimationViewSchema.parse({
    placeId: manifest.location.placeId,
    worldId: manifest.location.worldId,
    daypart,
    staticAssetKey: resolvedStaticAssetKey,
    canvas: manifest.canvas,
    protectedRegions: manifest.protectedRegions.filter((row) => row.reason !== 'structure').map((row) => row.region),
    layers,
    worldEffect: 'none',
  })
}
