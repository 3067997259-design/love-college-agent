import { z } from 'zod'
import {
  CONTENT_PACK_MAX_DIMENSION,
  CONTENT_PACK_MAX_RASTER_BYTES,
  CONTENT_PACK_MAX_VIDEO_BYTES,
  contentMediaUrlSchema,
  contentPackDependencySchema,
  contentPackHostApiSchema,
  contentPackRasterMimeSchema,
  contentPackRetentionSchema,
} from './content-packs'
import { GIFT_OBJECT_IDS } from './state'
import { canonicalSouvenirId, LEGACY_WORLD_IDS, WORLD_AUTHORITIES } from './world'
import { WORLD_DECISION_REASONS } from './world-visits'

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
  content: z.strictObject({ places: z.array(jsonFile).min(1).max(32).refine((paths) => new Set(paths).size === paths.length), assets: jsonFile, animations: jsonFile.optional() }),
  name: name.optional(),
  description: z.strictObject({
    zh: z.string().trim().min(1).max(240).refine((value) => [...value].every((char) => char.charCodeAt(0) > 31 && char.charCodeAt(0) !== 127)),
  }).optional(),
  hostApi: contentPackHostApiSchema.optional(),
  dependencies: z.array(contentPackDependencySchema).max(32).refine((rows) => new Set(rows.map((row) => row.id)).size === rows.length, 'duplicate-dependency').optional(),
  retention: contentPackRetentionSchema.optional(),
}).refine((manifest) => !manifest.dependencies?.some((dep) => dep.id === manifest.id), 'self-dependency')
const templateId = canonicalSouvenirSchema
const poolEntry = { id: templateId, weight: z.number().int().min(1).max(100), cooldownVisits: z.number().int().min(0).max(30) }
const daypart = z.enum(['morning', 'day', 'evening', 'night'])
const distinctIds = z.array(templateId).max(64).refine((ids) => new Set(ids).size === ids.length)
export const worldPlaceContentSchema = z.strictObject({
  schemaVersion: z.literal(1),
  details: z.array(z.strictObject({ ...poolEntry, text: note })).max(32).refine(unique),
  events: z.array(z.strictObject({ ...poolEntry, text: note, detailIds: distinctIds, dayparts: z.array(daypart).max(4).refine((ids) => new Set(ids).size === ids.length), souvenirId: canonicalSouvenirSchema.nullable() })).max(64).refine(unique),
  souvenirs: z.array(z.strictObject({ id: canonicalSouvenirSchema, name, appearances: z.array(note).min(1).max(16) })).max(64).refine(unique),
}).superRefine((content, ctx) => {
  const details = new Set(content.details.map((entry) => entry.id)), souvenirs = new Set(content.souvenirs.map((entry) => entry.id))
  for (const event of content.events) if (event.detailIds.some((id) => !details.has(id)) || (event.souvenirId !== null && !souvenirs.has(event.souvenirId))) ctx.addIssue({ code: 'custom', message: 'unresolved-content-reference' })
  const ids = [...content.details, ...content.events, ...content.souvenirs].map((entry) => entry.id)
  if (new Set(ids).size !== ids.length) ctx.addIssue({ code: 'custom', message: 'duplicate-content-id' })
})
export const worldPlaceDefinitionSchema = z.strictObject({
  id: canonicalPlaceSchema, name, note, walk: z.boolean(),
  art: z.strictObject({ day: assetId, evening: assetId, night: assetId }).optional(),
  souvenirs: z.array(z.strictObject({
    id: canonicalSouvenirSchema, name, art: canonicalSouvenirSchema.optional(),
    sketch: z.enum(GIFT_OBJECT_IDS), reading: z.literal('bind-local-text').optional(),
  })).max(64).refine(unique),
  content: worldPlaceContentSchema.optional(),
}).refine((place) => (!place.content || [...place.content.details, ...place.content.events, ...place.content.souvenirs].every((entry) => souvenirBelongsToPlace(entry.id, place.id)))
  && place.souvenirs.every((souvenir) => souvenir.art === undefined || souvenirBelongsToPlace(souvenir.art, place.id)), 'invalid-content-namespace')
