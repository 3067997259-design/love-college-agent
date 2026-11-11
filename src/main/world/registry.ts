import type { Daypart } from '../../shared/state'
import type { WorldAssets, WorldAwayArt, WorldContentManifest, WorldPlaceDefinition, WorldProvenance, WorldSouvenirDefinition, WorldView } from '../../shared/world'
import { canonicalPlaceId, canonicalSouvenirId, LOCAL_WORLD_ID } from '../../shared/world'
import { placeBelongsToPack, souvenirBelongsToPlace, worldAssetsSchema, worldContentManifestSchema, worldPackIdSchema, worldPlaceDefinitionSchema, worldRelativeFileSchema } from '../../shared/world-schema'
import awayManifest from '../../renderer/src/assets/character/taozi/away/manifest.json'

const builtinHashes = new Map(awayManifest.assets.map((asset) => [asset.runtime.replace(/\.png$/, ''), asset.sha256]))
export interface WorldPackInput {
  directoryId: string
  builtin: boolean
  /** Complete inventory, including undeclared files. Never import or execute their contents. */
  files: Readonly<Record<string, unknown>>
}
type PackErrorCode = 'code-content' | 'invalid-file-path' | 'unsupported-content-file' | 'missing-file' | 'invalid-json'
  | 'invalid-manifest' | 'manifest-id-mismatch' | 'invalid-assets' | 'invalid-place' | 'invalid-place-namespace'
  | 'invalid-souvenir-namespace' | 'missing-art-asset' | 'file-assets-not-supported' | 'builtin-assets-not-allowed'
  | 'unknown-builtin-asset' | 'asset-hash-mismatch' | 'duplicate-pack' | 'duplicate-place' | 'duplicate-souvenir'
export class WorldPackError extends Error {
  constructor(readonly code: PackErrorCode) { super(code); this.name = 'WorldPackError' }
}
export interface WorldPackRejection { packId: string | null; code: PackErrorCode }
export type WorldRegistryOptions = { mode: 'strict' } | { mode: 'skip-invalid'; onRejected(rejection: WorldPackRejection): void }
export interface ParsedWorldPack { manifest: WorldContentManifest; places: WorldPlaceDefinition[]; assets: WorldAssets['assets'] }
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

/** Pure data parser shared by bundled packs and future install validation. No filesystem or code loader. */
export function parseWorldPack(input: WorldPackInput): ParsedWorldPack {
  for (const path of Object.keys(input.files)) {
    if (!worldRelativeFileSchema.safeParse(path).success) throw new WorldPackError('invalid-file-path')
    if (/\.(?:js|cjs|mjs)$/i.test(path)) throw new WorldPackError('code-content')
  }
  const manifest = parse(worldContentManifestSchema, jsonFile(input, 'manifest.json'), 'invalid-manifest')
  if (manifest.id !== input.directoryId) throw new WorldPackError('manifest-id-mismatch')
  const { assets } = parse(worldAssetsSchema, jsonFile(input, manifest.content.assets), 'invalid-assets')
  for (const asset of assets) {
    if (!('builtin' in asset)) throw new WorldPackError('file-assets-not-supported')
    if (!input.builtin) throw new WorldPackError('builtin-assets-not-allowed')
    if (!builtinHashes.has(asset.builtin)) throw new WorldPackError('unknown-builtin-asset')
    if (builtinHashes.get(asset.builtin) !== asset.sha256) throw new WorldPackError('asset-hash-mismatch')
  }
  // 0A ships JSON only. Reserved file assets must wait for the content installation stage.
  if (Object.keys(input.files).some((path) => !path.endsWith('.json'))) throw new WorldPackError('unsupported-content-file')
  const assetIds = new Set(assets.map((asset) => asset.id))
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
      souvenirIds.add(souvenir.id)
    }
    return place
  })
  return { manifest, places, assets }
}

export function createWorldRegistry(inputs: readonly WorldPackInput[], options: WorldRegistryOptions = { mode: 'strict' }) {
  const packs = new Map<string, ParsedWorldPack>()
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
  return {
    allPlaces: () => structuredClone(allPlaces()),
    getPlace,
    /** Stable reverse ordinal order. Restricted to the original two packs: 0=swing, 1=coast. */
    walkPlaces: () => structuredClone(allPlaces().filter((place) => place.walk).reverse()),
    getSouvenir: (id: string, worldId: string = LOCAL_WORLD_ID): RegisteredWorldSouvenir | undefined => {
      if (worldId !== LOCAL_WORLD_ID) return undefined
      const souvenir = souvenirs.get(canonicalSouvenirId(id))
      return souvenir && structuredClone(souvenir)
    },
    artForPlace: (id: string, daypart: Daypart, worldId: string = LOCAL_WORLD_ID): WorldAwayArt | null => {
      if (worldId !== LOCAL_WORLD_ID) return null
      const place = places.get(canonicalPlaceId(id))
      const assetId = place?.art?.[daypart === 'morning' ? 'day' : daypart]
      if (!place || !assetId) return null
      const asset = packs.get(place.source.packId)?.assets.find((candidate) => candidate.id === assetId)
      if (!asset || !('builtin' in asset) || !asset.builtin) return null
      return { key: asset.builtin, focus: asset.focus, align: asset.align, lighting: asset.lighting }
    },
    view: (tokenForAsset?: (packId: string, assetId: string) => string | null): WorldView => ({ places: allPlaces().map((place) => ({
      id: place.id, worldId: place.worldId, name: place.name.zh, note: place.note.zh,
      souvenirs: place.souvenirs.map((item) => ({
        id: item.id,
        name: item.name.zh,
        sketch: item.sketch,
        ...(item.art ? { assetToken: tokenForAsset?.(place.source.packId, item.art) ?? null } : {}),
      })),
      hasArt: Boolean(place.art),
    })) }),
  }
}
export type WorldRegistry = ReturnType<typeof createWorldRegistry>
