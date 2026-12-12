import { expect, expectTypeOf, it } from 'vitest'
import { extensionConfigValuesSchema, extensionRuntimeBindingSchema, extensionRuntimeControlSchema, extensionRuntimeReplySchema } from '../../src/shared/extension-runtime'
import type { ExtensionActivation, ExtensionCordisService, ExtensionPortSubmission } from '../../src/shared/extension-runtime'
import type { DshExtensionRequest } from '../../src/shared/dsh-extensions'

const instance = { pluginId: 'fixture.one', instanceId: 'host-instance', generation: 2 }
const scope = { owner: { userId: 'u', characterId: 'c', profileId: 'p', dataRootId: 'd' }, projectId: null, worldId: null }
const manifest = { lca: 2, id: instance.pluginId, name: '合成工具包', version: '1.0.0', uses: ['tools'], hostApi: { major: 1, minimumMinor: 0 }, dsh: { directory: 'dsh', package: 'fixture-one', engine: '0.2.2-rc.1' }, capabilities: { required: ['tools'], optional: [] }, dependencies: [], exclusiveSlots: [], configSchema: [], dataSchemaVersion: 1 }
const lease = { id: 'lease-2', bindingId: 'binding', instance, scope, phase: 'prepare', capabilities: [], authorities: [], issuedAtMs: 1, expiresAtMs: 100 }
const binding = { manifest, artifactFingerprint: 'a'.repeat(64), adapterFingerprint: 'b'.repeat(64), instance, lease, config: {} }

it('binds a private runtime activation to the same host instance and correct lease phase', () => {
  expect(extensionRuntimeBindingSchema.parse(binding)).toEqual(binding)
  expect(extensionRuntimeControlSchema.safeParse({ action: 'prepare', binding }).success).toBe(true)
  expect(extensionRuntimeControlSchema.safeParse({ action: 'activate', binding }).success).toBe(false)
  const active = { ...binding, lease: { ...lease, phase: 'active', capabilities: ['tools'] } }
  expect(extensionRuntimeControlSchema.safeParse({ action: 'activate', binding: active }).success).toBe(true)
  expect(extensionRuntimeControlSchema.safeParse({ action: 'prepare', binding: active }).success).toBe(false)
  expect(extensionRuntimeBindingSchema.safeParse({ ...active, lease: { ...active.lease, capabilities: [] } }).success).toBe(false)
  expect(extensionRuntimeBindingSchema.safeParse({ ...binding, config: { unlisted: 'value' } }).success).toBe(false)
  const configured = { ...binding, manifest: { ...manifest, configSchema: [{ key: 'count', label: '数量', type: 'integer', required: true, min: 1, max: 5 }] }, config: { count: 3 } }
  expect(extensionRuntimeBindingSchema.safeParse(configured).success).toBe(true)
  expect(extensionRuntimeBindingSchema.safeParse({ ...configured, config: { count: 6 } }).success).toBe(false)
  expect(extensionRuntimeBindingSchema.safeParse({ ...configured, config: {} }).success).toBe(false)
  for (const patch of [{ instance: { ...instance, generation: 1 } }, { manifest: { ...manifest, id: 'other.package' } }, { lease: { ...lease, instance: { ...instance, instanceId: 'foreign-instance' } } }]) expect(extensionRuntimeBindingSchema.safeParse({ ...binding, ...patch }).success).toBe(false)
  expect(extensionRuntimeControlSchema.safeParse({ action: 'revoke', instance, reason: 'disable', scope }).success).toBe(false)
})

it('uses finite config and fixed runtime replies rather than a general RPC transport', () => {
  expect(extensionConfigValuesSchema.safeParse({ endpoint: 'configured-reference', enabled: true, limit: 3 }).success).toBe(true)
  for (const value of [{ run: () => {} }, { nested: { password: 'synthetic' } }, { list: [] }, { value: Infinity }, { value: 'x'.repeat(4097) }, Object.fromEntries(Array.from({ length: 33 }, (_, i) => [`key${i}`, i]))]) expect(extensionConfigValuesSchema.safeParse(value).success).toBe(false)
  expect(extensionRuntimeReplySchema.safeParse({ states: [], handshake: null, reply: null, error: 'unsupported-capability' }).success).toBe(true)
  expect(extensionRuntimeReplySchema.safeParse({ states: [], handshake: null, reply: null, error: null, config: { password: 'synthetic' } }).success).toBe(false)
  expect(extensionRuntimeControlSchema.safeParse({ action: 'eval', code: 'anything' }).success).toBe(false)
  expectTypeOf<Extract<DshExtensionRequest, { action: 'bridge' }>['input']>().toEqualTypeOf<ReturnType<typeof extensionRuntimeControlSchema.parse>>()
  expectTypeOf<ExtensionPortSubmission>().not.toHaveProperty('capabilityLease')
  expectTypeOf<ExtensionActivation['bindingId']>().toEqualTypeOf<string>()
  expectTypeOf<ExtensionActivation>().not.toHaveProperty('capabilityLease')
  expectTypeOf<ExtensionCordisService>().not.toHaveProperty('patchCore')
})

it('carries the separate artifact family without widening ordinary event/original replies', () => {
  const request = { protocolVersion: 1, instance, bindingId: 'binding', capabilityLease: 'lease', operationId: 'status-read', requestHash: 'a'.repeat(64), conversation: null,
    method: 'provider.status', payload: { taskId: 'task', generationId: 'generation', operationId: 'original-write', requestHash: 'b'.repeat(64), upstreamTaskId: 'upstream' } }
  expect(extensionRuntimeControlSchema.safeParse({ action: 'artifact-request', request }).success).toBe(true)
  expect(extensionRuntimeControlSchema.safeParse({ action: 'request', request }).success).toBe(false)
  expect(extensionRuntimeControlSchema.safeParse({ action: 'artifact-request', request: { ...request, payload: { ...request.payload, path: 'C:/outside' } } }).success).toBe(false)
  const result = { kind: 'provider', result: { kind: 'pending', task: request.payload } }
  const envelope = { states: [], handshake: null, reply: null, error: null }
  expect(extensionRuntimeReplySchema.safeParse(envelope).success).toBe(true)
  expect(extensionRuntimeReplySchema.safeParse({ ...envelope, artifactReply: result }).success).toBe(true)
  expect(extensionRuntimeReplySchema.safeParse({ ...envelope, reply: result }).success).toBe(false)
  expect(extensionRuntimeReplySchema.safeParse({ ...envelope, reply: { kind: 'error', error: 'unavailable' }, artifactReply: result }).success).toBe(false)
  expect(extensionRuntimeReplySchema.safeParse({ ...envelope, artifactReply: { kind: 'binary', path: 'C:/outside' } }).success).toBe(false)
})
