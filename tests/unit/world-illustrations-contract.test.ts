import { describe, expect, it } from 'vitest'
import { illustrationAttributionSchema, illustrationCommandSchema, illustrationPlateSchema, illustrationSceneSchema, keptIllustrationSchema } from '../../src/shared/world-illustrations'

const id = (key: string) => 'person:' + key.repeat(64)
const scene = {
  schemaVersion: 1, book: 'a'.repeat(64), worldId: 'local', packId: 'lca.place.library', packVersion: '1.0.0',
  visitId: 'visit-1', placeId: 'lca.place.library', occurrence: 'event', occurrenceId: 'event-1', atMs: 60,
  observer: 'taozi', subjects: [{ actorId: id('b'), appearanceHash: '0'.repeat(64) }],
}
describe('full illustration contract', () => {
  it('separates first-person view, identity, appearances and multi-subject composition', () => {
    const second = { actorId: id('c'), appearanceHash: '0'.repeat(64) }
    for (const subjects of [[], scene.subjects, [...scene.subjects, second]]) {
      expect(illustrationSceneSchema.parse({ ...scene, subjects })).toEqual({ ...scene, subjects })
    }
    const swapped = { ...scene, observer: id('b'), subjects: [{ actorId: 'taozi', appearanceHash: '1'.repeat(64) }] }
    expect(illustrationSceneSchema.parse(swapped)).toEqual(swapped)
    for (const bad of [{ observer: 'user' }, { observer: '晴汐' }, { subjects: [...scene.subjects, ...scene.subjects] },
      { subjects: [{ actorId: 'user', appearanceHash: '1'.repeat(64) }] }, { prompt: 'private draft' }]) {
      expect(illustrationSceneSchema.safeParse({ ...scene, ...bad }).success).toBe(false)
    }
  })
  it('has no pathname, publication, server selection or automatic approval command', () => {
    const decision = { type: 'illustration.decide', action: 'keep', viewToken: 'illustration:test' }
    expect(illustrationCommandSchema.parse(decision)).toEqual(decision)
    for (const bad of [{ action: 'publish' }, { file: '/image.png' }, { url: 'http://localhost' }, { action: 'draw' }]) {
      expect(illustrationCommandSchema.safeParse({ ...decision, ...bad }).success).toBe(false)
    }
    expect(keptIllustrationSchema.safeParse({ scene, hidden: false }).success).toBe(false)
  })
  it('supports versioned RC1 attribution and mock/local sources while keeping legacy plates unchanged', () => {
    const base = {
      id: '4f8a9813-af47-43a7-82d3-d7286665687d', previousId: null, scene, createdAtMs: 100,
      intentHash: 'a'.repeat(64), source: 'simulator' as const, release: 'V1',
      originalHash: 'b'.repeat(64), sha256: 'c'.repeat(64), bytes: 69, width: 1, height: 1,
    }
    expect(illustrationPlateSchema.parse(base)).toEqual(base)
    const attribution = illustrationAttributionSchema.parse({
      version: 1, branchId: 'main', slotId: 'slot-library', sceneId: 'library-aisle',
      sceneRevision: 3, intentGen: 1, placement: 'historical-late', lateReason: 'revision-superseded',
      perspective: 'first_person',
    })
    expect(illustrationPlateSchema.parse({ ...base, source: 'atelier-local', attribution }).attribution).toEqual(attribution)
  })
})
