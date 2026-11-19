import {
  CONTENT_PACK_HOST_API,
  CONTENT_PACK_MAX_DIMENSION,
  CONTENT_PACK_MAX_FILES,
  CONTENT_PACK_MAX_RASTER_BYTES,
  CONTENT_PACK_MAX_TOTAL_BYTES,
  CONTENT_PACK_MAX_VIDEO_BYTES,
  comparePackSemver,
  isGifPackPath,
  isProhibitedPackCodePath,
  isSafePackRelativePath,
  mimeForPackAssetPath,
  resolveContentPackRetention,
  satisfiesPackDependency,
  type ContentPackAssetMime,
  type ContentPackDependency,
  type ContentPackErrorCode,
  type ResolvedContentPackRetention,
} from './content-packs'
import {
  placeBelongsToPack,
  souvenirBelongsToPlace,
  worldAssetsSchema,
  worldContentManifestSchema,
  worldPlaceDefinitionSchema,
} from './world-schema'
import { placeSceneLayoutSchema } from './world-scenes'
import {
  validatePlaceAnimationManifest,
  type AnimationMediaRef,
  type PlaceAnimationSpec,
} from './world-animations'
import type { WorldContentManifest } from './world'

export interface ContentPackCandidateFile {
  path: string
  kind?: 'regular' | 'symlink' | 'hardlink' | 'directory' | 'other'
  outsideRoot?: boolean
  bytes: number
  sha256: string
  text?: string
  json?: unknown
  media?: {
    mime: ContentPackAssetMime
    width: number
    height: number
    hasAudio?: boolean
  }
}

export interface ContentPackActiveSummary {
  packId: string
  version?: string
  placeIds: readonly string[]
  souvenirIds: readonly string[]
  assetIds?: readonly string[]
  dependencies?: readonly ContentPackDependency[]
}

export interface ContentPackInstalledSummary {
  packId: string
  activeVersion: string | null
  highestApprovedVersion: string | null
  cachedVersions: readonly { version: string; archiveDigest: string }[]
  dependencies?: readonly ContentPackDependency[]
}

export interface ContentPackPreflightInput {
  directoryId?: string
  files: readonly ContentPackCandidateFile[]
  archiveDigest?: string
  expectedArchiveDigest?: string
  activePacks: readonly ContentPackActiveSummary[]
  installedPacks?: readonly ContentPackInstalledSummary[]
  hostApi?: { major: number; minor: number }
}

export type ContentPackPreflightResult =
  | {
      ok: true
      manifest: WorldContentManifest
      retention: ResolvedContentPackRetention
      placeIds: string[]
      souvenirIds: string[]
      assetIds: string[]
      dependencies: ContentPackDependency[]
      fileCount: number
      totalBytes: number
      archiveDigest: string
    }
  | {
      ok: false
      code: ContentPackErrorCode
      reason: string
      packId: string | null
    }

const fail = (code: ContentPackErrorCode, reason: string, packId: string | null = null): ContentPackPreflightResult => ({
  ok: false,
  code,
  reason,
  packId,
})

const parseFileJson = (entry: ContentPackCandidateFile): { ok: true; value: unknown } | { ok: false } => {
  if (entry.json !== undefined) return { ok: true, value: entry.json }
  if (typeof entry.text !== 'string') return { ok: false }
  try {
    return { ok: true, value: JSON.parse(entry.text) }
  } catch {
    return { ok: false }
  }
}

const collectAnimationRefs = (spec: PlaceAnimationSpec): AnimationMediaRef[] => {
  switch (spec.kind) {
    case 'pendulum': return [spec.layerAsset, spec.cleanPlateAsset]
    case 'light-drift':
    case 'shimmer': return spec.layerAsset ? [spec.layerAsset] : []
    case 'sprite-sheet': return [spec.sheetAsset]
    case 'webm-clip': return [spec.clipAsset]
  }
}

