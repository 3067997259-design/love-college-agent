import { cpSync, existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { createManualClock } from '../../src/main/clock'
import { configureV2Package, ensureExtensionCatalogIds, extensionPrivateCredentials, inspectV2Candidate, prepareV2Boot, quarantineV2Instance, readExtensionCatalog, rememberV2Package, setV2Enabled, v2InactiveView } from '../../src/main/dsh/extension-catalog'
import { extensionCodeManifestSchema, type ExtensionCodeManifest } from '../../src/shared/extension-contract'

function setup() {
  const dataDir = mkdtempSync(join(tmpdir(), 'lca-catalog-unit-')), dshRoot = join(dataDir, 'runtime'), clock = createManualClock(100)
  const owner = { userId: 'test-user', characterId: 'test-character' }
  const add = (id: string, overrides: Partial<ExtensionCodeManifest> = {}) => {
    const root = join(dataDir, 'extension-candidates', id), adapter = join(root, 'adapter')
    mkdirSync(adapter, { recursive: true })
    const manifest = extensionCodeManifestSchema.parse({ lca: 2, id, name: id, version: '1.0.0', uses: ['tools'], hostApi: { major: 1, minimumMinor: 0 }, dsh: { directory: 'adapter', package: id, engine: '0.2.2-rc.1' }, capabilities: { required: ['tools'], optional: [] }, dependencies: [], exclusiveSlots: [], configSchema: [], dataSchemaVersion: 1, ...overrides })
    writeFileSync(join(root, 'lca.json'), JSON.stringify(manifest))
    writeFileSync(join(adapter, 'package.json'), JSON.stringify({ name: id, version: '1.0.0', type: 'module', main: './index.js', engines: { dsh: '0.2.2-rc.1' }, dsh: { bundle: { patch: './cordis.patch.yml' } } }))
    writeFileSync(join(adapter, 'cordis.patch.yml'), JSON.stringify([{ insert: [{ id: id + ':lca', name: id }] }]))
    writeFileSync(join(adapter, 'index.js'), 'throw new Error("preflight must never execute this module")')
    const inspected = inspectV2Candidate(root, dshRoot)
    rememberV2Package(dataDir, { root, manifest, artifactFingerprint: inspected.artifact.sha256, adapterFingerprint: inspected.adapterFingerprint })
    const installed = join(dataDir, 'dsh-home', 'profiles', 'lca', 'node_modules', id)
    mkdirSync(installed, { recursive: true }); cpSync(adapter, installed, { recursive: true })
    return { root, adapter, installed, manifest }
  }
  const boot = () => prepareV2Boot({ dataDir, dshRoot, owner, clock })
  const forceEnabled = () => {
    const catalog = readExtensionCatalog(dataDir)
    for (const entry of catalog.packages) entry.enabledIntent = true
    writeFileSync(join(dataDir, 'connections', 'extension-v2.json'), JSON.stringify(catalog))
  }
  return { dataDir, dshRoot, owner, clock, add, boot, forceEnabled }
}

it('collects only declared private string configuration for startup and live redaction', () => {
  const f = setup(); f.add('alpha', { configSchema: [{ key: 'token', label: 'Token', type: 'string', required: true, secret: true, maxLength: 100 }, { key: 'label', label: 'Label', type: 'string', required: true, secret: false, maxLength: 100 }] })
  const id = readExtensionCatalog(f.dataDir).packages[0].instanceId
  configureV2Package(f.dataDir, id, { token: 'SYNTHETIC_CUSTOM_TOKEN', label: 'public' })
  expect(extensionPrivateCredentials(f.dataDir)).toEqual(['SYNTHETIC_CUSTOM_TOKEN'])
  configureV2Package(f.dataDir, id, { token: 'SYNTHETIC_NEW_TOKEN', label: 'public' })
  expect(extensionPrivateCredentials(f.dataDir)).toEqual(['SYNTHETIC_NEW_TOKEN'])
})

it('binds an owner and stable profile identities while advancing generation before each cold launch', () => {
  const f = setup(); f.add('alpha'); setV2Enabled(f.dataDir, 'alpha', true)
  const first = f.boot().bindings[0], second = f.boot().bindings[0]
  expect(second.instance.instanceId).toBe(first.instance.instanceId)
  expect(second.instance.generation).toBe(first.instance.generation + 1)
  expect(second.lease.scope).toEqual(first.lease.scope)
  expect(second.lease.bindingId).toBe(first.lease.bindingId)
  expect(second.lease.phase).toBe('prepare'); expect(second.lease.capabilities).toEqual([])
  const wrongOwner = prepareV2Boot({ ...f, owner: { ...f.owner, userId: 'another-user' } })
  expect(wrongOwner.bindings).toEqual([]); expect(wrongOwner.packages[0].error).toBe('scope-mismatch')
})

it('refuses source and installed file tampering before code loads while preserving unrelated packages', () => {
  for (const target of ['root', 'installed'] as const) {
    const f = setup(), a = f.add('alpha'); f.add('beta')
    setV2Enabled(f.dataDir, 'alpha', true); setV2Enabled(f.dataDir, 'beta', true)
    writeFileSync(join(a[target], 'changed.txt'), 'unexpected code or asset')
    const boot = f.boot()
    expect(boot.bindings.map((item) => item.manifest.id)).toEqual(['beta'])
    expect(boot.packages.find((item) => item.manifest.id === 'alpha')?.error).toBe('integrity-mismatch')
  }
})

it('preflights corrupt cycles, absent dependencies, version conflicts, unsupported capabilities and slots', () => {
  for (const kind of ['cycle', 'missing', 'version', 'capability', 'slot'] as const) {
    const f = setup()
    const dependency = { id: kind === 'missing' ? 'absent' : 'beta', version: kind === 'version' ? '2.0.0' : '1.0.0' }
    f.add('alpha', kind === 'capability' ? { uses: ['world'], capabilities: { required: ['world.publish'], optional: [] } }
      : kind === 'slot' ? { exclusiveSlots: ['shared-slot'] } : { dependencies: [dependency] })
    f.add('beta', kind === 'cycle' ? { dependencies: [{ id: 'alpha', version: '1.0.0' }] } : kind === 'slot' ? { exclusiveSlots: ['shared-slot'] } : {})
    f.add('unrelated'); f.forceEnabled()
    const boot = f.boot()
    expect(boot.bindings.some((item) => item.manifest.id === 'alpha')).toBe(false)
    expect(boot.bindings.some((item) => item.manifest.id === 'unrelated')).toBe(true)
    expect(boot.packages.find((item) => item.manifest.id === 'alpha')?.error).not.toBeNull()
  }
})

it('withdraws consumers before their dependency and can still stop a corrupt dependency cycle', () => {
  const f = setup(); f.add('base'); f.add('consumer', { dependencies: [{ id: 'base', version: '1.0.0' }] })
  expect(() => setV2Enabled(f.dataDir, 'consumer', true)).toThrow('dependency-missing')
  setV2Enabled(f.dataDir, 'base', true); setV2Enabled(f.dataDir, 'consumer', true)
  expect(setV2Enabled(f.dataDir, 'base', false)).toEqual(['consumer', 'base'])
  expect(readExtensionCatalog(f.dataDir).packages.every((entry) => !entry.enabledIntent)).toBe(true)
  const cyclic = setup(); cyclic.add('alpha', { dependencies: [{ id: 'beta', version: '1.0.0' }] }); cyclic.add('beta', { dependencies: [{ id: 'alpha', version: '1.0.0' }] }); cyclic.forceEnabled()
  expect(setV2Enabled(cyclic.dataDir, 'alpha', false)).toEqual(['beta', 'alpha'])
})

it('keeps finite configuration main-private and refuses edits while enabled', () => {
  const f = setup(); f.add('configured', { configSchema: [{ key: 'token', label: '服务令牌', type: 'string', required: true, secret: true, maxLength: 120 }] })
  const entry = readExtensionCatalog(f.dataDir).packages[0]
  expect(() => setV2Enabled(f.dataDir, 'configured', true)).toThrow()
  configureV2Package(f.dataDir, entry.instanceId, { token: 'synthetic-private-value' })
  expect(JSON.stringify(v2InactiveView(readExtensionCatalog(f.dataDir).packages[0]))).not.toContain('synthetic-private-value')
  setV2Enabled(f.dataDir, 'configured', true)
  expect(() => configureV2Package(f.dataDir, entry.instanceId, { token: 'different' })).toThrow('inactive')
  expect(f.boot().bindings[0].config.token).toBe('synthetic-private-value')
  expect(readFileSync(join(f.dataDir, 'connections', 'extension-v2.json'), 'utf8')).toContain('synthetic-private-value')
})

it('rotates binding on changed configuration or code while retaining instance identity and unchanged bindings', () => {
  const f = setup(), shape = { configSchema: [{ key: 'account', label: '账户', type: 'string' as const, required: true, secret: false, maxLength: 120 }] }
  const source = f.add('configured', shape), entry = readExtensionCatalog(f.dataDir).packages[0]
  configureV2Package(f.dataDir, entry.instanceId, { account: 'first' })
  const first = readExtensionCatalog(f.dataDir).packages[0]
  configureV2Package(f.dataDir, entry.instanceId, { account: 'first' })
  expect(readExtensionCatalog(f.dataDir).packages[0].bindingId).toBe(first.bindingId)
  configureV2Package(f.dataDir, entry.instanceId, { account: 'second' })
  const second = readExtensionCatalog(f.dataDir).packages[0]
  expect(second.bindingId).not.toBe(first.bindingId); expect(second.instanceId).toBe(first.instanceId)
  const proof = inspectV2Candidate(source.root, f.dshRoot)
  rememberV2Package(f.dataDir, { root: source.root, manifest: source.manifest, artifactFingerprint: proof.artifact.sha256, adapterFingerprint: proof.adapterFingerprint })
  expect(readExtensionCatalog(f.dataDir).packages[0].bindingId).toBe(second.bindingId)
  writeFileSync(join(source.adapter, 'index.js'), 'throw new Error("different approved code")')
  const next = inspectV2Candidate(source.root, f.dshRoot)
  rememberV2Package(f.dataDir, { root: source.root, manifest: source.manifest, artifactFingerprint: next.artifact.sha256, adapterFingerprint: next.adapterFingerprint })
  expect(readExtensionCatalog(f.dataDir).packages[0].bindingId).not.toBe(second.bindingId)
  expect(readExtensionCatalog(f.dataDir).packages[0].instanceId).toBe(first.instanceId)
})

it('quarantines failed startup without losing intent or replaying it on the next boot', () => {
  const f = setup(); f.add('alpha'); f.add('beta', { dependencies: [{ id: 'alpha', version: '1.0.0' }] }); f.add('unrelated')
  for (const id of ['alpha', 'beta', 'unrelated']) setV2Enabled(f.dataDir, id, true)
  const instance = f.boot().bindings.find((entry) => entry.manifest.id === 'alpha')!.instance
  quarantineV2Instance(f.dataDir, { ...instance, generation: instance.generation - 1 }, 'timeout')
  expect(readExtensionCatalog(f.dataDir).packages.find((entry) => entry.manifest.id === 'alpha')?.quarantined).toBe(false)
  quarantineV2Instance(f.dataDir, instance, 'timeout')
  const next = f.boot()
  expect(next.bindings.map((entry) => entry.manifest.id)).toEqual(['unrelated'])
  expect(next.packages.find((entry) => entry.manifest.id === 'alpha')).toMatchObject({ enabledIntent: true, quarantined: true, error: 'timeout' })
  setV2Enabled(f.dataDir, 'alpha', false); setV2Enabled(f.dataDir, 'alpha', true)
  expect(f.boot().bindings.map((entry) => entry.manifest.id)).toEqual(['alpha', 'unrelated'])
})

it('persists profileId and dataRootId before any extension is installed so host-scoped artifacts survive restarts', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'lca-catalog-ids-'))
  const initialized = ensureExtensionCatalogIds(dataDir)
  expect(initialized.owner).toBeNull()
  expect(initialized.packages).toEqual([])
  const catalogPath = join(dataDir, 'connections', 'extension-v2.json')
  expect(existsSync(catalogPath)).toBe(true)
  const stored = JSON.parse(readFileSync(catalogPath, 'utf8')) as { profileId: string; dataRootId: string; owner: null; packages: unknown[] }
  expect(stored.profileId).toBe(initialized.profileId)
  expect(stored.dataRootId).toBe(initialized.dataRootId)
  expect(stored.owner).toBeNull()
  expect(stored.packages).toEqual([])
})
