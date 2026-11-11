import { z } from 'zod'
import { WORLD_AUTHORITIES } from './world'
import { worldContentManifestSchema, worldIdSchema, worldPackIdSchema, worldRelativeFileSchema, worldVersionSchema } from './world-schema'
import {
  entryBelongsToPack, extensionCommandDeclarationSchema, extensionPackAssetSchema,
  extensionSessionTopologySchema, extensionViewsDeclarationSchema,
} from './extension-views'

/** Protocol data only. Parsing is never an authorization or a lifecycle transition. */
export const EXTENSION_BRIDGE_VERSION = 1 as const
export const EXTENSION_PORTS = ['tools', 'events', 'originals', 'decisions', 'schedules', 'records', 'world', 'artifacts', 'providers', 'commands'] as const
export const EXTENSION_CAPABILITIES = ['service.describe', 'service.read', 'tools', 'events.publish', 'originals.provide', 'decisions.publish', 'decisions.resolve', 'schedules.publish', 'records.publish', 'world.read', 'world.publish', 'artifacts.publish', 'providers.register', 'commands.handle'] as const
export const EXTENSION_ERRORS = ['invalid', 'unsupported-version', 'unsupported-capability', 'scope-mismatch', 'stale-generation', 'stale-conversation', 'stale-version', 'lease-revoked', 'expired', 'inactive', 'busy', 'conflict', 'dependency-missing', 'dependency-cycle', 'integrity-mismatch', 'permission-denied', 'rhythm-deferred', 'quota-exhausted', 'source-retired', 'privacy-unavailable', 'not-presented', 'idempotency-conflict', 'not-found', 'cancelled', 'timeout', 'unavailable', 'outcome-unknown', 'internal'] as const
export type ExtensionError = typeof EXTENSION_ERRORS[number]
export type ExtensionCapability = typeof EXTENSION_CAPABILITIES[number]

export const extensionIdSchema = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.:@/-]{0,199}$/)
export const extensionHashSchema = z.string().regex(/^[a-f0-9]{64}$/)
export const extensionTimeSchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)
export const extensionVersionSchema = z.number().int().positive().max(Number.MAX_SAFE_INTEGER)
export const extensionLabelSchema = z.string().min(1).max(160).refine((value) => [...value].every((char) => char.charCodeAt(0) > 31 && char.charCodeAt(0) !== 127))
const distinct = <T>(values: T[]) => new Set(values).size === values.length
const capabilities = z.array(z.enum(EXTENSION_CAPABILITIES)).max(EXTENSION_CAPABILITIES.length).refine(distinct)
const portFor = (capability: ExtensionCapability) => capability.split('.')[0]

/** A finite form, not executable JSON Schema, templates, scripts or a prompt hook. */
export const extensionConfigFieldSchema = z.discriminatedUnion('type', [
  z.strictObject({ key: worldPackIdSchema, label: extensionLabelSchema, type: z.literal('string'), required: z.boolean(), secret: z.boolean(), maxLength: z.number().int().min(1).max(4096) }),
  z.strictObject({ key: worldPackIdSchema, label: extensionLabelSchema, type: z.literal('boolean'), required: z.boolean() }),
  z.strictObject({ key: worldPackIdSchema, label: extensionLabelSchema, type: z.literal('integer'), required: z.boolean(), min: z.number().int().safe(), max: z.number().int().safe() }).refine((field) => field.min <= field.max),
  z.strictObject({ key: worldPackIdSchema, label: extensionLabelSchema, type: z.literal('choice'), required: z.boolean(), options: z.array(extensionLabelSchema).min(1).max(16).refine(distinct) }),
])

