import type { Daypart } from '../../shared/state'
import { isGifPackPath, mimeForPackAssetPath, toContentMediaUrl } from '../../shared/content-packs'
import type { WorldAnimationLayerAsset, WorldAssets, WorldAwayArt, WorldContentManifest, WorldPlaceDefinition, WorldProvenance, WorldSouvenirAsset, WorldSouvenirDefinition, WorldView } from '../../shared/world'
import { canonicalPlaceId, canonicalSouvenirId, LOCAL_WORLD_ID } from '../../shared/world'
import { placeBelongsToPack, souvenirBelongsToPlace, worldAssetsSchema, worldContentManifestSchema, worldPackIdSchema, worldPlaceDefinitionSchema, worldRelativeFileSchema } from '../../shared/world-schema'
import { placeSceneLayoutSchema, type PlaceSceneLayout } from '../../shared/world-scenes'
import {
  projectWorldSceneAnimation,
  validatePlaceAnimationManifest,
  WorldAnimationValidationError,
  type AnimationMediaRef,
  type PlaceAnimationManifest,
  type PlaceAnimationSpec,
  type WorldSceneAnimationView,
} from '../../shared/world-animations'
import { extensionDigest } from '../../../dsh/lca-bridge/v2-files.js'
import awayManifest from '../../renderer/src/assets/character/taozi/away/manifest.json'
import awayLayerManifest from '../../renderer/src/assets/character/taozi/away/layers/manifest.json'
import souvenirManifest from '../../renderer/src/assets/character/taozi/souvenirs/manifest.json'

interface BuiltinAnimationLayerEntry {
  id: string
  runtime: string
  mime: 'image/png' | 'image/webp' | 'video/webm'
  width: number
  height: number
  sha256: string
}
const builtinHashes = new Map(awayManifest.assets.map((asset) => [asset.runtime.replace(/\.png$/, ''), asset.sha256]))
const builtinAnimationLayers = new Map(
  (awayLayerManifest.layers as readonly BuiltinAnimationLayerEntry[]).map((item) => [item.id, item]),
)
const builtinSouvenirs = new Map(souvenirManifest.souvenirs.map((item) => [item.id, item]))
export interface WorldPackInput {
  directoryId: string
  builtin: boolean
  /** Complete inventory, including undeclared files. Never import or execute their contents. */
  files: Readonly<Record<string, unknown>>
}
type PackErrorCode = 'code-content' | 'invalid-file-path' | 'unsupported-content-file' | 'missing-file' | 'invalid-json'
  | 'invalid-manifest' | 'manifest-id-mismatch' | 'reserved-pack-namespace' | 'invalid-assets' | 'invalid-place' | 'invalid-place-namespace'
  | 'invalid-souvenir-namespace' | 'missing-art-asset' | 'file-assets-not-supported' | 'builtin-assets-not-allowed'
  | 'unknown-builtin-asset' | 'asset-hash-mismatch' | 'invalid-scene' | 'invalid-animation' | 'duplicate-pack' | 'duplicate-place' | 'duplicate-souvenir'
export class WorldPackError extends Error {
  constructor(readonly code: PackErrorCode) { super(code); this.name = 'WorldPackError' }
}
export interface WorldPackRejection { packId: string | null; code: PackErrorCode }
export type WorldRegistryOptions = { mode: 'strict' } | { mode: 'skip-invalid'; onRejected(rejection: WorldPackRejection): void }
export interface ParsedWorldPack {
  manifest: WorldContentManifest
  places: WorldPlaceDefinition[]
  assets: WorldAssets['assets']
  souvenirs: WorldSouvenirAsset[]
  animationLayers?: WorldAnimationLayerAsset[]
  scene?: PlaceSceneLayout
  animations?: PlaceAnimationManifest
}
export type RegisteredWorldPlace = WorldPlaceDefinition & WorldProvenance
export type RegisteredWorldSouvenir = WorldSouvenirDefinition & WorldProvenance & { placeId: string }

function parse<T>(schema: { safeParse(value: unknown): { success: true; data: T } | { success: false } }, value: unknown, code: PackErrorCode): T {
  const result = schema.safeParse(value)
  if (!result.success) throw new WorldPackError(code)
  return result.data
}
function jsonFile(input: WorldPackInput, path: string): unknown {
  if (!Object.hasOwn(input.files, path)) throw new WorldPackError('missing-file')
  const content = input.files[path]
  if (typeof content !== 'string') return content
  try { return JSON.parse(content) } catch { throw new WorldPackError('invalid-json') }
}

