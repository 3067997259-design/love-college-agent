import { describe, expect, test, beforeEach } from 'vitest'
import { builtinWorldPacks, createBuiltinWorldRegistry } from '../../src/main/world/builtin'
import { createWorldRegistry, parseWorldPack, WorldPackError } from '../../src/main/world/registry'
import { createAnimatedDevWorld } from '../../src/main/validation/world-animation-fixture'
import {
  resolveWorldAnimationPlayback,
  worldSceneAnimationViewSchema,
} from '../../src/shared/world-animations'
import {
  acquireAnimationLease,
  activeAnimationLeaseCount,
  hasAnimationLease,
  releaseAnimationLease,
  resetAnimationLeasesForTest,
  subscribeAnimationLeases,
} from '../../src/renderer/src/book/animation/playerLease'
import {
  loopUnitPhase,
  protectedPixelRects,
  quantizeFrameStep,
  sampleLightDriftState,
  samplePendulumTransform,
  sampleShimmerState,
  sampleSpriteSheetFrame,
} from '../../src/renderer/src/book/animation/proceduralMath'
import { worldAnimationToolJobSchema, validateCandidateAnimationManifest } from '../../art/tools/world-animation-workflow'

function bookstoreWithSyntheticAnimations() {
  const pack = builtinWorldPacks().find((entry) => entry.directoryId === 'lca.place.bookstore')!
  const manifest = JSON.parse(String(pack.files['manifest.json']))
  const scene = JSON.parse(String(pack.files['scene.json']))
  manifest.content.animations = 'animations.json'
  const animations = {
    schemaVersion: 1,
    location: {
      worldId: 'local',
      placeId: 'lca.place.bookstore',
      packId: 'lca.place.bookstore',
      packVersion: manifest.version,
      layoutId: scene.location.layoutId,
      layoutVersion: scene.location.layoutVersion,
    },
    canvas: { ...scene.canvas },
    anchors: [
      { id: 'window-beam', role: 'window', region: { x: 0.05, y: 0.05, width: 0.45, height: 0.85 } },
    ],
    protectedRegions: scene.protectedRegions,
    layers: [
      { id: 'beam', order: 1, anchorId: 'window-beam', occludes: [] },
    ],
    clips: [
      {
        id: 'beam-day',
        daypart: 'day',
        layerId: 'beam',
        anchorId: 'window-beam',
        staticFallbackAssetId: 'bookstore-day',
        compatibleStaticAssetIds: ['bookstore-window-day'],
        loop: { mode: 'ping-pong' },
        visibility: {
          surfaces: ['book', 'mini'],
          maxFpsBook: 24,
          maxFpsMini: 12,
          onOccluded: 'pause',
          onLightsOut: 'pause',
          onSleeping: 'pause',
          onReducedMotion: 'static-fallback',
        },
        worldEffect: 'none',
        spec: {
          kind: 'light-drift',
          region: { x: 0.08, y: 0.08, width: 0.4, height: 0.8 },
          drift: { dx: 0.015, dy: 0.01 },
          periodMs: 4000,
          spotCount: 4,
          spotRadius: 0.08,
          softness: 0.8,
          opacityRange: { min: 0.15, max: 0.35 },
          tintHex: '#fff0c8',
          blendMode: 'screen',
          seed: 7,
          excludeProtectedRegions: true,
        },
      },
    ],
  }
  return {
    pack: {
      ...pack,
      files: {
        ...pack.files,
        'manifest.json': JSON.stringify(manifest),
        'animations.json': JSON.stringify(animations),
      },
    },
    animations,
    scene,
  }
}