export const worldAwayArtSchema = z.strictObject({
  key: assetId,
  focus: z.string().max(40).refine((value) => /^\d+(?:\.\d+)?% \d+(?:\.\d+)?%$/.test(value)
    && value.split(' ').every((part) => Number(part.slice(0, -1)) <= 100)),
  align: z.enum(['xMidYMid', 'xMaxYMid', 'xMinYMid']), lighting: z.enum(['ambient', 'baked-night']),
  mediaUrl: contentMediaUrlSchema.optional(),
})
const assetShape = {
  ...worldAwayArtSchema.omit({ key: true, mediaUrl: true }).shape,
  id: assetId, sha256: z.string().regex(/^[a-f0-9]{64}$/),
}
/** builtin assets are bundled in the app; file assets come from verified installed content packs. */
export const worldAssetSchema = z.union([
  z.strictObject({ ...assetShape, builtin: assetId }),
  z.strictObject({
    ...assetShape,
    file: worldRelativeFileSchema,
    mime: contentPackRasterMimeSchema.optional(),
    bytes: z.number().int().positive().max(CONTENT_PACK_MAX_RASTER_BYTES).optional(),
    width: z.number().int().min(1).max(CONTENT_PACK_MAX_DIMENSION).optional(),
    height: z.number().int().min(1).max(CONTENT_PACK_MAX_DIMENSION).optional(),
  }).refine(
    (asset) => !asset.mime
      || (asset.mime === 'image/png' && asset.file.endsWith('.png'))
      || (asset.mime === 'image/webp' && asset.file.endsWith('.webp')),
    'asset-mime-extension-mismatch',
  ),
])
export const worldSouvenirAssetSchema = z.strictObject({
  id: canonicalSouvenirSchema,
  file: worldRelativeFileSchema,
  mime: z.enum(['image/png', 'image/webp']),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  bytes: z.number().int().positive().max(CONTENT_PACK_MAX_RASTER_BYTES).optional(),
  width: z.number().int().min(1).max(2048),
  height: z.number().int().min(1).max(2048),
}).refine((asset) => (asset.mime === 'image/png' && asset.file.endsWith('.png'))
  || (asset.mime === 'image/webp' && asset.file.endsWith('.webp')), 'asset-mime-extension-mismatch')
const animationLayerShape = {
  id: assetId,
  mime: z.enum(['image/png', 'image/webp', 'video/webm']),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  width: z.number().int().min(1).max(8192),
  height: z.number().int().min(1).max(8192),
}
const matchesAnimationExtension = (mime: string, file: string) =>
  (mime === 'image/png' && file.endsWith('.png'))
  || (mime === 'image/webp' && file.endsWith('.webp'))
  || (mime === 'video/webm' && file.endsWith('.webm'))
export const worldAnimationLayerAssetSchema = z.union([
  z.strictObject({ ...animationLayerShape, builtin: assetId }),
  z.strictObject({
    ...animationLayerShape,
    file: worldRelativeFileSchema,
    bytes: z.number().int().positive().max(CONTENT_PACK_MAX_RASTER_BYTES).optional(),
  })
    .refine((asset) => matchesAnimationExtension(asset.mime, asset.file), 'asset-mime-extension-mismatch')
    .refine((asset) => asset.bytes === undefined || asset.mime !== 'video/webm' || asset.bytes <= CONTENT_PACK_MAX_VIDEO_BYTES, 'asset-too-large'),
])
export const worldAssetsSchema = z.strictObject({
  assets: z.array(worldAssetSchema).max(256).refine(unique),
  souvenirs: z.array(worldSouvenirAssetSchema).max(256).refine(unique).optional(),
  animationLayers: z.array(worldAnimationLayerAssetSchema).max(128).refine(unique).optional(),
})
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
const occurrenceId = z.string().min(1).max(200)
const reason = z.enum(WORLD_DECISION_REASONS)
const actorId = z.union([z.literal('user'), z.literal('taozi'), z.templateLiteral(['person:', z.string().regex(/^[a-f0-9]{64}$/)])])
const intent = z.strictObject({
  schemaVersion: z.literal(1), actorId, participantIds: z.array(actorId).min(1).max(16),
  purpose: z.enum(['walk', 'explore', 'visit']), causeId: occurrenceId.optional(),
}).refine(i => i.participantIds.includes('taozi') && new Set(i.participantIds).size === i.participantIds.length)
const attendance = z.strictObject({
  actorId, arrival: z.enum(['departure', 'join']), joinedAtMs: atMs, leftAtMs: atMs.nullable(),
  end: z.enum(['leave', 'return', 'disconnect', 'interrupted']).nullable(),
  witnessedIds: z.array(occurrenceId).max(96),
}).refine(row => row.actorId !== 'taozi' && (row.leftAtMs === null) === (row.end === null)
  && (row.leftAtMs === null || row.joinedAtMs <= row.leftAtMs) && new Set(row.witnessedIds).size === row.witnessedIds.length)
