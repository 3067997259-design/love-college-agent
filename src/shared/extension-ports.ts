import { z } from 'zod'
import { GIFT_OBJECT_IDS } from './state'
import { LEGACY_WORLD_IDS, WORLD_AUTHORITIES } from './world'
import { worldIdSchema, worldPlaceIdSchema, worldSouvenirIdSchema } from './world-schema'
import { extensionRecordsSnapshotSchema, type ExtensionRecordsView } from './extension-records'
import { artifactOfferSchema } from './artifact-providers'
import {
  EXTENSION_COMMAND_EFFECTS, extensionCommandArgsSchema,
  type ExtensionCommandView, type ExtensionDeskPostmarkView, type ExtensionSheetView,
} from './extension-views'
import {
  EXTENSION_ERRORS, extensionConversationSchema, extensionEntityVersionSchema, extensionEnvelopeShape, extensionHashSchema,
  extensionIdSchema, extensionInstanceSchema, extensionLabelSchema, extensionOperationReceiptSchema, extensionScopeSchema,
  extensionSourceSchema, extensionTimeSchema, extensionVersionSchema,
} from './extension-contract'

const canonicalEntryIdSchema = worldSouvenirIdSchema.refine((id) => !Object.hasOwn(LEGACY_WORLD_IDS.souvenirs, id))
const canonicalPlaceSchema = worldPlaceIdSchema.refine((id) => !Object.hasOwn(LEGACY_WORLD_IDS.places, id))

const distinct = <T>(values: T[]) => new Set(values).size === values.length
const text = z.string().min(1).max(2000)
const fullText = z.string().min(1).max(32000)
const title = fullText.refine((value) => [...value].every((char) => char.charCodeAt(0) > 31 && char.charCodeAt(0) !== 127))
const sourceList = z.array(extensionSourceSchema).max(16).refine((sources) => distinct(sources.map((source) => JSON.stringify([source.bindingId, source.id, source.version]))))

export const extensionEventSchema = z.strictObject({
  id: extensionIdSchema, version: extensionVersionSchema, dedupeKey: extensionIdSchema,
  origin: z.enum(['snapshot', 'change']), authority: z.enum(WORLD_AUTHORITIES), worldId: worldIdSchema.nullable(),
  title: extensionLabelSchema, summary: text, sources: sourceList,
  occurredAtMs: extensionTimeSchema, expiresAtMs: extensionTimeSchema,
  urgency: z.enum(['normal', 'urgent']), batchKey: extensionIdSchema,
}).refine((event) => event.expiresAtMs > event.occurredAtMs, 'invalid-event-time')
export type ExtensionEvent = z.infer<typeof extensionEventSchema>

/** Recording, actual UI presentation and successful model input are different receipts. */
export const extensionDeliveryReceiptSchema = z.strictObject({
  id: extensionIdSchema, eventId: extensionIdSchema, eventVersion: extensionVersionSchema,
  channel: z.enum(['book', 'model']), status: z.enum(['queued', 'deferred', 'presented', 'input-succeeded', 'expired', 'withdrawn', 'outcome_unknown']),
  atMs: extensionTimeSchema, conversation: extensionConversationSchema.nullable(), presentationId: extensionIdSchema.nullable(),
}).refine((receipt) => (receipt.status !== 'input-succeeded' || (receipt.channel === 'model' && receipt.conversation !== null))
  && (receipt.status !== 'presented' || (receipt.channel === 'book' && receipt.presentationId !== null)), 'missing-delivery-proof')
export type ExtensionDeliveryReceipt = z.infer<typeof extensionDeliveryReceiptSchema>

export const extensionOriginalSchema = z.strictObject({
  id: extensionIdSchema, source: extensionSourceSchema, title,
  mediaType: z.enum(['text/plain', 'text/markdown']), totalChars: z.number().int().min(0).max(2_000_000),
  expiresAtMs: extensionTimeSchema,
})
export type ExtensionOriginal = z.infer<typeof extensionOriginalSchema>