describe('world animation registry & dev fixture', () => {
  test('registry validates manifest.content.animations and projects base & compatible detail keys', () => {
    const { pack } = bookstoreWithSyntheticAnimations()
    const registry = createWorldRegistry(builtinWorldPacks().map((entry) => entry.directoryId === 'lca.place.bookstore' ? pack : entry))
    const baseView = registry.animationForPlace('lca.place.bookstore', 'day', 'local', 'bookstore-day')
    expect(baseView).not.toBeNull()
    expect(baseView?.worldEffect).toBe('none')
    expect(baseView?.layers.map((layer) => layer.id)).toEqual(['beam-day'])
    expect(baseView?.protectedRegions).toHaveLength(3)

    const detailView = registry.animationForPlace('lca.place.bookstore', 'day', 'local', 'bookstore-window-day')
    expect(detailView?.staticAssetKey).toBe('bookstore-window-day')
    expect(detailView?.layers).toHaveLength(1)

    expect(registry.animationForPlace('lca.place.bookstore', 'evening', 'local', 'bookstore-evening')).toBeNull()
    expect(registry.animationForPlace('lca.place.bookstore', 'day', 'other-world', 'bookstore-day')).toBeNull()
  })

  test('registry rejects unknown builtin layer assets and invalid animation manifests cleanly', () => {
    const { pack, animations } = bookstoreWithSyntheticAnimations()
    const badAnimPack = {
      ...pack,
      files: {
        ...pack.files,
        'animations.json': JSON.stringify({ ...animations, canvas: { width: 800, height: 600 } }),
      },
    }
    expect(() => parseWorldPack(badAnimPack)).toThrowError(new WorldPackError('invalid-animation'))

    const filesMap = pack.files as Record<string, unknown>
    const rawAssets = JSON.parse(String(filesMap['assets.json']))
    rawAssets.animationLayers = [
      { id: 'missing-layer', builtin: 'missing-layer', mime: 'image/png', sha256: 'a'.repeat(64), width: 64, height: 64 },
    ]
    const badLayerPack = {
      ...pack,
      files: {
        ...filesMap,
        'assets.json': JSON.stringify(rawAssets),
      },
    }
    expect(() => parseWorldPack(badLayerPack)).toThrowError(new WorldPackError('unknown-builtin-asset'))
  })

  test('createAnimatedDevWorld serves bookstore procedural animation, swing missing-layer fixture, and leaves coast static', () => {
    const devWorld = createAnimatedDevWorld()
    for (const daypart of ['day', 'evening', 'night'] as const) {
      const view = devWorld.animationForPlace('lca.place.bookstore', daypart)
      expect(view).not.toBeNull()
      expect(() => worldSceneAnimationViewSchema.parse(view)).not.toThrow()
      expect(view?.layers.map((l) => l.spec.kind)).toEqual(['light-drift', 'shimmer'])
    }
    const swing = devWorld.animationForPlace('lca.place.swing', 'day')
    expect(swing).not.toBeNull()
    expect(swing?.layers[0]?.spec.kind).toBe('pendulum')
    expect(devWorld.animationForPlace('lca.place.coast', 'day')).toBeNull()
  })
})

