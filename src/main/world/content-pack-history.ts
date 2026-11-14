import { createHash, randomUUID } from 'node:crypto'
import { closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'
import { z } from 'zod'
import {
  CONTENT_PACK_MAX_RASTER_BYTES,
  contentPackRasterMimeSchema,
  resolvedContentPackRetentionSchema,
} from '../../shared/content-packs'
import { regular } from '../backup/paths'
import { validateRetainedRasterBytes } from './content-pack-media'

export interface ContentPackHistoryOwner {
  userId: string
  characterId: string
}

const ownerSchema = z.strictObject({
  userId: z.string().min(1).max(128),
  characterId: z.string().min(1).max(128),
})

const hash64Schema = z.string().regex(/^[a-f0-9]{64}$/)
const packIdSchema = z.string().regex(/^[a-z][a-z0-9.-]{0,63}$/)
const semverSchema = z.string().regex(/^\d+\.\d+\.\d+$/)
const placeIdSchema = z.string().regex(/^[a-z][a-z0-9.-]{0,191}$/)
const souvenirIdSchema = z.string().regex(/^[a-z][a-z0-9.-]{0,255}$/)
const timeSchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)

const digest = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex')
const distinct = (values: readonly string[]) => new Set(values).size === values.length
const sameOwner = (a: ContentPackHistoryOwner, b: ContentPackHistoryOwner) =>
  a.userId === b.userId && a.characterId === b.characterId

export const contentPacksRuntimePath = (owner: ContentPackHistoryOwner) =>
  `content-packs/${digest(JSON.stringify([owner.userId, owner.characterId]))}`

export const contentPackHistoryPath = (owner: ContentPackHistoryOwner) =>
  `content-pack-history/${digest(JSON.stringify([owner.userId, owner.characterId]))}.json`

export const contentPackHistoryBlobPath = (sha256: string) =>
  `content-pack-history/blobs/${sha256}.blob`

export const validContentPackHistoryPath = (path: string, owner: ContentPackHistoryOwner) =>
  path === contentPackHistoryPath(owner) || /^content-pack-history\/blobs\/[a-f0-9]{64}\.blob$/.test(path)

export const retainedAssetMetaSchema = z.strictObject({
  mime: contentPackRasterMimeSchema,
  bytes: z.number().int().positive().max(CONTENT_PACK_MAX_RASTER_BYTES),
  souvenirIds: z.array(souvenirIdSchema).min(1).max(64),
})
export type RetainedAssetMeta = z.infer<typeof retainedAssetMetaSchema>

export const contentPackHistoryEntrySchema = z.strictObject({
  packId: packIdSchema,
  lastKnownVersion: semverSchema,
  placeIds: z.array(placeIdSchema).max(32),
  placeLabels: z.record(placeIdSchema, z.string().min(1).max(160)),
  souvenirIds: z.array(souvenirIdSchema).max(64),
  retention: resolvedContentPackRetentionSchema,
  retainedAssets: z.record(hash64Schema, retainedAssetMetaSchema),
  updatedAtMs: timeSchema,
})
export type ContentPackHistoryEntry = z.infer<typeof contentPackHistoryEntrySchema>

/** Scoped read-only content pack tombstone & retained souvenir raster history. */
export const contentPackHistorySchema = z.strictObject({
  version: z.literal(1),
  owner: ownerSchema,
  packs: z.array(contentPackHistoryEntrySchema).max(128).refine((rows) => distinct(rows.map((r) => r.packId))),
})
export type ContentPackHistory = z.infer<typeof contentPackHistorySchema>

const emptyHistory = (owner: ContentPackHistoryOwner): ContentPackHistory => ({
  version: 1,
  owner,
  packs: [],
})

const canonicalPath = (path: string) => (process.platform === 'win32' ? resolve(path).toLowerCase() : resolve(path))

function assertSafeDirectory(root: string, target: string): string {
  const base = resolve(root)
  const dir = resolve(target)
  mkdirSync(dir, { recursive: true })
  const stat = lstatSync(dir)
  if (stat.isSymbolicLink() || !stat.isDirectory() || canonicalPath(realpathSync(dir)) !== canonicalPath(dir)) {
    throw new Error('CONTENT_PACK_HISTORY_PATH')
  }
  const baseCanonical = canonicalPath(base)
  const dirCanonical = canonicalPath(dir)
  if (dirCanonical !== baseCanonical && !dirCanonical.startsWith(baseCanonical + sep)) {
    throw new Error('CONTENT_PACK_HISTORY_PATH')
  }
  return dir
}

