import { describe, expect, it } from 'vitest'
import { illustrationCommandSchema, illustrationSceneSchema, keptIllustrationSchema } from '../../src/shared/world-illustrations'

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
})