/** Main-private, purpose-bound and volatile. Viewing never grants model or memory access. */
export const extensionOriginalGrantSchema = z.strictObject({
  id: extensionIdSchema, original: extensionOriginalSchema, instance: extensionInstanceSchema, scope: extensionScopeSchema,
  route: z.enum(['user', 'follow-main', 'isolated']), purpose: z.enum(['view', 'extract', 'quote']),
  conversation: extensionConversationSchema.nullable(), sourceLeaseId: extensionIdSchema.nullable(),
  maxChars: z.number().int().min(1).max(32000), expiresAtMs: extensionTimeSchema,
}).refine((grant) => grant.expiresAtMs <= grant.original.expiresAtMs && (grant.route === 'user'
  ? grant.purpose === 'view' && grant.conversation === null && grant.sourceLeaseId === null
  : grant.purpose !== 'view' && grant.conversation !== null && grant.sourceLeaseId !== null), 'invalid-original-grant')
export type ExtensionOriginalGrant = z.infer<typeof extensionOriginalGrantSchema>

/** Private transport only: never an ordinary tool result, journal entry or AppSnapshot. UTF-16 offsets. */
export const extensionOriginalChunkSchema = z.strictObject({
  grantId: extensionIdSchema, source: extensionSourceSchema, start: z.number().int().min(0).max(2_000_000),
  end: z.number().int().min(0).max(2_000_000), totalChars: z.number().int().min(0).max(2_000_000),
  text: z.string().max(32000), sha256: extensionHashSchema, truncated: z.boolean(),
}).refine((chunk) => chunk.end >= chunk.start && chunk.end <= chunk.totalChars && chunk.text.length === chunk.end - chunk.start
  && chunk.truncated === (chunk.start > 0 || chunk.end < chunk.totalChars), 'invalid-original-range')
export type ExtensionOriginalChunk = z.infer<typeof extensionOriginalChunkSchema>

/** Main records this only after successful model input/extraction, never after user viewing.
 * Offsets are UTF-16. The independent adapter must map them to its own exact read range. */
export const extensionSourceInputSchema = z.strictObject({
  id: extensionIdSchema, source: extensionSourceSchema, conversation: extensionConversationSchema,
  start: z.number().int().min(0).max(2_000_000), end: z.number().int().min(0).max(2_000_000),
  sha256: extensionHashSchema, expiresAtMs: extensionTimeSchema,
}).refine(value => value.end >= value.start && value.end - value.start <= 32000)
export type ExtensionSourceInput = z.infer<typeof extensionSourceInputSchema>

export const extensionDecisionSchema = z.strictObject({
  id: extensionIdSchema, version: extensionVersionSchema, source: extensionSourceSchema,
  title, summary: fullText, optionsHash: extensionHashSchema,
  options: z.array(z.strictObject({ key: extensionIdSchema, label: z.string().min(1).max(8000), effect: fullText })).min(1).max(20).refine((options) => distinct(options.map((option) => option.key))),
  expectedVersions: z.array(extensionEntityVersionSchema).min(1).max(128).refine((items) => distinct(items.map((item) => item.id))),
  expiresAtMs: extensionTimeSchema,
})
export type ExtensionDecision = z.infer<typeof extensionDecisionSchema>

/** Main issues viewToken to one book client after binding the exact displayed version. */
export const extensionPresentationSchema = z.strictObject({
  id: extensionIdSchema, bindingId: extensionIdSchema, decisionId: extensionIdSchema, version: extensionVersionSchema,
  optionsHash: extensionHashSchema, clientId: extensionIdSchema, viewToken: extensionIdSchema,
  conversation: extensionConversationSchema, presentedAtMs: extensionTimeSchema,
})
export type ExtensionPresentation = z.infer<typeof extensionPresentationSchema>

/** Only main may mint this from an actual current UI choice. A plugin/model boolean is insufficient. */
export const extensionChoiceProofSchema = z.strictObject({
  id: extensionIdSchema, presentation: extensionPresentationSchema, optionKey: extensionIdSchema,
  operationId: extensionIdSchema, requestHash: extensionHashSchema, chosenAtMs: extensionTimeSchema, expiresAtMs: extensionTimeSchema,
}).refine((proof) => proof.chosenAtMs >= proof.presentation.presentedAtMs && proof.expiresAtMs > proof.chosenAtMs, 'invalid-choice-time')
export type ExtensionChoiceProof = z.infer<typeof extensionChoiceProofSchema>

