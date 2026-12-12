import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { Clock } from '../clock'
import { atomicJson } from '../../../dsh/lca-bridge/profile.js'
import { extensionDigest, fingerprintExtensionArtifact } from '../../../dsh/lca-bridge/v2-files.js'
import { EXTENSION_ERRORS, extensionCodeManifestSchema, extensionHashSchema, extensionIdSchema, extensionLifecycleSchema } from '../../shared/extension-contract'
import type { ExtensionError, ExtensionInstance, ExtensionLifecycle } from '../../shared/extension-contract'
import { extensionConfigValuesSchema } from '../../shared/extension-runtime'
import type { DshExtensionPackageProof, ExtensionConfigValues, ExtensionRuntimeBinding } from '../../shared/extension-runtime'
import { extensionActivationOrder, extensionDependentOrder, extensionPackageError, IMPLEMENTED_EXTENSION_CAPABILITIES, inspectExtensionPackage, validateExtensionConfig } from './extension-package'
import { prepareServiceConfiguration, pruneServiceConfigurations } from '../extensions/service-config'

const recordSchema = z.strictObject({
  manifest: extensionCodeManifestSchema, root: z.string().min(1).max(1024), artifactFingerprint: extensionHashSchema, adapterFingerprint: extensionHashSchema,
  instanceId: extensionIdSchema, generation: z.number().int().positive().safe(), revision: z.number().int().positive().safe(),
  /** Old catalogs used instanceId. Configuration/code changes rotate this private random identity. */
  bindingId: extensionIdSchema.optional(),
  enabledIntent: z.boolean(), config: extensionConfigValuesSchema, error: z.enum(EXTENSION_ERRORS).nullable(),
  quarantined: z.boolean().default(false),
})
type PackageRecord = z.infer<typeof recordSchema>
const catalogSchema = z.strictObject({ version: z.literal(1), profileId: extensionIdSchema, dataRootId: extensionIdSchema,
  owner: z.strictObject({ userId: extensionIdSchema, characterId: extensionIdSchema }).nullable(),
  packages: z.array(recordSchema).max(128),
}).refine((data) => new Set(data.packages.map((item) => item.manifest.id)).size === data.packages.length
  && new Set(data.packages.map((item) => item.manifest.dsh.package)).size === data.packages.length)
type Catalog = z.infer<typeof catalogSchema>
const file = (dataDir: string) => join(dataDir, 'connections', 'extension-v2.json')
const catalogCache = new Map<string, { stamp: string; catalog: Catalog }>()
export function readExtensionCatalog(dataDir: string): Catalog {
  const path = file(dataDir)
  const signature = () => { if (!existsSync(path)) return 'absent'; const stat = lstatSync(path, { bigint: true }); return [stat.ino, stat.dev, stat.size, stat.mtimeNs, stat.ctimeNs].join(':') }
  const stamp = signature(), cached = catalogCache.get(path)
  if (cached?.stamp === stamp) return structuredClone(cached.catalog)
  const catalog: Catalog = stamp !== 'absent' ? catalogSchema.parse(JSON.parse(readFileSync(path, 'utf8'))) : { version: 1, profileId: randomUUID(), dataRootId: randomUUID(), owner: null, packages: [] }
  if (signature() !== stamp) throw new Error('conflict')
  if (catalogCache.size >= 128) catalogCache.delete(catalogCache.keys().next().value!)
  catalogCache.set(path, { stamp, catalog }); return structuredClone(catalog)
}
const save = (dataDir: string, value: Catalog) => atomicJson(file(dataDir), catalogSchema.parse(value))
export function ensureExtensionCatalogIds(dataDir: string): Catalog {
  const path = file(dataDir)
  if (!existsSync(path)) {
    save(dataDir, readExtensionCatalog(dataDir))
  }
  return readExtensionCatalog(dataDir)
}
export function extensionPrivateCredentials(dataDir: string): string[] {
  return readExtensionCatalog(dataDir).packages.flatMap(entry => entry.manifest.configSchema.flatMap(field => {
    const value = entry.config[field.key]
    return field.type === 'string' && field.secret && typeof value === 'string' && value ? [value] : []
  }))
}
const pruneConnections = (dataDir: string, catalog: Catalog) => pruneServiceConfigurations(dataDir,
  catalog.packages.flatMap(entry => entry.manifest.service ? [entry.config[entry.manifest.service.connectionKey]].filter((id): id is string => typeof id === 'string') : []))
