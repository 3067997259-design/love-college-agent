import { createHash, randomUUID } from 'node:crypto'
import { constants, closeSync, existsSync, fstatSync, lstatSync, openSync, readFileSync, realpathSync } from 'node:fs'
import { basename, isAbsolute, join, resolve } from 'node:path'
import { z } from 'zod'
import { atomicJson } from '../../../dsh/lca-bridge/profile.js'
import { extensionDigest } from '../../../dsh/lca-bridge/v2-files.js'
import { extensionServiceLaunchSchema } from '../../shared/extension-services'
import type { ExtensionServiceLaunch } from '../../shared/extension-services'
import type { ExtensionCodeManifest } from '../../shared/extension-contract'

const registrySchema = z.strictObject({ version: z.literal(1), records: z.array(z.strictObject({
  id: z.string().uuid(), pluginId: z.string(), launch: extensionServiceLaunchSchema,
})).max(256) })
const pathFor = (dataDir: string) => join(dataDir, 'connections', 'extension-services.json')
function read(dataDir: string) {
  const path = pathFor(dataDir)
  if (!existsSync(path)) return registrySchema.parse({ version: 1, records: [] })
  if (lstatSync(path).size > 4 * 1024 * 1024) throw new Error('invalid')
  return registrySchema.parse(JSON.parse(readFileSync(path, 'utf8')))
}
function path(value: string) {
  if (!isAbsolute(value) || [...value].some(char => char.charCodeAt(0) < 32) || value.split(/[\\/]/).some(part => part === '..' || /[. ]$/.test(part))) throw new Error('invalid')
  return resolve(value)
}
export function verifyServiceLaunch(raw: unknown): ExtensionServiceLaunch {
  const launch = extensionServiceLaunchSchema.parse(raw)
  path(launch.command); path(launch.cwd)
  if (!lstatSync(launch.cwd).isDirectory() || lstatSync(launch.cwd).isSymbolicLink() || realpathSync.native(launch.cwd).toLowerCase() !== path(launch.cwd).toLowerCase() || launch.args.some(arg => arg.includes('\0'))
    || /(?:^|[\\/])(?:cmd|powershell|pwsh|sh|bash)(?:\.exe)?$/i.test(launch.command)) throw new Error('invalid')
  if (new Set(launch.files.map(file => path(file.path).toLowerCase())).size !== launch.files.length
    || !launch.files.some(file => path(file.path).toLowerCase() === path(launch.command).toLowerCase())) throw new Error('integrity-mismatch')
  const interpreter = /^(?:py|python(?:\d+(?:\.\d+)*)?|node|electron)(?:\.exe)?$/i.test(basename(launch.command))
    || !!process.versions.electron && path(launch.command).toLowerCase() === resolve(process.execPath).toLowerCase()
  if (interpreter) {
    let index = 0
    while (launch.args[index]?.startsWith('-')) {
      if (!['-B', '-I', '-u', '-E', '-s', '-S', '--no-warnings'].includes(launch.args[index])) throw new Error('invalid')
      index++
    }
    const script = launch.args[index]
    if (!script || !/\.(?:py|js|mjs|cjs)$/i.test(script) || !launch.files.some(file => path(file.path).toLowerCase() === path(script).toLowerCase())) throw new Error('integrity-mismatch')
  }
  let total = 0
  for (const file of launch.files) {
    const name = path(file.path)
    // Only explicitly selected program files are hashed; never credential/config directories.
    if (name.split(/[\\/]/).some(part => ['secrets', '.git', '.npmrc'].includes(part.toLowerCase()) || part.toLowerCase().startsWith('.env'))
      || !/\.(?:exe|py|js|mjs|cjs)$/i.test(name)) throw new Error('invalid')
    const stat = lstatSync(name)
    if (!stat.isFile() || stat.isSymbolicLink() || (total += stat.size) > 128 * 1024 * 1024 || realpathSync.native(name).toLowerCase() !== name.toLowerCase()) throw new Error('invalid')
    const descriptor = openSync(name, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
    try {
      const opened = fstatSync(descriptor)
      if (opened.ino !== stat.ino || opened.dev !== stat.dev || opened.size !== stat.size) throw new Error('integrity-mismatch')
      const bytes = readFileSync(descriptor)
      if (bytes.length !== stat.size || fstatSync(descriptor).size !== stat.size || createHash('sha256').update(bytes).digest('hex') !== file.sha256) throw new Error('integrity-mismatch')
    } finally { closeSync(descriptor) }
  }
  return launch
}

/** One native import. Private launch settings never become adapter config. An orphaned private
 * record after a catalog write failure is inert; it is not an executable enabled intent. */
export function prepareServiceConfiguration(dataDir: string, manifest: ExtensionCodeManifest, raw: unknown,
  current: Record<string, string | boolean | number>) {
  if (manifest.service?.protocol !== 'stdio-v1') return raw
  const bundle = z.strictObject({ config: z.record(z.string(), z.union([z.string(), z.boolean(), z.number().int().safe()])), service: extensionServiceLaunchSchema }).parse(raw)
  const launch = verifyServiceLaunch(bundle.service), registry = read(dataDir), field = manifest.service.connectionKey
  if (Object.hasOwn(bundle.config, field)) throw new Error('invalid')
  const previous = registry.records.find(row => row.id === current[field] && row.pluginId === manifest.id)
  let id = previous && extensionDigest(previous.launch) === extensionDigest(launch) ? previous.id : undefined
  if (!id) {
    id = randomUUID(); registry.records.push({ id, pluginId: manifest.id, launch })
    atomicJson(pathFor(dataDir), registrySchema.parse(registry))
  }
  return { ...bundle.config, [field]: id }
}
export function readServiceLaunch(dataDir: string, manifest: ExtensionCodeManifest, connection: unknown) {
  if (manifest.service?.protocol !== 'stdio-v1' || typeof connection !== 'string') throw new Error('unavailable')
  const entry = read(dataDir).records.find(row => row.id === connection && row.pluginId === manifest.id)
  if (!entry) throw new Error('unavailable')
  return verifyServiceLaunch(entry.launch)
}
/** Called only after the catalog commit, so a failed configuration cannot revoke
 * the previous connection. Never touches backend state or service credentials. */
export function pruneServiceConfigurations(dataDir: string, referenced: string[]) {
  const registry = read(dataDir), keep = new Set(referenced), records = registry.records.filter(row => keep.has(row.id))
  if (records.length !== registry.records.length) atomicJson(pathFor(dataDir), { ...registry, records })
}
