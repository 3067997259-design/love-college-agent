import { z } from 'zod'
import {
  EXTENSION_ERRORS, extensionCodeManifestSchema, extensionHashSchema, extensionIdSchema, extensionInstanceSchema,
  extensionLeaseSchema, extensionLifecycleSchema, extensionHandshakeSchema,
} from './extension-contract'
import type { ExtensionContributionHandle, ExtensionHandshake, ExtensionInstance, ExtensionScope } from './extension-contract'
import { extensionHostReplySchema, extensionHostRequestSchema } from './extension-ports'
import type { ExtensionHostReply, ExtensionHostRequest, ExtensionPortReply, ExtensionPortRequest } from './extension-ports'
import { artifactHostReplySchema, artifactHostRequestSchema } from './artifact-providers'

/** Main-private values. A schema's secret flag does not make this safe to log or project. */
export const extensionConfigValuesSchema = z.record(z.string().regex(/^[a-z][a-z0-9.-]{0,63}$/), z.union([z.string().max(4096), z.boolean(), z.number().int().safe()]))
  .refine((value) => Object.keys(value).length <= 32)
export type ExtensionConfigValues = z.infer<typeof extensionConfigValuesSchema>

export const extensionRuntimeBindingSchema = z.strictObject({
  manifest: extensionCodeManifestSchema, artifactFingerprint: extensionHashSchema, adapterFingerprint: extensionHashSchema,
  instance: extensionInstanceSchema, lease: extensionLeaseSchema, config: extensionConfigValuesSchema,
}).refine((binding) => binding.manifest.id === binding.instance.pluginId
  && binding.lease.instance.pluginId === binding.instance.pluginId
  && binding.lease.instance.instanceId === binding.instance.instanceId
  && binding.lease.instance.generation === binding.instance.generation, 'binding-instance-mismatch')
  .superRefine((binding, ctx) => {
    const fields = new Map(binding.manifest.configSchema.map((field) => [field.key, field]))
    const invalid = Object.keys(binding.config).some((key) => !fields.has(key)) || binding.manifest.configSchema.some((field) => {
      const value = binding.config[field.key]
      if (value === undefined) return field.required
      if (field.type === 'boolean') return typeof value !== 'boolean'
      if (field.type === 'integer') return typeof value !== 'number' || value < field.min || value > field.max
      if (field.type === 'choice') return typeof value !== 'string' || !field.options.includes(value)
      return typeof value !== 'string' || value.length > field.maxLength
    })
    const declared = [...binding.manifest.capabilities.required, ...binding.manifest.capabilities.optional]
    if (invalid) ctx.addIssue({ code: 'custom', message: 'configuration-does-not-match-schema' })
    if (binding.lease.capabilities.some((capability) => !declared.includes(capability))
      || binding.lease.phase === 'active' && binding.manifest.capabilities.required.some((capability) => !binding.lease.capabilities.includes(capability))) ctx.addIssue({ code: 'custom', message: 'lease-does-not-match-manifest' })
  })
export type ExtensionRuntimeBinding = z.infer<typeof extensionRuntimeBindingSchema>

