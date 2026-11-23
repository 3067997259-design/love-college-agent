import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import baseline from '../fixtures/world-0a/baseline.json'
import { builtinWorldPacks, createBuiltinWorldRegistry } from '../../src/main/world/builtin'
import { createMutableWorldRegistry, createWorldRegistry, parseWorldPack, WorldPackError } from '../../src/main/world/registry'
import type { WorldPackInput } from '../../src/main/world/registry'
import { worldAssetsSchema, worldContentManifestSchema, worldPlaceDefinitionSchema } from '../../src/shared/world-schema'

const hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex')
const textPack = (id = 'acme.place.pier'): WorldPackInput => ({
  directoryId: id, builtin: false, files: {
    'manifest.json': { lca: 2, id, version: '1.0.0', uses: ['world'], content: { places: ['place.json'], assets: 'assets.json' } },
    'place.json': { id, name: { zh: '码头' }, note: { zh: '去码头走走' }, walk: false, souvenirs: [] },
    'assets.json': { assets: [] },
  },
})
const modify = (pack: WorldPackInput, file: string, content: unknown): WorldPackInput => ({ ...pack, files: { ...pack.files, [file]: content } })
const coast = () => builtinWorldPacks().find((pack) => pack.directoryId === 'lca.place.coast')!
const rejected = (pack: WorldPackInput, code: WorldPackError['code']) => expect(() => parseWorldPack(pack)).toThrowError(new WorldPackError(code))

