import { createHash, randomUUID } from 'node:crypto'
import { closeSync, existsSync, fstatSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, renameSync, unlinkSync, writeSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { inflateSync } from 'node:zlib'
import { ARTIFACT_MAX_BYTES, artifactOfferSchema, artifactRefSchema, type ArtifactDescriptor, type ArtifactOffer } from '../../shared/artifact-providers'
import type { ExtensionError } from '../../shared/extension-contract'

import type { HistoryOwner } from '../extensions/history'

/** This first host validates UTF-8 documents and bounded non-interlaced 8-bit PNGs. */
export const MANAGED_ARTIFACT_MIME = ['text/plain', 'text/markdown', 'text/calendar', 'application/json', 'image/png'] as const
export class ArtifactFailure extends Error { constructor(readonly code: ExtensionError) { super('ARTIFACT_UNAVAILABLE') } }
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
const canonicalPath = (path: string) => process.platform === 'win32' ? resolve(path).toLowerCase() : resolve(path)
const crcTable = Array.from({ length: 256 }, (_, index) => { let value = index; for (let bit = 0; bit < 8; bit++) value = value & 1 ? (value >>> 1) ^ 0xedb88320 : value >>> 1; return value >>> 0 })
const crc = (bytes: Uint8Array) => { let value = 0xffffffff; for (const byte of bytes) value = (value >>> 8) ^ crcTable[(value ^ byte) & 255]; return (value ^ 0xffffffff) >>> 0 }
const activeTemporary = new Set<string>()

/** Do not let MIME declarations or a small compressed stream imply safe decoded dimensions. */
export function validatePng(bytes: Buffer) {
  if (!bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) throw new ArtifactFailure('integrity-mismatch')
  let offset = 8, width = 0, height = 0, channels = 0, colour = 0, ended = false, dataEnded = false, seenData = false, palette = false
  const ancillary = new Set<string>()
  const data: Buffer[] = []
  while (offset + 12 <= bytes.length && !ended) {
    const length = bytes.readUInt32BE(offset), end = offset + length + 12
    if (end > bytes.length) throw new ArtifactFailure('integrity-mismatch')
    const tag = bytes.subarray(offset + 4, offset + 8)
    if ([...tag].some(value => !(value >= 65 && value <= 90 || value >= 97 && value <= 122))) throw new ArtifactFailure('integrity-mismatch')
    const type = tag.toString('ascii'), chunk = bytes.subarray(offset + 8, offset + 8 + length)
    if (crc(bytes.subarray(offset + 4, end - 4)) !== bytes.readUInt32BE(end - 4)) throw new ArtifactFailure('integrity-mismatch')
    if (offset === 8 && type !== 'IHDR') throw new ArtifactFailure('integrity-mismatch')
    if (type === 'IHDR') {
      if (offset !== 8 || length !== 13) throw new ArtifactFailure('integrity-mismatch')
      width = chunk.readUInt32BE(0); height = chunk.readUInt32BE(4)
      colour = chunk[9]; channels = ({ 0: 1, 2: 3, 4: 2, 6: 4 } as Record<number, number>)[colour] ?? 0
      if (!width || !height || width > 4096 || height > 4096 || width * height > 16_777_216 || !channels || chunk[8] !== 8 || chunk[10] !== 0 || chunk[11] !== 0 || chunk[12] !== 0) throw new ArtifactFailure('unsupported-capability')
    } else if (type === 'IDAT') {
      if (dataEnded) throw new ArtifactFailure('integrity-mismatch')
      seenData = true; data.push(chunk)
    } else {
      if (seenData) dataEnded = true
      if (type === 'IEND') { if (length !== 0 || !seenData || end !== bytes.length) throw new ArtifactFailure('integrity-mismatch'); ended = true }
      else if (type === 'PLTE') { if (seenData || palette || ![2, 6].includes(colour) || !length || length % 3 || length > 768) throw new ArtifactFailure('integrity-mismatch'); palette = true }
      // No compressed metadata/profile payload or unknown critical chunks in this first decoder.
      else {
        if (!['tRNS', 'sRGB', 'gAMA', 'cHRM', 'pHYs'].includes(type)) throw new ArtifactFailure('unsupported-capability')
        const expected = ({ tRNS: colour === 0 ? 2 : colour === 2 ? 6 : -1, sRGB: 1, gAMA: 4, cHRM: 32, pHYs: 9 } as Record<string, number>)[type]
        if (seenData || ancillary.has(type) || length !== expected || ['sRGB', 'gAMA', 'cHRM'].includes(type) && palette
          || type === 'sRGB' && chunk[0] > 3 || type === 'gAMA' && chunk.readUInt32BE(0) === 0 || type === 'pHYs' && chunk[8] > 1) throw new ArtifactFailure('integrity-mismatch')
        ancillary.add(type)
      }
    }
    offset = end
  }
  if (!ended || !channels) throw new ArtifactFailure('integrity-mismatch')
  const stride = width * channels + 1, expected = stride * height
  let decoded: Buffer
  try {
    const compressed = Buffer.concat(data), result = inflateSync(compressed, { maxOutputLength: expected, info: true }) as unknown as { buffer: Buffer; engine: { bytesWritten: number } }
    if (result.engine.bytesWritten !== compressed.length) throw new ArtifactFailure('integrity-mismatch')
    decoded = result.buffer
  } catch { throw new ArtifactFailure('integrity-mismatch') }
  if (decoded.length !== expected) throw new ArtifactFailure('integrity-mismatch')
  for (let row = 0; row < height; row++) if (decoded[row * stride] > 4) throw new ArtifactFailure('integrity-mismatch')
  return { decoded, width, height, channels, stride, transparency: ancillary.has('tRNS') }
}
export function validateArtifactBytes(offer: ArtifactOffer, bytes: Buffer) {
  if (bytes.length !== offer.bytes || bytes.length > ARTIFACT_MAX_BYTES || digest(bytes) !== offer.sha256) throw new ArtifactFailure('integrity-mismatch')
  if (!(MANAGED_ARTIFACT_MIME as readonly string[]).includes(offer.mime)) throw new ArtifactFailure('unsupported-capability')
  if (offer.mime === 'image/png') { validatePng(bytes); return }
  let text: string
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes) } catch { throw new ArtifactFailure('integrity-mismatch') }
  for (const char of text) if (char.charCodeAt(0) < 32 && !['\t', '\r', '\n'].includes(char)) throw new ArtifactFailure('integrity-mismatch')
  if (offer.mime === 'application/json') try { JSON.parse(text) } catch { throw new ArtifactFailure('integrity-mismatch') }
  if (offer.mime === 'text/calendar' && !/^BEGIN:VCALENDAR\r?\n[\s\S]*\r?\nEND:VCALENDAR\r?\n?$/.test(text)) throw new ArtifactFailure('integrity-mismatch')
}