function animationSpecRefs(spec: PlaceAnimationSpec): AnimationMediaRef[] {
  switch (spec.kind) {
    case 'pendulum': return [spec.layerAsset, spec.cleanPlateAsset]
    case 'light-drift':
    case 'shimmer': return spec.layerAsset ? [spec.layerAsset] : []
    case 'sprite-sheet': return [spec.sheetAsset]
    case 'webm-clip': return [spec.clipAsset]
  }
}

function validateAnimationRef(
  ref: AnimationMediaRef,
  builtinPack: boolean,
  animationLayers: readonly WorldAnimationLayerAsset[],
  assets: WorldAssets['assets'],
): void {
  if (builtinPack) {
    if (ref.kind !== 'builtin') throw new WorldPackError('file-assets-not-supported')
  } else {
    if (ref.kind === 'builtin') throw new WorldPackError('builtin-assets-not-allowed')
    if (ref.kind !== 'file') throw new WorldPackError('invalid-animation')
  }
  const declaredLayer = animationLayers.find((item) => item.id === ref.id)
  if (declaredLayer) {
    if (builtinPack ? !('builtin' in declaredLayer) : !('file' in declaredLayer)) {
      throw new WorldPackError(builtinPack ? 'file-assets-not-supported' : 'builtin-assets-not-allowed')
    }
    if (declaredLayer.sha256 !== ref.sha256 || declaredLayer.mime !== ref.mime
      || declaredLayer.width !== ref.width || declaredLayer.height !== ref.height) {
      throw new WorldPackError('asset-hash-mismatch')
    }
    return
  }
  const declaredAsset = assets.find((item) => item.id === ref.id)
  if (!declaredAsset) throw new WorldPackError('missing-art-asset')
  if (declaredAsset.sha256 !== ref.sha256) throw new WorldPackError('asset-hash-mismatch')
  if (!builtinPack && typeof declaredAsset.file === 'string') {
    if (declaredAsset.mime && declaredAsset.mime !== ref.mime) throw new WorldPackError('invalid-animation')
    if ((declaredAsset.width !== undefined && declaredAsset.width !== ref.width)
      || (declaredAsset.height !== undefined && declaredAsset.height !== ref.height)) {
      throw new WorldPackError('invalid-animation')
    }
  }
}

