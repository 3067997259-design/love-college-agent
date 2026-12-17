import { z } from 'zod'
import { extensionHashSchema as hash, extensionIdSchema as id, extensionTimeSchema as time } from './extension-contract'
import { illustrationActorSchema as actor, illustrationSceneSchema } from './world-illustrations'
import { worldIdSchema } from './world-schema'

// Private, bounded host inputs. They never extend the renderer's order command,
// the V01 archive or a model prompt. An origin alone is not an observation.
const origin = illustrationSceneSchema.omit({ observer: true, subjects: true })
const positive = z.number().int().positive()
const name = z.string().min(1).max(80).refine(s => s === s.trim() && !/[\p{C}\p{Zl}\p{Zp}]/u.test(s))
const participants = z.array(actor).max(32).refine(ids => new Set(ids).size === ids.length)
const identity = z.strictObject({ actorId: actor, label: name, revision: positive, appearanceHash: hash })
const figure = identity.extend({
  position: z.enum(['between-shelves', 'aisle', 'window', 'table-left', 'table-right', 'path', 'left', 'right']),
  action: z.enum(['reach-for-book', 'hold-book', 'turn-around', 'wait', 'walk', 'receive-book', 'hand-book']),
  outfit: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/).optional(),
})
const setting = z.strictObject({
  kind: z.enum(['coast', 'library', 'bookstore', 'window-desk', 'other']),
  time: z.enum(['morning', 'afternoon', 'evening', 'night']).nullable(),
})
const bookmark = z.strictObject({
  kind: z.literal('round-hole-bookmark'), objectId: id, appearanceHash: hash, revision: positive,
  side: z.enum(['left', 'right']), corner: z.enum(['flat', 'lower-right-fold']),
})
const emotion = z.strictObject({
  owner: actor, feeling: z.enum(['unexpected-reunion', 'at-ease']),
  source: z.enum(['gesture', 'disclosed', 'unspoken']), atEvent: id,
})
const view = z.strictObject({
  observer: actor.nullable(), visible: participants,
  framing: z.enum(['landscape', 'eye-level', 'tabletop', 'third-person']),
  emotion: emotion.nullable(), object: bookmark.nullable(),
})
export const visualSourceSchema = z.strictObject({
  origin, revision: positive, sequence: positive, environment: setting,
  cast: z.array(figure).max(33), views: z.array(view).min(1).max(34),
})
const pair = z.tuple([actor, actor]).refine(([a, b]) => a !== b)
export const visualContactSchema = z.strictObject({
  book: hash, worldId: worldIdSchema, eventId: id, atMs: time, sequence: positive, pair,
  // null is a witnessed first meeting. Missing history never establishes a first meeting.
  previous: z.union([z.null(), z.strictObject({ eventId: id }), z.literal('unknown')]),
})
export const visualSnapshotSchema = z.strictObject({
  version: z.literal('lca.visual-scene/1'),
  scene: illustrationSceneSchema, revision: positive, sequence: positive,
  environment: setting, framing: view.shape.framing,
  observer: identity.nullable(), figures: z.array(figure).max(32),
  emotion: emotion.nullable(), object: bookmark.nullable(),
  relations: z.array(z.strictObject({ pair, encounter: positive.nullable(), evidence: hash.nullable() })).max(528),
})
export type VisualSource = z.infer<typeof visualSourceSchema>
export type VisualContact = z.infer<typeof visualContactSchema>
export type VisualSnapshot = z.infer<typeof visualSnapshotSchema>
export type VisualActor = z.infer<typeof actor>
export type VisualOrigin = z.infer<typeof origin>

export const visualLimitation = z.enum(['source', 'capability', 'place', 'framing', 'subjects', 'action', 'object',
  'observer', 'reference', 'ambiguous', 'permission', 'emotion', 'relationship', 'context', 'protocol'])
export type VisualLimitation = z.infer<typeof visualLimitation>

// A host-side description of one pre-reviewed synthetic workflow. No discovery,
// credentials, paths, arbitrary template, prompt or URL are accepted here.
export const renderProtocol = z.enum(['2.0.0-local.1', '2.1.0-model.1'])
export type RenderProtocol = z.infer<typeof renderProtocol>
export const visualField = z.enum(['place', 'observer', 'subject', 'encounter', 'time', 'emotion'])
export const visualWorkflowSchema = z.strictObject({
  protocol: renderProtocol, workflow: z.literal('lca-scene'),
  template: z.enum(['coast-empty', 'library-portrait', 'bookmark-study']),
  fields: z.array(visualField).max(6).refine(keys => new Set(keys).size === keys.length),
  references: z.array(z.strictObject({
    alias: name, actorId: actor, appearanceHash: hash, referenceHash: hash,
  })).max(64),
})
export const visualDisclosureSchema = z.strictObject({
  sceneHash: hash, workflowHash: hash, book: hash, allowEmotion: z.boolean(),
  actors: z.array(z.strictObject({
    actorId: actor, alias: name, referenceHash: hash.nullable(),
  })).max(33),
})
export type VisualWorkflow = z.infer<typeof visualWorkflowSchema>
export type VisualDisclosure = z.infer<typeof visualDisclosureSchema>