/** Pure content retains the exact WB01 contract. Code is always a DSH directory. */
export const extensionCodeManifestSchema = z.strictObject({
  lca: z.literal(2), id: worldPackIdSchema, version: worldVersionSchema, name: extensionLabelSchema,
  uses: z.array(z.enum(EXTENSION_PORTS)).min(1).max(EXTENSION_PORTS.length).refine(distinct),
  hostApi: z.strictObject({ major: z.literal(1), minimumMinor: z.union([z.literal(0), z.literal(1)]) }),
  dsh: z.strictObject({ directory: worldRelativeFileSchema, engine: z.literal('0.2.2-rc.1'), package: z.string().regex(/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/).max(214) }),
  content: worldContentManifestSchema.shape.content.optional(),
  assets: z.array(extensionPackAssetSchema).max(128).optional(),
  session: extensionSessionTopologySchema.optional(),
  commands: z.array(extensionCommandDeclarationSchema).max(32).optional(),
  views: extensionViewsDeclarationSchema.optional(),
  service: z.strictObject({
    protocol: z.enum(['mcp', 'http', 'stdio-v1']), connectionKey: worldPackIdSchema,
    permissions: z.array(z.enum(['read', 'write'])).min(1).max(2).refine(distinct),
    /** Finite reviewed operations. Proposals may not mint a choice, read grant or execute a decision. */
    methods: z.array(z.strictObject({ name: z.string().regex(/^[a-z][a-z0-9_.-]{0,63}$/), effect: z.enum(['read', 'proposal']) })).min(1).max(64)
      .refine((items) => distinct(items.map((item) => item.name))).optional(),
  }).refine((value) => value.protocol === 'stdio-v1' ? !!value.methods && value.permissions.includes('read')
    && (!value.methods.some((method) => method.effect === 'proposal') || value.permissions.includes('write')) : value.methods === undefined).optional(),
  capabilities: z.strictObject({ required: capabilities, optional: capabilities }),
  dependencies: z.array(z.strictObject({ id: worldPackIdSchema, version: worldVersionSchema })).max(32),
  /** Host-selected providers may claim an exclusive slot; registration is not selection. */
  exclusiveSlots: z.array(worldPackIdSchema).max(16).refine(distinct),
  configSchema: z.array(extensionConfigFieldSchema).max(32),
  dataSchemaVersion: extensionVersionSchema,
}).superRefine((manifest, ctx) => {
  const all = [...manifest.capabilities.required, ...manifest.capabilities.optional]
  if (!distinct(all) || all.some((capability) => portFor(capability) === 'service' ? !manifest.service : !manifest.uses.includes(portFor(capability) as typeof EXTENSION_PORTS[number]))) ctx.addIssue({ code: 'custom', message: 'undeclared-or-duplicate-capability' })
  if (manifest.content && !manifest.uses.includes('world')) ctx.addIssue({ code: 'custom', message: 'content-requires-world' })
  if (!distinct(manifest.dependencies.map((entry) => entry.id)) || manifest.dependencies.some((entry) => entry.id === manifest.id)) ctx.addIssue({ code: 'custom', message: 'invalid-dependencies' })
  if (!distinct(manifest.configSchema.map((field) => field.key))) ctx.addIssue({ code: 'custom', message: 'duplicate-config-field' })
  if (manifest.service && !manifest.configSchema.some((field) => field.key === manifest.service!.connectionKey && field.type === 'string')) ctx.addIssue({ code: 'custom', message: 'missing-service-configuration' })

  const usesModloader11 = manifest.assets !== undefined || manifest.session !== undefined || manifest.commands !== undefined || manifest.views !== undefined || all.includes('commands.handle')
  if (usesModloader11 && manifest.hostApi.minimumMinor < 1) ctx.addIssue({ code: 'custom', message: 'modloader-features-require-host-1.1' })

  if (manifest.assets) {
    if (!distinct(manifest.assets.map((asset) => asset.id)) || !distinct(manifest.assets.map((asset) => asset.file))
      || manifest.assets.some((asset) => !entryBelongsToPack(asset.id, manifest.id))) ctx.addIssue({ code: 'custom', message: 'invalid-pack-assets' })
  }

  const hasCommands = (manifest.commands?.length ?? 0) > 0
  if (hasCommands !== all.includes('commands.handle')) ctx.addIssue({ code: 'custom', message: 'commands-capability-mismatch' })
  if (manifest.commands && (!distinct(manifest.commands.map((cmd) => cmd.id)) || manifest.commands.some((cmd) => !entryBelongsToPack(cmd.id, manifest.id)))) {
    ctx.addIssue({ code: 'custom', message: 'invalid-command-declarations' })
  }

  if (manifest.session?.mode === 'none' && all.includes('tools')) ctx.addIssue({ code: 'custom', message: 'sessionless-plugin-cannot-mount-tools' })
  if (manifest.session?.mode === 'isolated-world' && !manifest.uses.some((port) => port === 'world' || port === 'tools' || port === 'events')) {
    ctx.addIssue({ code: 'custom', message: 'isolated-world-requires-world-or-session-port' })
  }

  if (manifest.views) {
    const commandIds = new Set((manifest.commands ?? []).map((cmd) => cmd.id))
    if (manifest.views.sheets.some((sheet) => !entryBelongsToPack(sheet.id, manifest.id))) ctx.addIssue({ code: 'custom', message: 'invalid-sheet-namespace' })
    if (manifest.views.deskPostmarkWorldId != null) {
      if (!manifest.uses.includes('world')) ctx.addIssue({ code: 'custom', message: 'desk-postmark-requires-world-port' })
      if (manifest.session?.mode === 'isolated-world' && manifest.views.deskPostmarkWorldId !== manifest.session.worldId) {
        ctx.addIssue({ code: 'custom', message: 'desk-postmark-world-mismatch' })
      }
    }
    for (const sheet of manifest.views.sheets) {
      for (const section of sheet.sections) {
        if ((section.kind === 'toolbar' || section.kind === 'world-presence') && section.commandIds.some((id) => !commandIds.has(id))) {
          ctx.addIssue({ code: 'custom', message: 'unresolved-view-command' })
        }
        if (section.kind === 'records' && !manifest.uses.includes('records')) ctx.addIssue({ code: 'custom', message: 'records-section-requires-records-port' })
        if (section.kind === 'schedules' && !manifest.uses.includes('schedules')) ctx.addIssue({ code: 'custom', message: 'schedules-section-requires-schedules-port' })
        if (section.kind === 'decisions' && !manifest.uses.includes('decisions')) ctx.addIssue({ code: 'custom', message: 'decisions-section-requires-decisions-port' })
        if (section.kind === 'world-presence') {
          if (!manifest.uses.includes('world')) ctx.addIssue({ code: 'custom', message: 'world-presence-section-requires-world-port' })
          if (manifest.session?.mode === 'isolated-world' && section.worldId !== manifest.session.worldId) {
            ctx.addIssue({ code: 'custom', message: 'world-presence-section-world-mismatch' })
          }
        }
      }
    }
  }
})
export const extensionManifestSchema = z.union([worldContentManifestSchema, extensionCodeManifestSchema])
export type ExtensionManifest = z.infer<typeof extensionManifestSchema>
export type ExtensionCodeManifest = z.infer<typeof extensionCodeManifestSchema>
export type ExtensionConfigField = z.infer<typeof extensionConfigFieldSchema>

