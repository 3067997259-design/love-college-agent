import { createHash } from 'node:crypto'
import { constants, closeSync, fstatSync, lstatSync, openSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import { isAbsolute, join, relative } from 'node:path'

/** Shared byte-level helpers; no plugin code is evaluated here. */
export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') {
    if (value !== null && !['string', 'boolean', 'number'].includes(typeof value) || typeof value === 'number' && !Number.isFinite(value)) throw new Error('invalid')
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']'
  return '{' + Object.keys(value).sort().map((key) => JSON.stringify(key) + ':' + canonicalJson(value[key])).join(',') + '}'
}
export const extensionDigest = (value) => createHash('sha256').update(canonicalJson(value)).digest('hex')
export function fingerprintExtensionArtifact(root) {
  const initial = lstatSync(root)
  if (initial.isSymbolicLink() || !initial.isDirectory()) throw new Error('invalid')
  const base = realpathSync.native(root), files = [], paths = new Set(); let total = 0
  const walk = (directory, prefix) => {
    for (const name of readdirSync(directory).sort()) {
      if (!name || /[<>:"/\\|?*]/.test(name) || [...name].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127) || /[. ]$/.test(name)
        || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name) || name === '.' || name === '..') throw new Error('invalid')
      // Credentials are never an installable artifact. Do not open their contents while inspecting a package.
      if (['secrets', '.env', '.git', '.npmrc', '.pnpmfile.cjs', 'pnpmfile.cjs'].includes(name.toLowerCase()) || name.toLowerCase().startsWith('.env.')) throw new Error('invalid')
      const path = prefix ? `${prefix}/${name}` : name
      if (path.length > 160 || paths.size >= 30000 || paths.has(path.toLowerCase())) throw new Error('invalid')
      paths.add(path.toLowerCase())
      const target = join(directory, name), stat = lstatSync(target)
      if (stat.isSymbolicLink()) throw new Error('invalid')
      const rel = relative(base, realpathSync.native(target))
      if (isAbsolute(rel) || rel.startsWith('..')) throw new Error('invalid')
      if (stat.isDirectory()) { walk(target, path); continue }
      if (!stat.isFile() || files.length >= 20000 || (total += stat.size) > 100 * 1024 * 1024) throw new Error('invalid')
      const fd = openSync(target, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
      try {
        const opened = fstatSync(fd)
        if (!opened.isFile() || opened.ino !== stat.ino || opened.dev !== stat.dev || opened.size !== stat.size) throw new Error('integrity-mismatch')
        const bytes = readFileSync(fd)
        if (bytes.length !== stat.size || fstatSync(fd).size !== stat.size) throw new Error('integrity-mismatch')
        files.push({ path, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') })
      } finally { closeSync(fd) }
    }
  }
  walk(base, '')
  if (!files.length) throw new Error('invalid')
  files.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
  return { sha256: extensionDigest(files), files }
}