const contained = (root: string, path: string) => { const rel = relative(resolve(root), resolve(path)); return rel !== '' && !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + (process.platform === 'win32' ? '\\' : '/')) }

export function extensionRuntimePackages(dshRoot: string, manifest: PackageRecord['manifest'], packageRoot: string): Record<string, string> {
  const metadata = JSON.parse(readFileSync(join(packageRoot, manifest.dsh.directory, 'package.json'), 'utf8')) as { peerDependencies?: Record<string, unknown> }
  const versions: Record<string, string> = {}
  for (const name of Object.keys(metadata.peerDependencies ?? {})) {
    if (!/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(name)) throw new Error('invalid')
    const path = join(dshRoot, 'node_modules', name, 'package.json')
    if (!existsSync(path)) throw new Error('unsupported-version')
    const item = JSON.parse(readFileSync(path, 'utf8')) as { name?: unknown; version?: unknown }
    if (item.name !== name || typeof item.version !== 'string') throw new Error('unsupported-version')
    versions[name] = item.version
  }
  return versions
}

export function inspectV2Candidate(root: string, dshRoot: string) {
  // Walk first: never open a manifest through a link, an unbounded file, or a credential directory.
  const artifact = fingerprintExtensionArtifact(root)
  const manifestFile = artifact.files.find((entry) => entry.path === 'lca.json')
  if (!manifestFile || manifestFile.bytes > 256 * 1024) throw new Error('invalid')
  const manifest = extensionCodeManifestSchema.parse(JSON.parse(readFileSync(join(root, 'lca.json'), 'utf8')))
  const metadata = artifact.files.find((entry) => entry.path === manifest.dsh.directory + '/package.json')
  if (!metadata || metadata.bytes > 256 * 1024) throw new Error('invalid')
  return inspectExtensionPackage(root, extensionRuntimePackages(dshRoot, manifest, root))
}

export function rememberV2Package(dataDir: string, proof: DshExtensionPackageProof) {
  if (!contained(join(dataDir, 'extension-candidates'), proof.root)) throw new Error('scope-mismatch')
  const catalog = readExtensionCatalog(dataDir), previous = catalog.packages.find((entry) => entry.manifest.id === proof.manifest.id)
  if (previous?.enabledIntent || previous && previous.manifest.dsh.package !== proof.manifest.dsh.package || catalog.packages.some((entry) => entry.manifest.id !== proof.manifest.id && entry.manifest.dsh.package === proof.manifest.dsh.package)) throw new Error('conflict')
  const entry: PackageRecord = { ...proof, instanceId: previous?.instanceId ?? randomUUID(), generation: previous?.generation ?? 1,
    bindingId: previous && previous.artifactFingerprint === proof.artifactFingerprint ? previous.bindingId ?? previous.instanceId : randomUUID(),
    revision: (previous?.revision ?? 0) + 1, enabledIntent: false, config: previous?.config ?? {}, error: null, quarantined: false }
  catalog.packages = [...catalog.packages.filter((item) => item.manifest.id !== entry.manifest.id), entry]
  save(dataDir, catalog)
}

export function configureV2Package(dataDir: string, instanceId: string, value: unknown) {
  const catalog = readExtensionCatalog(dataDir), entry = catalog.packages.find((item) => item.instanceId === instanceId)
  if (!entry || entry.enabledIntent) throw new Error('inactive')
  const config = validateExtensionConfig(entry.manifest, prepareServiceConfiguration(dataDir, entry.manifest, value, entry.config))
  // Never publish a digest of secret configuration as a binding identity. Even a credential-only
  // change may select another account; require fresh publications and never reconcile across it.
  if (extensionDigest(config) !== extensionDigest(entry.config)) entry.bindingId = randomUUID()
  entry.config = config; entry.revision++; entry.error = null; entry.quarantined = false; save(dataDir, catalog)
  pruneConnections(dataDir, catalog)
}

