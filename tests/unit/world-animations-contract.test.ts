import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  placeAnimationManifestSchema,
  projectWorldSceneAnimation,
  resolveWorldAnimationPlayback,
  validatePlaceAnimationManifest,
  WorldAnimationValidationError,
  worldSceneAnimationViewSchema,
  type WorldAnimationEnvironment,
  type WorldSceneAnimationView,
} from '../../src/shared/world-animations'
import { worldAssetsSchema, worldContentManifestSchema } from '../../src/shared/world-schema'
import { placeSceneLayoutSchema } from '../../src/shared/world-scenes'

const h = (ch: string) => ch.repeat(64)

const baseLocation = {
  worldId: 'local',
  placeId: 'lca.place.bookstore',
  packId: 'lca.place.bookstore',
  packVersion: '1.2.0',
  layoutId: 'bookstore-main',
  layoutVersion: '1.0.0',
}

const builtinPng = (id: string, width = 1536, height = 1024) => ({
  kind: 'builtin' as const,
  id,
  mime: 'image/png' as const,
  sha256: h('a'),
  width,
  height,
})

const builtinWebm = (id: string, width = 440, height = 928) => ({
  kind: 'builtin' as const,
  id,
  mime: 'video/webm' as const,
  sha256: h('b'),
  width,
  height,
})

const defaultVisibility = {
  surfaces: ['book', 'mini'] as ('book' | 'mini')[],
  maxFpsBook: 24,
  maxFpsMini: 12,
  onOccluded: 'pause' as const,
  onLightsOut: 'pause' as const,
  onSleeping: 'static-fallback' as const,
  onReducedMotion: 'static-fallback' as const,
}

function makeBookstoreAnimationManifest() {
  const bookstoreScene = placeSceneLayoutSchema.parse(
    JSON.parse(readFileSync(resolve('packs/builtin/lca.place.bookstore/scene.json'), 'utf8')),
  )
  return {
    scene: bookstoreScene,
    manifest: {
      schemaVersion: 1 as const,
      location: baseLocation,
      canvas: { width: 1536, height: 1024 },
      anchors: [
        { id: 'taozi', role: 'character' as const, region: { x: 0.585, y: 0.05, width: 0.285, height: 0.91 } },
        { id: 'window-light', role: 'window' as const, region: { x: 0.05, y: 0.1, width: 0.45, height: 0.85 } },
        { id: 'shelf-shimmer', role: 'environment' as const, region: { x: 0.02, y: 0.02, width: 0.5, height: 0.95 } },
        { id: 'swing-sign', role: 'foreground' as const, region: { x: 0.08, y: 0.05, width: 0.25, height: 0.35 } },
      ],
      protectedRegions: bookstoreScene.protectedRegions,
      layers: [
        { id: 'sunbeams', order: 1, anchorId: 'window-light', occludes: [] },
        { id: 'dust-shimmer', order: 2, anchorId: 'shelf-shimmer', occludes: ['sunbeams'] },
        { id: 'hanging-tag', order: 3, anchorId: 'swing-sign', occludes: ['dust-shimmer'] },
        { id: 'character-sprite', order: 4, anchorId: 'taozi', occludes: [] },
        { id: 'character-webm', order: 5, anchorId: 'taozi', occludes: [] },
      ],
      clips: [
        {
          id: 'bookstore-day-light',
          daypart: 'day' as const,
          layerId: 'sunbeams',
          anchorId: 'window-light',
          staticFallbackAssetId: 'bookstore-day',
          compatibleStaticAssetIds: ['bookstore-window-day', 'bookstore-bookmark-day'],
          loop: { mode: 'loop' as const },
          visibility: defaultVisibility,
          spec: {
            kind: 'light-drift' as const,
            region: { x: 0.08, y: 0.15, width: 0.35, height: 0.65 },
            drift: { dx: 0.02, dy: -0.01 },
            periodMs: 8000,
            spotCount: 6,
            spotRadius: 0.04,
            softness: 0.7,
            opacityRange: { min: 0.08, max: 0.28 },
            tintHex: '#fff3c4',
            blendMode: 'screen' as const,
            seed: 42,
            layerAsset: builtinPng('bookstore-light-mask'),
            excludeProtectedRegions: true as const,
          },
          worldEffect: 'none' as const,
        },
        {
          id: 'bookstore-day-shimmer',
          daypart: 'day' as const,
          layerId: 'dust-shimmer',
          anchorId: 'shelf-shimmer',
          staticFallbackAssetId: 'bookstore-day',
          loop: { mode: 'loop' as const },
          visibility: defaultVisibility,
          spec: {
            kind: 'shimmer' as const,
            region: { x: 0.05, y: 0.1, width: 0.4, height: 0.7 },
            periodMs: 5000,
            glintCount: 10,
            glintRadius: 0.012,
            bandAngleDeg: -22,
            opacityRange: { min: 0.05, max: 0.35 },
            tintHex: '#fffbe6',
            blendMode: 'screen' as const,
            seed: 7,
            excludeProtectedRegions: true as const,
          },
          worldEffect: 'none' as const,
        },
        {
          id: 'bookstore-day-pendulum',
          daypart: 'day' as const,
          layerId: 'hanging-tag',
          anchorId: 'swing-sign',
          staticFallbackAssetId: 'bookstore-day',
          loop: { mode: 'loop' as const },
          visibility: defaultVisibility,
          spec: {
            kind: 'pendulum' as const,
            pivot: { x: 0.2, y: 0.06 },
            region: { x: 0.1, y: 0.06, width: 0.18, height: 0.3 },
            amplitudeDeg: 4.5,
            periodMs: 4200,
            phaseOffset: 0.25,
            layerAsset: builtinPng('bookstore-sign-layer', 276, 307),
            cleanPlateAsset: builtinPng('bookstore-sign-clean', 276, 307),
            excludeProtectedRegions: true as const,
          },
          worldEffect: 'none' as const,
        },
        {
          id: 'bookstore-evening-sprite',
          daypart: 'evening' as const,
          layerId: 'character-sprite',
          anchorId: 'taozi',
          staticFallbackAssetId: 'bookstore-evening',
          loop: { mode: 'loop-crossfade' as const, crossfadeMs: 120 },
          visibility: defaultVisibility,
          spec: {
            kind: 'sprite-sheet' as const,
            targetRegion: { x: 0.6, y: 0.05, width: 0.24, height: 0.88 },
            columns: 3,
            rows: 2,
            frameCount: 6,
            frameDurationMs: 280,
            characterContourMask: 'hair-silhouette' as const,
            sheetAsset: builtinPng('bookstore-head-sheet', 3072, 2048),
          },
          worldEffect: 'none' as const,
        },
        {
          id: 'bookstore-night-webm',
          daypart: 'night' as const,
          layerId: 'character-webm',
          anchorId: 'taozi',
          staticFallbackAssetId: 'bookstore-night',
          loop: { mode: 'ping-pong' as const },
          visibility: { ...defaultVisibility, surfaces: ['book'] as ('book' | 'mini')[] },
          spec: {
            kind: 'webm-clip' as const,
            targetRegion: { x: 0.6, y: 0.05, width: 0.24, height: 0.88 },
            durationMs: 2400,
            fps: 12,
            characterContourMask: 'hair-silhouette' as const,
            clipAsset: builtinWebm('bookstore-head-webm', 440, 928),
          },
          worldEffect: 'none' as const,
        },
      ],
    },
  }
}