const zone = z.string().min(1).max(100).refine((value) => {
  try { new Intl.DateTimeFormat('en', { timeZone: value }); return true } catch { return false }
})
const scheduleTime = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('unknown'), timeZone: zone }),
  z.strictObject({ kind: z.literal('deadline'), atMs: extensionTimeSchema, timeZone: zone }),
  z.strictObject({ kind: z.literal('interval'), startsAtMs: extensionTimeSchema, endsAtMs: extensionTimeSchema, timeZone: zone }).refine((value) => value.endsAtMs > value.startsAtMs),
])
export const extensionScheduleItemSchema = z.strictObject({
  id: extensionIdSchema, version: extensionVersionSchema, source: extensionSourceSchema, title,
  kind: z.enum(['deadline', 'event', 'block']), state: z.enum(['proposed', 'confirmed', 'completed', 'cancelled', 'superseded']),
  time: scheduleTime, location: z.string().min(1).max(8000).nullable(),
  /** Pending changes never overwrite the accepted version; both can be displayed separately. */
  replaces: extensionEntityVersionSchema.nullable(), planId: extensionIdSchema.nullable(), blockId: extensionIdSchema.nullable(),
}).refine((item) => (item.kind !== 'block' || (item.planId !== null && item.blockId !== null && item.time.kind === 'interval'))
  && (item.kind !== 'deadline' || item.time.kind !== 'interval') && (item.kind === 'deadline' || item.time.kind !== 'deadline'), 'invalid-schedule-time-or-block')
export type ExtensionScheduleItem = z.infer<typeof extensionScheduleItemSchema>
export const extensionScheduleSnapshotSchema = z.strictObject({
  cursor: extensionIdSchema, asOfMs: extensionTimeSchema, sourceHealth: z.enum(['ready', 'stale', 'failed']),
  /** Full bounded window, or an ordered delta from exactly previousCursor. */
  window: z.strictObject({ startsAtMs: extensionTimeSchema, endsAtMs: extensionTimeSchema }),
  previousCursor: extensionIdSchema.nullable(), complete: z.boolean(),
  items: z.array(extensionScheduleItemSchema).max(256), tombstones: z.array(extensionEntityVersionSchema).max(256),
}).refine((snapshot) => snapshot.window.endsAtMs > snapshot.window.startsAtMs
  && distinct([...snapshot.items, ...snapshot.tombstones].map((item) => item.id))
  && (snapshot.previousCursor !== null || snapshot.complete), 'invalid-schedule-snapshot')
export type ExtensionScheduleSnapshot = z.infer<typeof extensionScheduleSnapshotSchema>
export const extensionFocusLinkSchema = z.strictObject({
  bindingId: extensionIdSchema, itemId: extensionIdSchema, version: extensionVersionSchema,
  /** Preserve the exact schedule title; the core timer's short label is a separate display field. */
  planId: extensionIdSchema, blockId: extensionIdSchema, title,
})
export type ExtensionFocusLink = z.infer<typeof extensionFocusLinkSchema>

/** Remote world presence: projected separately, never overwrites local LifeView.locationId. */
export const extensionWorldPresenceSchema = z.strictObject({
  worldId: worldIdSchema,
  worldLabel: extensionLabelSchema,
  state: z.enum(['idle', 'active', 'visiting', 'resting']),
  placeLabel: extensionLabelSchema.nullable(),
  summary: z.string().min(1).max(240).nullable(),
  updatedAtMs: extensionTimeSchema,
  expiresAtMs: extensionTimeSchema,
}).refine((presence) => presence.expiresAtMs > presence.updatedAtMs, 'invalid-presence-expiry')
export type ExtensionWorldPresence = z.infer<typeof extensionWorldPresenceSchema>