const decisionBase = {
  ...worldProvenanceSchema.shape, schemaVersion: z.literal(1), id: occurrenceId, ruleVersion: worldVersionSchema,
  dayKey: z.iso.date(), decidedAtMs: atMs, reason, explanation: short,
  invitation: z.strictObject({ id: occurrenceId, requestedAtMs: atMs, requestedPlaceId: canonicalPlaceSchema.nullable() }).nullable(),
  intent: intent.optional(),
}
export const worldVisitDecisionSchema = z.discriminatedUnion('outcome', [
  z.strictObject({ ...decisionBase, outcome: z.literal('accepted'), plan: z.strictObject({ outingId: occurrenceId, placeId: canonicalPlaceSchema, notBeforeMs: atMs, expiresAtMs: atMs }), suggestedAtMs: z.null() }),
  z.strictObject({ ...decisionBase, outcome: z.literal('declined'), plan: z.null(), suggestedAtMs: z.null() }),
  z.strictObject({ ...decisionBase, outcome: z.literal('rescheduled'), plan: z.null(), suggestedAtMs: atMs }),
]).refine((decision) => (!decision.invitation || decision.invitation.requestedAtMs <= decision.decidedAtMs)
  && (decision.outcome !== 'accepted' || (decision.plan.notBeforeMs >= decision.decidedAtMs && decision.plan.expiresAtMs > decision.plan.notBeforeMs))
  && (decision.outcome !== 'rescheduled' || decision.suggestedAtMs > decision.decidedAtMs), 'invalid-decision-time')