describe('procedural animation math & frame quantization', () => {
  test('loopUnitPhase produces smooth seamless ping-pong and wrapping loop phases', () => {
    expect(loopUnitPhase(0, 4000, 'ping-pong')).toBe(0)
    expect(loopUnitPhase(2000, 4000, 'ping-pong')).toBeCloseTo(1, 6)
    expect(loopUnitPhase(4000, 4000, 'ping-pong')).toBeCloseTo(0, 6)
    expect(loopUnitPhase(1000, 4000, 'loop')).toBeCloseTo(0.25, 6)
    expect(loopUnitPhase(4000, 4000, 'loop')).toBeCloseTo(0, 6)
  })

  test('quantizeFrameStep enforces per-surface FPS cap', () => {
    expect(quantizeFrameStep(100, null, 24).shouldDraw).toBe(true)
    expect(quantizeFrameStep(120, 100, 24).shouldDraw).toBe(false)
    expect(quantizeFrameStep(142, 100, 24).shouldDraw).toBe(true)
    expect(quantizeFrameStep(160, 100, 12).shouldDraw).toBe(false)
    expect(quantizeFrameStep(184, 100, 12).shouldDraw).toBe(true)
    expect(quantizeFrameStep(200, 100, 0).shouldDraw).toBe(false)
  })

  test('deterministic pendulum, light-drift, shimmer & sprite-sheet samplers stay bounded', () => {
    const canvas = { width: 1536, height: 1024 }
    const pendulum = samplePendulumTransform(
      {
        kind: 'pendulum',
        pivot: { x: 0.5, y: 0.1 },
        region: { x: 0.3, y: 0.1, width: 0.4, height: 0.5 },
        amplitudeDeg: 3.5,
        periodMs: 4000,
        phaseOffset: 0,
        layerAsset: { assetKey: 'a', mime: 'image/png', width: 256, height: 256 },
        cleanPlateAsset: { assetKey: 'b', mime: 'image/png', width: 256, height: 256 },
        excludeProtectedRegions: true,
      },
      1000,
      { mode: 'ping-pong' },
      canvas,
    )
    expect(Math.abs(pendulum.angleRad)).toBeLessThanOrEqual((3.5 * Math.PI) / 180 + 1e-6)
    expect(pendulum.pivotPx.x).toBe(768)

    const driftA = sampleLightDriftState(
      {
        kind: 'light-drift',
        region: { x: 0.04, y: 0.04, width: 0.68, height: 0.88 },
        drift: { dx: 0.015, dy: 0.01 },
        periodMs: 4000,
        spotCount: 6,
        spotRadius: 0.09,
        softness: 0.8,
        opacityRange: { min: 0.16, max: 0.36 },
        tintHex: '#fff1cf',
        blendMode: 'screen',
        seed: 101,
        excludeProtectedRegions: true,
      },
      500,
      { mode: 'ping-pong' },
      canvas,
    )
    const driftB = sampleLightDriftState(
      {
        kind: 'light-drift',
        region: { x: 0.04, y: 0.04, width: 0.68, height: 0.88 },
        drift: { dx: 0.015, dy: 0.01 },
        periodMs: 4000,
        spotCount: 6,
        spotRadius: 0.09,
        softness: 0.8,
        opacityRange: { min: 0.16, max: 0.36 },
        tintHex: '#fff1cf',
        blendMode: 'screen',
        seed: 101,
        excludeProtectedRegions: true,
      },
      500,
      { mode: 'ping-pong' },
      canvas,
    )
    expect(driftA).toEqual(driftB)
    expect(driftA.spots).toHaveLength(6)

    const shimmer = sampleShimmerState(
      {
        kind: 'shimmer',
        region: { x: 0.08, y: 0.18, width: 0.36, height: 0.48 },
        periodMs: 3200,
        glintCount: 8,
        glintRadius: 0.016,
        bandAngleDeg: -28,
        opacityRange: { min: 0.1, max: 0.28 },
        tintHex: '#ffe9ba',
        blendMode: 'soft-light',
        seed: 202,
        excludeProtectedRegions: true,
      },
      900,
      { mode: 'loop' },
      canvas,
    )
    expect(shimmer.glints).toHaveLength(8)

    const frame = sampleSpriteSheetFrame(
      {
        kind: 'sprite-sheet',
        targetRegion: { x: 0.585, y: 0.05, width: 0.285, height: 0.3 },
        columns: 2,
        rows: 2,
        frameCount: 4,
        frameDurationMs: 250,
        characterContourMask: 'hair-silhouette',
        sheetAsset: { assetKey: 'hair-sheet', mime: 'image/png', width: 512, height: 512 },
      },
      200,
      { mode: 'loop-crossfade', crossfadeMs: 100 },
    )
    expect(frame.primaryIndex).toBe(0)
    expect(frame.secondaryIndex).toBe(1)
    expect(frame.primaryAlpha + frame.secondaryAlpha).toBeCloseTo(1, 6)
    expect(frame.rectForFrame(2)).toEqual({ x: 0, y: 256, width: 256, height: 256 })
  })

  test('protectedPixelRects preserves overlapping regions independently for clearRect', () => {
    const rects = protectedPixelRects([
      { x: 0.585, y: 0.05, width: 0.215, height: 0.91 },
      { x: 0.74, y: 0.34, width: 0.13, height: 0.12 },
      { x: 0.625, y: 0.05, width: 0.13, height: 0.19 },
    ], { width: 1536, height: 1024 })
    expect(rects).toHaveLength(3)
    expect(rects.every((r) => r.width > 0 && r.height > 0)).toBe(true)
  })
})

describe('playerLease single-loop coordination', () => {
  beforeEach(() => resetAnimationLeasesForTest())

  test('maintains at most one lease per surface and preempts stale owner cleanly', () => {
    const ownerA = Symbol('a')
    const ownerB = Symbol('b')
    const miniOwner = Symbol('mini')
    let changes = 0
    const unsubscribe = subscribeAnimationLeases(() => { changes++ })

    acquireAnimationLease('book', ownerA)
    expect(hasAnimationLease('book', ownerA)).toBe(true)
    expect(activeAnimationLeaseCount()).toBe(1)

    acquireAnimationLease('book', ownerB)
    expect(hasAnimationLease('book', ownerA)).toBe(false)
    expect(hasAnimationLease('book', ownerB)).toBe(true)
    expect(activeAnimationLeaseCount()).toBe(1)

    acquireAnimationLease('mini', miniOwner)
    expect(activeAnimationLeaseCount()).toBe(2)

    releaseAnimationLease('book', ownerA)
    expect(hasAnimationLease('book', ownerB)).toBe(true)
    releaseAnimationLease('book', ownerB)
    expect(activeAnimationLeaseCount()).toBe(1)
    unsubscribe()
    expect(changes).toBeGreaterThanOrEqual(3)
  })
})

describe('offline animation workflow schema validation', () => {
  test('validates encode-webm tool job and candidate manifest wrapper', () => {
    const parsed = worldAnimationToolJobSchema.parse({
      kind: 'encode-webm',
      frames: [
        { path: 'f0.png', sha256: '0'.repeat(64), bytes: 120 },
        { path: 'f1.png', sha256: '1'.repeat(64), bytes: 124 },
      ],
      fps: 12,
      crf: 28,
      targetRegion: { x: 0.585, y: 0.05, width: 0.285, height: 0.3 },
    })
    expect(parsed.kind).toBe('encode-webm')

    const { animations, scene } = bookstoreWithSyntheticAnimations()
    expect(validateCandidateAnimationManifest(animations, { sceneLayout: scene }).clips).toHaveLength(1)
  })
})

