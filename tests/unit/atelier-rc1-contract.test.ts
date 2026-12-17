import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  RC1_EDITION, RC1_PROTOCOL, RC1_SCHEMA, RC1_WORKFLOW,
  rc1CapabilitiesSchema, rc1JobSchema, rc1SceneRequestSchema, visualRc1MappingSchema, visualSlotIdentitySchema,
} from '../../src/shared/atelier-rc1'
import { visualSourceSchema } from '../../src/shared/visual-scene'

const rc1Dir = join(import.meta.dirname, '../../scripts/fixtures/atelier-rc1')
const fixtures = JSON.parse(readFileSync(join(rc1Dir, 'fixtures.json'), 'utf8'))

describe('Atelier RC1 shared contract schemas', () => {
  it('accepts frozen RC1 capabilities, orders, sequence jobs and alternative terminals', () => {
    expect(fixtures.edition).toBe(RC1_EDITION)
    expect(rc1CapabilitiesSchema.parse(fixtures.capabilities)).toMatchObject({
      protocol: RC1_PROTOCOL, workflow: RC1_WORKFLOW,
    })
    for (const key of ['aisle', 'duo', 'empty'] as const) {
      expect(rc1SceneRequestSchema.parse(fixtures.orders[key])).toEqual(fixtures.orders[key])
    }
    for (const step of fixtures.sequence.slice(0, 3)) {
      expect(rc1JobSchema.parse(step.body)).toMatchObject({ schema: RC1_SCHEMA, id: step.body.id })
    }
    for (const terminal of fixtures.alternativeTerminal) {
      expect(rc1JobSchema.parse(terminal)).toMatchObject({ schema: RC1_SCHEMA, state: terminal.state })
    }
  })

  it('rejects extra top-level and nested keys, observer visibility conflicts and invalid ids', () => {
    const aisle = fixtures.orders.aisle
    expect(rc1SceneRequestSchema.safeParse({ ...aisle, context: {} }).success).toBe(false)
    expect(rc1SceneRequestSchema.safeParse({ ...aisle, model: 'no' }).success).toBe(false)
    expect(rc1SceneRequestSchema.safeParse({ ...aisle, scene: { ...aisle.scene, extra: 'no' } }).success).toBe(false)
    expect(rc1SceneRequestSchema.safeParse({ ...aisle, camera: { perspective: 'first_person', observer: 'absent' } }).success).toBe(false)
    expect(rc1SceneRequestSchema.safeParse({
      ...aisle,
      characters: [{ id: 'taozi', visible: true }, aisle.characters[1]],
    }).success).toBe(false)
    expect(rc1SceneRequestSchema.safeParse({
      ...fixtures.orders.duo,
      camera: { perspective: 'third_person', observer: 'taozi' },
    }).success).toBe(false)
  })

  it('validates local slot identity, mapping and third-person visual source extensions', () => {
    const book = 'a'.repeat(64)
    expect(visualSlotIdentitySchema.parse({
      book, worldId: 'demo', branchId: 'main', slotId: 'slot-library',
      eventId: 'evt-02', sceneId: 'library-aisle', revision: 3, intentGen: 1,
    })).toBeTruthy()
    expect(visualRc1MappingSchema.parse({
      book, worldId: 'demo', branchId: 'main', eventId: 'evt-03', sceneId: 'library-aisle',
      slotId: 'slot-library', placeId: 'library',
      actors: [
        { actorId: 'taozi', publicId: 'taozi', displayName: '桃子' },
        { actorId: 'person:' + 'b'.repeat(64), publicId: 'qingxi', displayName: '晴汐', outfitId: 'summer' },
      ],
    })).toBeTruthy()
    expect(visualSourceSchema.parse({
      origin: {
        schemaVersion: 1, book, worldId: 'local', packId: 'lca.place.library', packVersion: '1.0.0',
        placeId: 'lca.place.library', visitId: 'visit-evt-03', occurrence: 'event', occurrenceId: 'evt-03', atMs: 100,
      },
      revision: 4, sequence: 6, environment: { kind: 'library', time: 'afternoon' },
      cast: [
        { actorId: 'taozi', label: '桃子', revision: 1, appearanceHash: book, position: 'left', action: 'receive-book' },
        { actorId: 'person:' + 'b'.repeat(64), label: '晴汐', revision: 1, appearanceHash: book, position: 'right', action: 'hand-book', outfit: 'summer' },
      ],
      views: [{ observer: null, visible: ['taozi', 'person:' + 'b'.repeat(64)], framing: 'third-person', emotion: null, object: null }],
    })).toBeTruthy()
  })
})