/** Pure data parser shared by bundled packs and verified installable content packs. No code execution. */
export function parseWorldPack(input: WorldPackInput): ParsedWorldPack {
  for (const path of Object.keys(input.files)) {
    if (!worldRelativeFileSchema.safeParse(path).success) throw new WorldPackError('invalid-file-path')
    if (/\.(?:js|cjs|mjs)$/i.test(path)) throw new WorldPackError('code-content')
    if (isGifPackPath(path)) throw new WorldPackError('unsupported-content-file')
  }
  const manifest = parse(worldContentManifestSchema, jsonFile(input, 'manifest.json'), 'invalid-manifest')
  if (manifest.id !== input.directoryId) throw new WorldPackError('manifest-id-mismatch')
  const { assets, souvenirs: souvenirAssets = [], animationLayers = [] } = parse(worldAssetsSchema, jsonFile(input, manifest.content.assets), 'invalid-assets')
  const declaredFiles = new Set<string>([
    'manifest.json',
    ...manifest.content.places,
    manifest.content.assets,
    ...(manifest.content.animations ? [manifest.content.animations] : []),
    ...(Object.hasOwn(input.files, 'scene.json') ? ['scene.json'] : []),
  ])
  for (const asset of assets) {
    if ('builtin' in asset && asset.builtin !== undefined) {
      if (!input.builtin) throw new WorldPackError('builtin-assets-not-allowed')
      if (!builtinHashes.has(asset.builtin)) throw new WorldPackError('unknown-builtin-asset')
      if (builtinHashes.get(asset.builtin) !== asset.sha256) throw new WorldPackError('asset-hash-mismatch')
      continue
    }
    if (input.builtin || !('file' in asset) || !asset.file) throw new WorldPackError('file-assets-not-supported')
    const inferredMime = mimeForPackAssetPath(asset.file)
    if (!inferredMime || inferredMime === 'video/webm' || (asset.mime && asset.mime !== inferredMime)) {
      throw new WorldPackError('invalid-assets')
    }
    if (!Object.hasOwn(input.files, asset.file)) throw new WorldPackError('missing-file')
    declaredFiles.add(asset.file)
  }
  for (const layerAsset of animationLayers) {
    if ('builtin' in layerAsset && layerAsset.builtin !== undefined) {
      if (!input.builtin) throw new WorldPackError('builtin-assets-not-allowed')
      const shipped = builtinAnimationLayers.get(layerAsset.builtin)
      if (!shipped) throw new WorldPackError('unknown-builtin-asset')
      if (shipped.sha256 !== layerAsset.sha256 || shipped.width !== layerAsset.width
        || shipped.height !== layerAsset.height || shipped.mime !== layerAsset.mime) {
        throw new WorldPackError('asset-hash-mismatch')
      }
      continue
    }
    if (input.builtin || !('file' in layerAsset) || !layerAsset.file) throw new WorldPackError('file-assets-not-supported')
    if (mimeForPackAssetPath(layerAsset.file) !== layerAsset.mime) throw new WorldPackError('invalid-assets')
    if (!Object.hasOwn(input.files, layerAsset.file)) throw new WorldPackError('missing-file')
    declaredFiles.add(layerAsset.file)
  }
  for (const souvenirAsset of souvenirAssets) {
    if (input.builtin) {
      const shipped = builtinSouvenirs.get(souvenirAsset.id)
      if (!shipped || shipped.runtime !== souvenirAsset.file) throw new WorldPackError('unknown-builtin-asset')
      if (shipped.sha256 !== souvenirAsset.sha256 || shipped.width !== souvenirAsset.width
        || shipped.height !== souvenirAsset.height || shipped.mime !== souvenirAsset.mime) throw new WorldPackError('asset-hash-mismatch')
      continue
    }
    if (!Object.hasOwn(input.files, souvenirAsset.file)) throw new WorldPackError('missing-file')
    declaredFiles.add(souvenirAsset.file)
  }
  if (!input.builtin && (manifest.id === 'lca' || manifest.id.startsWith('lca.'))) throw new WorldPackError('reserved-pack-namespace')
  if (input.builtin) {
    if (Object.keys(input.files).some((path) => !path.endsWith('.json'))) throw new WorldPackError('unsupported-content-file')
  } else {
    if (Object.keys(input.files).some((path) => !declaredFiles.has(path))) throw new WorldPackError('unsupported-content-file')
  }
  const assetIds = new Set(assets.map((asset) => asset.id))
  const animationAssetIds = new Set(animationLayers.map((asset) => asset.id))
  const souvenirAssetIds = new Set(souvenirAssets.map((asset) => asset.id))
  const placeIds = new Set<string>()
  const souvenirIds = new Set<string>()
  const places = manifest.content.places.map((path) => {
    const place = parse(worldPlaceDefinitionSchema, jsonFile(input, path), 'invalid-place')
    if (!placeBelongsToPack(place.id, manifest.id)) throw new WorldPackError('invalid-place-namespace')
    if (placeIds.has(place.id)) throw new WorldPackError('duplicate-place')
    placeIds.add(place.id)
    if (place.art && Object.values(place.art).some((id) => !assetIds.has(id))) throw new WorldPackError('missing-art-asset')
    for (const souvenir of place.souvenirs) {
      if (!souvenirBelongsToPlace(souvenir.id, place.id)) throw new WorldPackError('invalid-souvenir-namespace')
      if (souvenirIds.has(souvenir.id)) throw new WorldPackError('duplicate-souvenir')
      if (souvenir.art && !souvenirAssetIds.has(souvenir.art)) throw new WorldPackError('missing-art-asset')
      souvenirIds.add(souvenir.id)
    }
    return place
  })
  let scene: PlaceSceneLayout | undefined
  if (Object.hasOwn(input.files, 'scene.json')) {
    scene = parse(placeSceneLayoutSchema, jsonFile(input, 'scene.json'), 'invalid-scene')
    const scenePlace = places.find((place) => place.id === scene!.location.placeId)
    if (!scenePlace || scene.location.worldId !== LOCAL_WORLD_ID || scene.location.packId !== manifest.id
      || scene.location.packVersion !== manifest.version) throw new WorldPackError('invalid-scene')
    const detailTemplates = new Set(scenePlace.content?.details.map((entry) => entry.id) ?? [])
    for (const bg of scene.backgrounds) {
      if (input.builtin) {
        if (bg.asset.kind !== 'builtin') throw new WorldPackError('file-assets-not-supported')
      } else {
        if (bg.asset.kind === 'builtin') throw new WorldPackError('builtin-assets-not-allowed')
        if (bg.asset.kind !== 'file') throw new WorldPackError('invalid-scene')
      }
      const ref = bg.asset
      const declared = assets.find((item) => item.id === ref.id)
      if (!declared) throw new WorldPackError('missing-art-asset')
      if (declared.sha256 !== ref.sha256) throw new WorldPackError('asset-hash-mismatch')
      if (declared.lighting !== bg.lighting || scenePlace.art?.[bg.daypart] !== declared.id) throw new WorldPackError('invalid-scene')
    }
    for (const slot of scene.detailSlots) for (const variant of slot.variants) {
      if (!detailTemplates.has(variant.detailTemplateId)) throw new WorldPackError('invalid-scene')
      if (input.builtin) {
        if (variant.asset.kind !== 'builtin') throw new WorldPackError('file-assets-not-supported')
      } else {
        if (variant.asset.kind === 'builtin') throw new WorldPackError('builtin-assets-not-allowed')
        if (variant.asset.kind !== 'file') throw new WorldPackError('invalid-scene')
      }
      const ref = variant.asset
      const declared = assets.find((item) => item.id === ref.id)
      if (!declared) throw new WorldPackError('missing-art-asset')
      if (declared.sha256 !== ref.sha256) throw new WorldPackError('asset-hash-mismatch')
    }
  }
  let animations: PlaceAnimationManifest | undefined
  if (manifest.content.animations) {
    const rawAnimations = jsonFile(input, manifest.content.animations)
    const availableAssetIds = new Set([...assetIds, ...animationAssetIds])
    try {
      animations = validatePlaceAnimationManifest(rawAnimations, {
        ...(scene ? { sceneLayout: scene } : {}),
        availableAssetIds,
      })
    } catch (error) {
      if (error instanceof WorldAnimationValidationError) throw new WorldPackError('invalid-animation')
      throw error
    }
    const animPlace = places.find((place) => place.id === animations!.location.placeId)
    if (!animPlace || animations.location.worldId !== LOCAL_WORLD_ID
      || animations.location.packId !== manifest.id || animations.location.packVersion !== manifest.version) {
      throw new WorldPackError('invalid-animation')
    }
    for (const clip of animations.clips) {
      for (const ref of animationSpecRefs(clip.spec)) {
        validateAnimationRef(ref, input.builtin, animationLayers, assets)
      }
    }
  }
  return {
    manifest,
    places,
    assets,
    souvenirs: souvenirAssets,
    ...(animationLayers.length ? { animationLayers } : {}),
    ...(scene ? { scene } : {}),
    ...(animations ? { animations } : {}),
  }
}