describe('built-in world registry', () => {
  it('returns independent asset ID lists for built-in packs only', () => {
    const builtins = builtinWorldPacks()
    const registry = createMutableWorldRegistry(builtins, [textPack()])
    for (const input of builtins) {
      const pack = parseWorldPack(input)
      const expected = [...pack.assets, ...pack.souvenirs, ...(pack.animationLayers ?? [])].map(({ id }) => id)
      const ids = registry.builtinAssetIdsForPack(input.directoryId)
      expect(ids).toEqual(expected)
      ids.push('caller-change')
      expect(registry.builtinAssetIdsForPack(input.directoryId)).toEqual(expected)
    }
    expect(registry.builtinAssetIdsForPack('acme.place.pier')).toEqual([])
  })

  it('loads six walk destinations with original labels and four adopted backgrounds', () => {
    const registry = createBuiltinWorldRegistry()
    expect(builtinWorldPacks()).toHaveLength(6)
    expect(registry.allPlaces().map((place) => place.id)).toEqual(['lca.place.bookstore', 'lca.place.cafe', 'lca.place.coast', 'lca.place.rooftop', 'lca.place.store', 'lca.place.swing'])
    expect(registry.walkPlaces().map((place) => place.id)).toEqual(['lca.place.swing', 'lca.place.store', 'lca.place.rooftop', 'lca.place.coast', 'lca.place.cafe', 'lca.place.bookstore'])
    expect(registry.allPlaces().filter((place) => place.art)).toHaveLength(4)
    expect(registry.getPlace('shore')).toMatchObject({ id: 'lca.place.coast', name: { zh: '海岸' }, note: { zh: '去海边走走' }, worldId: 'local', authority: 'local-rule', source: { kind: 'pack', packId: 'lca.place.coast', packVersion: '1.1.0' } })
    expect(registry.getPlace('bookstore')).toMatchObject({ id: 'lca.place.bookstore', name: { zh: '旧书店' }, source: { kind: 'pack', packId: 'lca.place.bookstore', packVersion: '1.2.0' } })
    expect(registry.getPlace('cafe')).toMatchObject({ id: 'lca.place.cafe', name: { zh: '咖啡馆' }, source: { kind: 'pack', packId: 'lca.place.cafe', packVersion: '1.2.0' } })
    expect(registry.getSouvenir('shell')?.name.zh).toBe('贝壳')
    expect(registry.getSouvenir('leaf')?.name.zh).toBe('叶子')
    expect(registry.getSouvenir('lca.place.bookstore.bookmark')?.name.zh).toBe('旧书店的纸书签')
    expect(registry.getSouvenir('lca.place.bookstore.book')?.name.zh).toBe('没有书名的薄旧书')
    expect(registry.getSouvenir('lca.place.cafe.coaster')?.name.zh).toBe('咖啡馆的纸杯垫')
    expect(registry.getSouvenir('lca.place.cafe.sleeve')?.name.zh).toBe('咖啡馆的纸杯套')
    expect(registry.getPlace('coast', 'bloom')).toBeUndefined()
    expect(registry.getSouvenir('shell', 'bloom')).toBeUndefined()
    expect(registry.artForPlace('coast', 'day', 'bloom')).toBeNull()
  })

  it('matches pre-change art parameters, bookstore/cafe v1.2.0 boards/variants, and hashes all bundled PNGs', () => {
    const registry = createBuiltinWorldRegistry()
    for (const entry of baseline.arts.filter((sample) => sample.place !== 'bookstore' && sample.place !== 'cafe')) {
      const art = entry.art && { key: entry.art.key, focus: entry.art.focus, align: entry.art.align, lighting: entry.art.lighting }
      expect(registry.artForPlace(entry.place, entry.daypart as 'day' | 'evening' | 'night')).toEqual(art)
    }
    expect(registry.artForPlace('bookstore', 'morning')).toEqual({ key: 'bookstore-day', focus: '62% 48%', align: 'xMaxYMid', lighting: 'ambient' })
    expect(registry.artForPlace('bookstore', 'day')).toEqual({ key: 'bookstore-day', focus: '62% 48%', align: 'xMaxYMid', lighting: 'ambient' })
    expect(registry.artForPlace('bookstore', 'evening')).toEqual({ key: 'bookstore-evening', focus: '62% 48%', align: 'xMaxYMid', lighting: 'ambient' })
    expect(registry.artForPlace('bookstore', 'night')).toEqual({ key: 'bookstore-night', focus: '62% 48%', align: 'xMaxYMid', lighting: 'baked-night' })
    expect(registry.artForPlace('bookstore', 'day', 'local', ['lca.place.bookstore.detail.1'])?.key).toBe('bookstore-window-day')
    expect(registry.artForPlace('bookstore', 'evening', 'local', ['lca.place.bookstore.detail.2'])?.key).toBe('bookstore-bookmark-evening')
    expect(registry.artForPlace('bookstore', 'night', 'local', ['lca.place.bookstore.detail.3'])).toEqual({
      key: 'bookstore-gap-night', focus: '62% 48%', align: 'xMaxYMid', lighting: 'baked-night',
    })
    expect(registry.artForPlace('cafe', 'morning')).toEqual({ key: 'cafe-day', focus: '49% 46%', align: 'xMidYMid', lighting: 'ambient' })
    expect(registry.artForPlace('cafe', 'day')).toEqual({ key: 'cafe-day', focus: '49% 46%', align: 'xMidYMid', lighting: 'ambient' })
    expect(registry.artForPlace('cafe', 'evening')).toEqual({ key: 'cafe-evening', focus: '49% 46%', align: 'xMidYMid', lighting: 'ambient' })
    expect(registry.artForPlace('cafe', 'night')).toEqual({ key: 'cafe-night', focus: '49% 46%', align: 'xMidYMid', lighting: 'baked-night' })
    expect(registry.artForPlace('cafe', 'day', 'local', ['lca.place.cafe.detail.1'])?.key).toBe('cafe-vase-day')
    expect(registry.artForPlace('cafe', 'evening', 'local', ['lca.place.cafe.detail.2'])?.key).toBe('cafe-coaster-evening')
    expect(registry.artForPlace('cafe', 'night', 'local', ['lca.place.cafe.detail.3'])).toEqual({
      key: 'cafe-window-night', focus: '49% 46%', align: 'xMidYMid', lighting: 'baked-night',
    })
    expect(registry.artForPlace('coast', 'morning')).toEqual(registry.artForPlace('coast', 'day'))
    expect(registry.artForPlace('room', 'day')).toBeNull()
    expect(registry.artForPlace('acme.missing', 'night')).toBeNull()
    let assets = 0
    let souvenirAssets = 0
    let animationLayerAssets = 0
    for (const pack of builtinWorldPacks()) {
      const parsed = parseWorldPack(pack)
      for (const asset of parsed.assets) {
        expect(asset.builtin).toBeDefined()
        expect(hash(readFileSync(join('src/renderer/src/assets/character/taozi/away', asset.builtin + '.png')))).toBe(asset.sha256)
        assets++
      }
      for (const souvenir of parsed.souvenirs) {
        expect(hash(readFileSync(join('src/renderer/src/assets/character/taozi/souvenirs', souvenir.file)))).toBe(souvenir.sha256)
        souvenirAssets++
      }
      for (const layerAsset of parsed.animationLayers ?? []) {
        expect('builtin' in layerAsset).toBe(true)
        const ext = layerAsset.mime === 'video/webm' ? '.webm' : layerAsset.mime === 'image/webp' ? '.webp' : '.png'
        if ('builtin' in layerAsset) {
          expect(hash(readFileSync(join('src/renderer/src/assets/character/taozi/away/layers', layerAsset.builtin + ext)))).toBe(layerAsset.sha256)
        }
        animationLayerAssets++
      }
    }
    expect(assets).toBe(30)
    expect(souvenirAssets).toBe(4)
    expect(animationLayerAssets).toBe(3)
  })

  it('still reproduces the frozen 0A mapping when explicitly restricted to its two destinations', () => {
    const destinations = createBuiltinWorldRegistry().walkPlaces().filter((place) => ['lca.place.swing', 'lca.place.coast'].includes(place.id))
    const walks = Array.from({ length: baseline.walks.days }, (_, index) => {
      const day = new Date(Date.parse(baseline.walks.from) + index * 86400000).toISOString().slice(0, 10)
      const digest = hash(JSON.stringify([baseline.walks.userId, baseline.walks.characterId, day]))
      const place = destinations[parseInt(digest.slice(0, 2), 16) % destinations.length].id.replace('lca.place.', '')
      expect(place).toBe(parseInt(digest.slice(0, 2), 16) % 2 ? 'coast' : 'swing')
      return { day, id: 'outing:' + digest, place }
    })
    expect(hash(JSON.stringify(walks))).toBe(baseline.walks.sha256)
  })

  it('admits a seventh fixture without a core place enum and does not leak internal pack data', () => {
    const registry = createWorldRegistry([...builtinWorldPacks(), textPack()])
    expect(registry.allPlaces()).toHaveLength(7)
    expect(registry.getPlace('acme.place.pier')?.name.zh).toBe('码头')
    expect(registry.view().places.find((place) => place.id === 'acme.place.pier')).toEqual({ id: 'acme.place.pier', worldId: 'local', name: '码头', note: '去码头走走', souvenirs: [], hasArt: false })
    expect(JSON.stringify(registry.view())).not.toMatch(/sha256|builtin|packVersion|\.json|\.png/)
    const place = registry.getPlace('coast')!
    place.name.zh = 'changed'; place.souvenirs.length = 0
    expect(registry.getPlace('coast')?.name.zh).toBe('海岸')
    expect(registry.getPlace('coast')?.souvenirs).toHaveLength(1)
  })
})

