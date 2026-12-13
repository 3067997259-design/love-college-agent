import { z } from 'zod'
import { EXTENSION_ERRORS, extensionConversationSchema, extensionEnvelopeShape, extensionHashSchema, extensionIdSchema, extensionInstanceSchema, extensionLabelSchema, extensionScopeSchema, extensionSourceSchema, extensionTimeSchema, extensionVersionSchema, type ExtensionError } from './extension-contract'

/** IM01 contract only. No filesystem path, signed URL, connection value or executable content. */
export const ARTIFACT_MIME_TYPES = ['text/plain', 'text/markdown', 'text/calendar', 'application/json', 'application/pdf', 'image/png', 'image/jpeg', 'image/webp', 'video/webm', 'audio/mpeg', 'audio/wav', 'model/gltf-binary'] as const
export const artifactMimeSchema = z.enum(ARTIFACT_MIME_TYPES)
export const ARTIFACT_MAX_BYTES = 64 * 1024 * 1024
export const ARTIFACT_CHUNK_BYTES = 1024 * 1024
const bytes = z.number().int().positive().max(ARTIFACT_MAX_BYTES)
const identifier = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,159}$/)
const distinct = <T>(items: T[]) => new Set(items).size === items.length
const sources = z.array(extensionSourceSchema).max(32).refine(items => distinct(items.map(item => JSON.stringify([item.bindingId, item.id, item.version]))))
const title = z.string().min(1).max(2000).refine(value => [...value].every(char => char.charCodeAt(0) > 31 && char.charCodeAt(0) !== 127))
const money = z.strictObject({ currency: z.string().regex(/^[A-Z]{3}$/), micros: z.number().int().nonnegative().safe() })
const mimeKind = (mime: string) => mime.startsWith('image/') ? 'image' : mime.startsWith('audio/') ? 'audio' : mime.startsWith('video/') ? 'video' : mime.startsWith('model/') ? 'model' : 'file'
export const artifactRefSchema = z.strictObject({ id: identifier, sha256: extensionHashSchema })
export type ArtifactRef = z.infer<typeof artifactRefSchema>

/** Provider names are declarations. Main binds the registration to one current runtime and scope. */
export const artifactProviderDeclarationSchema = z.strictObject({
  id: identifier, version: extensionVersionSchema, name: extensionLabelSchema,
  kinds: z.array(z.enum(['file', 'image', 'audio', 'video', 'model'])).min(1).max(5).refine(distinct),
  outputMimeTypes: z.array(artifactMimeSchema).min(1).max(ARTIFACT_MIME_TYPES.length).refine(distinct),
  maxOutputBytes: bytes, supportsStatus: z.boolean(), supportsCancel: z.boolean(),
  /** Upstream semantics, not permission to retry. Host never automatically resubmits unknown work. */
  idempotency: z.enum(['operation-id', 'none']),
}).refine(value => value.outputMimeTypes.every(mime => value.kinds.includes(mimeKind(mime))) && value.kinds.every(kind => value.outputMimeTypes.some(mime => mimeKind(mime) === kind)), 'provider-mime-kind-mismatch')
export type ArtifactProviderDeclaration = z.infer<typeof artifactProviderDeclarationSchema>
export const artifactProviderBindingSchema = z.strictObject({ id: identifier, version: extensionVersionSchema, bindingId: extensionIdSchema, instance: extensionInstanceSchema })
export type ArtifactProviderBinding = z.infer<typeof artifactProviderBindingSchema>
export const artifactProviderSelectionSchema = z.strictObject({ revision: extensionVersionSchema, kind: z.enum(['file', 'image', 'audio', 'video', 'model']), provider: artifactProviderBindingSchema.nullable() })
export type ArtifactProviderSelection = z.infer<typeof artifactProviderSelectionSchema>

