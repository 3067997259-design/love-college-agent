import { z } from 'zod'
import { extensionConversationSchema, extensionHashSchema, extensionOwnerSchema, extensionTimeSchema, extensionVersionSchema } from './extension-contract'
import type { WorldItemRecord, WorldOutingRecord, WorldPlaceDefinition, WorldProvenance } from './world'
import { worldItemRecordSchema, worldOutingRecordSchema, worldPlaceIdSchema, worldProvenanceSchema, worldSouvenirIdSchema } from './world-schema'

/** Trusted main-process snapshot of an outing and acquired items; never a model/renderer assertion. */
export interface SceneFactContext {
  place: WorldPlaceDefinition & WorldProvenance
  outing: WorldOutingRecord
  items: readonly WorldItemRecord[]
  nowMs: number
}

/** WB12-I1 / WB12-I2 shared contract. Main owns bytes, selection, live grants and DSH receipts. */
const id = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,199}$/)
const time = extensionTimeSchema
const hash = extensionHashSchema
export const READING_MAX_CHARS = 2_000_000
export const READING_MAX_CHUNK_CHARS = 12_000
export const READING_MAX_CHUNK_BYTES = 12_000
const offset = z.number().int().min(0).max(READING_MAX_CHARS)
export const readingRangeSchema = z.strictObject({ start: offset, end: offset }).refine(r => r.end > r.start, 'empty-reading-range')
export type ReadingRange = z.infer<typeof readingRangeSchema>
const ranges = z.array(readingRangeSchema).min(1).max(128).refine(rows => rows.every((r, i) => i === 0 || rows[i - 1].end < r.start), 'ranges-must-be-merged-and-ordered')
const label = z.string().min(1).max(200).refine(s => [...s].every(c => c.charCodeAt(0) > 31 && c.charCodeAt(0) !== 127))
const route = z.enum(['follow-main', 'isolated'])
export const readingMaterialRefSchema = z.strictObject({ id, revision: extensionVersionSchema, textSha256: hash })
export const readingMaterialSchema = z.strictObject({
  schemaVersion: z.literal(1), ...readingMaterialRefSchema.shape, owner: extensionOwnerSchema, title: label,
  source: z.strictObject({ kind: z.literal('local-text'), fileId: id, sha256: hash, byteLength: z.number().int().min(1).max(8 * 1024 * 1024),
    mediaType: z.enum(['text/plain', 'text/markdown']), totalChars: offset.refine(n => n > 0),
    /** User-selected scope of the actual local source, not inferred from a title or cover. */
    coverage: z.enum(['complete-work', 'excerpt']), selectionReceiptId: id }),
  permitted: z.strictObject({ ranges, route, rightsBasis: z.enum(['user-authored', 'public-domain', 'licensed']), rightsReceiptId: id }),
  registeredAtMs: time, state: z.enum(['available', 'revoked', 'unavailable']),
}).refine(m => m.permitted.ranges.every(r => r.end <= m.source.totalChars), 'range-exceeds-source')
export type ReadingMaterial = z.infer<typeof readingMaterialSchema>

export const readingBookRefSchema = z.strictObject({ ...worldProvenanceSchema.shape, itemId: id, visitId: id, eventId: id,
  placeId: worldPlaceIdSchema, templateId: worldSouvenirIdSchema })
export const readingBindingSchema = z.strictObject({ schemaVersion: z.literal(1), id, owner: extensionOwnerSchema,
  book: readingBookRefSchema, material: readingMaterialRefSchema, boundAtMs: time, state: z.enum(['bound', 'revoked']) })
export type ReadingBinding = z.infer<typeof readingBindingSchema>

/** Volatile, main-private. Never serialized into save files, snapshots or model tool results. */
export const readingGrantSchema = z.strictObject({ schemaVersion: z.literal(1), id, owner: extensionOwnerSchema, bindingId: id,
  material: readingMaterialRefSchema, activationId: id, conversation: extensionConversationSchema, route,
  range: readingRangeSchema.refine(r => r.end - r.start <= READING_MAX_CHUNK_CHARS), issuedAtMs: time, expiresAtMs: time,
}).refine(g => g.expiresAtMs > g.issuedAtMs, 'invalid-grant-time')
export type ReadingGrant = z.infer<typeof readingGrantSchema>

