import { describe, expect, it } from 'vitest'
import { visualContactSchema, visualDisclosureSchema, visualSourceSchema, visualWorkflowSchema } from '../../src/shared/visual-scene'
import { visualLabCommandSchema } from '../../src/shared/visual-lab'
import { illustrationSceneSchema } from '../../src/shared/world-illustrations'

const book = 'a'.repeat(64), guest = 'person:' + 'b'.repeat(64)
const origin = { schemaVersion: 1, book, worldId: 'local', packId: 'lca.place.library', packVersion: '1.0.0',
  placeId: 'lca.place.library', visitId: 'test-1', occurrenceId: 'event-01', occurrence: 'event', atMs: 500 }
const pair = { book, worldId: 'local', pair: ['taozi', guest], eventId: 'event-01', atMs: 500, sequence: 2, previous: null }
const view = { observer: 'taozi', visible: [guest], framing: 'eye-level', emotion: null, object: null }
const source = { origin, sequence: 2, revision: 1, cast: [], views: [view], environment: { kind: 'library', time: null } }

describe('V03 private scene data is distinct from the archive and the book command', () => {
  it('restricts identities, provenance, references and unobserved text at the boundary', () => {
    expect(visualSourceSchema.parse(source)).toEqual(source)
    for (const field of [{ observer: 'user' }, { visible: [guest, guest] }, { visible: ['桃子'] },
      { mood: 'private notes' }, { framing: 'paint this' }]) {
      expect(visualSourceSchema.safeParse({ ...source, views: [{ ...view, ...field }] }).success).toBe(false)
    }
    expect(visualContactSchema.parse(pair)).toEqual(pair)
    expect(visualContactSchema.safeParse({ ...pair, pair: [guest, guest] }).success).toBe(false)
    expect(visualContactSchema.safeParse({ ...pair, previous: undefined }).success).toBe(false)
    expect(visualContactSchema.safeParse({ ...pair, previous: 'unknown' }).success).toBe(true)
  })
  it('requires a specific profile without endpoint, wildcard or caller-owned prompt', () => {
    const workflow = { workflow: 'lca-scene', template: 'coast-empty', protocol: '2.0.0-local.1', fields: ['place'], references: [] }
    const disclosure = { sceneHash: book, workflowHash: book, book, allowEmotion: false, actors: [] }
    expect(visualWorkflowSchema.parse(workflow)).toEqual(workflow)
    expect(visualDisclosureSchema.parse(disclosure)).toEqual(disclosure)
    for (const extra of [{ key: 'x' }, { url: 'http://localhost' }, { prompt: 'send' }, { context_ref: 'x' }]) {
      expect(visualWorkflowSchema.safeParse({ ...workflow, ...extra }).success).toBe(false)
      expect(visualDisclosureSchema.safeParse({ ...disclosure, ...extra }).success).toBe(false)
    }
    for (const fields of [['place', 'place'], ['*'], ['event_id']]) {
      expect(visualWorkflowSchema.safeParse({ ...workflow, fields }).success).toBe(false)
    }
  })
  it('leaves existing saved pages and the narrow submit command unchanged', () => {
    const scene = { ...origin, subjects: [], observer: null }
    const command = { type: 'developer.visual.order', operationId: '4f8a9813-af47-43a7-82d3-d7286665687d', action: 'submit' }
    expect(visualLabCommandSchema.parse(command)).toEqual(command)
    expect(illustrationSceneSchema.parse(scene)).toEqual(scene)
    for (const extra of [{ source }, { disclosure: true }, { template: 'library-portrait' }, { speaker: guest }]) {
      expect(visualLabCommandSchema.safeParse({ ...command, ...extra }).success).toBe(false)
      expect(illustrationSceneSchema.safeParse({ ...scene, ...extra }).success).toBe(false)
    }
  })
})