/** Limits are host-selected. Zero calls without unlimited disables production. No price or real-service default is implied. */
export const artifactBudgetPolicySchema = z.strictObject({
  dailyCalls: z.number().int().min(0).max(10000),
  dailyMaximum: money.nullable(),
  unlimited: z.boolean().optional(),
}).refine(value => !value.unlimited || (value.dailyCalls === 0 && value.dailyMaximum === null), 'unlimited-policy-conflict')
export type ArtifactBudgetPolicy = z.infer<typeof artifactBudgetPolicySchema>
export const artifactReservationSchema = z.strictObject({
  id: identifier, ledgerId: identifier, taskId: identifier, dayKey: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), calls: z.literal(1),
  maximum: money.nullable(), state: z.enum(['reserved', 'charged', 'released', 'uncertain']), atMs: extensionTimeSchema,
})
export type ArtifactReservation = z.infer<typeof artifactReservationSchema>

/** Cache keys are compiled in main, never supplied by an adapter as proof of eligibility. */
export const artifactCacheKeySchema = z.strictObject({
  namespace: z.enum(['world-scene', 'document', 'other']), scope: extensionScopeSchema,
  /** Stable identity permits already-verified cache reads after restart, never a late task reply. */
  provider: artifactProviderBindingSchema.omit({ instance: true }), inputHash: extensionHashSchema, parametersHash: extensionHashSchema,
  /** A world scene must include its exact visit instance; same place does not mean same visit. */
  visitId: identifier.nullable(),
}).refine(value => (value.namespace === 'world-scene') === (value.visitId !== null) && (value.namespace !== 'world-scene' || value.scope.worldId !== null), 'cache-visit-mismatch')
export type ArtifactCacheKey = z.infer<typeof artifactCacheKeySchema>
export const artifactFallbackSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('none') }),
  z.strictObject({ kind: z.literal('builtin'), assetId: identifier }),
  z.strictObject({ kind: z.literal('artifact'), artifact: artifactRefSchema }),
])
export type ArtifactFallback = z.infer<typeof artifactFallbackSchema>

/** Offered bytes are untrusted until main reads, bounds and verifies MIME, length and SHA-256. */
export const artifactOfferSchema = z.strictObject({
  id: identifier, version: extensionVersionSchema, title, mime: artifactMimeSchema, bytes, sha256: extensionHashSchema,
  sources, usage: z.enum(['deliverable', 'illustration']), worldEffect: z.literal('none'),
  createdAtMs: extensionTimeSchema, expiresAtMs: extensionTimeSchema,
}).refine(value => value.expiresAtMs > value.createdAtMs, 'artifact-offer-expired')
export type ArtifactOffer = z.infer<typeof artifactOfferSchema>
// Issued by the host only, never accepted as a provider's approval.
export const sceneReceiptSchema = z.strictObject({
  policy: z.literal('paper-v1'), visitId: extensionIdSchema, briefHash: extensionHashSchema,
  imageHash: extensionHashSchema, requestHash: extensionHashSchema, observer: extensionIdSchema,
  observationId: extensionIdSchema, observedAtMs: extensionTimeSchema,
})
export type SceneReceipt = z.infer<typeof sceneReceiptSchema>
export const artifactDescriptorSchema = z.strictObject({
  ref: artifactRefSchema, title, mime: artifactMimeSchema, bytes, scope: extensionScopeSchema, sources,
  usage: z.enum(['deliverable', 'illustration']), worldEffect: z.literal('none'), createdAtMs: extensionTimeSchema,
  origin: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('import'), bindingId: extensionIdSchema, instance: extensionInstanceSchema, operationId: extensionIdSchema }),
    z.strictObject({ kind: z.literal('provider'), provider: artifactProviderBindingSchema, taskId: identifier, generationId: identifier, requestHash: extensionHashSchema, sceneReceipt: sceneReceiptSchema.optional() }),
  ]),
})
export type ArtifactDescriptor = z.infer<typeof artifactDescriptorSchema>