describe('strict content parsing and atomic registration', () => {
  it.each(['lca', 'lca.test'])('rejects the reserved external pack ID %s', (id) => {
    rejected(textPack(id), 'reserved-pack-namespace')
  })

  it.each(['entry', 'dsh', 'service'])('rejects the code/service manifest field %s', (field) => {
    const pack = textPack()
    rejected(modify(pack, 'manifest.json', { ...worldContentManifestSchema.parse(pack.files['manifest.json']), [field]: 'run.cjs' }), 'invalid-manifest')
  })
  it.each(['run.js', 'nested/run.cjs', 'module.mjs', 'RUN.CJS', '.hidden/run.cjs'])('rejects undeclared code %s before loading it', (file) => {
    rejected(modify(textPack(), file, 'throw new Error("must not run")'), 'code-content')
  })
  it('rejects unsafe inventory, missing/malformed JSON and directory mismatch', () => {
    rejected(modify(textPack(), '../unused.json', {}), 'invalid-file-path')
    rejected(modify(textPack(), 'run.ts', 'code'), 'unsupported-content-file')
    rejected(modify(textPack(), 'manifest.json', '{'), 'invalid-json')
    rejected({ ...textPack(), files: {} }, 'missing-file')
    rejected({ ...textPack(), directoryId: 'other.pack' }, 'manifest-id-mismatch')
    const pack = textPack(), manifest = worldContentManifestSchema.parse(pack.files['manifest.json'])
    rejected(modify(pack, 'manifest.json', { ...manifest, content: { ...manifest.content, places: ['../place.json'] } }), 'invalid-manifest')
  })
  it('rejects out-of-namespace places and souvenirs plus missing art references', () => {
    const pack = textPack(), place = worldPlaceDefinitionSchema.parse(pack.files['place.json'])
    rejected(modify(pack, 'place.json', { ...place, id: 'another.place.pier' }), 'invalid-place-namespace')
    rejected(modify(pack, 'place.json', { ...place, id: 'acme.place.pier2' }), 'invalid-place-namespace')
    rejected(modify(pack, 'place.json', { ...place, souvenirs: [{ id: 'acme.place.other.shell', name: { zh: '贝壳' }, sketch: 'shell' }] }), 'invalid-souvenir-namespace')
    rejected(modify(pack, 'place.json', { ...place, souvenirs: [{ id: 'acme.place.pier.card', name: { zh: '书签' }, art: 'acme.place.pier.card', sketch: 'paper-bridge' }] }), 'missing-art-asset')
    rejected(modify(pack, 'place.json', { ...place, art: { day: 'missing', evening: 'missing', night: 'missing' } }), 'missing-art-asset')
    const bookstorePack = builtinWorldPacks().find((entry) => entry.directoryId === 'lca.place.bookstore')!
    const badScene = JSON.parse(String(bookstorePack.files['scene.json'])) as { location: { packVersion: string } }
    badScene.location.packVersion = '9.9.9'
    rejected(modify(bookstorePack, 'scene.json', badScene), 'invalid-scene')
  })
  it('rejects reserved file assets and builtin privilege from an installed package', () => {
    const pack = coast(), { assets } = parseWorldPack(pack)
    const { builtin: oldKey, ...rest } = assets[0]
    expect(oldKey).toBe('coast-day')
    rejected(modify(pack, 'assets.json', { assets: [{ ...rest, file: 'day.png' }] }), 'file-assets-not-supported')
    rejected({ ...pack, builtin: false }, 'builtin-assets-not-allowed')
    rejected(modify(pack, 'assets.json', { assets: [{ ...assets[0], builtin: 'not-shipped' }] }), 'unknown-builtin-asset')
    rejected(modify(pack, 'assets.json', { assets: [{ ...assets[0], sha256: '0'.repeat(64) }] }), 'asset-hash-mismatch')
    expect(worldAssetsSchema.safeParse({ assets: [{ ...assets[0], file: 'day.png' }] }).success).toBe(false)
  })
  it('throws in development and tests; production skips a bad whole pack and reports a fixed code', () => {
    const bad = modify(textPack(), 'manifest.json', '{'), report = vi.fn()
    expect(() => createWorldRegistry([bad, ...builtinWorldPacks()])).toThrowError(new WorldPackError('invalid-json'))
    const registry = createWorldRegistry([bad, ...builtinWorldPacks()], { mode: 'skip-invalid', onRejected: report })
    expect(registry.allPlaces()).toHaveLength(6)
    expect(report).toHaveBeenCalledExactlyOnceWith({ packId: 'acme.place.pier', code: 'invalid-json' })
  })
  it('rejects a later duplicate place atomically without leaving its otherwise valid extra place', () => {
    const parent = textPack('acme'), child = textPack('acme.place.pier')
    const parentPlace = worldPlaceDefinitionSchema.parse(parent.files['place.json'])
    const first = modify(parent, 'place.json', { ...parentPlace, id: child.directoryId })
    const childManifest = worldContentManifestSchema.parse(child.files['manifest.json'])
    const second = modify(modify(child, 'manifest.json', { ...childManifest, content: { ...childManifest.content, places: ['extra.json', 'place.json'] } }), 'extra.json', { ...parentPlace, id: 'acme.place.pier.extra' })
    const report = vi.fn()
    const registry = createWorldRegistry([first, second], { mode: 'skip-invalid', onRejected: report })
    expect(registry.allPlaces().map((place) => place.id)).toEqual(['acme.place.pier'])
    expect(registry.getPlace('acme.place.pier')?.source.packId).toBe('acme')
    expect(report).toHaveBeenCalledExactlyOnceWith({ packId: 'acme.place.pier', code: 'duplicate-place' })
    expect(() => createWorldRegistry([child, child])).toThrowError(new WorldPackError('duplicate-pack'))
  })
})
