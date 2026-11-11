import { afterEach, describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { systemClock } from '../../src/main/clock'
import { ServiceNotDispatched, startExtensionService } from '../../src/main/extensions/service-transport'
import { prepareServiceConfiguration, pruneServiceConfigurations, readServiceLaunch, verifyServiceLaunch } from '../../src/main/extensions/service-config'
import type { ExtensionRuntimeBinding } from '../../src/shared/extension-runtime'

const methods = [{ name: 'records', effect: 'read' as const }, { name: 'propose', effect: 'proposal' as const }]
const instance = { pluginId: 'synthetic', instanceId: 'instance', generation: 1 }
const binding: ExtensionRuntimeBinding = { instance, artifactFingerprint: 'a'.repeat(64), adapterFingerprint: 'b'.repeat(64), config: { connection: 'opaque' },
  manifest: { lca: 2, id: 'synthetic', name: 'Synthetic', version: '1.0.0', hostApi: { major: 1, minimumMinor: 0 }, uses: ['tools'],
    dsh: { directory: 'adapter', engine: '0.2.2-rc.1', package: 'synthetic' },
    service: { protocol: 'stdio-v1', connectionKey: 'connection', permissions: ['read', 'write'], methods },
    capabilities: { required: ['tools', 'service.describe', 'service.read'], optional: [] }, dependencies: [], exclusiveSlots: [], configSchema: [], dataSchemaVersion: 1 },
  lease: { id: 'lease', bindingId: 'binding', instance, phase: 'prepare', capabilities: [], authorities: [], issuedAtMs: 0, expiresAtMs: Number.MAX_SAFE_INTEGER,
    scope: { owner: { userId: 'user', characterId: 'character', profileId: 'profile', dataRootId: 'root' }, worldId: null, projectId: null } } }
const childFile = resolve('scripts/fixtures/extension-service-child.mjs')
const launch = { command: process.execPath, args: [childFile], cwd: resolve('.'), files: [process.execPath, childFile].map(path => ({ path, sha256: createHash('sha256').update(readFileSync(path)).digest('hex') })) }
const roots: string[] = [], stops: (() => void)[] = []
afterEach(() => { for (const stop of stops.splice(0)) stop(); for (const root of roots.splice(0)) {
  const target = resolve(root), prefix = resolve(tmpdir(), 'lca-service-')
  if (!target.startsWith(prefix) || target === prefix) throw new Error('unsafe-fixture-cleanup')
  rmSync(target, { recursive: true, force: true })
}; delete process.env.SYNTHETIC_PARENT_PRIVATE_SECRET })
function start() {
  const dataDir = mkdtempSync(resolve(tmpdir(), 'lca-service-')); roots.push(dataDir)
  const faults: string[] = [], service = startExtensionService({ dataDir, clock: systemClock, binding, launch, fault: error => faults.push(error) })
  stops.push(service.stop)
  return { service, faults, dataDir }
}

describe('main-owned independent service transport', () => {
  it('authenticates the handshake and keeps control state separate from public calls and inherited secrets', async () => {
    process.env.SYNTHETIC_PARENT_PRIVATE_SECRET = 'must-not-inherit'
    const { service, faults } = start()
    expect((await service.open()).identity.instanceId).toBe('backend')
    expect(await service.call('records', { cursor: null }, 'operation', null)).toEqual({ kind: 'result', value: {
      opened: true, name: 'records', operationId: 'operation', input: { cursor: null }, inheritedSecret: false, controlKeyRemoved: true,
    } })
    expect(faults).toEqual([])
    service.stop()
    await expect(service.call('records', {}, 'later', null)).rejects.toThrow('unavailable')
  })
  it.each(['malformed', 'oversize'])('closes on %s responses without exposing the body', async mode => {
    const { service, faults } = start(); await service.open()
    await expect(service.call('records', { mode }, 'operation', null)).rejects.toThrow('invalid')
    expect(faults).toEqual(['invalid']); expect(service.alive()).toBe(false)
  })
  it('bounds a stalled request, rejects concurrent work, and never retries it', async () => {
    const { service, faults } = start(); await service.open()
    const pending = service.call('propose', { mode: 'hang' }, 'unchanged-operation', null)
    const refused = service.call('records', {}, 'other', null)
    await expect(refused).rejects.toThrow('busy')
    await expect(refused).rejects.toBeInstanceOf(ServiceNotDispatched)
    await expect(pending).rejects.toThrow('timeout')
    await expect(pending).rejects.not.toBeInstanceOf(ServiceNotDispatched)
    expect(faults).toEqual(['timeout']); expect(service.alive()).toBe(false)
  }, 8000)
  it('retires the service when a live backend loses its identity', async () => {
    const { service, faults } = start(); await service.open()
    expect(await service.call('records', { mode: 'identity-lost' }, 'operation', null)).toEqual({ kind: 'error', error: 'scope-mismatch' })
    expect(faults).toEqual(['scope-mismatch']); expect(service.alive()).toBe(false)
  })
  it('bounds missing executable failure without admitting calls', async () => {
    const dataDir = mkdtempSync(resolve(tmpdir(), 'lca-service-missing-')); roots.push(dataDir)
    const faults: string[] = [], service = startExtensionService({ dataDir, clock: systemClock, binding, launch: { ...launch, command: resolve(dataDir, 'absent-python.exe') }, fault: error => faults.push(error) })
    stops.push(service.stop)
    await expect(service.open()).rejects.toThrow('unavailable')
    expect(faults).toEqual(['unavailable']); expect(service.alive()).toBe(false)
  })
  it('keeps launch config private, rotates only changed connections and refuses program drift', () => {
    const dataDir = mkdtempSync(resolve(tmpdir(), 'lca-service-config-')); roots.push(dataDir)
    const first = prepareServiceConfiguration(dataDir, binding.manifest, { config: { account: 'account' }, service: launch }, {}) as Record<string, string>
    expect(first.account).toBe('account'); expect(Object.keys(first).sort()).toEqual(['account', 'connection'])
    expect(readServiceLaunch(dataDir, binding.manifest, first.connection)).toEqual(launch)
    expect(prepareServiceConfiguration(dataDir, binding.manifest, { config: { account: 'account' }, service: launch }, first)).toEqual(first)
    const changed = prepareServiceConfiguration(dataDir, binding.manifest, { config: {}, service: { ...launch, args: [...launch.args, 'extra'] } }, first) as Record<string, string>
    expect(changed.connection).not.toBe(first.connection)
    expect(() => prepareServiceConfiguration(dataDir, binding.manifest, { config: { connection: first.connection }, service: launch }, first)).toThrow()
    expect(() => readServiceLaunch(dataDir, { ...binding.manifest, id: 'foreign' }, first.connection)).toThrow('unavailable')
    expect(() => verifyServiceLaunch({ ...launch, files: launch.files.map(file => ({ ...file, sha256: '0'.repeat(64) })) })).toThrow('integrity-mismatch')
    expect(() => verifyServiceLaunch({ ...launch, files: [launch.files[0]] })).toThrow('integrity-mismatch')
    for (const flag of ['-c', '-e', '--eval', '-m', '--require']) expect(() => verifyServiceLaunch({ ...launch, args: [flag, childFile] })).toThrow('invalid')
    const real = resolve(dataDir, 'real'), link = resolve(dataDir, 'link'); mkdirSync(resolve(real, 'inside'), { recursive: true }); symlinkSync(real, link, 'junction')
    expect(() => verifyServiceLaunch({ ...launch, cwd: resolve(link, 'inside') })).toThrow('invalid')
    pruneServiceConfigurations(dataDir, [changed.connection])
    expect(() => readServiceLaunch(dataDir, binding.manifest, first.connection)).toThrow('unavailable')
    expect(readServiceLaunch(dataDir, binding.manifest, changed.connection).args).toEqual([...launch.args, 'extra'])
  })
})
