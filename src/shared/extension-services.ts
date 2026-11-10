import { z } from 'zod'
import {
  EXTENSION_ERRORS, extensionConversationSchema, extensionEnvelopeShape, extensionHashSchema,
  extensionIdSchema, extensionScopeSchema, extensionTimeSchema,
} from './extension-contract'
import { extensionHostReplySchema, extensionHostRequestSchema, extensionSourceInputSchema } from './extension-ports'
import { artifactHostReplySchema, artifactHostRequestSchema } from './artifact-providers'

/** A separate local-service family, never an AppCommand, tool authorization or arbitrary renderer RPC. */
export const EXTENSION_SERVICE_PROTOCOL = 'lca-service.v1' as const
export const SERVICE_FRAME_BYTES = 1_048_576
export const SERVICE_VALUE_BYTES = 524_288
const method = z.string().regex(/^[a-z][a-z0-9_.-]{0,63}$/)

// Keep the protocol independent of a provider's domain. Its reviewed adapter and backend validate
// the finite operation payload. This bound is NOT a claim that third-party text is trustworthy.
export function boundedServiceValue(value: unknown): boolean {
  let nodes = 0
  const visit = (item: unknown, depth: number): boolean => {
    if (++nodes > 32_000 || depth > 24) return false
    if (item === null || typeof item === 'boolean') return true
    if (typeof item === 'number') return Number.isSafeInteger(item)
    if (typeof item === 'string') return item.length <= 131_072 && !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(item)
    if (Array.isArray(item)) return item.length <= 2_000 && item.every((child) => visit(child, depth + 1))
    if (typeof item !== 'object' || Object.getPrototypeOf(item) !== Object.prototype) return false
    const entries = Object.entries(item)
    return entries.length <= 128 && entries.every(([key, child]) => key.length <= 160 && !['__proto__', 'prototype', 'constructor'].includes(key) && visit(child, depth + 1))
  }
  try { return visit(value, 0) && new TextEncoder().encode(JSON.stringify(value)).length <= SERVICE_VALUE_BYTES } catch { return false }
}
export const extensionServiceValueSchema = z.unknown().refine(boundedServiceValue, 'invalid-service-value')
export const extensionServiceIdentitySchema = z.strictObject({
  providerId: extensionIdSchema, instanceId: extensionIdSchema, datasetEpoch: extensionIdSchema, accountScope: extensionIdSchema,
})
export const extensionServiceDescriptionSchema = z.strictObject({
  protocol: z.literal(EXTENSION_SERVICE_PROTOCOL), identity: extensionServiceIdentitySchema,
  methods: z.array(z.strictObject({ name: method, effect: z.enum(['read', 'proposal']) })).min(1).max(64)
    .refine((items) => new Set(items.map((item) => item.name)).size === items.length),
  capabilities: z.array(method).max(128).refine((items) => new Set(items).size === items.length),
})
export const extensionServiceRequestSchema = z.discriminatedUnion('method', [
  z.strictObject({ ...extensionEnvelopeShape, conversation: z.null(), method: z.literal('service.describe'), payload: z.strictObject({}) }),
  z.strictObject({ ...extensionEnvelopeShape, conversation: z.null(), method: z.literal('service.call'), payload: z.strictObject({ name: method, input: extensionServiceValueSchema }) }),
])
export type ExtensionServiceRequest = z.infer<typeof extensionServiceRequestSchema>
export type ExtensionServiceSubmission = ExtensionServiceRequest extends infer T ? T extends ExtensionServiceRequest
  ? Omit<T, 'protocolVersion' | 'instance' | 'bindingId' | 'capabilityLease' | 'requestHash' | 'conversation'> : never : never
export const extensionServiceReplySchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('description'), description: extensionServiceDescriptionSchema }),
  z.strictObject({ kind: z.literal('result'), value: extensionServiceValueSchema }),
  z.strictObject({ kind: z.literal('error'), error: z.enum(EXTENSION_ERRORS) }),
])
export type ExtensionServiceReply = z.infer<typeof extensionServiceReplySchema>

/** Native-file-selected configuration. Never serialized into DSH bindings or ordinary projections. */
export const extensionServiceLaunchSchema = z.strictObject({
  command: z.string().min(1).max(4096), args: z.array(z.string().max(4096)).max(32),
  cwd: z.string().min(1).max(4096),
  /** Pins service code selected by the user. Runtime checks each regular file before spawning. */
  files: z.array(z.strictObject({ path: z.string().min(1).max(4096), sha256: extensionHashSchema })).min(1).max(32),
})
export type ExtensionServiceLaunch = z.infer<typeof extensionServiceLaunchSchema>

/** Only main constructs/signs these frames. The public call API has no host-request or signer. */
export const extensionServiceControlSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('open'), bindingId: extensionIdSchema, scope: extensionScopeSchema,
    config: extensionServiceValueSchema, sessionId: extensionIdSchema }),
  z.strictObject({ kind: z.literal('port'), request: extensionHostRequestSchema }),
  z.strictObject({ kind: z.literal('artifact'), request: artifactHostRequestSchema }),
  z.strictObject({ kind: z.literal('conversation'), conversation: extensionConversationSchema.nullable(), inputs: z.array(extensionSourceInputSchema).max(32).optional() }),
])
export const extensionServiceFrameSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('control'), id: extensionIdSchema, expiresAtMs: extensionTimeSchema,
    control: extensionServiceControlSchema, mac: extensionHashSchema }),
  z.strictObject({ kind: z.literal('call'), id: extensionIdSchema, operationId: extensionIdSchema,
    name: method, input: extensionServiceValueSchema }),
])
export const extensionServiceFrameReplySchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('service'), id: extensionIdSchema, reply: extensionServiceReplySchema }),
  z.strictObject({ kind: z.literal('port'), id: extensionIdSchema, reply: extensionHostReplySchema }),
  z.strictObject({ kind: z.literal('artifact'), id: extensionIdSchema, reply: artifactHostReplySchema }),
  z.strictObject({ kind: z.literal('ack'), id: extensionIdSchema }),
])