/** Host-only intent. Caller/model/renderer fields cannot stand in for source or budget authorization. */
export const artifactTaskRequestSchema = z.strictObject({
  id: identifier, generationId: identifier, operationId: extensionIdSchema, requestHash: extensionHashSchema,
  scope: extensionScopeSchema, conversation: extensionConversationSchema.nullable(), selection: artifactProviderSelectionSchema.refine(value => value.provider !== null),
  inputHash: extensionHashSchema, sources, usage: z.enum(['deliverable', 'illustration']), worldEffect: z.literal('none'),
  output: z.strictObject({ mime: artifactMimeSchema, maximumBytes: bytes }),
  reservation: artifactReservationSchema.refine(value => value.state === 'reserved'),
  createdAtMs: extensionTimeSchema, deadlineAtMs: extensionTimeSchema, cache: artifactCacheKeySchema.nullable(), fallback: artifactFallbackSchema,
}).superRefine((value, ctx) => {
  if (value.reservation.taskId !== value.id || value.reservation.atMs > value.createdAtMs || value.deadlineAtMs <= value.createdAtMs
    || value.deadlineAtMs - value.createdAtMs > 24 * 3600000
    || mimeKind(value.output.mime) !== value.selection.kind
    || value.usage === 'deliverable' && value.fallback.kind !== 'none'
    || value.cache && (JSON.stringify(value.cache.scope) !== JSON.stringify(value.scope) || value.cache.inputHash !== value.inputHash
      || value.cache.provider.id !== value.selection.provider?.id || value.cache.provider.version !== value.selection.provider?.version
      || value.cache.provider.bindingId !== value.selection.provider?.bindingId)) ctx.addIssue({ code: 'custom', message: 'task-authority-or-cache-mismatch' })
})
export type ArtifactTaskRequest = z.infer<typeof artifactTaskRequestSchema>

/** Ephemeral private channel only. Input digest and source grant must be independently verified by main. */
export const artifactProviderInputSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('text'), text: z.string().min(1).max(32000), references: z.array(artifactRefSchema).max(8).default([]), inputGrantId: identifier }),
  z.strictObject({ kind: z.literal('artifacts'), artifacts: z.array(artifactRefSchema).min(1).max(8), inputGrantId: identifier }),
])
export type ArtifactProviderInput = z.infer<typeof artifactProviderInputSchema>
export const artifactTaskLocatorSchema = z.strictObject({ taskId: identifier, generationId: identifier, operationId: extensionIdSchema, requestHash: extensionHashSchema, upstreamTaskId: identifier.nullable() })
export type ArtifactTaskLocator = z.infer<typeof artifactTaskLocatorSchema>
export const artifactReadGrantSchema = z.strictObject({ id: identifier, offer: artifactOfferSchema, scope: extensionScopeSchema, bindingId: extensionIdSchema, instance: extensionInstanceSchema, maximumBytes: bytes, expiresAtMs: extensionTimeSchema })
  .refine(value => value.maximumBytes >= value.offer.bytes && value.expiresAtMs <= value.offer.expiresAtMs && value.expiresAtMs > value.offer.createdAtMs, 'artifact-grant-mismatch')
export const artifactChunkSchema = z.strictObject({ grantId: identifier, offerId: identifier, sha256: extensionHashSchema, offset: extensionTimeSchema, bytes: z.number().int().positive().max(ARTIFACT_CHUNK_BYTES), totalBytes: bytes,
  base64: z.string().min(4).max(Math.ceil(ARTIFACT_CHUNK_BYTES / 3) * 4).regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/),
}).refine(value => value.offset + value.bytes <= value.totalBytes && value.base64.length / 4 * 3 - (value.base64.endsWith('==') ? 2 : value.base64.endsWith('=') ? 1 : 0) === value.bytes, 'artifact-chunk-length-mismatch')
export type ArtifactChunk = z.infer<typeof artifactChunkSchema>