/** Main hashes all regular files, including manifest, assets and vendored dependencies. No links. */
export const extensionArtifactSchema = z.strictObject({
  sha256: extensionHashSchema,
  files: z.array(z.strictObject({ path: worldRelativeFileSchema, bytes: extensionTimeSchema, sha256: extensionHashSchema })).min(1).max(20000),
}).refine((artifact) => distinct(artifact.files.map((file) => file.path.toLowerCase())), 'duplicate-artifact-path')
export type ExtensionArtifact = z.infer<typeof extensionArtifactSchema>

/** Opaque identities, never paths. Only main constructs scope from the selected profile. */
export const extensionOwnerSchema = z.strictObject({ userId: extensionIdSchema, characterId: extensionIdSchema, profileId: extensionIdSchema, dataRootId: extensionIdSchema })
export const extensionScopeSchema = z.strictObject({ owner: extensionOwnerSchema, worldId: worldIdSchema.nullable(), projectId: extensionIdSchema.nullable() })
export const extensionInstanceSchema = z.strictObject({ pluginId: worldPackIdSchema, instanceId: extensionIdSchema, generation: extensionVersionSchema })
export const extensionConversationSchema = z.strictObject({ sessionId: extensionIdSchema, revision: extensionIdSchema, turnId: extensionIdSchema })
export type ExtensionScope = z.infer<typeof extensionScopeSchema>
export type ExtensionInstance = z.infer<typeof extensionInstanceSchema>
export type ExtensionConversation = z.infer<typeof extensionConversationSchema>

/** Private grant: not a snapshot, export or plugin self-declaration. */
export const extensionLeaseSchema = z.strictObject({
  id: extensionIdSchema, bindingId: extensionIdSchema, instance: extensionInstanceSchema, scope: extensionScopeSchema,
  phase: z.enum(['prepare', 'active', 'reconcile']), capabilities,
  authorities: z.array(z.enum(WORLD_AUTHORITIES)).max(4).refine(distinct),
  issuedAtMs: extensionTimeSchema, expiresAtMs: extensionTimeSchema,
}).refine((lease) => lease.expiresAtMs > lease.issuedAtMs
  && (lease.phase === 'active' || (lease.authorities.length === 0 && lease.capabilities.every((capability) => capability === 'service.describe' || capability === 'service.read'))), 'invalid-lease-phase-or-time')
export type ExtensionLease = z.infer<typeof extensionLeaseSchema>

