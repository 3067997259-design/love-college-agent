import { describe, expect, expectTypeOf, it } from 'vitest'
import legacyViews from '../fixtures/world-0a/legacy-life.json'
import baseline from '../fixtures/world-0a/baseline.json'
import { canonicalPlaceId, canonicalSouvenirId, LEGACY_WORLD_IDS, WORLD_AUTHORITIES } from '../../src/shared/world'
import type { WorldAssets, WorldContentManifest, WorldLifeInput, WorldLifeState, WorldPlaceDefinition } from '../../src/shared/world'
import {
  placeBelongsToPack, souvenirBelongsToPlace, worldAssetsSchema, worldAwayArtSchema,
  worldContentManifestSchema, worldLifeInputSchema, worldLifeStateSchema,
  worldPlaceDefinitionSchema, worldPlaceIdSchema, worldProvenanceSchema, worldRelativeFileSchema,
} from '../../src/shared/world-schema'

const manifest = { lca: 2, id: 'acme.place.pier', version: '1.0.0', uses: ['world'], content: { places: ['place.json'], assets: 'assets.json' } }
const provenance = { worldId: 'local', authority: 'local-rule', source: { kind: 'pack', packId: 'acme.place.pier', packVersion: '1.0.0' } }
const place = { id: 'acme.place.pier', name: { zh: '码头' }, note: { zh: '去码头散散步' }, walk: true, souvenirs: [] }
const art = { id: 'pier-day', builtin: 'coast-day', sha256: 'a'.repeat(64), focus: '48% 58%', align: 'xMidYMid', lighting: 'ambient' }

describe('world content contract', () => {
  it('defines four authorities without treating a declaration as host permission', () => {
    expect(WORLD_AUTHORITIES).toEqual(['local-rule', 'external-observation', 'work-receipt', 'presentation'])
    for (const authority of WORLD_AUTHORITIES) expect(worldProvenanceSchema.parse({ ...provenance, authority }).authority).toBe(authority)
    expect(worldProvenanceSchema.safeParse({ ...provenance, authority: 'plugin-trusted' }).success).toBe(false)
    expect(worldProvenanceSchema.safeParse({ ...provenance, source: { ...provenance.source, path: 'private/path' } }).success).toBe(false)
  })

  it('accepts only the v2 world content manifest and strict language fields', () => {
    expectTypeOf(worldContentManifestSchema.parse(manifest)).toExtend<WorldContentManifest>()
    expectTypeOf(worldPlaceDefinitionSchema.parse(place)).toExtend<WorldPlaceDefinition>()
    for (const patch of [{ lca: 1 }, { version: '1.0' }, { uses: ['world', 'tools'] }, { uses: [] }, { dsh: {} }, { service: {} }, { entry: 'run.cjs' }, { content: { ...manifest.content, places: ['run.js'] } }]) {
      expect(worldContentManifestSchema.safeParse({ ...manifest, ...patch }).success, JSON.stringify(patch)).toBe(false)
    }
    expect(worldPlaceDefinitionSchema.safeParse({ ...place, name: { zh: '码头', script: 'alert(1)' } }).success).toBe(false)
    expect(worldPlaceDefinitionSchema.safeParse({ ...place, souvenirs: [{ id: 'acme.place.pier.shell', name: { zh: '贝壳' }, sketch: 'run-script' }] }).success).toBe(false)
  })

  it.each(['../place.json', 'a/../place.json', './place.json', 'a/./place.json', '/place.json', 'a//place.json', 'a\\place.json', 'C:place.json', '', 'a\0b.json'])(
    'rejects unsafe relative path %j', (path) => expect(worldRelativeFileSchema.safeParse(path).success).toBe(false),
  )

  it('keeps file assets reserved and mutually exclusive with builtin assets', () => {
    expectTypeOf(worldAssetsSchema.parse({ assets: [art] })).toExtend<WorldAssets>()
    const { builtin: ignoredBuiltin, ...fileAsset } = art
    expect(ignoredBuiltin).toBe('coast-day')
    expect(worldAssetsSchema.safeParse({ assets: [{ ...fileAsset, file: 'images/day.png' }] }).success).toBe(true)
    for (const invalid of [{ ...art, file: 'images/day.png' }, { ...fileAsset }, { ...art, sha256: 'bad' }, { ...art, focus: 'url(secret)' }, { ...art, focus: '100.1% 50%' }]) {
      expect(worldAssetsSchema.safeParse({ assets: [invalid] }).success).toBe(false)
    }
    expect(worldAssetsSchema.safeParse({ assets: [art, art] }).success).toBe(false)
  })

  it('bounds pack and souvenir namespaces without a registry lookup', () => {
    expect(placeBelongsToPack('acme.place.pier', 'acme.place.pier')).toBe(true)
    expect(placeBelongsToPack('acme.place.pier.east', 'acme.place.pier')).toBe(true)
    expect(placeBelongsToPack('acme.place.pier2', 'acme.place.pier')).toBe(false)
    expect(souvenirBelongsToPlace('acme.place.pier.shell', 'acme.place.pier')).toBe(true)
    expect(souvenirBelongsToPlace('acme.place.pier.', 'acme.place.pier')).toBe(false)
    expect(souvenirBelongsToPlace('acme.place.pier2.shell', 'acme.place.pier')).toBe(false)
    expect(worldPlaceIdSchema.safeParse('room').success).toBe(false)
  })
})

