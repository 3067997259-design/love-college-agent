import { existsSync, readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Daypart } from '../../src/shared'
import { animationAssetSrc } from '../../src/renderer/src/book/animation/animationAssets'
import { AWAY_ART_KEYS, awaySceneSrc } from '../../src/renderer/src/book/life/awayAssets'
import { SOUVENIR_ART_KEYS, builtinSouvenirSrc } from '../../src/renderer/src/book/life/souvenirAssets'
import { resolveAwayArt } from '../../src/renderer/src/book/life/awayArt'
import { locationLabel } from '../../src/renderer/src/book/labels'
import { souvenirView } from '../../src/renderer/src/book/life/world'
import { giftName } from '../../src/renderer/src/book/life/text'
import { SCENARIOS } from '../../src/renderer/src/dev/scenarios'
import { DEMO_WORLD } from '../../src/renderer/src/dev/world-preview'
import { withDemoWorld } from '../../src/renderer/src/dev/world-projection'
import { createBuiltinWorldRegistry } from '../../src/main/world/builtin'
import baseline from '../fixtures/world-0a/baseline.json'

const awayDir = resolve('src/renderer/src/assets/character/taozi/away')
const souvenirDir = resolve('src/renderer/src/assets/character/taozi/souvenirs')
const registry = createBuiltinWorldRegistry()