/** Remote world observation/activity submission; main stamps authority: 'external-observation' from the lease. */
export const extensionWorldEventSubmissionSchema = z.strictObject({
  id: extensionIdSchema,
  dedupeKey: extensionIdSchema,
  worldId: worldIdSchema,
  placeId: canonicalPlaceSchema.nullable(),
  kind: z.enum(['observation', 'activity-settled', 'invitation']),
  summary: text,
  sources: sourceList,
  occurredAtMs: extensionTimeSchema,
  expiresAtMs: extensionTimeSchema,
}).refine((event) => event.expiresAtMs > event.occurredAtMs, 'invalid-world-event-time')
export type ExtensionWorldEventSubmission = z.infer<typeof extensionWorldEventSubmissionSchema>

/** Commemorative keepsake projection on the local windowsill/drawer; never duplicates remote tradable inventory. */
export const extensionWorldKeepsakeOfferSchema = z.strictObject({
  id: extensionIdSchema,
  worldId: worldIdSchema,
  externalItemId: extensionIdSchema,
  placeId: canonicalPlaceSchema,
  placeLabel: extensionLabelSchema,
  name: extensionLabelSchema,
  appearance: z.string().min(1).max(1000),
  origin: z.string().min(1).max(1000),
  assetId: canonicalEntryIdSchema.nullable(),
  sketchFallback: z.enum(GIFT_OBJECT_IDS),
  sources: sourceList,
  acquiredAtMs: extensionTimeSchema,
})
export type ExtensionWorldKeepsakeOffer = z.infer<typeof extensionWorldKeepsakeOfferSchema>

export const extensionCommandInvocationSchema = z.strictObject({
  commandId: canonicalEntryIdSchema,
  effect: z.enum(EXTENSION_COMMAND_EFFECTS),
  args: extensionCommandArgsSchema,
  proof: extensionChoiceProofSchema.nullable(),
}).refine((payload) => (payload.effect === 'write-confirm') === (payload.proof !== null), 'write-confirm-requires-choice-proof')
export type ExtensionCommandInvocation = z.infer<typeof extensionCommandInvocationSchema>

/** Main -> bound Cordis adapter. Resolving requires both the exact case and host choice proof. */
export const extensionHostRequestSchema = z.discriminatedUnion('method', [
  z.strictObject({ ...extensionEnvelopeShape, method: z.literal('originals.read'), payload: z.strictObject({ grant: extensionOriginalGrantSchema, start: z.number().int().min(0).max(2_000_000) }) }),
  z.strictObject({ ...extensionEnvelopeShape, method: z.literal('decisions.resolve'), payload: z.strictObject({ decision: extensionDecisionSchema, proof: extensionChoiceProofSchema }) }),
  z.strictObject({ ...extensionEnvelopeShape, method: z.literal('operations.reconcile'), payload: z.strictObject({ operationId: extensionIdSchema, requestHash: extensionHashSchema }) }),
  z.strictObject({ ...extensionEnvelopeShape, method: z.literal('commands.invoke'), payload: extensionCommandInvocationSchema }),
]).superRefine((request, ctx) => {
  if (request.method === 'decisions.resolve') {
    const { decision, proof } = request.payload, shown = proof.presentation
    if (request.conversation === null || shown.bindingId !== request.bindingId || decision.source.bindingId !== request.bindingId
      || shown.decisionId !== decision.id || shown.version !== decision.version || shown.optionsHash !== decision.optionsHash
      || !decision.options.some((option) => option.key === proof.optionKey) || proof.operationId !== request.operationId || proof.requestHash !== request.requestHash
      || shown.conversation.sessionId !== request.conversation.sessionId || shown.conversation.revision !== request.conversation.revision || shown.conversation.turnId !== request.conversation.turnId
      || proof.expiresAtMs > decision.expiresAtMs) ctx.addIssue({ code: 'custom', message: 'choice-does-not-match-request' })
  }
  if (request.method === 'commands.invoke' && request.payload.proof !== null) {
    const { proof } = request.payload, shown = proof.presentation
    if (request.conversation === null || shown.bindingId !== request.bindingId || shown.decisionId !== request.payload.commandId
      || proof.operationId !== request.operationId || proof.requestHash !== request.requestHash
      || shown.conversation.sessionId !== request.conversation.sessionId || shown.conversation.revision !== request.conversation.revision || shown.conversation.turnId !== request.conversation.turnId) {
      ctx.addIssue({ code: 'custom', message: 'command-proof-does-not-match-request' })
    }
  }
  if (request.method === 'originals.read') {
    const grant = request.payload.grant
    if (grant.original.source.bindingId !== request.bindingId || grant.instance.instanceId !== request.instance.instanceId
      || grant.instance.pluginId !== request.instance.pluginId || grant.instance.generation !== request.instance.generation
      || request.payload.start > grant.original.totalChars
      || (grant.conversation === null ? request.conversation !== null : request.conversation === null
        || grant.conversation.sessionId !== request.conversation.sessionId || grant.conversation.revision !== request.conversation.revision || grant.conversation.turnId !== request.conversation.turnId)) ctx.addIssue({ code: 'custom', message: 'original-grant-does-not-match-request' })
  }
})
export type ExtensionHostRequest = z.infer<typeof extensionHostRequestSchema>
/** After a terminal choice/read receipt, an adapter may supply bounded updates.
 * Main first records the exact receipt, then rechecks current scope, conversation
 * and each publication capability. This cannot start another action or model turn. */