const fact = { id: occurrenceId, templateId, atMs, text: note.shape.zh }
const factIds = z.array(occurrenceId).max(32).refine((ids) => new Set(ids).size === ids.length)
const contact = z.strictObject({
  schemaVersion: z.literal(1), role: z.enum(['keeper', 'visitor']),
  exchange: z.enum(['invitation', 'guidance', 'friendship']).optional(),
  firstEventId: occurrenceId, previousEventId: occurrenceId.nullable(), label: short, text: short,
}).refine(c => !c.exchange || (c.role === 'visitor' && !!c.previousEventId))
const choice = z.strictObject({
  schemaVersion: z.literal(1), kind: z.enum(['exhibit', 'leaves', 'compare', 'buds']),
  causeEventId: occurrenceId, reason: short,
})
const finding = z.strictObject({
  kind: z.enum(['guided', 'solo', 'curious', 'rest', 'friends', 'apart', 'buds']), text: short,
})
const contacts = z.array(contact).min(1).max(2).refine(rows => new Set(rows.map(row => row.role)).size === rows.length)
const selectedSouvenir = z.strictObject({ templateId: canonicalSouvenirSchema, name: short, appearance: note.shape.zh })
export const worldVisitRecordSchema = z.strictObject({
  schemaVersion: z.literal(1), decisionId: occurrenceId.nullable(), departedAtMs: atMs,
  choice: choice.optional(),
  story: z.strictObject({ kind: z.enum(['road', 'meeting', 'revisit']), causeId: occurrenceId.nullable() }).optional(),
  selection: z.strictObject({
    ruleVersion: worldVersionSchema, seed: z.string().regex(/^[a-f0-9]{64}$/), visitIndex: z.number().int().positive(), daypart,
    recent: z.array(z.strictObject({ visitIndex: z.number().int().positive(), detailIds: distinctIds, eventIds: distinctIds })).max(30),
    detailCooldownFallback: z.boolean(), eventCooldownFallback: z.boolean(),
  }),
  plannedEvent: z.strictObject({ templateId, text: note.shape.zh, atMs, detailFactIds: factIds, souvenir: selectedSouvenir.nullable() }).nullable(),
  details: z.array(z.strictObject(fact)).max(32).refine(unique),
  events: z.array(z.strictObject({ ...fact, detailFactIds: factIds, contacts: contacts.optional(), finding: finding.optional() })).max(64).refine(unique),
}).superRefine((visit, ctx) => {
  const detailIds = new Set(visit.details.map((entry) => entry.id))
  const facts = [...visit.details, ...visit.events]
  if (visit.choice && (visit.story || !visit.decisionId || !visit.plannedEvent || visit.events.length > 1)) {
    ctx.addIssue({ code: 'custom', message: 'invalid-choice' })
  }
  for (const event of visit.events) if (event.contacts || event.finding || visit.choice) {
    const plan = visit.plannedEvent
    if (!plan || event.templateId !== plan.templateId || event.atMs !== plan.atMs || event.text !== plan.text ||
      !!visit.choice !== !!event.finding ||
      event.contacts?.some(c => (c.previousEventId === null) !== (c.firstEventId === event.id) || c.previousEventId === event.id)) {
      ctx.addIssue({ code: 'custom', message: 'invalid-contact-source' })
    }
  }
  if (facts.some((entry) => entry.id === entry.templateId || entry.atMs < visit.departedAtMs) || new Set(facts.map((entry) => entry.id)).size !== facts.length) ctx.addIssue({ code: 'custom', message: 'invalid-fact-identity-or-time' })
  if ([...visit.events, ...(visit.plannedEvent ? [visit.plannedEvent] : [])].some((entry) => entry.detailFactIds.some((id) => !detailIds.has(id)))) ctx.addIssue({ code: 'custom', message: 'missing-detail-fact' })
  if (visit.plannedEvent && visit.plannedEvent.atMs < visit.departedAtMs) ctx.addIssue({ code: 'custom', message: 'event-before-departure' })
  const history = visit.selection.recent.map((entry) => entry.visitIndex)
  if (history.some((index, i) => index >= visit.selection.visitIndex || (i > 0 && index <= history[i - 1]))) ctx.addIssue({ code: 'custom', message: 'invalid-selection-history' })
})
export const worldSouvenirInstanceSchema = selectedSouvenir.extend({ schemaVersion: z.literal(1), visitId: occurrenceId, eventId: occurrenceId, origin: note.shape.zh })
export const worldItemTombstoneSchema = z.strictObject({
  name: short,
  placeLabel: short,
  worldLabel: short,
  sketchFallback: z.enum(GIFT_OBJECT_IDS),
})
const outingFields = {
  id: z.string().max(100), startsAtMs: atMs, returnsAtMs: atMs, acquiredAtMs: atMs,
  status: z.enum(['proposed', 'away', 'returned', 'cut_short', 'cancelled']), settledAtMs: atMs.nullable(), offline: z.boolean(),
  visit: worldVisitRecordSchema.optional(),
  attendance: z.array(attendance).min(1).max(32).optional(),
}
const itemFields = {
  id: z.string().max(128), outingId: z.string().max(100), dayKey: z.iso.date(), acquiredAtMs: atMs, display: z.enum(['desk', 'drawer']),
  instance: worldSouvenirInstanceSchema.optional(),
  crease: z.strictObject({ atMs, corner: z.literal('bottom-right') }).optional(),
  tombstone: worldItemTombstoneSchema.optional(),
  externalItemId: occurrenceId.optional(),
}
function validVisit(outing: { status: string; startsAtMs: number; returnsAtMs: number; settledAtMs: number | null; offline: boolean
  visit?: z.infer<typeof worldVisitRecordSchema>; attendance?: z.infer<typeof attendance>[] }) {
  const { visit } = outing
  if (visit && (!['away', 'returned', 'cut_short'].includes(outing.status) || visit.departedAtMs !== outing.startsAtMs ||
    (outing.settledAtMs !== null && [...visit.details, ...visit.events].some(fact => fact.atMs > outing.settledAtMs!)))) return false
  if (!outing.attendance) return true
  if (!visit || (outing.status === 'away') !== (outing.settledAtMs === null)) return false
  const seen = new Map([...visit.details, ...visit.events].map(f => [f.id, f.atMs]))
  const ends = new Map<string, number>()
  const witnessed = new Set<string>()
  for (const row of outing.attendance) {
    const last = ends.get(row.actorId)
    if (row.joinedAtMs < (last ?? outing.startsAtMs) || row.joinedAtMs >= outing.returnsAtMs ||
      (row.arrival === 'departure' && (outing.offline || last !== undefined || row.joinedAtMs !== outing.startsAtMs)) ||
      (row.leftAtMs !== null && row.leftAtMs > (outing.settledAtMs ?? outing.returnsAtMs)) ||
      (row.end === 'return' && row.leftAtMs !== outing.settledAtMs) ||
      (row.end === null && outing.status !== 'away')) return false
    for (const id of row.witnessedIds) {
      const at = seen.get(id), key = row.actorId + ':' + id
      if (at === undefined || at < row.joinedAtMs || at > (row.leftAtMs ?? Infinity) || witnessed.has(key)) return false
      witnessed.add(key)
    }
    ends.set(row.actorId, row.leftAtMs ?? Infinity)
  }
  return true
}
const validInstance = (item: { outingId: string; kind: string; acquiredAtMs: number; instance?: z.infer<typeof worldSouvenirInstanceSchema>
  crease?: { atMs: number }; worldId?: string; authority?: string; place: string; source?: { packId: string } }) =>
  (!item.instance || (item.instance.visitId === item.outingId && item.instance.templateId === canonicalSouvenirId(item.kind))) &&
  (!item.crease || (!!item.instance && item.crease.atMs > item.acquiredAtMs && item.worldId === 'local' &&
    item.authority === 'local-rule' && item.kind === 'lca.place.bookstore.bookmark' &&
    item.place === 'lca.place.bookstore' && item.source?.packId === item.place))