export const managedArtifactsRuntimePath = (owner: HistoryOwner) =>
  'managed-artifacts/' + createHash('sha256').update(JSON.stringify([owner.userId, owner.characterId])).digest('hex')

export const offerForStoredArtifact = (descriptor: ArtifactDescriptor): ArtifactOffer => ({
  id: descriptor.ref.id, version: 1, title: descriptor.title, mime: descriptor.mime, bytes: descriptor.bytes,
  sha256: descriptor.ref.sha256, sources: descriptor.sources, usage: descriptor.usage, worldEffect: 'none',
  createdAtMs: descriptor.createdAtMs, expiresAtMs: descriptor.createdAtMs + 1,
})

/** Immutable content-addressed bytes. IDs and user paths never participate in file resolution. */
export function createManagedArtifactStore(dataDir: string, maximumStoredBytes = 1024 * 1024 * 1024, owner?: HistoryOwner) {
  if (!Number.isSafeInteger(maximumStoredBytes) || maximumStoredBytes < 0) throw new ArtifactFailure('invalid')
  const base = resolve(dataDir), parent = join(base, 'managed-artifacts')
  const root = owner ? join(base, managedArtifactsRuntimePath(owner)) : parent, blobs = join(root, 'blobs')
  const folders = owner ? [base, parent, root, blobs] : [base, root, blobs]
  for (const folder of folders) {
    if (!existsSync(folder)) mkdirSync(folder, { recursive: true })
    const stat = lstatSync(folder)
    if (stat.isSymbolicLink() || !stat.isDirectory() || canonicalPath(realpathSync(folder)) !== canonicalPath(folder)) throw new ArtifactFailure('unavailable')
  }
  const identities = folders.map(path => ({ path, stat: lstatSync(path) }))
  const checkRoot = () => { for (const { path, stat } of identities) { const current = lstatSync(path); if (current.isSymbolicLink() || !current.isDirectory() || current.ino !== stat.ino || current.dev !== stat.dev || canonicalPath(realpathSync(path)) !== canonicalPath(path)) throw new ArtifactFailure('unavailable') } }
  const file = (sha256: string) => { artifactRefSchema.parse({ id: 'verified', sha256 }); return join(blobs, sha256 + '.blob') }
  // Only our uncommitted UUID temp files are disposable. A crash after link()
  // can leave a second link to the finished blob; preserve that blob exactly.
  for (const name of readdirSync(blobs)) {
    const match = /^([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})(?:\.(\d+))?\.tmp$/.exec(name)
    const temporary = join(blobs, name)
    if (!match || activeTemporary.has(temporary)) continue
    if (match[2]) {
      try { process.kill(Number(match[2]), 0); continue } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') continue }
    }
    checkRoot(); const stat = lstatSync(temporary)
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > ARTIFACT_MAX_BYTES || ![1, 2].includes(stat.nlink)) continue
    if (stat.nlink === 2) {
      const target = file(digest(readFileSync(temporary)))
      if (!existsSync(target)) continue
      const linked = lstatSync(target)
      if (!linked.isFile() || linked.isSymbolicLink() || linked.ino !== stat.ino || linked.dev !== stat.dev || linked.nlink !== 2) continue
    }
    const current = lstatSync(temporary)
    if (current.ino === stat.ino && current.dev === stat.dev && !current.isSymbolicLink()) unlinkSync(temporary)
  }
  const regular = (path: string) => { checkRoot(); const stat = lstatSync(path); if (dirname(path) !== blobs || !stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > ARTIFACT_MAX_BYTES) throw new ArtifactFailure('unavailable'); return stat }
  const read = (sha256: string) => {
    const path = file(sha256), stat = regular(path), fd = openSync(path, 'r')
    try {
      const opened = fstatSync(fd); if (opened.ino !== stat.ino || opened.dev !== stat.dev || opened.size !== stat.size || opened.nlink !== 1) throw new ArtifactFailure('unavailable')
      const content = readFileSync(fd)
      if (content.length !== stat.size || digest(content) !== sha256) throw new ArtifactFailure('integrity-mismatch')
      return content
    } finally { closeSync(fd) }
  }
  return { read,
    write(raw: ArtifactOffer, content: Buffer) {
      const offer = artifactOfferSchema.parse(raw); validateArtifactBytes(offer, content); checkRoot()
      const path = file(offer.sha256)
      if (existsSync(path)) { read(offer.sha256); return }
      const names = readdirSync(blobs); if (names.length >= 4096) throw new ArtifactFailure('quota-exhausted')
      const used = names.reduce((sum, name) => sum + regular(join(blobs, name)).size, 0)
      if (used + content.length > maximumStoredBytes) throw new ArtifactFailure('quota-exhausted')
      const temporary = join(blobs, randomUUID() + '.' + process.pid + '.tmp'), fd = openSync(temporary, 'wx', 0o600), owned = fstatSync(fd)
      activeTemporary.add(temporary)
      let cleanupFailed = false
      let fdClosed = false
      let movedByRename = false
      try {
        let offset = 0; while (offset < content.length) { const written = writeSync(fd, content, offset, content.length - offset); if (!written) throw new ArtifactFailure('unavailable'); offset += written }
        fsyncSync(fd); checkRoot()
        // Atomic no-overwrite publication. Concurrent identical publication remains idempotent.
        try {
          linkSync(temporary, path)
        } catch (err) {
          if (!existsSync(path)) {
            if ((err as NodeJS.ErrnoException)?.code === 'EPERM') {
              closeSync(fd); fdClosed = true
              try { renameSync(temporary, path); movedByRename = true } catch { if (!existsSync(path)) throw new ArtifactFailure('unavailable') }
            } else {
              throw new ArtifactFailure('unavailable')
            }
          }
        }
      } finally {
        if (!fdClosed) closeSync(fd)
        if (!movedByRename) {
          try {
            checkRoot(); const current = lstatSync(temporary)
            if (dirname(temporary) !== blobs || current.isSymbolicLink() || current.ino !== owned.ino || current.dev !== owned.dev) cleanupFailed = true
            else unlinkSync(temporary)
          } catch { cleanupFailed = true }
        }
        activeTemporary.delete(temporary)
      }
      if (cleanupFailed) throw new ArtifactFailure('unavailable')
      read(offer.sha256)
    },
  }
}
export type ManagedArtifactStore = ReturnType<typeof createManagedArtifactStore>