export function createWorldRegistry(inputs: readonly WorldPackInput[], options: WorldRegistryOptions = { mode: 'strict' }) {
  const packs = new Map<string, ParsedWorldPack>()
  const builtinPackIds = new Set<string>()
  const places = new Map<string, RegisteredWorldPlace>()
  const souvenirs = new Map<string, RegisteredWorldSouvenir>()
  for (const input of inputs) {
    try {
      const pack = parseWorldPack(input)
      if (packs.has(pack.manifest.id)) throw new WorldPackError('duplicate-pack')
      for (const place of pack.places) {
        if (places.has(place.id)) throw new WorldPackError('duplicate-place')
        for (const souvenir of place.souvenirs) if (souvenirs.has(souvenir.id)) throw new WorldPackError('duplicate-souvenir')
      }
      // Commit a whole validated pack, never a partially registered place list.
      packs.set(pack.manifest.id, pack)
      if (input.builtin) builtinPackIds.add(pack.manifest.id)
      const provenance: WorldProvenance = { worldId: LOCAL_WORLD_ID, authority: 'local-rule', source: { kind: 'pack', packId: pack.manifest.id, packVersion: pack.manifest.version } }
      for (const place of pack.places) {
        places.set(place.id, { ...place, ...provenance })
        for (const souvenir of place.souvenirs) souvenirs.set(souvenir.id, { ...souvenir, ...provenance, placeId: place.id })
      }
    } catch (error) {
      if (options.mode === 'strict' || !(error instanceof WorldPackError)) throw error
      const id = worldPackIdSchema.safeParse(input.directoryId)
      options.onRejected({ packId: id.success ? id.data : null, code: error.code })
    }
  }
  const allPlaces = () => [...places.values()].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  const getPlace = (id: string, worldId: string = LOCAL_WORLD_ID): RegisteredWorldPlace | undefined => {
    if (worldId !== LOCAL_WORLD_ID) return undefined
    const place = places.get(canonicalPlaceId(id))
    return place && structuredClone(place)
  }
  const externalMediaUrlForKey = (assetKey: string): string | undefined => {
    for (const pack of packs.values()) {
      if (builtinPackIds.has(pack.manifest.id)) continue
      const prefix = `${pack.manifest.id}:`
      if (!assetKey.startsWith(prefix)) continue
      const assetId = assetKey.slice(prefix.length)
      const found = pack.assets.find((asset) => asset.id === assetId && 'file' in asset && !!asset.file)
      if (found) return toContentMediaUrl(found.sha256)
    }
    return undefined
  }
  return {
    allPlaces: () => structuredClone(allPlaces()),
    builtinAssetIdsForPack: (packId: string): string[] => {
      const pack = builtinPackIds.has(packId) ? packs.get(packId) : undefined
      return pack ? [...pack.assets, ...pack.souvenirs, ...(pack.animationLayers ?? [])].map((asset) => asset.id) : []
    },
    getPlace,
    // A plate needs the adopted title, not a clone of every event, item and art rule.
    observedPlaceTitle: (id: string, worldId: string, packId: string, version: string) => {
      const place = worldId === LOCAL_WORLD_ID && places.get(canonicalPlaceId(id))
      return place && place.authority !== 'presentation' && place.source.packId === packId &&
        place.source.packVersion === version ? place.name.zh : null
    },
    packForPlace: (placeId: string, worldId: string = LOCAL_WORLD_ID): { id: string; version: string; builtin: boolean } | undefined => {
      if (worldId !== LOCAL_WORLD_ID) return undefined
      const place = places.get(canonicalPlaceId(placeId))
      if (!place) return undefined
      return { id: place.source.packId, version: place.source.packVersion, builtin: builtinPackIds.has(place.source.packId) }
    },
    mediaUrlForAssetKey: (assetKey: string, worldId: string = LOCAL_WORLD_ID): string | undefined => {
      if (worldId !== LOCAL_WORLD_ID) return undefined
      return externalMediaUrlForKey(assetKey)
    },
    hasWorld: (worldId: string) => worldId === LOCAL_WORLD_ID && places.size > 0,
    hasAdoptedAsset: (assetId: string, worldId: string = LOCAL_WORLD_ID) => worldId === LOCAL_WORLD_ID
      && ([...packs.values()].some((pack) => pack.assets.some((asset) => asset.id === assetId && 'builtin' in asset && !!asset.builtin && builtinHashes.has(asset.builtin)))
        || builtinHashes.has(assetId)
        || Boolean(externalMediaUrlForKey(assetId))),
    awayArtKeyForAsset: (assetId: string, worldId: string = LOCAL_WORLD_ID): string | null => {
      if (worldId !== LOCAL_WORLD_ID) return null
      for (const pack of packs.values()) {
        const found = pack.assets.find((asset) => asset.id === assetId && 'builtin' in asset && !!asset.builtin)
        if (found && 'builtin' in found && found.builtin && builtinHashes.has(found.builtin)) return found.builtin
      }
      return builtinHashes.has(assetId) ? assetId : null
    },
    sceneLayoutForPlace: (placeId: string, worldId: string = LOCAL_WORLD_ID): { layout: PlaceSceneLayout; layoutHash: string } | null => {
      if (worldId !== LOCAL_WORLD_ID) return null
      const place = places.get(canonicalPlaceId(placeId))
      if (!place) return null
      const pack = packs.get(place.source.packId)
      if (!pack?.scene || pack.scene.location.placeId !== place.id) return null
      return { layout: structuredClone(pack.scene), layoutHash: extensionDigest(pack.scene) }
    },
    /** Stable reverse ordinal order. Restricted to the original two packs: 0=swing, 1=coast. */
    walkPlaces: () => structuredClone(allPlaces().filter((place) => place.walk).reverse()),
    getSouvenir: (id: string, worldId: string = LOCAL_WORLD_ID): RegisteredWorldSouvenir | undefined => {
      if (worldId !== LOCAL_WORLD_ID) return undefined
      const souvenir = souvenirs.get(canonicalSouvenirId(id))
      return souvenir && structuredClone(souvenir)
    },
    artForPlace: (id: string, daypart: Daypart, worldId: string = LOCAL_WORLD_ID, detailTemplateIds?: readonly string[]): WorldAwayArt | null => {
      if (worldId !== LOCAL_WORLD_ID) return null
      const place = places.get(canonicalPlaceId(id))
      if (!place) return null
      const effectiveDaypart = daypart === 'morning' ? 'day' : daypart
      const pack = packs.get(place.source.packId)
      let assetId = place.art?.[effectiveDaypart]
      if (pack?.scene && pack.scene.location.placeId === place.id && detailTemplateIds?.length) {
        const expectedLighting = effectiveDaypart === 'night' ? 'baked-night' : 'ambient'
        for (const templateId of detailTemplateIds) {
          let matched: string | undefined
          for (const slot of pack.scene.detailSlots) {
            for (const variant of slot.variants) {
              if (variant.detailTemplateId !== templateId || (variant.asset.kind !== 'builtin' && variant.asset.kind !== 'file')) continue
              const ref = variant.asset
              const candidate = pack.assets.find((item) => item.id === ref.id)
              if (candidate && candidate.lighting === expectedLighting && variant.id.endsWith(`-${effectiveDaypart}`)) {
                matched = candidate.id
                break
              }
            }
            if (matched) break
          }
          if (matched) { assetId = matched; break }
        }
      }
      if (!assetId) return null
      const asset = pack?.assets.find((candidate) => candidate.id === assetId)
      if (!asset) return null
      if ('builtin' in asset && asset.builtin) {
        return { key: asset.builtin, focus: asset.focus, align: asset.align, lighting: asset.lighting }
      }
      if ('file' in asset && asset.file && pack && !builtinPackIds.has(pack.manifest.id)) {
        return {
          key: `${pack.manifest.id}:${asset.id}`,
          focus: asset.focus,
          align: asset.align,
          lighting: asset.lighting,
          mediaUrl: toContentMediaUrl(asset.sha256),
        }
      }
      return null
    },
    animationForPlace: (
      placeId: string,
      daypart: Daypart,
      worldId: string = LOCAL_WORLD_ID,
      staticAssetKey?: string | null,
    ): WorldSceneAnimationView | null => {
      if (worldId !== LOCAL_WORLD_ID) return null
      const place = places.get(canonicalPlaceId(placeId))
      if (!place) return null
      const pack = packs.get(place.source.packId)
      if (!pack?.animations || pack.animations.location.placeId !== place.id) return null
      const effectiveDaypart = daypart === 'morning' ? 'day' : daypart
      const resolvedStaticKey = staticAssetKey ?? (() => {
        const assetId = place.art?.[effectiveDaypart]
        const asset = assetId ? pack.assets.find((item) => item.id === assetId) : undefined
        if (!asset) return null
        if ('builtin' in asset && asset.builtin) return asset.builtin
        if ('file' in asset && asset.file) return `${pack.manifest.id}:${asset.id}`
        return null
      })()
      if (!resolvedStaticKey) return null
      const resolveAssetKey = (assetIdOrRef: string | AnimationMediaRef): string | null => {
        if (typeof assetIdOrRef === 'string') {
          const staticAsset = pack.assets.find((item) => item.id === assetIdOrRef)
          if (staticAsset) {
            if ('builtin' in staticAsset && staticAsset.builtin) return staticAsset.builtin
            if ('file' in staticAsset && staticAsset.file) return `${pack.manifest.id}:${staticAsset.id}`
          }
          const layerAsset = pack.animationLayers?.find((item) => item.id === assetIdOrRef)
          if (layerAsset) {
            if ('builtin' in layerAsset && layerAsset.builtin) return layerAsset.builtin
            if ('file' in layerAsset && layerAsset.file) return `${pack.manifest.id}:${layerAsset.id}`
          }
          return null
        }
        if (assetIdOrRef.kind === 'builtin') {
          const layerAsset = pack.animationLayers?.find((item) => item.id === assetIdOrRef.id)
          if (layerAsset && 'builtin' in layerAsset && layerAsset.builtin) return layerAsset.builtin
          const staticAsset = pack.assets.find((item) => item.id === assetIdOrRef.id)
          return staticAsset && 'builtin' in staticAsset && staticAsset.builtin ? staticAsset.builtin : null
        }
        if (assetIdOrRef.kind === 'file') {
          const layerAsset = pack.animationLayers?.find((item) => item.id === assetIdOrRef.id)
          if (layerAsset && 'file' in layerAsset && layerAsset.file && layerAsset.sha256 === assetIdOrRef.sha256) {
            return `${pack.manifest.id}:${layerAsset.id}`
          }
          const staticAsset = pack.assets.find((item) => item.id === assetIdOrRef.id)
          if (staticAsset && 'file' in staticAsset && staticAsset.file && staticAsset.sha256 === assetIdOrRef.sha256) {
            return `${pack.manifest.id}:${staticAsset.id}`
          }
          return null
        }
        return null
      }
      const resolveMediaUrl = (ref: AnimationMediaRef): string | undefined =>
        ref.kind === 'file' ? toContentMediaUrl(ref.sha256) : undefined
      return projectWorldSceneAnimation(
        pack.animations,
        effectiveDaypart,
        resolvedStaticKey,
        resolveAssetKey,
        resolveMediaUrl,
      )
    },
    view: (tokenForAsset?: (packId: string, assetId: string) => string | null): WorldView => ({ places: allPlaces().map((place) => {
      const pack = packs.get(place.source.packId)
      const isExternalPack = pack ? !builtinPackIds.has(pack.manifest.id) : false
      return {
        id: place.id, worldId: place.worldId, name: place.name.zh, note: place.note.zh,
        souvenirs: place.souvenirs.map((item) => {
          const souvenirAsset = isExternalPack && item.art
            ? pack?.souvenirs.find((asset) => asset.id === item.art)
            : undefined
          return {
            id: item.id,
            name: item.name.zh,
            sketch: item.sketch,
            ...(item.art && !isExternalPack ? { assetToken: tokenForAsset?.(place.source.packId, item.art) ?? null } : {}),
            ...(souvenirAsset ? { mediaUrl: toContentMediaUrl(souvenirAsset.sha256) } : {}),
            ...(item.reading ? { reading: item.reading } : {}),
          }
        }),
        hasArt: Boolean(place.art),
      }
    }) }),
  }
}
export type WorldRegistry = ReturnType<typeof createWorldRegistry>