/** Main -> DSH only, never AppCommand or model arguments. Paths come from an inspected local copy. */
export interface DshExtensionPackageProof {
  manifest: z.infer<typeof extensionCodeManifestSchema>
  root: string
  artifactFingerprint: string
  adapterFingerprint: string
}
export const extensionRuntimeControlSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('inspect') }),
  z.strictObject({ action: z.literal('prepare'), binding: extensionRuntimeBindingSchema }).refine((value) => value.binding.lease.phase === 'prepare'),
  z.strictObject({ action: z.literal('activate'), binding: extensionRuntimeBindingSchema }).refine((value) => value.binding.lease.phase === 'active'),
  z.strictObject({ action: z.literal('revoke'), instance: extensionInstanceSchema, reason: z.enum(['disable', 'restart', 'configuration', 'dependency', 'disconnect']) }),
  z.strictObject({ action: z.literal('request'), request: extensionHostRequestSchema }),
  z.strictObject({ action: z.literal('artifact-request'), request: artifactHostRequestSchema }),
])
export type ExtensionRuntimeControl = z.infer<typeof extensionRuntimeControlSchema>
export const extensionRuntimeReplySchema = z.strictObject({
  states: z.array(extensionLifecycleSchema).max(128), handshake: extensionHandshakeSchema.nullable(),
  reply: extensionHostReplySchema.nullable(), error: z.enum(EXTENSION_ERRORS).nullable(),
  /** Separate private binary/provider result. Legacy replies omit it. Never an ordinary tool result. */
  artifactReply: artifactHostReplySchema.nullable().optional(),
}).refine(value => value.reply === null || value.artifactReply == null, 'mixed-reply-families')
export type ExtensionRuntimeReply = z.infer<typeof extensionRuntimeReplySchema>

/** Opaque IPC correlation is independent of operation ID; no mutation is retried on transport timeout. */
export const extensionRuntimeCorrelationSchema = z.strictObject({ runtimeId: extensionIdSchema, requestId: extensionIdSchema })
export type ExtensionRuntimeCorrelation = z.infer<typeof extensionRuntimeCorrelationSchema>

type WithoutEnvelope<T> = T extends ExtensionPortRequest ? Omit<T, 'protocolVersion' | 'instance' | 'bindingId' | 'capabilityLease' | 'requestHash'> : never
export type ExtensionPortSubmission = WithoutEnvelope<ExtensionPortRequest>
export type ExtensionResourceKind = 'tools' | 'subscriptions' | 'schedules' | 'calls'

/** Cordis owns cleanup. These functions and AbortSignal never cross IPC or enter a saved record. */
export interface ExtensionActivation {
  readonly instance: ExtensionInstance
  /** Host binding for source metadata; never infer it from instanceId or configuration. */
  readonly bindingId: string
  readonly scope: ExtensionScope
  readonly config: Readonly<ExtensionConfigValues>
  readonly signal: AbortSignal
  /** Queue synchronous publication. Failure rolls back every staged contribution before active admission. */
  stage(kind: ExtensionResourceKind, register: () => (() => void | Promise<void>)): void
  own(kind: ExtensionResourceKind, dispose: () => void | Promise<void>): ExtensionContributionHandle
  call(input: ExtensionPortSubmission): Promise<ExtensionPortReply>
  /** Separate bounded artifact/provider family. Absent until its host implementation is enabled. */
  readonly artifacts?: { call(input: import('./artifact-providers').ArtifactPortSubmission): Promise<import('./artifact-providers').ArtifactPortReply> }
  /** Named operations on a separately configured local service. No host control/signing API. */
  readonly services?: { call(input: import('./extension-services').ExtensionServiceSubmission): Promise<import('./extension-services').ExtensionServiceReply> }
}
export interface ExtensionAdapter {
  /** Metadata/health only. No scan, model, write, autonomous timer or external registration. */
  prepare(input: { config: Readonly<ExtensionConfigValues>; signal: AbortSignal }): ExtensionHandshake | Promise<ExtensionHandshake>
  /** Contributions are provisional until every activation step succeeds. */
  activate(input: ExtensionActivation): void | Promise<void>
  /** Optional only when no relevant incoming capability is required. Missing handlers reject explicitly. */
  request?(input: ExtensionHostRequest, signal: AbortSignal): Promise<ExtensionHostReply>
  artifacts?(input: import('./artifact-providers').ArtifactHostRequest, signal: AbortSignal): Promise<import('./artifact-providers').ArtifactHostReply>
}
/** ctx.lca in the pinned DSH Cordis runtime. The service derives ownership from the calling fiber. */
export interface ExtensionCordisService {
  register(adapter: ExtensionAdapter): ExtensionContributionHandle
}