function atomicWriteFile(root: string, filePath: string, bytes: Buffer): void {
  assertSafeDirectory(root, dirname(filePath))
  if (existsSync(filePath)) {
    const existingStat = lstatSync(filePath)
    if (existingStat.isSymbolicLink() || !existingStat.isFile() || existingStat.nlink !== 1) {
      throw new Error('CONTENT_PACK_HISTORY_PATH')
    }
  }
  const tmp = join(dirname(filePath), `.${randomUUID()}.tmp`)
  const fd = openSync(tmp, 'wx', 0o600)
  try {
    writeFileSync(fd, bytes)
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
  renameSync(tmp, filePath)
}

function checkedHistory(bytes: Buffer, owner: ContentPackHistoryOwner): ContentPackHistory {
  if (bytes.length > 16 * 1024 * 1024) throw new Error('CONTENT_PACK_HISTORY_LIMIT')
  const parsed = contentPackHistorySchema.parse(JSON.parse(bytes.toString('utf8')))
  if (!sameOwner(parsed.owner, owner)) throw new Error('CONTENT_PACK_HISTORY_SCOPE')
  return parsed
}

export function readContentPackHistory(root: string, owner: ContentPackHistoryOwner): ContentPackHistory {
  const path = join(root, contentPackHistoryPath(owner))
  return existsSync(path)
    ? checkedHistory(readFileSync(regular(root, path, 16 * 1024 * 1024)), owner)
    : emptyHistory(owner)
}

export function writeContentPackHistoryEntry(
  root: string,
  owner: ContentPackHistoryOwner,
  entry: ContentPackHistoryEntry,
  blobs: ReadonlyMap<string, Buffer>,
): ContentPackHistory {
  const normalizedEntry: ContentPackHistoryEntry = contentPackHistoryEntrySchema.parse({
    ...entry,
    retainedAssets: entry.retention.historicalAssets === 'retain-verified-media' ? entry.retainedAssets : {},
  })

  if (normalizedEntry.retention.historicalAssets === 'retain-verified-media') {
    for (const [sha, meta] of Object.entries(normalizedEntry.retainedAssets)) {
      const blobBytes = blobs.get(sha)
      if (!blobBytes) {
        const existingPath = join(root, contentPackHistoryBlobPath(sha))
        if (!existsSync(existingPath)) {
          throw new Error('CONTENT_PACK_HISTORY_MISSING_BLOB')
        }
        const diskBytes = readFileSync(regular(root, existingPath, CONTENT_PACK_MAX_RASTER_BYTES))
        validateRetainedRasterBytes(diskBytes, sha, meta.mime, meta.bytes)
        continue
      }
      validateRetainedRasterBytes(blobBytes, sha, meta.mime, meta.bytes)
      const dest = join(root, contentPackHistoryBlobPath(sha))
      if (!existsSync(dest)) {
        atomicWriteFile(root, dest, blobBytes)
      }
    }
  }

  let current: ContentPackHistory
  try {
    current = readContentPackHistory(root, owner)
  } catch {
    current = emptyHistory(owner)
  }
  const filtered = current.packs.filter((p) => p.packId !== normalizedEntry.packId)
  filtered.push(normalizedEntry)
  const next = contentPackHistorySchema.parse({
    version: 1,
    owner,
    packs: filtered.slice(-128),
  })
  const metadataBytes = Buffer.from(JSON.stringify(next), 'utf8')
  atomicWriteFile(root, join(root, contentPackHistoryPath(owner)), metadataBytes)
  return next
}

export function readContentPackHistoryMedia(
  root: string,
  owner: ContentPackHistoryOwner,
  sha256: string,
): { bytes: Buffer; mime: 'image/png' | 'image/webp' } | null {
  if (!hash64Schema.safeParse(sha256).success) return null
  let history: ContentPackHistory
  try {
    history = readContentPackHistory(root, owner)
  } catch {
    return null
  }
  for (const pack of history.packs) {
    if (pack.retention.historicalAssets !== 'retain-verified-media') continue
    const meta = pack.retainedAssets[sha256]
    if (!meta) continue
    const blobPath = join(root, contentPackHistoryBlobPath(sha256))
    if (!existsSync(blobPath)) return null
    try {
      const bytes = readFileSync(regular(root, blobPath, CONTENT_PACK_MAX_RASTER_BYTES))
      validateRetainedRasterBytes(bytes, sha256, meta.mime, meta.bytes)
      return { bytes, mime: meta.mime }
    } catch {
      return null
    }
  }
  return null
}

export function exportContentPackHistory(
  root: string,
  owner: ContentPackHistoryOwner,
  extraEntries: readonly { entry: ContentPackHistoryEntry; blobs: ReadonlyMap<string, Buffer> }[] = [],
): Map<string, Buffer> {
  let existing: ContentPackHistory
  try {
    existing = readContentPackHistory(root, owner)
  } catch {
    existing = emptyHistory(owner)
  }

  const byPack = new Map<string, { entry: ContentPackHistoryEntry; blobs?: ReadonlyMap<string, Buffer> }>()
  for (const pack of existing.packs) {
    byPack.set(pack.packId, { entry: structuredClone(pack) })
  }
  for (const extra of extraEntries) {
    byPack.set(extra.entry.packId, { entry: structuredClone(extra.entry), blobs: extra.blobs })
  }

  if (byPack.size === 0) return new Map()

  const exportedBlobs = new Map<string, Buffer>()
  const exportedPacks: ContentPackHistoryEntry[] = []

  for (const { entry, blobs } of byPack.values()) {
    const canExportMedia = entry.retention.allowSaveExport && entry.retention.historicalAssets === 'retain-verified-media'
    if (!canExportMedia) {
      exportedPacks.push({
        ...entry,
        retainedAssets: {},
      })
      continue
    }

    const keptAssets: Record<string, RetainedAssetMeta> = {}
    for (const [sha, meta] of Object.entries(entry.retainedAssets)) {
      let bytes = blobs?.get(sha)
      if (!bytes) {
        const diskPath = join(root, contentPackHistoryBlobPath(sha))
        if (!existsSync(diskPath)) continue
        bytes = readFileSync(regular(root, diskPath, CONTENT_PACK_MAX_RASTER_BYTES))
      }
      validateRetainedRasterBytes(bytes, sha, meta.mime, meta.bytes)
      exportedBlobs.set(contentPackHistoryBlobPath(sha), bytes)
      keptAssets[sha] = meta
    }

    exportedPacks.push({
      ...entry,
      retainedAssets: keptAssets,
    })
  }

  const value = contentPackHistorySchema.parse({
    version: 1,
    owner,
    packs: exportedPacks,
  })
  const metadataBytes = Buffer.from(JSON.stringify(value), 'utf8')
  checkedHistory(metadataBytes, owner)

  const files = new Map<string, Buffer>([[contentPackHistoryPath(owner), metadataBytes]])
  for (const [path, bytes] of exportedBlobs) {
    files.set(path, bytes)
  }
  inspectContentPackHistory(files, owner)
  return files
}

export function inspectContentPackHistory(files: Map<string, Buffer>, owner: ContentPackHistoryOwner): ContentPackHistory {
  const bytes = files.get(contentPackHistoryPath(owner))
  const value = bytes ? checkedHistory(bytes, owner) : emptyHistory(owner)
  const expected = new Set<string>(bytes ? [contentPackHistoryPath(owner)] : [])

  for (const pack of value.packs) {
    if (pack.retention.historicalAssets !== 'retain-verified-media' || !pack.retention.allowSaveExport) {
      if (Object.keys(pack.retainedAssets).length > 0) {
        throw new Error('CONTENT_PACK_HISTORY_POLICY_VIOLATION')
      }
      continue
    }
    for (const sha of Object.keys(pack.retainedAssets)) {
      expected.add(contentPackHistoryBlobPath(sha))
    }
  }

  if ([...files.keys()].some((path) => path.startsWith('content-pack-history/') && !expected.has(path))) {
    throw new Error('CONTENT_PACK_HISTORY_EXTRA')
  }

  for (const pack of value.packs) {
    for (const [sha, meta] of Object.entries(pack.retainedAssets)) {
      const content = files.get(contentPackHistoryBlobPath(sha))
      if (!content) throw new Error('CONTENT_PACK_HISTORY_MISSING')
      validateRetainedRasterBytes(content, sha, meta.mime, meta.bytes)
    }
  }

  return value
}