/** Ephemeral private DSH transport. Never append this object to history or expose it in snapshots. */
export const readingChunkSchema = z.strictObject({ grantId: id, material: readingMaterialRefSchema, range: readingRangeSchema,
  text: z.string().min(1).max(READING_MAX_CHUNK_CHARS), sha256: hash,
}).refine(c => !/[\uD800-\uDFFF]/u.test(c.text) && c.text.length === c.range.end - c.range.start
  && new TextEncoder().encode(c.text).length <= READING_MAX_CHUNK_BYTES, 'invalid-reading-chunk')
export type ReadingChunk = z.infer<typeof readingChunkSchema>
export function validateReadingChunk(input: unknown, grantInput: ReadingGrant, verifiedChunkHash: string): ReadingChunk {
  const chunk = readingChunkSchema.parse(input), grant = readingGrantSchema.parse(grantInput)
  if (chunk.grantId !== grant.id || !sameRef(chunk.material, grant.material) || chunk.range.start !== grant.range.start || chunk.range.end !== grant.range.end
    || chunk.sha256 !== hash.parse(verifiedChunkHash)) fail('CHUNK')
  return chunk
}

/** Durable evidence of a completed DSH reading step, not proof of understanding. No original prose. */
export const readingProgressReceiptSchema = z.strictObject({ schemaVersion: z.literal(1), id, owner: extensionOwnerSchema,
  bindingId: id, material: readingMaterialRefSchema, grantId: id, workId: id, conversation: extensionConversationSchema,
  range: readingRangeSchema.refine(r => r.end - r.start <= READING_MAX_CHUNK_CHARS),
  inputAtMs: time, completedAtMs: time, successfulInputReceiptId: id, chunkSha256: hash, inputSha256: hash, outputReceiptId: id, outputSha256: hash,
}).refine(r => r.completedAtMs >= r.inputAtMs, 'completion-before-input')
export type ReadingProgressReceipt = z.infer<typeof readingProgressReceiptSchema>
export interface ReadingProgressView {
  completedChars: number
  permittedChars: number
  state: 'unread' | 'partial' | 'permitted-range-complete'
  /** All local source characters have verified step receipts. Never inferred comprehension. */
  completeWorkCoverage: boolean
}
export const readingProgressViewSchema = z.strictObject({
  completedChars: offset,
  permittedChars: offset,
  state: z.enum(['unread', 'partial', 'permitted-range-complete']),
  completeWorkCoverage: z.boolean(),
}).refine(p => p.completedChars <= p.permittedChars
  && (p.completedChars === 0 ? p.state === 'unread' : p.completedChars === p.permittedChars ? p.state === 'permitted-range-complete' : p.state === 'partial')
  && (!p.completeWorkCoverage || p.permittedChars > 0 && p.completedChars === p.permittedChars), 'invalid-reading-progress-view')

/** Safe projection only. No file IDs, local paths, grants, hashes, owner IDs or original text. */
export interface BookReadingView {
  bindingId: string
  itemId: string
  title: string
  state: 'needs-material' | 'needs-authorization' | 'ready' | 'revoked' | 'unavailable'
  progress: ReadingProgressView
}
export const bookReadingViewSchema = z.strictObject({
  bindingId: id,
  itemId: id,
  title: label,
  state: z.enum(['needs-material', 'needs-authorization', 'ready', 'revoked', 'unavailable']),
  progress: readingProgressViewSchema,
}).refine(v => v.state !== 'needs-material' || v.progress.completedChars === 0 && v.progress.permittedChars === 0 && !v.progress.completeWorkCoverage, 'unbound-reading-has-progress')

/** Book-only commands. Native file selection stays in main; renderer never sends paths, bytes or grants. */
export const worldReadingCommandSchema = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('world.reading.bind'),
    itemId: id,
    coverage: z.enum(['complete-work', 'excerpt']),
    rightsBasis: z.enum(['user-authored', 'public-domain', 'licensed']),
    ranges: ranges.optional(),
  }),
  z.strictObject({ type: z.literal('world.reading.revoke'), bindingId: id }),
  z.strictObject({ type: z.literal('world.reading.read'), bindingId: id }),
  z.strictObject({ type: z.literal('world.reading.open'), bindingId: id }),
])
export type WorldReadingCommand = z.infer<typeof worldReadingCommandSchema>
type Owner = z.infer<typeof extensionOwnerSchema>
const sameOwner = (a: Owner, b: Owner) => a.userId === b.userId && a.characterId === b.characterId && a.profileId === b.profileId && a.dataRootId === b.dataRootId
const sameRef = (a: z.infer<typeof readingMaterialRefSchema>, b: z.infer<typeof readingMaterialRefSchema>) => a.id === b.id && a.revision === b.revision && a.textSha256 === b.textSha256
const sameConversation = (a: z.infer<typeof extensionConversationSchema>, b: z.infer<typeof extensionConversationSchema>) => a.sessionId === b.sessionId && a.revision === b.revision && a.turnId === b.turnId
const fail = (reason: string): never => { throw new Error('READING_' + reason) }

