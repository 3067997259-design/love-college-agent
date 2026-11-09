import { z } from 'zod'
import { GIFT_OBJECT_IDS } from './state'
import { LEGACY_WORLD_IDS, WORLD_AUTHORITIES } from './world'

export const worldPackIdSchema = z.string().regex(/^[a-z][a-z0-9.-]{0,63}$/)
export const worldVersionSchema = z.string().regex(/^\d+\.\d+\.\d+$/)
export const worldIdSchema = worldPackIdSchema
/** Format only: never query the registry while parsing a journal or a save. */
export const worldPlaceIdSchema = z.string().regex(/^[a-z][a-z0-9.-]{0,191}$/).refine((id) => id !== 'room')
export const worldSouvenirIdSchema = z.string().regex(/^[a-z][a-z0-9.-]{0,255}$/)
const canonicalPlaceSchema = worldPlaceIdSchema.refine((id) => !Object.hasOwn(LEGACY_WORLD_IDS.places, id))
const canonicalSouvenirSchema = worldSouvenirIdSchema.refine((id) => !Object.hasOwn(LEGACY_WORLD_IDS.souvenirs, id))
export const worldRelativeFileSchema = z.string().min(1).max(160).refine((value) =>
  !value.includes('\\') && !value.startsWith('/') && !value.includes(':')
  && [...value].every((char) => char.charCodeAt(0) > 31 && char.charCodeAt(0) !== 127)
  && value.split('/').every((part) => part !== '..' && part !== '.' && part !== ''))
const jsonFile = worldRelativeFileSchema.refine((value) => value.endsWith('.json'))
const assetId = z.string().regex(/^[a-z][a-z0-9.-]{0,63}$/)
const short = z.string().min(1).max(120).refine((value) => [...value].every((char) => char.charCodeAt(0) > 31 && char.charCodeAt(0) !== 127))
const name = z.strictObject({ zh: short })
const note = z.strictObject({ zh: z.string().min(1).max(1000) })
const unique = <T extends { id: string }>(values: T[]) => new Set(values.map((value) => value.id)).size === values.length

export const worldContentManifestSchema = z.strictObject({
  lca: z.literal(2), id: worldPackIdSchema, version: worldVersionSchema, uses: z.tuple([z.literal('world')]),
  content: z.strictObject({ places: z.array(jsonFile).min(1).max(32).refine((paths) => new Set(paths).size === paths.length), assets: jsonFile }),
})
export const worldPlaceDefinitionSchema = z.strictObject({
  id: canonicalPlaceSchema, name, note, walk: z.boolean(),
  art: z.strictObject({ day: assetId, evening: assetId, night: assetId }).optional(),
  souvenirs: z.array(z.strictObject({ id: canonicalSouvenirSchema, name, sketch: z.enum(GIFT_OBJECT_IDS) })).max(64).refine(unique),
})
export const worldAwayArtSchema = z.strictObject({
  key: assetId,
  focus: z.string().max(40).refine((value) => /^\d+(?:\.\d+)?% \d+(?:\.\d+)?%$/.test(value)
    && value.split(' ').every((part) => Number(part.slice(0, -1)) <= 100)),
  align: z.enum(['xMidYMid', 'xMaxYMid', 'xMinYMid']), lighting: z.enum(['ambient', 'baked-night']),
})
const assetShape = {
  ...worldAwayArtSchema.omit({ key: true }).shape,
  id: assetId, sha256: z.string().regex(/^[a-f0-9]{64}$/),
}
/** file is a reserved contract; the 0A registry rejects it as unsupported. */
export const worldAssetSchema = z.union([
  z.strictObject({ ...assetShape, builtin: assetId }),
  z.strictObject({ ...assetShape, file: worldRelativeFileSchema }),
])
export const worldAssetsSchema = z.strictObject({ assets: z.array(worldAssetSchema).max(256).refine(unique) })
export function placeBelongsToPack(placeId: string, packId: string): boolean {
  return placeId === packId || placeId.startsWith(packId + '.')
}
export function souvenirBelongsToPlace(souvenirId: string, placeId: string): boolean {
  return souvenirId.startsWith(placeId + '.') && souvenirId.length > placeId.length + 1
}

export const worldPackSourceSchema = z.strictObject({ kind: z.literal('pack'), packId: worldPackIdSchema, packVersion: worldVersionSchema })
export const worldProvenanceSchema = z.strictObject({
  worldId: worldIdSchema, authority: z.enum(WORLD_AUTHORITIES), source: worldPackSourceSchema,
})
const atMs = z.number().int().nonnegative()
const outingFields = {
  id: z.string().max(100), startsAtMs: atMs, returnsAtMs: atMs, acquiredAtMs: atMs,
  status: z.enum(['proposed', 'away', 'returned', 'cut_short', 'cancelled']), settledAtMs: atMs.nullable(), offline: z.boolean(),
}
const itemFields = {
  id: z.string().max(128), outingId: z.string().max(100), dayKey: z.iso.date(), acquiredAtMs: atMs, display: z.enum(['desk', 'drawer']),
}
export const worldOutingRecordSchema = z.strictObject({
  ...outingFields, ...worldProvenanceSchema.shape, place: canonicalPlaceSchema, item: canonicalSouvenirSchema.nullable(),
})
export const worldItemRecordSchema = z.strictObject({
  ...itemFields, ...worldProvenanceSchema.shape, place: canonicalPlaceSchema, kind: canonicalSouvenirSchema,
})
export const worldOutingInputSchema = z.strictObject({
  ...outingFields, ...worldProvenanceSchema.partial().shape, place: worldPlaceIdSchema, item: worldSouvenirIdSchema.nullable(),
})
export const worldItemInputSchema = z.strictObject({
  ...itemFields, ...worldProvenanceSchema.partial().shape, place: worldPlaceIdSchema, kind: worldSouvenirIdSchema,
})
const lifeFields = {
  dayKey: z.iso.date(), userSchedule: z.enum(['auto', 'work', 'rest']), settledUntilMs: atMs,
  agenda: z.array(z.strictObject({ kind: z.enum(['read', 'write', 'walk']), atMs, state: z.enum(['planned', 'settled', 'skipped']) })).max(5),
}
export const worldLifeInputSchema = z.strictObject({
  ...lifeFields, locationId: z.union([z.literal('room'), worldPlaceIdSchema]),
  outings: z.array(worldOutingInputSchema).max(500), items: z.array(worldItemInputSchema).max(500),
})
export const worldLifeStateSchema = z.strictObject({
  ...lifeFields, locationId: z.union([z.literal('room'), canonicalPlaceSchema]),
  outings: z.array(worldOutingRecordSchema).max(500), items: z.array(worldItemRecordSchema).max(500),
})
