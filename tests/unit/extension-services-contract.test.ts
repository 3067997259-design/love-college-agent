import { describe, expect, it } from 'vitest'
import { extensionCodeManifestSchema, extensionOperationReceiptSchema } from '../../src/shared/extension-contract'
import { extensionServiceFrameSchema, extensionServiceRequestSchema, boundedServiceValue } from '../../src/shared/extension-services'
import { extensionDecisionSchema, extensionOriginalSchema, extensionSourceInputSchema } from '../../src/shared/extension-ports'

const envelope = { protocolVersion: 1, instance: { pluginId: 'example', instanceId: 'instance', generation: 1 },
  bindingId: 'binding', capabilityLease: 'lease', operationId: 'operation', requestHash: 'a'.repeat(64), conversation: null }
const manifest = { lca: 2, id: 'example', name: 'Example', version: '1.0.0', hostApi: { major: 1, minimumMinor: 0 },
  uses: ['tools'], dsh: { directory: 'adapter', package: 'example', engine: '0.2.2-rc.1' },
  service: { protocol: 'stdio-v1', connectionKey: 'connection', permissions: ['read', 'write'], methods: [{ name: 'records', effect: 'read' }, { name: 'propose', effect: 'proposal' }] },
  capabilities: { required: ['service.describe', 'service.read', 'tools'], optional: [] }, dependencies: [], exclusiveSlots: [],
  configSchema: [{ key: 'connection', label: 'Connection', type: 'string', required: true, secret: false, maxLength: 160 }], dataSchemaVersion: 1 }

describe('separate local service contract', () => {
  it('requires a finite reviewed catalog and explicit write permission for proposals; preserves old declarations', () => {
    expect(extensionCodeManifestSchema.safeParse(manifest).success).toBe(true)
    for (const service of [
      { ...manifest.service, methods: undefined }, { ...manifest.service, permissions: ['read'] },
      { ...manifest.service, methods: [manifest.service.methods[0], manifest.service.methods[0]] },
      { ...manifest.service, methods: [{ name: 'https://remote.invalid', effect: 'read' }] },
      { ...manifest.service, methods: [{ name: 'confirm', effect: 'choice' }] },
    ]) expect(extensionCodeManifestSchema.safeParse({ ...manifest, service }).success).toBe(false)
    for (const protocol of ['http', 'mcp']) expect(extensionCodeManifestSchema.safeParse({ ...manifest,
      service: { protocol, connectionKey: 'connection', permissions: ['read'] } }).success).toBe(true)
  })
  it('never accepts a host grant, arbitrary launch settings or forged conversation through the adapter call', () => {
    const call = { ...envelope, method: 'service.call', payload: { name: 'records', input: { cursor: null } } }
    expect(extensionServiceRequestSchema.safeParse(call).success).toBe(true)
    for (const extra of [{ mac: 'a'.repeat(64) }, { host_control: {} }, { command: 'python' }, { conversation: { sessionId: 's', revision: 'r', turnId: 't' } }])
      expect(extensionServiceRequestSchema.safeParse({ ...call, ...extra }).success).toBe(false)
    for (const name of ['https://host/path', '../run', 'a'.repeat(65), ''])
      expect(extensionServiceRequestSchema.safeParse({ ...call, payload: { name, input: {} } }).success).toBe(false)
    expect(extensionServiceRequestSchema.safeParse({ ...call, payload: { name: 'records' } }).success).toBe(false)
    expect(extensionServiceFrameSchema.safeParse({ kind: 'call', id: 'r', operationId: 'o', name: 'records', input: {}, control: {} }).success).toBe(false)
  })
  it('bounds JSON by UTF-8 bytes, shape and valid Unicode without truncating titles', () => {
    expect(boundedServiceValue({ title: '学'.repeat(16000), list: [null, true, 1, '😀'] })).toBe(true)
    let deep: unknown = null
    for (let n = 0; n < 26; n++) deep = [deep]
    const cycle: unknown[] = []; cycle.push(cycle)
    for (const value of [undefined, Number.NaN, 1.5, Number.MAX_SAFE_INTEGER + 1, '\uD800', '\uDC00', deep, cycle,
      new Map(), { text: 'x'.repeat(131073) }, { a: '学'.repeat(100000), b: '学'.repeat(100000) },
      Array.from({ length: 2001 }, () => null), JSON.parse('{"__proto__":{}}')]) expect(boundedServiceValue(value)).toBe(false)
  })
  it('preserves backend-sized titles and options, while successful-input evidence stays a separate signed control field', () => {
    const source = { bindingId: 'binding', id: 'source', version: 1, sha256: 'a'.repeat(64) }
    const original = { id: 'original', source, title: '😀'.repeat(16000), mediaType: 'text/plain', totalChars: 100, expiresAtMs: 1000 }
    expect(extensionOriginalSchema.parse(original).title).toBe(original.title)
    const decision = { id: 'decision', version: 1, source, title: original.title, summary: original.title, optionsHash: 'b'.repeat(64),
      options: Array.from({ length: 20 }, (_, i) => ({ key: 'option-' + i, label: '😀'.repeat(4000), effect: '显示完整影响' })),
      expectedVersions: Array.from({ length: 128 }, (_, i) => ({ id: 'entity-' + i, version: 1 })), expiresAtMs: 1000 }
    expect(extensionDecisionSchema.safeParse(decision).success).toBe(true)
    expect(extensionOperationReceiptSchema.safeParse({ operationId: 'operation', requestHash: 'a'.repeat(64), bindingId: 'binding',
      outcome: 'committed', effect: 'confirmed', error: null, atMs: 1000, externalReceiptId: 'backend-operation', versions: decision.expectedVersions }).success).toBe(true)
    expect(extensionDecisionSchema.safeParse({ ...decision, options: [...decision.options, { key: '21', label: 'x', effect: 'x' }] }).success).toBe(false)
    const input = { id: 'read', source, conversation: { sessionId: 'session', revision: 'revision', turnId: 'turn' }, start: 0, end: 100, sha256: source.sha256, expiresAtMs: 1000 }
    expect(extensionSourceInputSchema.parse(input)).toEqual(input)
    expect(extensionSourceInputSchema.safeParse({ ...input, text: 'original' }).success).toBe(false)
    expect(extensionServiceRequestSchema.safeParse({ ...envelope, method: 'service.call', payload: { name: 'propose', input: {} }, inputs: [input] }).success).toBe(false)
    expect(extensionServiceFrameSchema.safeParse({ kind: 'control', id: 'frame', expiresAtMs: 1000, mac: 'a'.repeat(64),
      control: { kind: 'conversation', conversation: input.conversation, inputs: [input] } }).success).toBe(true)
  })
})
