import { z } from 'zod'
import { extensionHashSchema as hash, extensionIdSchema, extensionTimeSchema as time } from './extension-contract'
import { worldIdSchema, worldPackIdSchema, worldPlaceIdSchema, worldVersionSchema } from './world-schema'
import { MAX_ILLUSTRATIONS, MAX_ILLUSTRATION_BYTES } from './world-illustration-limits'

export { ILLUSTRATION_PAGE_SIZE, MAX_ILLUSTRATIONS, MAX_ILLUSTRATION_BYTES } from './world-illustration-limits'

export const illustrationActorSchema = z.union([z.literal('taozi'), z.string().regex(/^person:[0-9a-f]{64}$/)])

/** A point of view is not a visible face. A book-external writer has no body in the scene. */
export const illustrationSceneSchema = z.strictObject({
  schemaVersion: z.literal(1),
  book: hash,
  worldId: worldIdSchema,
  packId: worldPackIdSchema,
  packVersion: worldVersionSchema,
  visitId: extensionIdSchema,
  placeId: worldPlaceIdSchema,
  occurrence: z.enum(['event', 'detail']),
  occurrenceId: extensionIdSchema,
  atMs: time,
  observer: illustrationActorSchema.nullable(),
  subjects: z.array(z.strictObject({ actorId: illustrationActorSchema, appearanceHash: hash })).max(32)
    .refine(rows => new Set(rows.map(row => row.actorId)).size === rows.length, 'duplicate-actor'),
})
export type IllustrationScene = z.infer<typeof illustrationSceneSchema>

export const illustrationAttributionSchema = z.strictObject({
  version: z.literal(1),
  branchId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/),
  slotId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/),
  sceneId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/),
  sceneRevision: z.number().int().positive(),
  intentGen: z.number().int().positive(),
  placement: z.enum(['current-candidate', 'historical-late']),
  lateReason: z.enum(['event-advanced', 'revision-superseded', 'intent-replaced']).optional(),
  perspective: z.enum(['first_person', 'third_person']),
})
export type IllustrationAttribution = z.infer<typeof illustrationAttributionSchema>

/** Only this snapshot of the accepted drawing travels with the book. No service handle or prompt. */
export const illustrationPlateSchema = z.strictObject({
  id: z.uuid(),
  previousId: z.uuid().nullable(),
  scene: illustrationSceneSchema,
  createdAtMs: time,
  intentHash: hash,
  source: z.enum(['fixture', 'simulator', 'atelier-mock', 'atelier-local', 'atelier-external']),
  release: z.string().regex(/^V[1-9][0-9]{0,15}$/),
  originalHash: hash,
  sha256: hash,
  bytes: z.number().int().positive().max(MAX_ILLUSTRATION_BYTES),
  width: z.number().int().positive().max(4096),
  height: z.number().int().positive().max(4096),
  attribution: illustrationAttributionSchema.optional(),
})
export type IllustrationPlate = z.infer<typeof illustrationPlateSchema>

export const keptIllustrationSchema = z.strictObject({
  plate: illustrationPlateSchema,
  decision: z.strictObject({ kind: z.literal('keep-for-book'), atMs: time, plateHash: hash }),
  hidden: z.boolean(),
})
export type KeptIllustration = z.infer<typeof keptIllustrationSchema>

/** Only book clients can use these revocable tokens, over the existing chunked artifact reader. */
export interface IllustrationCard {
  id: string
  title: string
  dayKey: string
  width: number
  height: number
  release: string
  status: 'candidate' | 'selected' | 'previous'
  historical: boolean
  hidden: boolean
  viewToken: string
  source?: IllustrationPlate['source']
  placement?: IllustrationAttribution['placement']
  lateReason?: IllustrationAttribution['lateReason']
  perspective?: IllustrationAttribution['perspective']
  branchId?: string
  slotId?: string
  sceneId?: string
  sceneRevision?: number
  intentGen?: number
}
export interface IllustrationAlbumView {
  page: number
  pages: number
  total: number
  cards: readonly IllustrationCard[]
}
export const illustrationCommandSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('illustration.page'), page: z.number().int().min(0).max(MAX_ILLUSTRATIONS - 1) }),
  z.strictObject({
    type: z.literal('illustration.decide'),
    viewToken: extensionIdSchema,
    action: z.enum(['keep', 'reject', 'hide', 'show', 'withdraw']),
  }),
])
export type IllustrationCommand = z.infer<typeof illustrationCommandSchema>
