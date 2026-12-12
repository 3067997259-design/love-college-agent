import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseDocument } from 'yaml'
import { z } from 'zod'
import { extensionCodeManifestSchema } from '../../shared/extension-contract'
import type { ExtensionCapability, ExtensionCodeManifest, ExtensionError } from '../../shared/extension-contract'
import { extensionConfigValuesSchema, extensionRuntimeBindingSchema } from '../../shared/extension-runtime'
import type { ExtensionConfigValues, ExtensionRuntimeBinding } from '../../shared/extension-runtime'
import { EXTENSION_ASSET_MAX_BYTES } from '../../shared/extension-views'
import { validateExtensionRasterAsset } from '../extensions/assets'
import { fingerprintExtensionArtifact } from '../../../dsh/lca-bridge/v2-files.js'
import { fingerprintDirectory } from '../../../dsh/lca-bridge/extension-files.js'

/** Enable only implemented ports; adapter world writes remain a separate batch. */
export const IMPLEMENTED_EXTENSION_CAPABILITIES: readonly ExtensionCapability[] = ['tools', 'events.publish', 'originals.provide', 'decisions.publish', 'decisions.resolve', 'schedules.publish', 'records.publish', 'commands.handle', 'service.read', 'service.describe', 'artifacts.publish', 'providers.register']
const npmName = z.string().regex(/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/)
const packageSchema = z.object({ name: npmName, version: z.string(), type: z.literal('module'),
  main: z.string(), engines: z.object({ dsh: z.literal('0.2.2-rc.1') }),
  dsh: z.object({ bundle: z.object({ patch: z.literal('./cordis.patch.yml') }) }),
  dependencies: z.record(z.string(), z.string()).optional(), optionalDependencies: z.record(z.string(), z.string()).optional(),
  devDependencies: z.record(z.string(), z.string()).optional(),
  peerDependencies: z.record(z.string(), z.string()).optional(), scripts: z.record(z.string(), z.string()).optional(),
}).passthrough()

export function inspectExtensionPackage(root: string, runtimePackages: Readonly<Record<string, string>>) {
  const artifact = fingerprintExtensionArtifact(root)
  const read = (path: string) => {
    const entry = artifact.files.find((file) => file.path === path)
    if (!entry || entry.bytes > 256 * 1024) throw new Error('invalid')
    return readFileSync(join(root, path), 'utf8')
  }
  const manifest = extensionCodeManifestSchema.parse(JSON.parse(read('lca.json')))
  if (manifest.dsh.package.startsWith('@lca/') || manifest.dsh.package.startsWith('@deepseek-ai/')) throw new Error('permission-denied')
  const prefix = manifest.dsh.directory + '/'
  const metadata = packageSchema.parse(JSON.parse(read(prefix + 'package.json')))
  if (metadata.name !== manifest.dsh.package || metadata.version !== manifest.version) throw new Error('integrity-mismatch')
  // Dependencies must be explicitly vendored as ordinary relative imports for this first installer.
  // npm/peer resolution cannot download an undeclared transitive graph or run a script during installation.
  if (Object.keys(metadata.dependencies ?? {}).length || Object.keys(metadata.optionalDependencies ?? {}).length
    || Object.keys(metadata.devDependencies ?? {}).length || Object.keys(metadata.scripts ?? {}).length || artifact.files.some((file) => file.path.split('/').includes('node_modules'))) throw new Error('unsupported-capability')
  for (const [name, version] of Object.entries(metadata.peerDependencies ?? {})) if (runtimePackages[name] !== version) throw new Error('unsupported-version')
  if (!/^\.\/[a-zA-Z0-9_./-]+\.m?js$/.test(metadata.main) || metadata.main.slice(2).split('/').some((part) => part === '.' || part === '..' || !part)
    || !artifact.files.some((file) => file.path === prefix + metadata.main.slice(2))) throw new Error('invalid')
  const patch = parseDocument(read(prefix + 'cordis.patch.yml'), { uniqueKeys: true })
  if (patch.errors.length || patch.warnings.length) throw new Error('invalid')
  const rows = z.array(z.strictObject({ insert: z.tuple([z.strictObject({ id: z.string(), name: npmName })]) })).length(1).parse(patch.toJS())
  const entry = rows[0].insert[0]
  if (entry.name !== metadata.name || entry.id !== `${metadata.name}:lca`) throw new Error('permission-denied')
  if (manifest.content) {
    for (const path of [...manifest.content.places, manifest.content.assets]) JSON.parse(read(path))
  }
  if (manifest.assets?.length) {
    for (const asset of manifest.assets) {
      const entry = artifact.files.find((file) => file.path === asset.file)
      if (!entry || entry.bytes > EXTENSION_ASSET_MAX_BYTES || entry.sha256 !== asset.sha256) throw new Error('integrity-mismatch')
      validateExtensionRasterAsset(asset, readFileSync(join(root, asset.file)))
    }
  }
  return { manifest, artifact, adapterFingerprint: fingerprintDirectory(join(root, manifest.dsh.directory)), metadata }
}

