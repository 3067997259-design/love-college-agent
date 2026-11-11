import { createHash, randomUUID } from 'node:crypto'
import { closeSync, existsSync, fstatSync, lstatSync, openSync, readFileSync, realpathSync } from 'node:fs'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { inflateSync } from 'node:zlib'
import type { Clock } from '../clock'
import type { ExtensionError } from '../../shared/extension-contract'
import { EXTENSION_ASSET_MAX_BYTES, extensionPackAssetSchema, type ExtensionAssetRead, type ExtensionPackAsset } from '../../shared/extension-views'

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
const canonicalPath = (path: string) => process.platform === 'win32' ? resolve(path).toLowerCase() : resolve(path)
const contained = (root: string, path: string) => {
  const rel = relative(resolve(root), resolve(path))
  return rel !== '' && !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + (process.platform === 'win32' ? '\\' : '/'))
}

const crcTable = Array.from({ length: 256 }, (_, index) => {
  let value = index
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? (value >>> 1) ^ 0xedb88320 : value >>> 1
  return value >>> 0
})
const crc32 = (bytes: Uint8Array) => {
  let value = 0xffffffff
  for (const byte of bytes) value = (value >>> 8) ^ crcTable[(value ^ byte) & 255]
  return (value ^ 0xffffffff) >>> 0
}

function parsePngDimensions(bytes: Buffer): { width: number; height: number } {
  if (bytes.length < 33 || !bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
    throw new Error('integrity-mismatch')
  }
  let offset = 8, width = 0, height = 0, ended = false, seenData = false
  const idat: Buffer[] = []
  while (offset + 12 <= bytes.length && !ended) {
    const length = bytes.readUInt32BE(offset), end = offset + length + 12
    if (end > bytes.length) throw new Error('integrity-mismatch')
    const tag = bytes.subarray(offset + 4, offset + 8)
    if ([...tag].some(code => !(code >= 65 && code <= 90 || code >= 97 && code <= 122))) throw new Error('integrity-mismatch')
    const type = tag.toString('ascii'), chunk = bytes.subarray(offset + 8, offset + 8 + length)
    if (crc32(bytes.subarray(offset + 4, end - 4)) !== bytes.readUInt32BE(end - 4)) throw new Error('integrity-mismatch')
    if (offset === 8 && type !== 'IHDR') throw new Error('integrity-mismatch')
    if (type === 'IHDR') {
      if (offset !== 8 || length !== 13) throw new Error('integrity-mismatch')
      width = chunk.readUInt32BE(0); height = chunk.readUInt32BE(4)
      const depth = chunk[8], color = chunk[9], compression = chunk[10], filter = chunk[11], interlace = chunk[12]
      const validDepths: Record<number, readonly number[]> = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] }
      if (!width || !height || width > 2048 || height > 2048 || !validDepths[color]?.includes(depth)
        || compression !== 0 || filter !== 0 || ![0, 1].includes(interlace)) throw new Error('unsupported-capability')
    } else if (type === 'IDAT') {
      seenData = true
      idat.push(chunk)
    } else if (type === 'IEND') {
      if (length !== 0 || !seenData || end !== bytes.length) throw new Error('integrity-mismatch')
      ended = true
    }
    offset = end
  }
  if (!ended) throw new Error('integrity-mismatch')
  // Bound decompressed pixel stream to prevent decompression bombs (max 2048 * 2048 * 8 + filter bytes < 36 MiB).
  try {
    const compressed = Buffer.concat(idat)
    const result = inflateSync(compressed, { maxOutputLength: 36 * 1024 * 1024, info: true }) as unknown as { engine: { bytesWritten: number } }
    if (result.engine.bytesWritten !== compressed.length) throw new Error('integrity-mismatch')
  } catch { throw new Error('integrity-mismatch') }
  return { width, height }
}

function parseWebpDimensions(bytes: Buffer): { width: number; height: number } {
  if (bytes.length < 20 || bytes.subarray(0, 4).toString('ascii') !== 'RIFF' || bytes.subarray(8, 12).toString('ascii') !== 'WEBP') {
    throw new Error('integrity-mismatch')
  }
  const riffSize = bytes.readUInt32LE(4)
  if (riffSize + 8 !== bytes.length) throw new Error('integrity-mismatch')
  let offset = 12, dimensions: { width: number; height: number } | null = null
  while (offset < bytes.length) {
    if (offset + 8 > bytes.length) throw new Error('integrity-mismatch')
    const fourcc = bytes.subarray(offset, offset + 4).toString('ascii')
    const size = bytes.readUInt32LE(offset + 4)
    const dataStart = offset + 8, dataEnd = dataStart + size
    const nextOffset = dataEnd + (size % 2)
    if (dataEnd > bytes.length || nextOffset > bytes.length) throw new Error('integrity-mismatch')
    const chunk = bytes.subarray(dataStart, dataEnd)
    if (!dimensions) {
      if (fourcc === 'VP8X') {
        if (size !== 10) throw new Error('integrity-mismatch')
        const width = 1 + (chunk[4] | (chunk[5] << 8) | (chunk[6] << 16))
        const height = 1 + (chunk[7] | (chunk[8] << 8) | (chunk[9] << 16))
        dimensions = { width, height }
      } else if (fourcc === 'VP8L') {
        if (size < 5 || chunk[0] !== 0x2f) throw new Error('integrity-mismatch')
        const bits = chunk.readUInt32LE(1)
        dimensions = { width: 1 + (bits & 0x3fff), height: 1 + ((bits >>> 14) & 0x3fff) }
      } else if (fourcc === 'VP8 ') {
        if (size < 10 || (chunk[0] & 1) !== 0 || chunk[3] !== 0x9d || chunk[4] !== 0x01 || chunk[5] !== 0x2a) throw new Error('integrity-mismatch')
        dimensions = { width: chunk.readUInt16LE(6) & 0x3fff, height: chunk.readUInt16LE(8) & 0x3fff }
      } else {
        throw new Error('unsupported-capability')
      }
    }
    offset = nextOffset
  }
  if (!dimensions || !dimensions.width || !dimensions.height || dimensions.width > 2048 || dimensions.height > 2048) {
    throw new Error('unsupported-capability')
  }
  return dimensions
}