describe('AN04 adopted builtin place animations', () => {
  const baseEnv = {
    activeWindowMode: 'book' as const,
    reducedMotion: false,
    lightsOut: false,
    sleeping: false,
    documentVisible: true,
    occluded: false,
  }

  test('projects adopted animations across bookstore variants, swing pendulum, coast, and cafe while keeping rooftop/store static', () => {
    const registry = createBuiltinWorldRegistry()

    // Bookstore: morning aliases day (3 layers on book, 2 exterior layers on mini); evening/night (2 exterior layers)
    const bookstoreDay = registry.animationForPlace('lca.place.bookstore', 'morning', 'local', 'bookstore-day')
    expect(bookstoreDay?.layers.map((layer) => layer.spec.kind)).toEqual(['light-drift', 'shimmer', 'webm-clip'])
    expect(bookstoreDay?.protectedRegions).toHaveLength(3)

    const bookDecision = resolveWorldAnimationPlayback(bookstoreDay, { ...baseEnv, surface: 'book' })
    expect(bookDecision.mode).toBe('playing')
    expect(bookDecision.maxFps).toBe(12)
    expect(bookDecision.activeLayers).toHaveLength(3)

    const miniDecision = resolveWorldAnimationPlayback(bookstoreDay, { ...baseEnv, surface: 'mini', activeWindowMode: 'mini' })
    expect(miniDecision.mode).toBe('playing')
    expect(miniDecision.maxFps).toBe(10)
    expect(miniDecision.activeLayers.map((layer) => layer.id)).toEqual(['bookstore-beam-day', 'bookstore-dust-day'])
    expect(miniDecision.degradedLayerIds).toEqual(['bookstore-taozi-head-day'])

    for (const daypart of ['day', 'evening', 'night'] as const) {
      for (const variant of ['window', 'bookmark', 'gap'] as const) {
        const key = `bookstore-${variant}-${daypart}`
        const view = registry.animationForPlace('lca.place.bookstore', daypart, 'local', key)
        expect(view?.staticAssetKey).toBe(key)
        expect(view?.layers.length).toBeGreaterThanOrEqual(2)
      }
    }

    // Swing: day includes pendulum clean plate + layer + non-overlapping protected regions
    const swingDay = registry.animationForPlace('lca.place.swing', 'day', 'local', 'swing-day')
    expect(swingDay?.layers.map((layer) => layer.spec.kind)).toEqual(['shimmer', 'light-drift', 'pendulum'])
    expect(swingDay?.protectedRegions).toHaveLength(4)
    expect(registry.animationForPlace('lca.place.swing', 'evening', 'local', 'swing-evening')?.layers).toHaveLength(2)
    expect(registry.animationForPlace('lca.place.swing', 'night', 'local', 'swing-night')?.layers).toHaveLength(1)

    // Coast: all 3 dayparts project light-drift + shimmer
    for (const daypart of ['morning', 'day', 'evening', 'night'] as const) {
      const staticDaypart = daypart === 'morning' ? 'day' : daypart
      const coastView = registry.animationForPlace('lca.place.coast', daypart, 'local', `coast-${staticDaypart}`)
      expect(coastView?.protectedRegions).toHaveLength(1)
      expect(coastView?.layers.map((layer) => layer.spec.kind)).toEqual(['light-drift', 'shimmer'])
    }

    // Cafe: all 3 dayparts and compatible detail keys project procedural light-drift + shimmer with character protected regions
    for (const daypart of ['morning', 'day', 'evening', 'night'] as const) {
      const staticDaypart = daypart === 'morning' ? 'day' : daypart
      for (const staticKey of [
        `cafe-${staticDaypart}`,
        `cafe-vase-${staticDaypart}`,
        `cafe-coaster-${staticDaypart}`,
        `cafe-window-${staticDaypart}`,
      ]) {
        const cafeView = registry.animationForPlace('lca.place.cafe', daypart, 'local', staticKey)
        expect(cafeView?.protectedRegions).toHaveLength(2)
        expect(cafeView?.layers.map((layer) => layer.spec.kind)).toEqual(
          staticDaypart === 'night' ? ['shimmer', 'light-drift'] : ['light-drift', 'shimmer'],
        )
      }
    }

    // Unillustrated / un-animated places remain static
    for (const staticPlace of ['lca.place.rooftop', 'lca.place.store']) {
      expect(registry.animationForPlace(staticPlace, 'day', 'local')).toBeNull()
    }
  })
})
