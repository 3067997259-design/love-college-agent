import { describe, expect, it } from 'vitest'
import { extensionCodeManifestSchema } from '../../src/shared/extension-contract'
import { extensionServiceFrameSchema, extensionServiceRequestSchema, boundedServiceValue } from '../../src/shared/extension-services'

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
})