/**
 * Pure deterministic content pack preflight validator.
 * Rejects path escapes, code payloads, builtin privilege claims, hash/dimension mismatches,
 * cross-pack ID collisions, dependency cycles, version conflicts, and downgrades before activation.
 */
export function preflightContentPackCandidate(input: ContentPackPreflightInput): ContentPackPreflightResult {
  if (input.files.length === 0) return fail('invalid-manifest', 'empty-pack')
  if (input.files.length > CONTENT_PACK_MAX_FILES) return fail('pack-too-large', 'too-many-files')

  let totalBytes = 0
  const fileMap = new Map<string, ContentPackCandidateFile>()
  for (const entry of input.files) {
    if (!isSafePackRelativePath(entry.path) || fileMap.has(entry.path)) {
      return fail('invalid-file-path', entry.path)
    }
    if ((entry.kind && entry.kind !== 'regular') || entry.outsideRoot) {
      return fail('symlink-or-link-escape', entry.path)
    }
    if (!Number.isSafeInteger(entry.bytes) || entry.bytes < 0) {
      return fail('pack-too-large', entry.path)
    }
    totalBytes += entry.bytes
    if (totalBytes > CONTENT_PACK_MAX_TOTAL_BYTES) {
      return fail('pack-too-large', 'pack-byte-limit-exceeded')
    }
    if (isProhibitedPackCodePath(entry.path)) {
      return fail('code-content', entry.path)
    }
    if (isGifPackPath(entry.path)) {
      return fail('prohibited-gif-format', entry.path)
    }
    fileMap.set(entry.path, entry)
  }

  const manifestEntry = fileMap.get('manifest.json')
  if (!manifestEntry) return fail('missing-pack-file', 'manifest.json')
  const rawManifestResult = parseFileJson(manifestEntry)
  if (!rawManifestResult.ok || !rawManifestResult.value || typeof rawManifestResult.value !== 'object' || Array.isArray(rawManifestResult.value)) {
    return fail('invalid-manifest', 'manifest-json-invalid')
  }
  const rawManifest = rawManifestResult.value as Record<string, unknown>
  const candidatePackId = typeof rawManifest.id === 'string' && /^[a-z][a-z0-9.-]{0,63}$/.test(rawManifest.id)
    ? rawManifest.id
    : null

  if ('dsh' in rawManifest || 'service' in rawManifest || 'entry' in rawManifest || 'permissions' in rawManifest || 'scripts' in rawManifest) {
    return fail('permission-denied', 'code-or-service-fields-forbidden', candidatePackId)
  }
  if (Array.isArray(rawManifest.uses) && (rawManifest.uses.length !== 1 || rawManifest.uses[0] !== 'world')) {
    return fail('permission-denied', 'unsupported-uses-capability', candidatePackId)
  }

  const hostApiCap = input.hostApi ?? CONTENT_PACK_HOST_API
  if (rawManifest.hostApi !== undefined) {
    if (typeof rawManifest.hostApi !== 'object' || rawManifest.hostApi === null || Array.isArray(rawManifest.hostApi)) {
      return fail('incompatible-host-api', 'invalid-host-api-block', candidatePackId)
    }
    const rawHostApi = rawManifest.hostApi as Record<string, unknown>
    if (rawHostApi.major !== hostApiCap.major
      || typeof rawHostApi.minimumMinor !== 'number'
      || !Number.isInteger(rawHostApi.minimumMinor)
      || rawHostApi.minimumMinor < 0
      || rawHostApi.minimumMinor > hostApiCap.minor) {
      return fail('incompatible-host-api', 'host-api-version-unsupported', candidatePackId)
    }
  }

  if (Array.isArray(rawManifest.dependencies) && candidatePackId) {
    for (const dep of rawManifest.dependencies) {
      if (dep && typeof dep === 'object' && (dep as Record<string, unknown>).id === candidatePackId) {
        return fail('dependency-cycle', `self-dependency:${candidatePackId}`, candidatePackId)
      }
    }
  }

  const parsedManifest = worldContentManifestSchema.safeParse(rawManifest)
  if (!parsedManifest.success) {
    return fail('invalid-manifest', parsedManifest.error.issues[0]?.message ?? 'invalid-manifest', candidatePackId)
  }
  const manifest = parsedManifest.data
  if (input.directoryId && input.directoryId !== manifest.id) {
    return fail('invalid-manifest', 'directory-id-mismatch', manifest.id)
  }
  if (manifest.id === 'lca' || manifest.id.startsWith('lca.')) {
    return fail('reserved-pack-namespace', manifest.id, manifest.id)
  }

  const declaredFiles = new Set<string>([
    'manifest.json',
    ...manifest.content.places,
    manifest.content.assets,
    ...(manifest.content.animations ? [manifest.content.animations] : []),
    ...(fileMap.has('scene.json') ? ['scene.json'] : []),
  ])

  const assetsEntry = fileMap.get(manifest.content.assets)
  if (!assetsEntry) return fail('missing-pack-file', manifest.content.assets, manifest.id)
  const rawAssetsResult = parseFileJson(assetsEntry)
  if (!rawAssetsResult.ok) return fail('invalid-place-content', 'assets-json-invalid', manifest.id)
  const rawAssetsObj = rawAssetsResult.value as Record<string, unknown> | null
  if (rawAssetsObj && typeof rawAssetsObj === 'object' && Array.isArray(rawAssetsObj.assets)) {
    const seenRawAssetIds = new Set<string>()
    for (const rawAsset of rawAssetsObj.assets) {
      if (rawAsset && typeof rawAsset === 'object') {
        if ('builtin' in rawAsset && (rawAsset as Record<string, unknown>).builtin !== undefined) {
          const aid = typeof (rawAsset as Record<string, unknown>).id === 'string' ? (rawAsset as Record<string, unknown>).id as string : 'builtin'
          return fail('builtin-assets-not-allowed', aid, manifest.id)
        }
        const aid = (rawAsset as Record<string, unknown>).id
        if (typeof aid === 'string') {
          if (seenRawAssetIds.has(aid)) return fail('duplicate-asset', aid, manifest.id)
          seenRawAssetIds.add(aid)
        }
      }
    }
  }
  const parsedAssets = worldAssetsSchema.safeParse(rawAssetsResult.value)
  if (!parsedAssets.success) {
    return fail('invalid-place-content', parsedAssets.error.issues[0]?.message ?? 'invalid-assets', manifest.id)
  }
  const { assets, souvenirs: souvenirAssets = [], animationLayers = [] } = parsedAssets.data

  const assetRecords = new Map<string, {
    sha256: string
    mime?: ContentPackAssetMime
    bytes?: number
    width?: number
    height?: number
    lighting: 'ambient' | 'baked-night'
  }>()

  for (const asset of assets) {
    if (!('file' in asset) || 'builtin' in asset) {
      return fail('builtin-assets-not-allowed', asset.id, manifest.id)
    }
    const inferredMime = mimeForPackAssetPath(asset.file)
    if (!inferredMime || inferredMime === 'video/webm') {
      return fail('unsupported-asset-mime', asset.file, manifest.id)
    }
    if (asset.mime && asset.mime !== inferredMime) {
      return fail('unsupported-asset-mime', `${asset.id}:${asset.mime}`, manifest.id)
    }
    declaredFiles.add(asset.file)
    assetRecords.set(asset.id, {
      sha256: asset.sha256,
      mime: asset.mime ?? inferredMime,
      bytes: asset.bytes,
      width: asset.width,
      height: asset.height,
      lighting: asset.lighting,
    })

    const file = fileMap.get(asset.file)
    if (!file) return fail('missing-pack-file', asset.file, manifest.id)
    if (file.bytes > CONTENT_PACK_MAX_RASTER_BYTES || (asset.bytes !== undefined && asset.bytes !== file.bytes)) {
      return fail(file.bytes > CONTENT_PACK_MAX_RASTER_BYTES ? 'asset-too-large' : 'asset-hash-mismatch', asset.file, manifest.id)
    }
    if (file.sha256 !== asset.sha256) return fail('asset-hash-mismatch', asset.file, manifest.id)
    if (file.media) {
      if (file.media.mime !== (asset.mime ?? inferredMime)) {
        return fail('unsupported-asset-mime', asset.file, manifest.id)
      }
      if (file.media.width < 1 || file.media.width > CONTENT_PACK_MAX_DIMENSION
        || file.media.height < 1 || file.media.height > CONTENT_PACK_MAX_DIMENSION
        || (asset.width !== undefined && asset.width !== file.media.width)
        || (asset.height !== undefined && asset.height !== file.media.height)) {
        return fail('asset-dimension-invalid', asset.file, manifest.id)
      }
    }
  }

  const souvenirAssetMap = new Map<string, { sha256: string; mime: 'image/png' | 'image/webp' }>()
  for (const item of souvenirAssets) {
    declaredFiles.add(item.file)
    souvenirAssetMap.set(item.id, { sha256: item.sha256, mime: item.mime })
    const file = fileMap.get(item.file)
    if (!file) return fail('missing-pack-file', item.file, manifest.id)
    if (file.bytes > CONTENT_PACK_MAX_RASTER_BYTES || (item.bytes !== undefined && item.bytes !== file.bytes)) {
      return fail(file.bytes > CONTENT_PACK_MAX_RASTER_BYTES ? 'asset-too-large' : 'asset-hash-mismatch', item.file, manifest.id)
    }
    if (file.sha256 !== item.sha256) return fail('asset-hash-mismatch', item.file, manifest.id)
    if (file.media) {
      if (file.media.mime !== item.mime) return fail('unsupported-asset-mime', item.file, manifest.id)
      if (file.media.width < 1 || file.media.width > 2048 || file.media.height < 1 || file.media.height > 2048
        || file.media.width !== item.width || file.media.height !== item.height) {
        return fail('asset-dimension-invalid', item.file, manifest.id)
      }
    }
  }

  const animationLayerMap = new Map<string, { sha256: string; mime: ContentPackAssetMime; width: number; height: number }>()
  for (const layer of animationLayers) {
    if (!('file' in layer) || 'builtin' in layer) {
      return fail('builtin-assets-not-allowed', layer.id, manifest.id)
    }
    const maxBytes = layer.mime === 'video/webm' ? CONTENT_PACK_MAX_VIDEO_BYTES : CONTENT_PACK_MAX_RASTER_BYTES
    const inferredMime = mimeForPackAssetPath(layer.file)
    if (!inferredMime || inferredMime !== layer.mime) {
      return fail('unsupported-asset-mime', layer.file, manifest.id)
    }
    declaredFiles.add(layer.file)
    animationLayerMap.set(layer.id, {
      sha256: layer.sha256,
      mime: layer.mime,
      width: layer.width,
      height: layer.height,
    })
    const file = fileMap.get(layer.file)
    if (!file) return fail('missing-pack-file', layer.file, manifest.id)
    if (file.bytes > maxBytes || (layer.bytes !== undefined && layer.bytes !== file.bytes)) {
      return fail(file.bytes > maxBytes ? 'asset-too-large' : 'asset-hash-mismatch', layer.file, manifest.id)
    }
    if (file.sha256 !== layer.sha256) return fail('asset-hash-mismatch', layer.file, manifest.id)
    if (file.media) {
      if (file.media.mime !== layer.mime || (layer.mime === 'video/webm' && file.media.hasAudio)) {
        return fail('unsupported-asset-mime', layer.file, manifest.id)
      }
      if (file.media.width < 1 || file.media.width > CONTENT_PACK_MAX_DIMENSION
        || file.media.height < 1 || file.media.height > CONTENT_PACK_MAX_DIMENSION
        || file.media.width !== layer.width || file.media.height !== layer.height) {
        return fail('asset-dimension-invalid', layer.file, manifest.id)
      }
    }
  }

  for (const path of fileMap.keys()) {
    if (!declaredFiles.has(path)) {
      return fail('undeclared-pack-file', path, manifest.id)
    }
  }

  const placeIds: string[] = []
  const souvenirIds: string[] = []
  const placeSet = new Set<string>()
  const souvenirSet = new Set<string>()
  const parsedPlaces: ReturnType<typeof worldPlaceDefinitionSchema.parse>[] = []

  for (const placePath of manifest.content.places) {
    const placeEntry = fileMap.get(placePath)
    if (!placeEntry) return fail('missing-pack-file', placePath, manifest.id)
    const rawPlace = parseFileJson(placeEntry)
    if (!rawPlace.ok) return fail('invalid-place-content', placePath, manifest.id)
    const parsedPlace = worldPlaceDefinitionSchema.safeParse(rawPlace.value)
    if (!parsedPlace.success) {
      return fail('invalid-place-content', parsedPlace.error.issues[0]?.message ?? placePath, manifest.id)
    }
    const place = parsedPlace.data
    if (!placeBelongsToPack(place.id, manifest.id)) {
      return fail('invalid-place-content', `place-namespace:${place.id}`, manifest.id)
    }
    if (placeSet.has(place.id)) {
      return fail('duplicate-place', place.id, manifest.id)
    }
    placeSet.add(place.id)
    placeIds.push(place.id)
    if (place.art) {
      for (const artId of Object.values(place.art)) {
        if (!assetRecords.has(artId)) return fail('missing-pack-file', `missing-art:${artId}`, manifest.id)
      }
    }
    for (const souvenir of place.souvenirs) {
      if (!souvenirBelongsToPlace(souvenir.id, place.id)) {
        return fail('invalid-place-content', `souvenir-namespace:${souvenir.id}`, manifest.id)
      }
      if (souvenirSet.has(souvenir.id)) {
        return fail('duplicate-souvenir', souvenir.id, manifest.id)
      }
      if (souvenir.art && !souvenirAssetMap.has(souvenir.art)) {
        return fail('missing-pack-file', `missing-souvenir-art:${souvenir.art}`, manifest.id)
      }
      souvenirSet.add(souvenir.id)
      souvenirIds.push(souvenir.id)
    }
    parsedPlaces.push(place)
  }

  let sceneLayout: ReturnType<typeof placeSceneLayoutSchema.parse> | undefined
  if (fileMap.has('scene.json')) {
    const rawScene = parseFileJson(fileMap.get('scene.json')!)
    if (!rawScene.ok) return fail('invalid-scene-layout', 'scene-json-invalid', manifest.id)
    const parsedScene = placeSceneLayoutSchema.safeParse(rawScene.value)
    if (!parsedScene.success) {
      return fail('invalid-scene-layout', parsedScene.error.issues[0]?.message ?? 'invalid-scene-layout', manifest.id)
    }
    sceneLayout = parsedScene.data
    const scenePlace = parsedPlaces.find((p) => p.id === sceneLayout!.location.placeId)
    if (!scenePlace
      || sceneLayout.location.worldId !== 'local'
      || sceneLayout.location.packId !== manifest.id
      || sceneLayout.location.packVersion !== manifest.version) {
      return fail('invalid-scene-layout', 'scene-location-mismatch', manifest.id)
    }
    for (const bg of sceneLayout.backgrounds) {
      if (bg.asset.kind === 'builtin') return fail('builtin-assets-not-allowed', bg.asset.id, manifest.id)
      if (bg.asset.kind !== 'file') return fail('invalid-scene-layout', bg.id, manifest.id)
      const declared = assetRecords.get(bg.asset.id)
      if (!declared) return fail('missing-pack-file', bg.asset.id, manifest.id)
      if (declared.sha256 !== bg.asset.sha256) return fail('asset-hash-mismatch', bg.asset.id, manifest.id)
      if (declared.lighting !== bg.lighting || scenePlace.art?.[bg.daypart] !== bg.asset.id) {
        return fail('invalid-scene-layout', `background-mismatch:${bg.id}`, manifest.id)
      }
    }
    const detailTemplates = new Set(scenePlace.content?.details.map((d) => d.id) ?? [])
    for (const slot of sceneLayout.detailSlots) {
      for (const variant of slot.variants) {
        if (!detailTemplates.has(variant.detailTemplateId)) return fail('invalid-scene-layout', variant.id, manifest.id)
        if (variant.asset.kind === 'builtin') return fail('builtin-assets-not-allowed', variant.asset.id, manifest.id)
        if (variant.asset.kind !== 'file') return fail('invalid-scene-layout', variant.id, manifest.id)
        const declared = assetRecords.get(variant.asset.id)
        if (!declared) return fail('missing-pack-file', variant.asset.id, manifest.id)
        if (declared.sha256 !== variant.asset.sha256) return fail('asset-hash-mismatch', variant.asset.id, manifest.id)
      }
    }
  }

  if (manifest.content.animations) {
    const rawAnim = parseFileJson(fileMap.get(manifest.content.animations)!)
    if (!rawAnim.ok) return fail('invalid-animation', 'animations-json-invalid', manifest.id)
    const rawAnimObj = rawAnim.value as Record<string, unknown> | null
    if (rawAnimObj && typeof rawAnimObj === 'object' && Array.isArray(rawAnimObj.clips)) {
      for (const rawClip of rawAnimObj.clips) {
        const spec = rawClip && typeof rawClip === 'object' ? (rawClip as Record<string, unknown>).spec : null
        if (spec && typeof spec === 'object') {
          for (const field of ['layerAsset', 'cleanPlateAsset', 'sheetAsset', 'clipAsset']) {
            const ref = (spec as Record<string, unknown>)[field]
            if (ref && typeof ref === 'object' && (ref as Record<string, unknown>).kind === 'builtin') {
              return fail('builtin-assets-not-allowed', String((ref as Record<string, unknown>).id ?? field), manifest.id)
            }
          }
        }
      }
    }
    const availableAssetIds = new Set([...assetRecords.keys(), ...animationLayerMap.keys()])
    let validatedAnim: ReturnType<typeof validatePlaceAnimationManifest>
    try {
      validatedAnim = validatePlaceAnimationManifest(rawAnim.value, {
        ...(sceneLayout ? { sceneLayout } : {}),
        availableAssetIds,
      })
    } catch (error) {
      return fail('invalid-animation', error instanceof Error ? error.message : 'invalid-animation', manifest.id)
    }
    const animPlace = parsedPlaces.find((p) => p.id === validatedAnim.location.placeId)
    if (!animPlace
      || validatedAnim.location.worldId !== 'local'
      || validatedAnim.location.packId !== manifest.id
      || validatedAnim.location.packVersion !== manifest.version) {
      return fail('invalid-animation', 'animation-location-mismatch', manifest.id)
    }
    for (const clip of validatedAnim.clips) {
      for (const ref of collectAnimationRefs(clip.spec)) {
        if (ref.kind === 'builtin') return fail('builtin-assets-not-allowed', ref.id, manifest.id)
        if (ref.kind !== 'file') return fail('invalid-animation', clip.id, manifest.id)
        const layer = animationLayerMap.get(ref.id)
        if (layer) {
          if (layer.sha256 !== ref.sha256) return fail('asset-hash-mismatch', ref.id, manifest.id)
          if (layer.mime !== ref.mime || layer.width !== ref.width || layer.height !== ref.height) {
            return fail('invalid-animation', `layer-metadata-mismatch:${ref.id}`, manifest.id)
          }
          continue
        }
        const asset = assetRecords.get(ref.id)
        if (!asset) return fail('missing-pack-file', ref.id, manifest.id)
        if (asset.sha256 !== ref.sha256) return fail('asset-hash-mismatch', ref.id, manifest.id)
        if (asset.mime && asset.mime !== ref.mime) return fail('unsupported-asset-mime', ref.id, manifest.id)
        if ((asset.width !== undefined && asset.width !== ref.width) || (asset.height !== undefined && asset.height !== ref.height)) {
          return fail('asset-dimension-invalid', ref.id, manifest.id)
        }
      }
    }
  }

  const archiveDigest = input.archiveDigest ?? '0'.repeat(64)
  if (input.expectedArchiveDigest && (!input.archiveDigest || input.archiveDigest !== input.expectedArchiveDigest)) {
    return fail('artifact-integrity-mismatch', 'expected-archive-digest-mismatch', manifest.id)
  }

  const assetIds = [...assetRecords.keys()]
  const installedExisting = input.installedPacks?.find((p) => p.packId === manifest.id)
  const activeWithSameId = input.activePacks.find((p) => p.packId === manifest.id)
  if (activeWithSameId && !installedExisting) {
    return fail('duplicate-pack', manifest.id, manifest.id)
  }

  if (installedExisting) {
    const cachedSameVersion = installedExisting.cachedVersions.find((v) => v.version === manifest.version)
    if (cachedSameVersion && input.archiveDigest && cachedSameVersion.archiveDigest !== input.archiveDigest) {
      return fail('version-conflict', `different-digest-for-version:${manifest.version}`, manifest.id)
    }
    if (installedExisting.highestApprovedVersion
      && comparePackSemver(manifest.version, installedExisting.highestApprovedVersion) < 0) {
      return fail(
        'downgrade-rejected',
        `${manifest.version}<${installedExisting.highestApprovedVersion}`,
        manifest.id,
      )
    }
  }

  for (const other of input.activePacks) {
    if (other.packId === manifest.id) continue
    for (const pid of other.placeIds) {
      if (placeSet.has(pid)) return fail('duplicate-place', pid, manifest.id)
    }
    for (const sid of other.souvenirIds) {
      if (souvenirSet.has(sid)) return fail('duplicate-souvenir', sid, manifest.id)
    }
    if (other.assetIds) {
      for (const aid of other.assetIds) {
        if (assetRecords.has(aid)) return fail('duplicate-asset', aid, manifest.id)
      }
    }
  }

  const dependencies = manifest.dependencies ?? []
  const knownPacks = new Map<string, { version: string | null; dependencies: readonly ContentPackDependency[] }>()
  for (const active of input.activePacks) {
    knownPacks.set(active.packId, { version: active.version ?? null, dependencies: active.dependencies ?? [] })
  }
  for (const inst of input.installedPacks ?? []) {
    if (!knownPacks.has(inst.packId) || inst.activeVersion !== null) {
      knownPacks.set(inst.packId, { version: inst.activeVersion, dependencies: inst.dependencies ?? [] })
    }
  }
  knownPacks.set(manifest.id, { version: manifest.version, dependencies })

  // Check dependency cycle across candidate + known packs before version lookup.
  const visiting = new Set<string>([manifest.id])
  const visited = new Set<string>()
  const hasCycle = (nodeId: string): boolean => {
    const entry = knownPacks.get(nodeId)
    if (!entry) return false
    for (const dep of entry.dependencies) {
      if (visiting.has(dep.id)) return true
      if (visited.has(dep.id)) continue
      visiting.add(dep.id)
      if (hasCycle(dep.id)) return true
      visiting.delete(dep.id)
      visited.add(dep.id)
    }
    return false
  }
  if (hasCycle(manifest.id)) {
    return fail('dependency-cycle', manifest.id, manifest.id)
  }

  for (const dep of dependencies) {
    const resolved = knownPacks.get(dep.id)
    if (!resolved || resolved.version === null) {
      return fail('dependency-missing', dep.id, manifest.id)
    }
    if (!satisfiesPackDependency(resolved.version, dep.version)) {
      return fail('dependency-version-mismatch', `${dep.id}@${resolved.version}!=${dep.version}`, manifest.id)
    }
  }

  return {
    ok: true,
    manifest,
    retention: resolveContentPackRetention(manifest.retention),
    placeIds,
    souvenirIds,
    assetIds,
    dependencies,
    fileCount: input.files.length,
    totalBytes,
    archiveDigest,
  }
}