describe('safe world projection in the renderer', () => {
  it('ships an image and source manifest entry for every bundled away and souvenir key', () => {
    const manifest = JSON.parse(readFileSync(resolve(awayDir, 'manifest.json'), 'utf8')) as { assets: { runtime: string; from: string; sha256: string }[] }
    expect(AWAY_ART_KEYS).toHaveLength(30)
    for (const key of AWAY_ART_KEYS) {
      expect(existsSync(resolve(awayDir, key + '.png'))).toBe(true)
      expect(awaySceneSrc(key)).toBeDefined()
      expect(manifest.assets.some(asset => asset.runtime === key + '.png' && /^[0-9a-f]{64}$/.test(asset.sha256))).toBe(true)
    }
    const souvenirManifest = JSON.parse(readFileSync(resolve(souvenirDir, 'manifest.json'), 'utf8')) as { souvenirs: { id: string; runtime: string; sha256: string }[] }
    expect(SOUVENIR_ART_KEYS).toHaveLength(4)
    for (const key of SOUVENIR_ART_KEYS) {
      expect(existsSync(resolve(souvenirDir, key + '.png'))).toBe(true)
      expect(builtinSouvenirSrc(key)).toBeDefined()
      expect(souvenirManifest.souvenirs.some(item => item.id === key && item.runtime === key + '.png' && /^[0-9a-f]{64}$/.test(item.sha256))).toBe(true)
    }
  })
  it('keeps generated preview fixtures equal to main registry projections', () => {
    expect(DEMO_WORLD.world).toEqual(registry.view())
    for (const place of registry.allPlaces()) for (const daypart of ['morning', 'day', 'evening', 'night'] as const) {
      expect(DEMO_WORLD.artByPlace[place.id][daypart]).toEqual(registry.artForPlace(place.id, daypart))
    }
  })
  it.each(baseline.arts.filter(sample => sample.place !== 'bookstore' && sample.place !== 'cafe'))('preserves $place/$daypart parameters through a projected snapshot', sample => {
    const initial = SCENARIOS['morning-idle']
    const scene = withDemoWorld({ ...initial, companion: { ...initial.companion, locationId: sample.place, daypart: sample.daypart as Daypart } })
    const art = resolveAwayArt(scene.companion)
    expect(art).toEqual(sample.art ? { key: sample.art.key, focus: sample.art.focus, align: sample.art.align, lighting: sample.art.lighting } : null)
  })
  it('projects adopted bookstore v2 and cafe v1.2.0 daypart scenes through DEMO_WORLD', () => {
    const initial = SCENARIOS['morning-idle']
    expect(resolveAwayArt(withDemoWorld({ ...initial, companion: { ...initial.companion, locationId: 'bookstore', daypart: 'day' } }).companion))
      .toEqual({ key: 'bookstore-day', focus: '62% 48%', align: 'xMaxYMid', lighting: 'ambient' })
    expect(resolveAwayArt(withDemoWorld({ ...initial, companion: { ...initial.companion, locationId: 'bookstore', daypart: 'evening' } }).companion))
      .toEqual({ key: 'bookstore-evening', focus: '62% 48%', align: 'xMaxYMid', lighting: 'ambient' })
    expect(resolveAwayArt(withDemoWorld({ ...initial, companion: { ...initial.companion, locationId: 'bookstore', daypart: 'night' } }).companion))
      .toEqual({ key: 'bookstore-night', focus: '62% 48%', align: 'xMaxYMid', lighting: 'baked-night' })
    expect(resolveAwayArt(withDemoWorld({ ...initial, companion: { ...initial.companion, locationId: 'cafe', daypart: 'day' } }).companion))
      .toEqual({ key: 'cafe-day', focus: '49% 46%', align: 'xMidYMid', lighting: 'ambient' })
    expect(resolveAwayArt(withDemoWorld({ ...initial, companion: { ...initial.companion, locationId: 'cafe', daypart: 'evening' } }).companion))
      .toEqual({ key: 'cafe-evening', focus: '49% 46%', align: 'xMidYMid', lighting: 'ambient' })
    expect(resolveAwayArt(withDemoWorld({ ...initial, companion: { ...initial.companion, locationId: 'cafe', daypart: 'night' } }).companion))
      .toEqual({ key: 'cafe-night', focus: '49% 46%', align: 'xMidYMid', lighting: 'baked-night' })
  })
  it('reads the given art instead of recomputing from a renderer daypart or place table', () => {
    const companion = { ...SCENARIOS['out-shore'].companion, daypart: 'night' as const }
    expect(resolveAwayArt(companion)?.key).toBe('coast-day')
    expect(resolveAwayArt({ ...companion, awayArt: undefined })).toBeNull()
    expect(resolveAwayArt({ ...companion, awayArt: { ...companion.awayArt!, key: 'not-bundled' } })).toBeNull()
    expect(resolveAwayArt({ ...companion, locationId: 'room' })).toBeNull()
  })
  it('keeps unknown places and souvenirs without inventing labels, assets or cross-world identities', () => {
    const missing = SCENARIOS['out-missing-place']
    expect(locationLabel(missing.companion.locationId, missing.world)).toBe('别处')
    expect(resolveAwayArt(missing.companion)).toBeNull()
    expect(locationLabel('shore', DEMO_WORLD.world)).toBe('海岸')
    expect(locationLabel('lca.place.coast', DEMO_WORLD.world, 'remote.fixture')).toBe('别处')
    const home = SCENARIOS['home-missing-souvenir'], items = home.life!.items
    expect(items).toHaveLength(2)
    expect(souvenirView(home.world, items[0])).toBeUndefined()
    expect(souvenirView(home.world, items[1])).toMatchObject({ name: '贝壳', sketch: 'shell' })
    expect(souvenirView(home.world, { ...items[1], worldId: 'remote.fixture' })).toBeUndefined()
  })
  it('preserves shell and leaf gift names independently of souvenir lookups', () => {
    expect(giftName({ objectId: 'shell', motif: 'plain' })).toBe('贝壳')
    expect(giftName({ objectId: 'leaf', motif: 'plain' })).toBe('叶子')
  })
  it('resolves every away demo scene without a missing image', () => {
    for (const scene of Object.values(SCENARIOS)) {
      const art = resolveAwayArt(scene.companion)
      if (art) expect(existsSync(resolve(awayDir, art.key + '.png'))).toBe(true)
    }
  })
  it('ships valid animation layer assets and resolves every id via animationAssetSrc', () => {
    const layersDir = resolve(awayDir, 'layers')
    const manifest = JSON.parse(readFileSync(resolve(layersDir, 'manifest.json'), 'utf8')) as {
      layers: { id: string; runtime: string; mime: 'image/png' | 'image/webp' | 'video/webm'; sha256: string }[]
    }
    expect(manifest.layers).toHaveLength(3)
    for (const layer of manifest.layers) {
      const filePath = resolve(layersDir, layer.runtime)
      expect(existsSync(filePath)).toBe(true)
      expect(createHash('sha256').update(readFileSync(filePath)).digest('hex')).toBe(layer.sha256)
      expect(animationAssetSrc(layer.id, layer.mime)).toBeDefined()
    }
  })
})