export interface MutableWorldRegistry extends WorldRegistry {
  replaceExternalPacks(externalPacks: readonly WorldPackInput[]): void
}

export function createMutableWorldRegistry(
  builtinPacks: readonly WorldPackInput[],
  initialExternal: readonly WorldPackInput[] = [],
): MutableWorldRegistry {
  let current = createWorldRegistry([...builtinPacks, ...initialExternal])
  return {
    allPlaces: () => current.allPlaces(),
    builtinAssetIdsForPack: (packId) => current.builtinAssetIdsForPack(packId),
    getPlace: (id, worldId) => current.getPlace(id, worldId),
    observedPlaceTitle: (id, worldId, packId, version) => current.observedPlaceTitle(id, worldId, packId, version),
    packForPlace: (placeId, worldId) => current.packForPlace(placeId, worldId),
    mediaUrlForAssetKey: (assetKey, worldId) => current.mediaUrlForAssetKey(assetKey, worldId),
    hasWorld: (worldId) => current.hasWorld(worldId),
    hasAdoptedAsset: (assetId, worldId) => current.hasAdoptedAsset(assetId, worldId),
    awayArtKeyForAsset: (assetId, worldId) => current.awayArtKeyForAsset(assetId, worldId),
    sceneLayoutForPlace: (placeId, worldId) => current.sceneLayoutForPlace(placeId, worldId),
    walkPlaces: () => current.walkPlaces(),
    getSouvenir: (id, worldId) => current.getSouvenir(id, worldId),
    artForPlace: (id, daypart, worldId, detailTemplateIds) => current.artForPlace(id, daypart, worldId, detailTemplateIds),
    animationForPlace: (placeId, daypart, worldId, staticAssetKey) => current.animationForPlace(placeId, daypart, worldId, staticAssetKey),
    view: (tokenForAsset) => current.view(tokenForAsset),
    replaceExternalPacks: (externalPacks) => {
      const next = createWorldRegistry([...builtinPacks, ...externalPacks])
      current = next
    },
  }
}
