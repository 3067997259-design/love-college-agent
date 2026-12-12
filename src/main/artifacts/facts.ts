import { randomUUID } from 'node:crypto'
import { closeSync, existsSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, writeSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { z } from 'zod'
import { extensionDigest } from '../../../dsh/lca-bridge/v2-files.js'
import { ArtifactFailure } from './managed-store'

/** Bounded metadata only. A missing, replaced, truncated or torn existing log fails closed. */
export function openArtifactFacts<T>(directory: string, name: string, schema: z.ZodType<T>) {
  if (!/^[a-z-]+$/.test(name)) throw new ArtifactFailure('invalid')
  const root = resolve(directory), path = join(root, name + '.jsonl'), identity = join(root, name + '-identity.json')
  mkdirSync(root, { recursive: true })
  const rootStat = lstatSync(root), normal = (value: string) => process.platform === 'win32' ? value.toLowerCase() : value
  const checkRoot = () => { const stat = lstatSync(root); if (!stat.isDirectory() || stat.isSymbolicLink() || stat.ino !== rootStat.ino || stat.dev !== rootStat.dev || normal(realpathSync(root)) !== normal(root)) throw new ArtifactFailure('unavailable') }
  const regular = (file: string, maximum: number) => { checkRoot(); const stat = lstatSync(file); if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > maximum) throw new ArtifactFailure('unavailable'); return stat }
  const readFile = (file: string, maximum: number) => {
    const stat = regular(file, maximum), fd = openSync(file, 'r')
    try { const opened = fstatSync(fd); if (opened.ino !== stat.ino || opened.dev !== stat.dev || opened.size !== stat.size || opened.nlink !== 1) throw new ArtifactFailure('unavailable'); const text = readFileSync(fd, 'utf8'); if (Buffer.byteLength(text) !== stat.size) throw new ArtifactFailure('unavailable'); return text } finally { closeSync(fd) }
  }
  const write = (file: string, bytes: Buffer, append: boolean, expected = 0) => {
    checkRoot(); const fd = openSync(file, append ? 'a' : 'wx', 0o600)
    try {
      const current = regular(file, 32 * 1024 * 1024), opened = fstatSync(fd)
      if (opened.ino !== current.ino || opened.dev !== current.dev || opened.nlink !== 1 || opened.size !== expected) throw new ArtifactFailure('unavailable')
      let offset = 0; while (offset < bytes.length) { const count = writeSync(fd, bytes, offset, bytes.length - offset); if (!count) throw new ArtifactFailure('unavailable'); offset += count }
      fsyncSync(fd)
    } finally { closeSync(fd) }
  }
  checkRoot()
  if (!existsSync(path) && !existsSync(identity)) {
    const id = randomUUID(); write(identity, Buffer.from(JSON.stringify({ id })), false)
    write(path, Buffer.from(JSON.stringify({ version: 1, id }) + '\n'), false)
  }
  const identitySchema = z.strictObject({ id: z.string().uuid() }), headerSchema = identitySchema.extend({ version: z.literal(1) }).strict()
  const id = identitySchema.parse(JSON.parse(readFile(identity, 1024))).id
  const original = regular(path, 32 * 1024 * 1024), marker = regular(identity, 1024)
  const rowSchema = z.strictObject({ seq: z.number().int().positive(), previous: z.string().regex(/^[a-f0-9]{64}$/), data: schema, hash: z.string().regex(/^[a-f0-9]{64}$/) })
  let failed = false, minimumBytes = original.size
  let cached: { rows: T[]; previous: string; size: number; stamp: string } | undefined
  const stamp = () => [path, identity].map(file => {
    const stat = lstatSync(file, { bigint: true })
    return [stat.ino, stat.dev, stat.size, stat.nlink, stat.mtimeNs, stat.ctimeNs].join(':')
  }).join('|')
  const freeze = (value: unknown): void => { if (value && typeof value === 'object' && !Object.isFrozen(value)) { Object.values(value).forEach(freeze); Object.freeze(value) } }
  const read = () => {
    if (failed) throw new ArtifactFailure('unavailable')
    try {
      checkRoot()
      const before = stamp()
      if (cached?.stamp === before) return cached
      const stat = regular(path, 32 * 1024 * 1024), identityStat = regular(identity, 1024)
      if (stat.ino !== original.ino || stat.dev !== original.dev || stat.size < minimumBytes || identityStat.ino !== marker.ino || identityStat.dev !== marker.dev || identitySchema.parse(JSON.parse(readFile(identity, 1024))).id !== id) throw new ArtifactFailure('unavailable')
      const text = readFile(path, 32 * 1024 * 1024); if (!text.endsWith('\n')) throw new ArtifactFailure('unavailable')
      const lines = text.slice(0, -1).split('\n'); if (lines.length > 100001 || headerSchema.parse(JSON.parse(lines[0])).id !== id) throw new ArtifactFailure('unavailable')
      let previous = extensionDigest({ version: 1, id }); const rows: T[] = []
      for (const [index, line] of lines.slice(1).entries()) { const row = rowSchema.parse(JSON.parse(line)); if (row.seq !== index + 1 || row.previous !== previous || row.hash !== extensionDigest({ seq: row.seq, previous, data: row.data })) throw new ArtifactFailure('unavailable'); previous = row.hash; rows.push(row.data) }
      if (before !== stamp()) throw new ArtifactFailure('unavailable')
      minimumBytes = stat.size; freeze(rows)
      cached = { rows, previous, size: stat.size, stamp: before }; return cached
    } catch { failed = true; throw new ArtifactFailure('unavailable') }
  }
  read()
  return { id, records: () => read().rows,
    unchanged: () => { try { checkRoot(); return !failed && !!cached && cached.stamp === stamp() } catch { return false } },
    append(input: T) {
    const data = schema.parse(input), old = read(), body = { seq: old.rows.length + 1, previous: old.previous, data }, line = Buffer.from(JSON.stringify({ ...body, hash: extensionDigest(body) }) + '\n')
    if (old.rows.length >= 100000 || old.size + line.length > 32 * 1024 * 1024) throw new ArtifactFailure('quota-exhausted')
    try { write(path, line, true, old.size); minimumBytes = old.size + line.length; cached = undefined } catch { failed = true; throw new ArtifactFailure('unavailable') }
  } }
}