export function setV2Enabled(dataDir: string, packageName: string, enabled: boolean, persist = true): string[] {
  const catalog = readExtensionCatalog(dataDir), target = catalog.packages.find((item) => item.manifest.dsh.package === packageName)
  if (!target) return []
  let ids: string[]
  if (enabled) {
    validateExtensionConfig(target.manifest, target.config)
    extensionActivationOrder(catalog.packages.filter((entry) => entry.enabledIntent || entry === target).map((entry) => entry.manifest))
    ids = [target.manifest.id]
  } else {
    const active = catalog.packages.filter((entry) => entry.enabledIntent)
    ids = active.some((entry) => entry === target) ? extensionDependentOrder(active.map((entry) => entry.manifest), target.manifest.id) : [target.manifest.id]
  }
  const names: string[] = []
  for (const id of ids) {
    const entry = catalog.packages.find((item) => item.manifest.id === id)!
    entry.enabledIntent = enabled; entry.revision++; entry.error = null; entry.quarantined = false; names.push(entry.manifest.dsh.package)
  }
  if (persist) save(dataDir, catalog)
  return names
}

export function forgetV2Package(dataDir: string, packageName: string) {
  const catalog = readExtensionCatalog(dataDir), target = catalog.packages.find((item) => item.manifest.dsh.package === packageName)
  if (!target) return
  if (target.enabledIntent) throw new Error('inactive')
  catalog.packages = catalog.packages.filter((item) => item !== target)
  // Code removal never removes the approved source copy, facts, outputs or external operation receipts.
  save(dataDir, catalog)
  pruneConnections(dataDir, catalog)
}

/** A failed startup cannot re-execute uncertain code on every application launch. Keep intent and
 * evidence, but require a fresh disable/configure/enable or reviewed upgrade to clear quarantine. */
export function quarantineV2Instance(dataDir: string, instance: ExtensionInstance, error: ExtensionError) {
  const catalog = readExtensionCatalog(dataDir), entry = catalog.packages.find((item) => item.instanceId === instance.instanceId && item.manifest.id === instance.pluginId && item.generation === instance.generation)
  if (!entry) return
  entry.quarantined = true; entry.error = error; entry.revision++; save(dataDir, catalog)
}

export function verifyV2Installed(dataDir: string, record: PackageRecord) {
  const declared = join(dataDir, 'dsh-home', 'profiles', 'lca', 'node_modules', record.manifest.dsh.package)
  if (!existsSync(declared)) throw new Error('dependency-missing')
  const installed = realpathSync.native(declared), expected = realpathSync.native(join(record.root, record.manifest.dsh.directory))
  if (!contained(join(dataDir, 'dsh-home', 'profiles', 'lca'), installed) && installed !== expected) throw new Error('scope-mismatch')
  if (fingerprintExtensionArtifact(installed).sha256 !== fingerprintExtensionArtifact(expected).sha256) throw new Error('integrity-mismatch')
}

