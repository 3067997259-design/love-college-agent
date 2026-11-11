import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import baseline from '../fixtures/world-0a/baseline.json'
import { builtinWorldPacks, createBuiltinWorldRegistry } from '../../src/main/world/builtin'
import { createWorldRegistry, parseWorldPack, WorldPackError } from '../../src/main/world/registry'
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
  it('loads six walk destinations with original labels and only two adopted backgrounds', () => {
    const registry = createBuiltinWorldRegistry()
    expect(builtinWorldPacks()).toHaveLength(6)
    expect(registry.allPlaces().map((place) => place.id)).toEqual(['lca.place.bookstore', 'lca.place.cafe', 'lca.place.coast', 'lca.place.rooftop', 'lca.place.store', 'lca.place.swing'])
    expect(registry.walkPlaces().map((place) => place.id)).toEqual(['lca.place.swing', 'lca.place.store', 'lca.place.rooftop', 'lca.place.coast', 'lca.place.cafe', 'lca.place.bookstore'])
    expect(registry.allPlaces().filter((place) => place.art)).toHaveLength(2)
    expect(registry.getPlace('shore')).toMatchObject({ id: 'lca.place.coast', name: { zh: '海岸' }, note: { zh: '去海边走走' }, worldId: 'local', authority: 'local-rule', source: { kind: 'pack', packId: 'lca.place.coast', packVersion: '1.1.0' } })
    expect(registry.getSouvenir('shell')?.name.zh).toBe('贝壳')
    expect(registry.getSouvenir('leaf')?.name.zh).toBe('叶子')
    expect(registry.getPlace('coast', 'bloom')).toBeUndefined()
    expect(registry.getSouvenir('shell', 'bloom')).toBeUndefined()
    expect(registry.artForPlace('coast', 'day', 'bloom')).toBeNull()
  })

  it('matches every pre-change art parameter and hashes the actual six image files', () => {
    const registry = createBuiltinWorldRegistry()
    for (const entry of baseline.arts) {
      const art = entry.art && { key: entry.art.key, focus: entry.art.focus, align: entry.art.align, lighting: entry.art.lighting }
      expect(registry.artForPlace(entry.place, entry.daypart as 'day' | 'evening' | 'night')).toEqual(art)
    }
    expect(registry.artForPlace('coast', 'morning')).toEqual(registry.artForPlace('coast', 'day'))
    expect(registry.artForPlace('room', 'day')).toBeNull()
    expect(registry.artForPlace('acme.missing', 'night')).toBeNull()
    let assets = 0
    for (const pack of builtinWorldPacks()) for (const asset of parseWorldPack(pack).assets) {
      expect(asset.builtin).toBeDefined()
      expect(hash(readFileSync(join('src/renderer/src/assets/character/taozi/away', asset.builtin + '.png')))).toBe(asset.sha256)
      assets++
    }
    expect(assets).toBe(6)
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
    rejected(modify(pack, 'place.json', { ...place, art: { day: 'missing', evening: 'missing', night: 'missing' } }), 'missing-art-asset')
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