export const worldOutingRecordSchema = z.strictObject({
  ...outingFields, ...worldProvenanceSchema.shape, place: canonicalPlaceSchema, item: canonicalSouvenirSchema.nullable(),
}).refine(validVisit, 'visit-requires-departure')
export const worldItemRecordSchema = z.strictObject({
  ...itemFields, ...worldProvenanceSchema.shape, place: canonicalPlaceSchema, kind: canonicalSouvenirSchema,
}).refine(validInstance, 'instance-owner-mismatch')
export const worldOutingInputSchema = z.strictObject({
  ...outingFields, ...worldProvenanceSchema.partial().shape, place: worldPlaceIdSchema, item: worldSouvenirIdSchema.nullable(),
}).refine(validVisit, 'visit-requires-departure')
export const worldItemInputSchema = z.strictObject({
  ...itemFields, ...worldProvenanceSchema.partial().shape, place: worldPlaceIdSchema, kind: worldSouvenirIdSchema,
}).refine(validInstance, 'instance-owner-mismatch')
const lifeFields = {
  dayKey: z.iso.date(), userSchedule: z.enum(['auto', 'work', 'rest']), settledUntilMs: atMs,
  agenda: z.array(z.strictObject({ kind: z.enum(['read', 'write', 'walk']), atMs, state: z.enum(['planned', 'settled', 'skipped']) })).max(5),
  decisions: z.array(worldVisitDecisionSchema).max(500).optional(),
}
export const worldLifeInputSchema = z.strictObject({
  ...lifeFields, locationId: z.union([z.literal('room'), worldPlaceIdSchema]),
  outings: z.array(worldOutingInputSchema).max(500), items: z.array(worldItemInputSchema).max(500),
})
export const worldLifeStateSchema = z.strictObject({
  ...lifeFields, locationId: z.union([z.literal('room'), canonicalPlaceSchema]),
  outings: z.array(worldOutingRecordSchema).max(500), items: z.array(worldItemRecordSchema).max(500),
})