/** Validate a new binding against trusted owner-scoped acquisition facts, not a picture or planned visit. */
export function validateReadingBinding(input: unknown, materialInput: unknown, owner: Owner, facts: SceneFactContext): ReadingBinding {
  const binding = readingBindingSchema.parse(input), material = readingMaterialSchema.parse(materialInput)
  extensionOwnerSchema.parse(owner); time.parse(facts.nowMs)
  if (!sameOwner(owner, binding.owner) || !sameOwner(owner, material.owner)) fail('SCOPE')
  if (!sameRef(binding.material, material) || material.state !== 'available' || binding.state !== 'bound'
    || binding.boundAtMs > facts.nowMs || material.registeredAtMs > binding.boundAtMs) fail('MATERIAL')
  const itemInput = facts.items.find(r => r.id === binding.book.itemId)
  if (!itemInput) return fail('BOOK_NOT_ACQUIRED')
  const item = worldItemRecordSchema.parse(itemInput), outing = worldOutingRecordSchema.parse(facts.outing), book = binding.book
  const event = outing.visit?.events.find(r => r.id === book.eventId), place = facts.place
  if (!item.instance || !event || !['away', 'returned', 'cut_short'].includes(outing.status)
    || item.kind !== book.templateId || item.instance.eventId !== book.eventId || item.outingId !== book.visitId || outing.id !== book.visitId
    || item.worldId !== book.worldId || item.place !== book.placeId || outing.worldId !== book.worldId || outing.place !== book.placeId
    || item.authority !== book.authority || outing.authority !== book.authority || book.authority !== 'local-rule'
    || [item.source, outing.source, place.source].some(s => s.packId !== book.source.packId || s.packVersion !== book.source.packVersion)
    || place.id !== book.placeId || place.worldId !== book.worldId || place.authority !== book.authority
    || !place.souvenirs.some(s => s.id === item.kind && s.reading === 'bind-local-text')
    || place.content?.events.find(e => e.id === event.templateId)?.souvenirId !== item.kind
    || item.acquiredAtMs > binding.boundAtMs || item.acquiredAtMs < event.atMs || event.atMs > facts.nowMs
    || (outing.settledAtMs !== null && item.acquiredAtMs > outing.settledAtMs)) fail('BOOK_NOT_ACQUIRED')
  return binding
}

export interface ReadingAccessContext {
  owner: Owner
  binding: ReadingBinding
  material: ReadingMaterial
  /** Resolved from the host's current volatile grant registry; a caller ID is never sufficient. */
  activeGrant: ReadingGrant | null
  activationId: string
  conversation: z.infer<typeof extensionConversationSchema>
  nowMs: number
  route: z.infer<typeof route>
  source: { available: boolean; fileId: string; sha256: string; textSha256: string; totalChars: number }
}
/** Before every DSH step, including retries: caller additionally checks privacy service readiness and budget. */
export function validateReadingAccess(input: unknown, context: ReadingAccessContext): ReadingGrant {
  const grant = readingGrantSchema.parse(input), binding = readingBindingSchema.parse(context.binding), material = readingMaterialSchema.parse(context.material)
  time.parse(context.nowMs); extensionOwnerSchema.parse(context.owner); extensionConversationSchema.parse(context.conversation)
  if (![grant.owner, binding.owner, material.owner].every(o => sameOwner(o, context.owner))) fail('SCOPE')
  if (!context.activeGrant || JSON.stringify(readingGrantSchema.parse(context.activeGrant)) !== JSON.stringify(grant)
    || grant.activationId !== context.activationId) fail('GRANT_REVOKED')
  if (!sameConversation(grant.conversation, context.conversation)) fail('STALE_CONVERSATION')
  if (context.nowMs < grant.issuedAtMs || context.nowMs >= grant.expiresAtMs || grant.issuedAtMs < binding.boundAtMs) fail('EXPIRED')
  if (binding.state !== 'bound' || material.state !== 'available' || grant.bindingId !== binding.id
    || !sameRef(grant.material, binding.material) || !sameRef(grant.material, material)) fail('MATERIAL')
  if (!context.source.available || context.source.fileId !== material.source.fileId || context.source.sha256 !== material.source.sha256
    || context.source.textSha256 !== material.textSha256 || context.source.totalChars !== material.source.totalChars) fail('SOURCE_CHANGED')
  if (grant.route !== context.route || grant.route !== material.permitted.route) fail('PRIVACY_ROUTE')
  if (!material.permitted.ranges.some(r => grant.range.start >= r.start && grant.range.end <= r.end)) fail('RANGE')
  return grant
}