describe('world records and compatibility', () => {
  it('uses one alias table and leaves unknown IDs untouched for format-only parsing', () => {
    for (const [legacy, canonical] of Object.entries(LEGACY_WORLD_IDS.places)) expect(canonicalPlaceId(legacy)).toBe(canonical)
    for (const [legacy, canonical] of Object.entries(LEGACY_WORLD_IDS.souvenirs)) expect(canonicalSouvenirId(legacy)).toBe(canonical)
    expect(canonicalPlaceId('shore')).toBe('lca.place.coast')
    expect(canonicalPlaceId('acme.place.pier')).toBe('acme.place.pier')
    expect(canonicalPlaceId('room')).toBe('room')
    expect(canonicalPlaceId('toString')).toBe('toString')
  })

  it('accepts all frozen legacy records without mutating them or inventing provenance', () => {
    const original = JSON.stringify(legacyViews)
    for (const view of legacyViews) {
      const parsed = worldLifeInputSchema.parse(view)
      expectTypeOf(parsed).toExtend<WorldLifeInput>()
      expect(parsed).toEqual(view)
      expect(worldLifeStateSchema.safeParse(view).success).toBe(false)
    }
    expect(JSON.stringify(legacyViews)).toBe(original)
    expect(legacyViews.some((view) => view.outings.some((outing) => outing.status === 'cut_short'))).toBe(true)
    expect(legacyViews.some((view) => view.outings.some((outing) => outing.offline))).toBe(true)
  })

  it('accepts unknown canonical records, requires new provenance, and reserves room for location', () => {
    const state = { ...legacyViews[0], locationId: 'acme.place.pier', outings: [{ ...legacyViews[0].outings[0], ...provenance, place: 'acme.place.pier', item: 'acme.place.pier.shell' }], items: [{ ...legacyViews[0].items[0], ...provenance, place: 'acme.place.pier', kind: 'acme.place.pier.shell' }] }
    expectTypeOf(worldLifeStateSchema.parse(state)).toExtend<WorldLifeState>()
    expect(worldLifeStateSchema.safeParse({ ...state, locationId: 'room' }).success).toBe(true)
    expect(worldLifeStateSchema.safeParse({ ...state, outings: [{ ...state.outings[0], place: 'room' }] }).success).toBe(false)
    expect(worldLifeStateSchema.safeParse({ ...state, outings: [{ ...state.outings[0], item: 'shell' }] }).success).toBe(false)
    expect(worldLifeStateSchema.safeParse({ ...state, items: [{ ...state.items[0], source: undefined }] }).success).toBe(false)
    expect(worldLifeInputSchema.safeParse({ ...state, locationId: '../pier' }).success).toBe(false)
  })

  it('preserves eighteen pre-change art cases as renderer-independent golden data', () => {
    expect(baseline.arts).toHaveLength(18)
    expect(baseline.arts.filter((entry) => entry.art)).toHaveLength(6)
    for (const entry of baseline.arts) {
      if (!entry.art) continue
      const { place: oldPlace, ...projection } = entry.art
      expect(oldPlace).toBe(entry.place)
      expect(worldAwayArtSchema.parse(projection)).toEqual(projection)
    }
    expect(baseline.walks.days).toBe(1000)
    expect(baseline.walks.mapping).toEqual(['swing', 'coast'])
  })
})