export const extensionFollowupSchema = z.discriminatedUnion('method', [
  z.strictObject({ method: z.literal('records.publish'), payload: extensionRecordsSnapshotSchema }),
  z.strictObject({ method: z.literal('schedules.publish'), payload: extensionScheduleSnapshotSchema }),
  z.strictObject({ method: z.literal('originals.offer'), payload: extensionOriginalSchema }),
  z.strictObject({ method: z.literal('originals.retire'), payload: z.strictObject({ sources: sourceList.min(1) }) }),
  z.strictObject({ method: z.literal('decisions.publish'), payload: extensionDecisionSchema }),
  z.strictObject({ method: z.literal('decisions.withdraw'), payload: extensionEntityVersionSchema }),
  z.strictObject({ method: z.literal('artifacts.offer'), payload: artifactOfferSchema }),
  z.strictObject({ method: z.literal('world.presence.publish'), payload: extensionWorldPresenceSchema }),
])
export type ExtensionFollowup = z.infer<typeof extensionFollowupSchema>
/** Main accepts raw chunks on this private reply path only, and checks the outstanding grant. */
export const extensionHostReplySchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('original'), chunk: extensionOriginalChunkSchema }),
  z.strictObject({ kind: z.literal('operation'), operation: extensionOperationReceiptSchema,
    publications: z.array(extensionFollowupSchema).max(32).optional(),
  }).refine(reply => !reply.publications?.length || ['committed', 'rejected', 'cancelled'].includes(reply.operation.outcome), 'unsettled-operation-followup')
    .refine(reply => new TextEncoder().encode(JSON.stringify(reply)).length <= 524288, 'operation-reply-too-large'),
  z.strictObject({ kind: z.literal('error'), error: z.enum(EXTENSION_ERRORS) }),
])
export type ExtensionHostReply = z.infer<typeof extensionHostReplySchema>