/** Runs in main before DSH spawn: no third-party module has been loaded yet. */
export function prepareV2Boot(options: { dataDir: string; dshRoot: string; owner?: { userId: string; characterId: string }; clock: Clock }) {
  const catalog = readExtensionCatalog(options.dataDir), bindings: ExtensionRuntimeBinding[] = [], blocked = new Set<string>()
  if (!catalog.packages.length) return { bindings, packages: catalog.packages, disabled: [] as string[] }
  const owner = options.owner
  if (owner && catalog.owner === null) catalog.owner = { ...owner }
  const matches = owner && catalog.owner?.userId === owner.userId && catalog.owner.characterId === owner.characterId
  for (const entry of catalog.packages) {
    if (!entry.enabledIntent) continue
    if (entry.quarantined) { blocked.add(entry.manifest.id); continue }
    entry.error = null
    try {
      if (!matches || !contained(join(options.dataDir, 'extension-candidates'), entry.root)) throw new Error('scope-mismatch')
      const inspected = inspectV2Candidate(entry.root, options.dshRoot)
      if (inspected.artifact.sha256 !== entry.artifactFingerprint || inspected.adapterFingerprint !== entry.adapterFingerprint
        || JSON.stringify(inspected.manifest) !== JSON.stringify(entry.manifest)) throw new Error('integrity-mismatch')
      verifyV2Installed(options.dataDir, entry); validateExtensionConfig(entry.manifest, entry.config)
      if (entry.manifest.session?.mode === 'isolated-world') throw new Error('unsupported-capability')
      if (entry.manifest.capabilities.required.some((capability) => !IMPLEMENTED_EXTENSION_CAPABILITIES.includes(capability))) throw new Error('unsupported-capability')
    } catch (error) { entry.error = error instanceof Error && error.message === 'scope-mismatch' ? 'scope-mismatch' : extensionPackageError(error); blocked.add(entry.manifest.id) }
  }
  const wanted = catalog.packages.filter((entry) => entry.enabledIntent)
  // Invalid dependency components do not disable unrelated packages or core chat.
  for (const target of wanted) {
    if (blocked.has(target.manifest.id)) continue
    const closure = new Set<string>(), gather = (id: string) => {
      if (closure.has(id)) return
      closure.add(id)
      for (const dependency of wanted.find((entry) => entry.manifest.id === id)?.manifest.dependencies ?? []) gather(dependency.id)
    }
    gather(target.manifest.id)
    try {
      extensionActivationOrder(wanted.filter((entry) => closure.has(entry.manifest.id) && !blocked.has(entry.manifest.id)).map((entry) => entry.manifest))
      if ([...closure].some((id) => blocked.has(id))) throw new Error('dependency-missing')
    } catch (error) { target.error = extensionPackageError(error); blocked.add(target.manifest.id) }
  }
  const slots = new Map<string, PackageRecord[]>()
  for (const entry of wanted.filter((item) => !blocked.has(item.manifest.id))) for (const slot of entry.manifest.exclusiveSlots) slots.set(slot, [...(slots.get(slot) ?? []), entry])
  for (const entries of slots.values()) if (entries.length > 1) for (const entry of entries) { blocked.add(entry.manifest.id); entry.error = 'conflict' }
  let changed = true
  while (changed) { changed = false; for (const entry of wanted) if (!blocked.has(entry.manifest.id) && entry.manifest.dependencies.some((dependency) => blocked.has(dependency.id))) { blocked.add(entry.manifest.id); entry.error = 'dependency-missing'; changed = true } }
  const allowed = wanted.filter((entry) => !blocked.has(entry.manifest.id))
  for (const id of extensionActivationOrder(allowed.map((entry) => entry.manifest))) {
    const entry = allowed.find((item) => item.manifest.id === id)!
    entry.generation++; entry.revision++
    const instance = { pluginId: id, instanceId: entry.instanceId, generation: entry.generation }, now = options.clock.nowMs()
    bindings.push({ manifest: entry.manifest, artifactFingerprint: entry.artifactFingerprint, adapterFingerprint: entry.adapterFingerprint, instance, config: entry.config,
      lease: { id: randomUUID(), bindingId: entry.bindingId ?? entry.instanceId, instance, phase: 'prepare', capabilities: [], authorities: [], issuedAtMs: now, expiresAtMs: now + 24 * 60 * 60 * 1000,
        scope: { owner: { ...owner!, profileId: catalog.profileId, dataRootId: catalog.dataRootId }, worldId: null, projectId: null } } })
  }
  save(options.dataDir, catalog)
  return { bindings, packages: catalog.packages, disabled: catalog.packages.filter((entry) => !entry.enabledIntent || blocked.has(entry.manifest.id)).map((entry) => entry.manifest.dsh.package) }
}

export function v2InactiveView(entry: PackageRecord): ExtensionLifecycle {
  return extensionLifecycleSchema.parse({ instance: { pluginId: entry.manifest.id, instanceId: entry.instanceId, generation: entry.generation }, revision: entry.revision, fingerprint: entry.artifactFingerprint,
    enabledIntent: entry.enabledIntent, phase: entry.error ? 'failed' : 'inactive', admitsCalls: false, error: entry.error, stop: 'not-requested', affectedSessions: 0,
    resources: { tools: 0, subscriptions: 0, schedules: 0, calls: 0 } })
}

export function v2Config(dataDir: string, packageName: string): ExtensionConfigValues | undefined {
  return readExtensionCatalog(dataDir).packages.find((entry) => entry.manifest.dsh.package === packageName)?.config
}
