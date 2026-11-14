import type { Daypart } from '../../shared/state'
import { canonicalPlaceId, LOCAL_WORLD_ID } from '../../shared/world'
import {
  projectWorldSceneAnimation,
  validatePlaceAnimationManifest,
  worldSceneAnimationViewSchema,
  type AnimationMediaRef,
  type PlaceAnimationManifest,
  type WorldSceneAnimationView,
} from '../../shared/world-animations'
import { createBuiltinWorldRegistry } from '../world/builtin'
import type { WorldRegistry } from '../world/registry'

function buildBookstoreDevManifest(base: WorldRegistry): PlaceAnimationManifest {
  const sceneLayout = base.sceneLayoutForPlace('lca.place.bookstore', LOCAL_WORLD_ID)?.layout
  if (!sceneLayout) {
    throw new Error('ANIMATION_FIXTURE_BOOKSTORE_SCENE_MISSING')
  }
  const dayparts = ['day', 'evening', 'night'] as const
  const visibility = {
    surfaces: ['book', 'mini'] as const,
    maxFpsBook: 24,
    maxFpsMini: 12,
    onOccluded: 'pause' as const,
    onLightsOut: 'pause' as const,
    onSleeping: 'pause' as const,
    onReducedMotion: 'static-fallback' as const,
  }
  const raw = {
    schemaVersion: 1 as const,
    location: {
      worldId: LOCAL_WORLD_ID,
      placeId: 'lca.place.bookstore',
      packId: 'lca.place.bookstore',
      packVersion: sceneLayout.location.packVersion,
      layoutId: sceneLayout.location.layoutId,
      layoutVersion: sceneLayout.location.layoutVersion,
    },
    canvas: { ...sceneLayout.canvas },
    anchors: [
      { id: 'window-beam', role: 'window' as const, region: { x: 0.02, y: 0.02, width: 0.72, height: 0.92 } },
      { id: 'shelf-glint', role: 'environment' as const, region: { x: 0.06, y: 0.14, width: 0.42, height: 0.56 } },
    ],
    protectedRegions: sceneLayout.protectedRegions,
    layers: [
      { id: 'window-beam-layer', order: 1, anchorId: 'window-beam', occludes: [] },
      { id: 'shelf-glint-layer', order: 2, anchorId: 'shelf-glint', occludes: ['window-beam-layer'] },
    ],
    clips: dayparts.flatMap((d) => [
      {
        id: `bookstore-beam-${d}`,
        daypart: d,
        layerId: 'window-beam-layer',
        anchorId: 'window-beam',
        staticFallbackAssetId: `bookstore-${d}`,
        compatibleStaticAssetIds: [`bookstore-window-${d}`, `bookstore-bookmark-${d}`, `bookstore-gap-${d}`],
        loop: { mode: 'ping-pong' as const },
        visibility,
        worldEffect: 'none' as const,
        spec: {
          kind: 'light-drift' as const,
          region: { x: 0.04, y: 0.04, width: 0.68, height: 0.88 },
          drift: { dx: 0.015, dy: 0.01 },
          periodMs: 4000,
          spotCount: 6,
          spotRadius: 0.09,
          softness: 0.8,
          opacityRange: { min: 0.16, max: 0.36 },
          tintHex: d === 'night' ? '#ffd9a0' : '#fff1cf',
          blendMode: 'screen' as const,
          seed: 101,
          excludeProtectedRegions: true as const,
        },
      },
      {
        id: `bookstore-shimmer-${d}`,
        daypart: d,
        layerId: 'shelf-glint-layer',
        anchorId: 'shelf-glint',
        staticFallbackAssetId: `bookstore-${d}`,
        compatibleStaticAssetIds: [`bookstore-window-${d}`, `bookstore-bookmark-${d}`, `bookstore-gap-${d}`],
        loop: { mode: 'loop' as const },
        visibility,
        worldEffect: 'none' as const,
        spec: {
          kind: 'shimmer' as const,
          region: { x: 0.08, y: 0.18, width: 0.36, height: 0.48 },
          periodMs: 3200,
          glintCount: 10,
          glintRadius: 0.016,
          bandAngleDeg: -28,
          opacityRange: { min: 0.1, max: 0.28 },
          tintHex: '#ffe9ba',
          blendMode: 'soft-light' as const,
          seed: 202,
          excludeProtectedRegions: true as const,
        },
      },
    ]),
  }
  return validatePlaceAnimationManifest(raw, { sceneLayout })
}

function buildSwingMissingAssetView(daypart: 'day' | 'evening' | 'night', staticAssetKey: string): WorldSceneAnimationView {
  return worldSceneAnimationViewSchema.parse({
    placeId: 'lca.place.swing',
    worldId: LOCAL_WORLD_ID,
    daypart,
    staticAssetKey,
    canvas: { width: 1536, height: 1024 },
    protectedRegions: [],
    layers: [
      {
        id: `swing-missing-${daypart}`,
        order: 1,
        anchorId: 'swing-seat',
        occludes: [],
        staticFallbackAssetKey: staticAssetKey,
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
        spec: {
          kind: 'pendulum',
          pivot: { x: 0.5, y: 0.15 },
          region: { x: 0.2, y: 0.15, width: 0.4, height: 0.55 },
          amplitudeDeg: 3,
          periodMs: 4000,
          phaseOffset: 0,
          layerAsset: { assetKey: 'missing-swing-layer', mime: 'image/png', width: 256, height: 256 },
          cleanPlateAsset: { assetKey: 'missing-swing-clean', mime: 'image/png', width: 256, height: 256 },
          excludeProtectedRegions: true,
        },
      },
    ],
    worldEffect: 'none',
  })
}

/**
 * Isolated test/dev-only WorldRegistry decorator enabled strictly under `LCA_DEV_ANIMATION_FIXTURE=1`.
 * Keeps production `packs/builtin/*` clean until real AN03/AN04 animation assets are approved.
 */
export function createAnimatedDevWorld(base: WorldRegistry = createBuiltinWorldRegistry()): WorldRegistry {
  const bookstoreManifest = buildBookstoreDevManifest(base)
  return {
    ...base,
    animationForPlace: (
      placeId: string,
      daypart: Daypart,
      worldId: string = LOCAL_WORLD_ID,
      staticAssetKey?: string | null,
    ): WorldSceneAnimationView | null => {
      if (worldId !== LOCAL_WORLD_ID) return null
      const effectiveDaypart = daypart === 'morning' ? 'day' : daypart
      const canonical = canonicalPlaceId(placeId)
      if (canonical === 'lca.place.bookstore') {
        const resolvedStaticKey = staticAssetKey ?? `bookstore-${effectiveDaypart}`
        return projectWorldSceneAnimation(
          bookstoreManifest,
          effectiveDaypart,
          resolvedStaticKey,
          (assetIdOrRef: string | AnimationMediaRef) => (typeof assetIdOrRef === 'string' ? assetIdOrRef : null),
        )
      }
      if (canonical === 'lca.place.swing') {
        const resolvedStaticKey = staticAssetKey ?? `swing-${effectiveDaypart}`
        return buildSwingMissingAssetView(effectiveDaypart, resolvedStaticKey)
      }
      if (canonical === 'lca.place.coast') {
        return null
      }
      return base.animationForPlace(placeId, daypart, worldId, staticAssetKey)
    },
  }
}