const expectAnimationError = (fn: () => unknown, code: string) => {
  try {
    fn()
    throw new Error(`Expected WorldAnimationValidationError(${code}), succeeded instead`)
  } catch (error) {
    expect(error).toBeInstanceOf(WorldAnimationValidationError)
    expect((error as WorldAnimationValidationError).code).toBe(code)
  }
}

describe('world animation contracts (AN01)', () => {
  it('validates all five animation kinds aligned with PlaceSceneLayout and projects safe views', () => {
    const { scene, manifest } = makeBookstoreAnimationManifest()
    const parsed = placeAnimationManifestSchema.parse(manifest)
    expect(parsed.clips).toHaveLength(5)
    expect(validatePlaceAnimationManifest(manifest, {
      sceneLayout: scene,
      availableAssetIds: new Set([
        'bookstore-day',
        'bookstore-window-day',
        'bookstore-bookmark-day',
        'bookstore-evening',
        'bookstore-night',
        'bookstore-light-mask',
        'bookstore-sign-layer',
        'bookstore-sign-clean',
        'bookstore-head-sheet',
        'bookstore-head-webm',
      ]),
    })).toEqual(parsed)

    const view = projectWorldSceneAnimation(
      parsed,
      'day',
      'bookstore-day',
      (refOrId) => typeof refOrId === 'string' ? refOrId : refOrId.kind === 'builtin' ? refOrId.id : null,
    )
    expect(view).not.toBeNull()
    expect(worldSceneAnimationViewSchema.parse(view)).toEqual(view)
    expect(view?.worldEffect).toBe('none')
    expect(view?.layers.map((layer) => layer.order)).toEqual([1, 2, 3])
    expect(JSON.stringify(view)).not.toContain(h('a'))

    const variantView = projectWorldSceneAnimation(
      parsed,
      'day',
      'bookstore-window-day',
      (refOrId) => typeof refOrId === 'string' ? refOrId : refOrId.kind === 'builtin' ? refOrId.id : null,
    )
    expect(variantView?.layers.map((layer) => layer.id)).toEqual(['bookstore-day-light'])
  })

  it('keeps WB01-WB12 WorldContentManifest and WorldAssets backward-compatible while validating animationLayers', () => {
    const baseManifest = {
      lca: 2,
      id: 'lca.place.bookstore',
      version: '1.2.0',
      uses: ['world'],
      content: { places: ['place.json'], assets: 'assets.json' },
    }
    expect(worldContentManifestSchema.safeParse(baseManifest).success).toBe(true)
    expect(worldContentManifestSchema.safeParse({
      ...baseManifest,
      content: { ...baseManifest.content, animations: 'animations.json' },
    }).success).toBe(true)
    expect(worldContentManifestSchema.safeParse({
      ...baseManifest,
      content: { ...baseManifest.content, animations: '../animations.json' },
    }).success).toBe(false)

    const baseAssets = JSON.parse(readFileSync(resolve('packs/builtin/lca.place.bookstore/assets.json'), 'utf8'))
    expect(worldAssetsSchema.safeParse(baseAssets).success).toBe(true)
    expect(worldAssetsSchema.safeParse({
      ...baseAssets,
      animationLayers: [
        { id: 'sunbeam-mask', builtin: 'bookstore-sunbeam', mime: 'image/png', sha256: h('c'), width: 1536, height: 1024 },
        { id: 'head-loop', file: 'layers/head.webm', mime: 'video/webm', sha256: h('d'), width: 440, height: 928 },
      ],
    }).success).toBe(true)
    expect(worldAssetsSchema.safeParse({
      ...baseAssets,
      animationLayers: [
        { id: 'bad-gif', file: 'layers/loop.gif', mime: 'image/png', sha256: h('e'), width: 100, height: 100 },
      ],
    }).success).toBe(false)
    expect(worldAssetsSchema.safeParse({
      ...baseAssets,
      animationLayers: [
        { id: 'both-sources', builtin: 'x', file: 'layers/x.png', mime: 'image/png', sha256: h('f'), width: 100, height: 100 },
      ],
    }).success).toBe(false)
  })

  it('rejects unknown kinds, GIFs, unsupported mimes, out-of-bounds parameters, broken occlusion and protected overlap', () => {
    const { scene, manifest } = makeBookstoreAnimationManifest()

    const unknownKind = structuredClone(manifest)
    ;(unknownKind.clips[0].spec as unknown as { kind: string }).kind = 'lottie-script'
    expectAnimationError(() => validatePlaceAnimationManifest(unknownKind), 'unknown-animation-kind')

    const gifMime = structuredClone(manifest)
    ;(gifMime.clips[0].spec as { layerAsset: { mime: string } }).layerAsset.mime = 'image/gif'
    expectAnimationError(() => validatePlaceAnimationManifest(gifMime), 'prohibited-gif-format')

    const gifPath = structuredClone(manifest) as Record<string, unknown>
    gifPath.extra = { file: 'layers/coast.gif' }
    expectAnimationError(() => validatePlaceAnimationManifest(gifPath), 'prohibited-gif-format')

    for (const mime of ['image/svg+xml', 'text/html', 'video/mp4']) {
      const badMime = structuredClone(manifest)
      ;(badMime.clips[0].spec as { layerAsset: { mime: string } }).layerAsset.mime = mime
      expectAnimationError(() => validatePlaceAnimationManifest(badMime), 'unsupported-media-mime')
    }

    const hugeAmplitude = structuredClone(manifest)
    if (hugeAmplitude.clips[2].spec.kind === 'pendulum') hugeAmplitude.clips[2].spec.amplitudeDeg = 35
    expectAnimationError(() => validatePlaceAnimationManifest(hugeAmplitude), 'invalid-animation-parameter')

    const wrongSpriteDim = structuredClone(manifest)
    if (wrongSpriteDim.clips[3].spec.kind === 'sprite-sheet') wrongSpriteDim.clips[3].spec.sheetAsset.width = 1000
    expectAnimationError(() => validatePlaceAnimationManifest(wrongSpriteDim), 'invalid-animation-parameter')

    const cycleOrder = structuredClone(manifest)
    cycleOrder.layers[0].occludes = ['dust-shimmer']
    expectAnimationError(() => validatePlaceAnimationManifest(cycleOrder), 'invalid-occlusion-order')

    const overlappingPendulum = structuredClone(manifest)
    if (overlappingPendulum.clips[2].spec.kind === 'pendulum') {
      overlappingPendulum.anchors[3].region = { x: 0.5, y: 0.05, width: 0.4, height: 0.5 }
      overlappingPendulum.clips[2].spec.region = { x: 0.58, y: 0.05, width: 0.2, height: 0.25 }
    }
    expectAnimationError(() => validatePlaceAnimationManifest(overlappingPendulum), 'protected-region-unmasked')

    const missingAsset = structuredClone(manifest)
    expectAnimationError(
      () => validatePlaceAnimationManifest(missingAsset, { availableAssetIds: new Set(['bookstore-day']) }),
      'missing-layer-asset',
    )

    const alteredProtected = structuredClone(manifest)
    alteredProtected.protectedRegions = alteredProtected.protectedRegions.filter((row) => row.id !== 'face-ribbon')
    expectAnimationError(() => validatePlaceAnimationManifest(alteredProtected, { sceneLayout: scene }), 'layout-mismatch')
  })

  it('enforces playback priority: reduced-motion, missing asset, lights-out, sleeping, occlusion, hidden doc, and single active surface', () => {
    const { manifest } = makeBookstoreAnimationManifest()
    const animation: WorldSceneAnimationView = projectWorldSceneAnimation(
      placeAnimationManifestSchema.parse(manifest),
      'day',
      'bookstore-day',
      (refOrId) => typeof refOrId === 'string' ? refOrId : refOrId.kind === 'builtin' ? refOrId.id : null,
    )!
    const baseEnv: WorldAnimationEnvironment = {
      surface: 'book',
      activeWindowMode: 'book',
      reducedMotion: false,
      lightsOut: false,
      sleeping: false,
      documentVisible: true,
      occluded: false,
    }

    const activeBook = resolveWorldAnimationPlayback(animation, baseEnv)
    expect(activeBook).toMatchObject({ mode: 'playing', reason: 'active', maxFps: 24 })
    expect(activeBook.activeLayers).toHaveLength(3)

    // Book pauses when Mini window takes active mode, while Mini plays at maxFpsMini.
    const occludedBook = resolveWorldAnimationPlayback(animation, { ...baseEnv, activeWindowMode: 'mini' })
    expect(occludedBook).toMatchObject({ mode: 'paused', reason: 'surface-occluded', maxFps: 0 })
    const activeMini = resolveWorldAnimationPlayback(animation, { ...baseEnv, surface: 'mini', activeWindowMode: 'mini' })
    expect(activeMini).toMatchObject({ mode: 'playing', reason: 'active', maxFps: 12 })

    // Partial missing layer degrades that layer only; all missing falls back statically.
    const partial = resolveWorldAnimationPlayback(animation, { ...baseEnv, missingLayerIds: ['bookstore-day-pendulum'] })
    expect(partial.mode).toBe('playing')
    expect(partial.activeLayers.map((l) => l.id)).toEqual(['bookstore-day-light', 'bookstore-day-shimmer'])
    expect(partial.degradedLayerIds).toEqual(['bookstore-day-pendulum'])

    const allMissing = resolveWorldAnimationPlayback(animation, {
      ...baseEnv,
      missingLayerIds: animation.layers.map((l) => l.id),
    })
    expect(allMissing).toMatchObject({ mode: 'static-fallback', reason: 'missing-layer-asset', maxFps: 0, staticAssetKey: 'bookstore-day' })

    // Reduced motion overrides everything into static-fallback.
    expect(resolveWorldAnimationPlayback(animation, { ...baseEnv, reducedMotion: true })).toMatchObject({
      mode: 'static-fallback',
      reason: 'reduced-motion',
      maxFps: 0,
      activeLayers: [],
    })

    // Lights out & sleeping & document hidden.
    expect(resolveWorldAnimationPlayback(animation, { ...baseEnv, lightsOut: true })).toMatchObject({ mode: 'paused', reason: 'lights-out', maxFps: 0 })
    expect(resolveWorldAnimationPlayback(animation, { ...baseEnv, sleeping: true })).toMatchObject({ mode: 'static-fallback', reason: 'sleeping', maxFps: 0 })
    expect(resolveWorldAnimationPlayback(animation, { ...baseEnv, documentVisible: false })).toMatchObject({ mode: 'paused', reason: 'document-hidden', maxFps: 0 })
    expect(resolveWorldAnimationPlayback(null, baseEnv)).toMatchObject({ mode: 'static-fallback', reason: 'no-animation', maxFps: 0 })
  })
})