/** Host-verified DSH facts, supplied out of band. A model's narrative cannot fill this argument. */
export interface VerifiedReadingExecution {
  workId: string
  conversation: z.infer<typeof extensionConversationSchema>
  inputAtMs: number
  completedAtMs: number
  successfulInputReceiptId: string
  chunkSha256: string
  inputSha256: string
  outputReceiptId: string
  outputSha256: string
}
export function validateReadingProgress(input: unknown, dispatchedGrant: ReadingGrant, execution: VerifiedReadingExecution): ReadingProgressReceipt {
  const receipt = readingProgressReceiptSchema.parse(input), grant = readingGrantSchema.parse(dispatchedGrant)
  if (!sameOwner(receipt.owner, grant.owner) || receipt.bindingId !== grant.bindingId || !sameRef(receipt.material, grant.material)
    || receipt.grantId !== grant.id || !sameConversation(receipt.conversation, grant.conversation)
    || receipt.range.start !== grant.range.start || receipt.range.end !== grant.range.end
    || receipt.inputAtMs < grant.issuedAtMs || receipt.inputAtMs >= grant.expiresAtMs) fail('PROGRESS_BINDING')
  if (receipt.workId !== execution.workId || !sameConversation(receipt.conversation, execution.conversation)
    || receipt.inputAtMs !== execution.inputAtMs || receipt.completedAtMs !== execution.completedAtMs
    || receipt.successfulInputReceiptId !== execution.successfulInputReceiptId || receipt.chunkSha256 !== execution.chunkSha256 || receipt.inputSha256 !== execution.inputSha256
    || receipt.outputReceiptId !== execution.outputReceiptId || receipt.outputSha256 !== execution.outputSha256) fail('PROGRESS_RECEIPT')
  return receipt
}

/** Reads only previously validated durable receipts. Saved progress never makes a new live grant. */
export function summarizeReadingProgress(bindingInput: ReadingBinding, materialInput: ReadingMaterial, records: readonly ReadingProgressReceipt[]): ReadingProgressView {
  const binding = readingBindingSchema.parse(bindingInput), material = readingMaterialSchema.parse(materialInput)
  if (!sameRef(binding.material, material) || !sameOwner(binding.owner, material.owner)) fail('MATERIAL')
  const merged: ReadingRange[] = [], identities = new Map<string, string>()
  for (const record of records) {
    const r = readingProgressReceiptSchema.parse(record)
    if (r.bindingId !== binding.id || !sameRef(r.material, material) || !sameOwner(r.owner, binding.owner)) continue
    if (!material.permitted.ranges.some(range => r.range.start >= range.start && r.range.end <= range.end)) fail('RANGE')
    const bytes = JSON.stringify(r), prior = identities.get(r.id)
    if (prior && prior !== bytes) fail('RECEIPT_CONFLICT')
    if (!prior) merged.push({ ...r.range })
    identities.set(r.id, bytes)
  }
  merged.sort((a, b) => a.start - b.start)
  const union: ReadingRange[] = []
  for (const range of merged) {
    const last = union.at(-1)
    if (last && range.start <= last.end) last.end = Math.max(last.end, range.end)
    else union.push({ ...range })
  }
  const completedChars = union.reduce((n, r) => n + r.end - r.start, 0), permittedChars = material.permitted.ranges.reduce((n, r) => n + r.end - r.start, 0)
  return { completedChars, permittedChars, state: completedChars === 0 ? 'unread' : completedChars === permittedChars ? 'permitted-range-complete' : 'partial',
    completeWorkCoverage: material.source.coverage === 'complete-work' && union.length === 1 && union[0].start === 0 && union[0].end === material.source.totalChars }
}