export function extensionActivationOrder(manifests: readonly ExtensionCodeManifest[], supported = IMPLEMENTED_EXTENSION_CAPABILITIES): string[] {
  const entries = new Map(manifests.map((manifest) => [manifest.id, manifest])), done = new Set<string>(), visiting = new Set<string>(), result: string[] = []
  if (entries.size !== manifests.length || new Set(manifests.map((manifest) => manifest.dsh.package)).size !== manifests.length) throw new Error('conflict')
  const slots = new Set<string>()
  for (const manifest of manifests) {
    if (manifest.session?.mode === 'isolated-world') throw new Error('unsupported-capability')
    if (manifest.capabilities.required.some((capability) => !supported.includes(capability))) throw new Error('unsupported-capability')
    for (const slot of manifest.exclusiveSlots) { if (slots.has(slot)) throw new Error('conflict'); slots.add(slot) }
  }
  const visit = (id: string) => {
    if (visiting.has(id)) throw new Error('dependency-cycle')
    if (done.has(id)) return
    const manifest = entries.get(id)
    if (!manifest) throw new Error('dependency-missing')
    visiting.add(id)
    for (const dependency of manifest.dependencies) {
      const required = entries.get(dependency.id)
      if (!required) throw new Error('dependency-missing')
      if (required.version !== dependency.version) throw new Error('unsupported-version')
      visit(required.id)
    }
    visiting.delete(id); done.add(id); result.push(id)
  }
  for (const id of [...entries.keys()].sort()) visit(id)
  return result
}

export function extensionDependentOrder(manifests: readonly ExtensionCodeManifest[], target: string): string[] {
  const selected = new Set([target])
  let changed = true
  while (changed) {
    changed = false
    for (const manifest of manifests) if (!selected.has(manifest.id) && manifest.dependencies.some((entry) => selected.has(entry.id))) { selected.add(manifest.id); changed = true }
  }
  // Stop remains available even when a saved graph is no longer valid. Visit consumers first;
  // a corrupt cycle is withdrawn as a whole instead of preventing every disable operation.
  const seen = new Set<string>(), result: string[] = []
  const visit = (id: string) => {
    if (seen.has(id)) return
    seen.add(id)
    for (const item of manifests.filter((entry) => selected.has(entry.id) && entry.dependencies.some((dependency) => dependency.id === id))) visit(item.id)
    result.push(id)
  }
  visit(target)
  return result
}

export function validateExtensionConfig(manifest: ExtensionCodeManifest, value: unknown): ExtensionConfigValues {
  const config = extensionConfigValuesSchema.parse(value)
  const identity = { pluginId: manifest.id, instanceId: 'validation-only', generation: 1 }
  const binding: ExtensionRuntimeBinding = { manifest, artifactFingerprint: '0'.repeat(64), adapterFingerprint: '0'.repeat(64), instance: identity, config,
    lease: { id: 'validation-only', bindingId: 'validation-only', instance: identity, phase: 'prepare', capabilities: [], authorities: [], issuedAtMs: 0, expiresAtMs: 1,
      scope: { owner: { userId: 'validation-only', characterId: 'validation-only', profileId: 'validation-only', dataRootId: 'validation-only' }, worldId: null, projectId: null } } }
  extensionRuntimeBindingSchema.parse(binding)
  return config
}

export function extensionPackageError(error: unknown): ExtensionError {
  const code = error instanceof Error ? error.message : ''
  return ['unsupported-capability', 'unsupported-version', 'dependency-missing', 'dependency-cycle', 'conflict', 'integrity-mismatch', 'permission-denied'].includes(code) ? code as ExtensionError : 'invalid'
}
