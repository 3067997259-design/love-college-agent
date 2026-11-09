import { mkdtempSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { extensionActivationOrder, extensionDependentOrder, inspectExtensionPackage, validateExtensionConfig } from '../../src/main/dsh/extension-package'
import { extensionCodeManifestSchema } from '../../src/shared/extension-contract'
import { canonicalJson, extensionDigest, fingerprintExtensionArtifact } from '../../dsh/lca-bridge/v2-files.js'

const manifest = (id: string) => extensionCodeManifestSchema.parse({ lca: 2, id, name: id, version: '1.0.0', uses: ['tools'], hostApi: { major: 1, minimumMinor: 0 }, dsh: { directory: 'adapter', package: id, engine: '0.2.2-rc.1' }, capabilities: { required: ['tools'], optional: [] }, dependencies: [], exclusiveSlots: [], configSchema: [], dataSchemaVersion: 1 })
const fixture = (id = 'synthetic-package') => {
  const root = mkdtempSync(join(tmpdir(), 'lca-package-unit-')), adapter = join(root, 'adapter')
  mkdirSync(adapter)
  writeFileSync(join(root, 'lca.json'), JSON.stringify(manifest(id)))
  const metadata = { name: id, version: '1.0.0', type: 'module', main: './index.js', engines: { dsh: '0.2.2-rc.1' }, dsh: { bundle: { patch: './cordis.patch.yml' } } }
  writeFileSync(join(adapter, 'package.json'), JSON.stringify(metadata))
  writeFileSync(join(adapter, 'cordis.patch.yml'), `- insert:\n    - id: '${id}:lca'\n      name: '${id}'\n`)
  writeFileSync(join(adapter, 'index.js'), 'throw new Error("inspection must not execute this module")')
  return { root, adapter, metadata }
}

it('hashes the whole artifact and changes when a vendor file or asset changes without executing code', () => {
  const f = fixture(), first = inspectExtensionPackage(f.root, {})
  expect(first.artifact.files).toHaveLength(4)
  mkdirSync(join(f.adapter, 'vendor')); writeFileSync(join(f.adapter, 'vendor', 'library.js'), 'export const value = 1')
  writeFileSync(join(f.root, 'asset.png'), Buffer.from([0, 1, 2, 3]))
  const second = inspectExtensionPackage(f.root, {}); expect(second.artifact.sha256).not.toBe(first.artifact.sha256)
  writeFileSync(join(f.root, 'asset.png'), Buffer.from([0, 1, 2, 4]))
  const third = inspectExtensionPackage(f.root, {}); expect(third.artifact.sha256).not.toBe(second.artifact.sha256)
  expect(third.adapterFingerprint).toBe(second.adapterFingerprint)
  expect(readFileSync(join(f.adapter, 'index.js'), 'utf8')).toContain('must not execute')
})

it('rejects links, credential/config roots and undeclared install-time execution or downloads', () => {
  const linked = fixture(), elsewhere = mkdtempSync(join(tmpdir(), 'lca-package-link-'))
  symlinkSync(elsewhere, join(linked.root, 'linked'), 'junction')
  expect(() => fingerprintExtensionArtifact(linked.root)).toThrow('invalid')
  for (const name of ['secrets', '.env', '.npmrc', '.pnpmfile.cjs']) {
    const f = fixture(); writeFileSync(join(f.root, name), 'synthetic credential placeholder; do not open')
    expect(() => fingerprintExtensionArtifact(f.root)).toThrow('invalid')
  }
  for (const patch of [{ scripts: { postinstall: 'must-not-run' } }, { dependencies: { unknown: '*' } }, { optionalDependencies: { unknown: '*' } }, { peerDependencies: { '@deepseek-ai/cordis': '*' } }]) {
    const f = fixture(); writeFileSync(join(f.adapter, 'package.json'), JSON.stringify({ ...f.metadata, ...patch }))
    expect(() => inspectExtensionPackage(f.root, { '@deepseek-ai/cordis': '4.1.0' })).toThrow()
  }
  const compatible = fixture(); writeFileSync(join(compatible.adapter, 'package.json'), JSON.stringify({ ...compatible.metadata, peerDependencies: { '@deepseek-ai/cordis': '4.1.0' } }))
  expect(inspectExtensionPackage(compatible.root, { '@deepseek-ai/cordis': '4.1.0' }).manifest.id).toBe('synthetic-package')
})

it('refuses core-row changes, expressions, foreign modules and undeclared entry paths before loading', () => {
  for (const patch of [
    '- id: permission\n  disabled: true\n',
    '- insert:\n    - id: synthetic-package:lca\n      name: synthetic-package\n      config: !!js "process.exit()"\n',
    '- insert:\n    - id: synthetic-package:lca\n      name: other-package\n',
    '- insert:\n    - id: synthetic-package:other\n      name: synthetic-package\n',
  ]) {
    const f = fixture(); writeFileSync(join(f.adapter, 'cordis.patch.yml'), patch)
    expect(() => inspectExtensionPackage(f.root, {})).toThrow()
  }
  for (const main of ['../external.js', './missing.js', './vendor/../index.js']) {
    const f = fixture(); writeFileSync(join(f.adapter, 'package.json'), JSON.stringify({ ...f.metadata, main }))
    expect(() => inspectExtensionPackage(f.root, {})).toThrow('invalid')
  }
})

it('orders declared dependencies and withdraws consumers first, refusing cycles, missing versions, capabilities and slots', () => {
  const base = manifest('base-package'), child = { ...manifest('child-package'), dependencies: [{ id: base.id, version: base.version }] }
  expect(extensionActivationOrder([child, base])).toEqual([base.id, child.id])
  expect(extensionDependentOrder([child, base], base.id)).toEqual([child.id, base.id])
  expect(() => extensionActivationOrder([child])).toThrow('dependency-missing')
  expect(() => extensionActivationOrder([child, { ...base, version: '2.0.0' }])).toThrow('unsupported-version')
  expect(() => extensionActivationOrder([child, { ...base, dependencies: [{ id: child.id, version: child.version }] }])).toThrow('dependency-cycle')
  expect(() => extensionActivationOrder([base, base])).toThrow('conflict')
  expect(() => extensionActivationOrder([{ ...base, capabilities: { required: ['events.publish'], optional: [] } }])).toThrow('unsupported-capability')
  expect(() => extensionActivationOrder([base, child].map((item) => ({ ...item, exclusiveSlots: ['slot-one'] })))).toThrow('conflict')
})

it('validates finite config against exact fields without coercion or applying a default secret', () => {
  const data = { ...manifest('config-package'), configSchema: [{ key: 'enabled', label: '启用', type: 'boolean' as const, required: true }] }
  expect(validateExtensionConfig(data, { enabled: false })).toEqual({ enabled: false })
  for (const value of [{}, { enabled: 'false' }, { enabled: true, extra: 'not-declared' }]) expect(() => validateExtensionConfig(data, value)).toThrow()
})

it('uses a deterministic JSON digest independent of object insertion order, preserving array order and literal strings', () => {
  expect(canonicalJson({ z: 1, a: { q: '你好', b: 2 } })).toBe('{"a":{"b":2,"q":"你好"},"z":1}')
  expect(extensionDigest({ a: 1, b: 2 })).toBe(extensionDigest({ b: 2, a: 1 }))
  expect(extensionDigest([1, 2])).not.toBe(extensionDigest([2, 1]))
  for (const value of [undefined, NaN, Infinity, () => {}]) expect(() => canonicalJson(value)).toThrow('invalid')
})