/** Validates SHA-256, byte ceiling, container integrity, and exact declared dimensions for PNG/WebP pack assets. */
export function validateExtensionRasterAsset(rawAsset: ExtensionPackAsset, bytes: Buffer): void {
  const asset = extensionPackAssetSchema.parse(rawAsset)
  if (!bytes.length || bytes.length > EXTENSION_ASSET_MAX_BYTES || sha256(bytes) !== asset.sha256) {
    throw new Error('integrity-mismatch')
  }
  const actual = asset.mime === 'image/png' ? parsePngDimensions(bytes) : parseWebpDimensions(bytes)
  if (actual.width !== asset.width || actual.height !== asset.height) {
    throw new Error('integrity-mismatch')
  }
}

export interface RegisteredPackSource {
  packId: string
  root: string
  assets: readonly ExtensionPackAsset[]
}

export function createExtensionAssetReader(options: {
  clock: Clock
  blocked(): boolean
  sources(): readonly RegisteredPackSource[]
}) {
  const tokens = new Map<string, { client: string; packId: string; assetId: string; sha256: string; expiresAtMs: number }>()
  const prune = () => {
    const now = options.clock.nowMs()
    for (const [id, entry] of tokens) if (entry.expiresAtMs <= now) tokens.delete(id)
  }
  const findAsset = (packId: string, assetId: string) => {
    const source = options.sources().find(entry => entry.packId === packId)
    const asset = source?.assets.find(item => item.id === assetId)
    return source && asset ? { source, asset } : undefined
  }
  return {
    tokenFor(client: string | undefined, packId: string, assetId: string): string | null {
      prune()
      if (!client || options.blocked()) return null
      const found = findAsset(packId, assetId)
      if (!found) return null
      const existing = [...tokens].find(([, entry]) => entry.client === client && entry.packId === packId
        && entry.assetId === assetId && entry.sha256 === found.asset.sha256 && entry.expiresAtMs > options.clock.nowMs())
      if (existing) return existing[0]
      if (tokens.size >= 2048) return null
      const id = randomUUID()
      tokens.set(id, { client, packId, assetId, sha256: found.asset.sha256, expiresAtMs: options.clock.nowMs() + 5 * 60_000 })
      return id
    },
    readUser(tokenValue: unknown, client: string): ExtensionAssetRead {
      prune()
      if (options.blocked()) return { ok: false, error: 'unavailable' }
      const entry = typeof tokenValue === 'string' ? tokens.get(tokenValue) : undefined
      if (!entry || entry.client !== client) return { ok: false, error: 'permission-denied' }
      const found = findAsset(entry.packId, entry.assetId)
      if (!found || found.asset.sha256 !== entry.sha256) return { ok: false, error: 'not-found' }
      try {
        const root = resolve(found.source.root)
        if (!existsSync(root) || lstatSync(root).isSymbolicLink() || !lstatSync(root).isDirectory()
          || canonicalPath(realpathSync.native(root)) !== canonicalPath(root)) return { ok: false, error: 'unavailable' }
        const path = join(root, found.asset.file)
        if (!contained(root, path) || !existsSync(path)) return { ok: false, error: 'not-found' }
        const stat = lstatSync(path)
        if (!stat.isFile() || stat.isSymbolicLink() || stat.size > EXTENSION_ASSET_MAX_BYTES) return { ok: false, error: 'integrity-mismatch' }
        if (!contained(canonicalPath(realpathSync.native(root)), canonicalPath(realpathSync.native(path)))) return { ok: false, error: 'permission-denied' }
        const fd = openSync(path, 'r')
        let bytes: Buffer
        try {
          const opened = fstatSync(fd)
          if (opened.ino !== stat.ino || opened.dev !== stat.dev || opened.size !== stat.size || !opened.isFile()) return { ok: false, error: 'unavailable' }
          bytes = readFileSync(fd)
        } finally { closeSync(fd) }
        validateExtensionRasterAsset(found.asset, bytes)
        return { ok: true, mime: found.asset.mime, width: found.asset.width, height: found.asset.height, base64: bytes.toString('base64') }
      } catch (error) {
        const code = error instanceof Error ? error.message : ''
        const mapped: ExtensionError = ['integrity-mismatch', 'unsupported-capability', 'permission-denied', 'not-found'].includes(code)
          ? code as ExtensionError : 'unavailable'
        return { ok: false, error: mapped }
      }
    },
    releaseClient(client: string) {
      for (const [id, entry] of tokens) if (entry.client === client) tokens.delete(id)
    },
    clear() { tokens.clear() },
  }
}
export type ExtensionAssetReader = ReturnType<typeof createExtensionAssetReader>