/** Public wire methods only; no arbitrary RPC name, script, URL or file path. */
export const extensionPortRequestSchema = z.discriminatedUnion('method', [
  z.strictObject({ ...extensionEnvelopeShape, method: z.literal('events.publish'), payload: extensionEventSchema }),
  z.strictObject({ ...extensionEnvelopeShape, method: z.literal('originals.offer'), payload: extensionOriginalSchema }),
  z.strictObject({ ...extensionEnvelopeShape, method: z.literal('originals.retire'), payload: z.strictObject({ sources: sourceList.min(1) }) }),
  z.strictObject({ ...extensionEnvelopeShape, method: z.literal('decisions.publish'), payload: extensionDecisionSchema }),
  z.strictObject({ ...extensionEnvelopeShape, method: z.literal('decisions.withdraw'), payload: extensionEntityVersionSchema }),
  z.strictObject({ ...extensionEnvelopeShape, method: z.literal('schedules.publish'), payload: extensionScheduleSnapshotSchema }),
  z.strictObject({ ...extensionEnvelopeShape, method: z.literal('records.publish'), payload: extensionRecordsSnapshotSchema }),
  z.strictObject({ ...extensionEnvelopeShape, method: z.literal('world.presence.publish'), payload: extensionWorldPresenceSchema }),
  z.strictObject({ ...extensionEnvelopeShape, method: z.literal('world.event.publish'), payload: extensionWorldEventSubmissionSchema }),
  z.strictObject({ ...extensionEnvelopeShape, method: z.literal('world.keepsake.offer'), payload: extensionWorldKeepsakeOfferSchema }),
  z.strictObject({ ...extensionEnvelopeShape, method: z.literal('operations.get'), payload: z.strictObject({ operationId: extensionIdSchema }) }),
])
export type ExtensionPortRequest = z.infer<typeof extensionPortRequestSchema>
export const extensionPortReplySchema = z.discriminatedUnion('ok', [
  z.strictObject({ ok: z.literal(true), operation: extensionOperationReceiptSchema }),
  z.strictObject({ ok: z.literal(false), error: z.enum(EXTENSION_ERRORS) }),
])
export type ExtensionPortReply = z.infer<typeof extensionPortReplySchema>

/** Reserved AppCommand variants; EX02 declares them, later consumers enable them. */
export const extensionBookCommandSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('extension.binding.configure'), instanceId: extensionIdSchema, expectedRevision: extensionVersionSchema }),
  /** The host binds this token to one book client and the exact event version. */
  z.strictObject({ type: z.literal('extension.event.presented'), viewToken: extensionIdSchema }),
  z.strictObject({ type: z.literal('extension.decision.presented'), viewToken: extensionIdSchema }),
  z.strictObject({ type: z.literal('extension.decision.choose'), viewToken: extensionIdSchema, optionKey: extensionIdSchema }),
  z.strictObject({ type: z.literal('extension.decision.reconcile'), operationId: extensionIdSchema }),
  z.strictObject({ type: z.literal('extension.schedule.focus'), viewToken: extensionIdSchema }),
  z.strictObject({ type: z.literal('extension.command.invoke'), viewToken: extensionIdSchema, args: extensionCommandArgsSchema.optional() }),
  z.strictObject({ type: z.literal('extension.command.confirm'), confirmToken: extensionIdSchema, approve: z.boolean() }),
  z.strictObject({ type: z.literal('extension.command.reconcile'), operationId: extensionIdSchema }),
])
export type ExtensionBookCommand = z.infer<typeof extensionBookCommandSchema>

export interface ExtensionWorldPresenceView {
  bindingId: string
  pluginId: string
  presence: ExtensionWorldPresence
  available: boolean
}

/** Safe projections. viewToken is host-issued, client-scoped and short-lived, not a capability lease. */
export interface ExtensionPortsView {
  revision: number
  /** Optional while older hosts/saved projections have no record collections. */
  records?: ExtensionRecordsView[]
  sheets?: ExtensionSheetView[]
  commands?: ExtensionCommandView[]
  worldPresence?: ExtensionWorldPresenceView[]
  deskPostmark?: ExtensionDeskPostmarkView | null
  events: { bindingId: string; event: ExtensionEvent; bookStatus: ExtensionDeliveryReceipt['status']; modelStatus: ExtensionDeliveryReceipt['status']; viewToken: string | null; available: boolean }[]
  decisions: { bindingId: string; decision: ExtensionDecision; state: 'pending' | 'submitting' | 'settled' | 'stale' | 'unavailable'; viewToken: string | null; operation: z.infer<typeof extensionOperationReceiptSchema> | null }[]
  schedules: { bindingId: string; snapshot: ExtensionScheduleSnapshot; focusTokens: Record<string, string> }[]
  originals: { bindingId: string; original: ExtensionOriginal; viewToken: string | null; available: boolean }[]
}
/** User-only result returned through a separate IPC method, never placed in the normal snapshot. */
export type ExtensionOriginalView = { ok: true; title: string; text: string; truncated: boolean } | { ok: false; error: typeof EXTENSION_ERRORS[number] }