/** New private dispatch family; IM01 does not enable any port or make an installed adapter executable. */
export const artifactHostRequestSchema = z.discriminatedUnion('method', [
  z.strictObject({ ...extensionEnvelopeShape, method: z.literal('artifacts.read'), payload: z.strictObject({ grant: artifactReadGrantSchema, offset: extensionTimeSchema, maximumBytes: z.number().int().positive().max(ARTIFACT_CHUNK_BYTES) }) }),
  z.strictObject({ ...extensionEnvelopeShape, method: z.literal('provider.start'), payload: z.strictObject({ request: artifactTaskRequestSchema, input: artifactProviderInputSchema }) }),
  z.strictObject({ ...extensionEnvelopeShape, method: z.literal('provider.status'), payload: artifactTaskLocatorSchema }),
  z.strictObject({ ...extensionEnvelopeShape, method: z.literal('provider.cancel'), payload: artifactTaskLocatorSchema }),
]).superRefine((value, ctx) => {
  const instanceMatches = (instance: z.infer<typeof extensionInstanceSchema>) => instance.pluginId === value.instance.pluginId && instance.instanceId === value.instance.instanceId && instance.generation === value.instance.generation
  if (value.method === 'artifacts.read') {
    const { grant, offset, maximumBytes } = value.payload
    if (grant.bindingId !== value.bindingId || !instanceMatches(grant.instance) || offset >= grant.offer.bytes || maximumBytes > grant.maximumBytes) ctx.addIssue({ code: 'custom', message: 'artifact-read-binding-mismatch' })
  } else if (value.method === 'provider.start') {
    const request = value.payload.request, provider = request.selection.provider
    if (!provider || provider.bindingId !== value.bindingId || !instanceMatches(provider.instance) || request.operationId !== value.operationId || request.requestHash !== value.requestHash
      || JSON.stringify(request.conversation) !== JSON.stringify(value.conversation)) ctx.addIssue({ code: 'custom', message: 'provider-start-binding-mismatch' })
  }
})
export type ArtifactHostRequest = z.infer<typeof artifactHostRequestSchema>
export const artifactProviderResultSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('pending'), task: artifactTaskLocatorSchema }),
  z.strictObject({ kind: z.literal('output'), task: artifactTaskLocatorSchema, offer: artifactOfferSchema }),
  z.strictObject({ kind: z.literal('failed'), task: artifactTaskLocatorSchema, error: z.enum(EXTENSION_ERRORS), effect: z.enum(['none', 'possible']) }),
  /** A confirmed upstream cancellation is not proof of a refund. */
  z.strictObject({ kind: z.literal('cancelled'), task: artifactTaskLocatorSchema }),
])
export type ArtifactProviderResult = z.infer<typeof artifactProviderResultSchema>
export const artifactHostReplySchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('chunk'), chunk: artifactChunkSchema }),
  z.strictObject({ kind: z.literal('provider'), result: artifactProviderResultSchema }),
  z.strictObject({ kind: z.literal('error'), error: z.enum(EXTENSION_ERRORS) }),
])
export type ArtifactHostReply = z.infer<typeof artifactHostReplySchema>
export const artifactPortRequestSchema = z.discriminatedUnion('method', [
  z.strictObject({ ...extensionEnvelopeShape, method: z.literal('artifacts.offer'), payload: artifactOfferSchema }),
  z.strictObject({ ...extensionEnvelopeShape, method: z.literal('providers.register'), payload: artifactProviderDeclarationSchema }),
  z.strictObject({ ...extensionEnvelopeShape, method: z.literal('providers.withdraw'), payload: z.strictObject({ id: identifier, version: extensionVersionSchema }) }),
])
export type ArtifactPortRequest = z.infer<typeof artifactPortRequestSchema>
export type ArtifactPortSubmission = ArtifactPortRequest extends infer T ? T extends ArtifactPortRequest ? Omit<T, 'protocolVersion' | 'instance' | 'bindingId' | 'capabilityLease' | 'requestHash'> : never : never
export const artifactPortReplySchema = z.discriminatedUnion('ok', [
  z.strictObject({ ok: z.literal(true), operationId: extensionIdSchema, requestHash: extensionHashSchema, status: z.enum(['registered', 'offered', 'withdrawn']) }),
  z.strictObject({ ok: z.literal(false), error: z.enum(EXTENSION_ERRORS) }),
])
export type ArtifactPortReply = z.infer<typeof artifactPortReplySchema>