/** The host binds the transport to instance + binding + lease. There is no caller-supplied scope. */
export const extensionEnvelopeShape = {
  protocolVersion: z.literal(EXTENSION_BRIDGE_VERSION), instance: extensionInstanceSchema, bindingId: extensionIdSchema,
  capabilityLease: extensionIdSchema, operationId: extensionIdSchema, requestHash: extensionHashSchema,
  conversation: extensionConversationSchema.nullable(),
}
export interface ExtensionCallEnvelope<T> extends z.infer<z.ZodObject<typeof extensionEnvelopeShape>> { payload: T }

/** Backend identity is independent of plugin generation and conversation revision. */
export const extensionServiceBindingSchema = z.strictObject({
  id: extensionIdSchema, instance: extensionInstanceSchema, scope: extensionScopeSchema,
  serviceInstanceId: extensionIdSchema, datasetEpoch: extensionIdSchema, accountScope: extensionIdSchema,
  bindingEpoch: extensionVersionSchema, protocolVersion: extensionVersionSchema, backendVersion: extensionLabelSchema,
})
export type ExtensionServiceBinding = z.infer<typeof extensionServiceBindingSchema>

/** Metadata only; the original body cannot travel in this reference. */
export const extensionSourceSchema = z.strictObject({ bindingId: extensionIdSchema, id: extensionIdSchema, version: extensionVersionSchema, sha256: extensionHashSchema })
export type ExtensionSource = z.infer<typeof extensionSourceSchema>
export const extensionEntityVersionSchema = z.strictObject({ id: extensionIdSchema, version: extensionVersionSchema })

export const extensionOperationReceiptSchema = z.strictObject({
  operationId: extensionIdSchema, requestHash: extensionHashSchema, bindingId: extensionIdSchema,
  outcome: z.enum(['pending', 'committed', 'rejected', 'cancelled', 'outcome_unknown']),
  effect: z.enum(['none', 'possible', 'confirmed']), error: z.enum(EXTENSION_ERRORS).nullable(),
  atMs: extensionTimeSchema, externalReceiptId: extensionIdSchema.nullable(),
  versions: z.array(extensionEntityVersionSchema).max(128).refine((items) => distinct(items.map((item) => item.id))),
}).superRefine((receipt, ctx) => {
  if ((receipt.outcome === 'committed' && (receipt.effect !== 'confirmed' || receipt.error !== null))
    || (receipt.outcome === 'outcome_unknown' && (receipt.effect !== 'possible' || receipt.error !== 'outcome-unknown'))
    || (['rejected', 'cancelled'].includes(receipt.outcome) && receipt.effect !== 'none')
    || (receipt.outcome === 'pending' && receipt.effect === 'confirmed')
    || (receipt.outcome === 'rejected' && receipt.error === null)) ctx.addIssue({ code: 'custom', message: 'inconsistent-operation-outcome' })
})
export type ExtensionOperationReceipt = z.infer<typeof extensionOperationReceiptSchema>

export const extensionLifecycleSchema = z.strictObject({
  instance: extensionInstanceSchema, revision: extensionVersionSchema, fingerprint: extensionHashSchema,
  enabledIntent: z.boolean(), phase: z.enum(['inactive', 'preparing', 'activating', 'active', 'paused', 'stopping', 'failed']),
  admitsCalls: z.boolean(), error: z.enum(EXTENSION_ERRORS).nullable(),
  stop: z.enum(['not-requested', 'pending', 'disposed', 'restart-required']),
  /** A DSH recycle can affect every active session; not per-plugin process isolation. */
  affectedSessions: z.number().int().min(0).max(10000),
  resources: z.strictObject({ tools: extensionTimeSchema, subscriptions: extensionTimeSchema, schedules: extensionTimeSchema, calls: extensionTimeSchema }),
}).refine((state) => state.admitsCalls === (state.phase === 'active') && (!state.admitsCalls || state.enabledIntent)
  && (state.phase !== 'active' || state.stop === 'not-requested')
  && (state.phase !== 'inactive' || Object.values(state.resources).every((count) => count === 0))
  && (state.stop !== 'disposed' || (Object.values(state.resources).every((count) => count === 0) && !state.admitsCalls)), 'inconsistent-lifecycle')
export type ExtensionLifecycle = z.infer<typeof extensionLifecycleSchema>

/** Read-only negotiation precedes activation; it cannot authorize scanning or another write. */
export const extensionHandshakeSchema = z.strictObject({ protocolVersion: z.literal(1), packageId: worldPackIdSchema, packageVersion: worldVersionSchema, supportedCapabilities: capabilities })
export type ExtensionHandshake = z.infer<typeof extensionHandshakeSchema>

/** Runtime callbacks and AbortSignal stay inside the Cordis adapter, never in JSON messages. */
export interface ExtensionContributionHandle { dispose(): Promise<void> }