export const artifactTaskStateSchema = z.strictObject({
  id: identifier, generationId: identifier, revision: extensionVersionSchema, provider: artifactProviderBindingSchema,
  status: z.enum(['reserved', 'submitting', 'pending', 'ready', 'failed', 'cancelled', 'outcome_unknown']),
  /** Time just before dispatch is persisted conservatively; it is not an upstream acceptance receipt. */
  attemptedAtMs: extensionTimeSchema.nullable(), createdAtMs: extensionTimeSchema, updatedAtMs: extensionTimeSchema,
  reservation: artifactReservationSchema, output: artifactRefSchema.nullable(),
  waitEnded: z.enum(['none', 'cancelled', 'timeout', 'disabled', 'source-retired', 'superseded']),
  error: z.enum(EXTENSION_ERRORS).nullable(), fallback: artifactFallbackSchema,
}).superRefine((value, ctx) => {
  if (value.reservation.taskId !== value.id || value.updatedAtMs < value.createdAtMs || value.attemptedAtMs !== null && (value.attemptedAtMs < value.createdAtMs || value.attemptedAtMs > value.updatedAtMs)
    || (value.status === 'ready') !== (value.output !== null)
    || value.status === 'ready' && (value.error !== null || value.attemptedAtMs === null || value.reservation.state !== 'charged')
    || value.status === 'failed' && value.error === null
    || value.status === 'cancelled' && value.error !== 'cancelled'
    || ['reserved', 'submitting', 'pending'].includes(value.status) && (value.error !== null || value.waitEnded !== 'none')
    || value.status === 'reserved' && (value.attemptedAtMs !== null || value.reservation.state !== 'reserved')
    || ['submitting', 'pending'].includes(value.status) && (value.attemptedAtMs === null || value.reservation.state !== 'charged')
    || value.status === 'outcome_unknown' && (value.attemptedAtMs === null || value.reservation.state !== 'uncertain' || value.error !== 'outcome-unknown')
    || ['failed', 'cancelled'].includes(value.status) && value.reservation.state !== (value.attemptedAtMs === null ? 'released' : 'charged')
    || value.reservation.state === 'released' && (value.attemptedAtMs !== null || !['cancelled', 'failed'].includes(value.status))) ctx.addIssue({ code: 'custom', message: 'inconsistent-artifact-task-state' })
})
export type ArtifactTaskState = z.infer<typeof artifactTaskStateSchema>

/** Client tokens are issued in main. Bytes/input/keys are absent from this safe projection. */
export const artifactProvidersViewSchema = z.strictObject({
  revision: extensionTimeSchema,
  providers: z.array(z.strictObject({ declaration: artifactProviderDeclarationSchema, binding: artifactProviderBindingSchema, available: z.boolean() })).max(128),
  selections: z.array(artifactProviderSelectionSchema).max(5).refine(items => distinct(items.map(item => item.kind))),
  policy: artifactBudgetPolicySchema, tasks: z.array(artifactTaskStateSchema).max(64),
  artifacts: z.array(z.strictObject({ descriptor: artifactDescriptorSchema, available: z.boolean(), hidden: z.boolean(), viewToken: extensionIdSchema.nullable(),
    /** Main-only UI marker: restored immutable files are readable history, not live provider inputs/actions. */
    historical: z.boolean().optional(),
  })).max(64),
})
export type ArtifactProvidersView = z.infer<typeof artifactProvidersViewSchema>
export const artifactProviderCommandSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('provider.select'), kind: artifactProviderSelectionSchema.shape.kind, provider: artifactProviderBindingSchema.nullable(), expectedRevision: extensionTimeSchema }),
  z.strictObject({ type: z.literal('provider.task.cancel'), taskId: identifier, expectedRevision: extensionVersionSchema }),
  z.strictObject({ type: z.literal('provider.task.reconcile'), taskId: identifier, expectedRevision: extensionVersionSchema }),
  z.strictObject({ type: z.literal('artifact.hide'), viewToken: extensionIdSchema }),
  z.strictObject({ type: z.literal('artifact.show'), viewToken: extensionIdSchema }),
])
export type ArtifactProviderCommand = z.infer<typeof artifactProviderCommandSchema>
export const artifactUserReadRequestSchema = z.strictObject({ viewToken: extensionIdSchema, offset: extensionTimeSchema })
export type ArtifactUserRead = { ok: true; ref: ArtifactRef; mime: z.infer<typeof artifactMimeSchema>; offset: number; totalBytes: number; base64: string } | { ok: false; error: ExtensionError }
