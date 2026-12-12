import { createHash, randomUUID } from 'node:crypto'
import {
  closeSync,
  existsSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  opendirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
  type BigIntStats,
} from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { z } from 'zod'
import {
  CONTENT_PACK_HOST_API,
  CONTENT_PACK_MAX_FILES,
  CONTENT_PACK_MAX_RASTER_BYTES,
  CONTENT_PACK_MAX_TOTAL_BYTES,
  comparePackSemver,
  mimeForPackAssetPath,
  resolveContentPackRetention,
  resolvedContentPackRetentionSchema,
  satisfiesPackDependency,
  toContentMediaUrl,
  type ContentPackAssetMime,
  type ContentPackCommand,
  type ContentPackDependency,
  type ContentPackErrorCode,
  type ContentPackFingerprint,
  type ContentPackItemView,
  type ContentPackPendingProposalView,
  type ContentPackReceiptView,
  type ContentPacksView,
  type MissingContentPackView,
} from '../../shared/content-packs'
import {
  preflightContentPackCandidate,
  type ContentPackActiveSummary,
  type ContentPackCandidateFile,
  type ContentPackInstalledSummary,
} from '../../shared/content-pack-preflight'
import type { WorldContentManifest, WorldItemRecord, WorldLifeView, WorldOutingRecord } from '../../shared/world'
import { worldAssetsSchema, worldContentManifestSchema, worldPlaceDefinitionSchema } from '../../shared/world-schema'
import type { Clock } from '../clock'
import { inside, regular } from '../backup/paths'
import {
  contentPackHistoryBlobPath,
  contentPackHistoryPath,
  readContentPackHistory,
  readContentPackHistoryMedia,
  writeContentPackHistoryEntry,
  exportContentPackHistory,
  type ContentPackHistory,
  type ContentPackHistoryEntry,
  type ContentPackHistoryOwner,
  type RetainedAssetMeta,
} from './content-pack-history'
import { inspectPackMediaBytes, validateRetainedRasterBytes } from './content-pack-media'
import {
  parseWorldPack,
  type MutableWorldRegistry,
  type WorldPackInput,
  type WorldRegistry,
} from './registry'

const MAX_CATALOG_BYTES = 4 * 1024 * 1024
const MAX_DIRECTORY_ENTRIES = 1024
const MAX_DIRECTORY_DEPTH = 12
const MAX_MEDIA_CACHE_BYTES = 32 * 1024 * 1024
const MAX_MEDIA_CACHE_ENTRIES = 32

const packIdSchema = z.string().regex(/^[a-z][a-z0-9.-]{0,63}$/)
const semverSchema = z.string().regex(/^\d+\.\d+\.\d+$/)
const hash64Schema = z.string().regex(/^[a-f0-9]{64}$/)
const placeIdSchema = z.string().regex(/^[a-z][a-z0-9.-]{0,191}$/)
const souvenirIdSchema = z.string().regex(/^[a-z][a-z0-9.-]{0,255}$/)
const assetIdSchema = z.string().regex(/^[a-z][a-z0-9.-]{0,127}$/)

const persistedDependencySchema = z.strictObject({
  id: packIdSchema,
  version: z.string().min(1).max(32),
})

const persistedFileDigestSchema = z.strictObject({
  path: z.string().min(1).max(160),
  sha256: hash64Schema,
  bytes: z.number().int().nonnegative().max(CONTENT_PACK_MAX_TOTAL_BYTES),
})

const persistedCachedVersionSchema = z.strictObject({
  version: semverSchema,
  instanceId: z.string().min(1).max(128),
  generation: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  archiveDigest: hash64Schema,
  approvedAtMs: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  name: z.string().min(1).max(160),
  description: z.string().max(240).nullable(),
  fileCount: z.number().int().min(1).max(CONTENT_PACK_MAX_FILES),
  totalBytes: z.number().int().nonnegative().max(CONTENT_PACK_MAX_TOTAL_BYTES),
  retention: resolvedContentPackRetentionSchema,
  placeIds: z.array(placeIdSchema).max(32),
  placeLabels: z.record(placeIdSchema, z.string().min(1).max(160)),
  souvenirIds: z.array(souvenirIdSchema).max(64),
  assetIds: z.array(assetIdSchema).max(128),
  dependencies: z.array(persistedDependencySchema).max(32),
  files: z.array(persistedFileDigestSchema).min(1).max(CONTENT_PACK_MAX_FILES),
})
type PersistedCachedVersion = z.infer<typeof persistedCachedVersionSchema>

const persistedPackSchema = z.strictObject({
  id: packIdSchema,
  status: z.enum(['installed-disabled', 'active', 'failed', 'removing']),
  activeVersion: semverSchema.nullable(),
  selectedVersion: semverSchema.nullable(),
  highestApprovedVersion: semverSchema,
  enabledIntent: z.boolean(),
  lastError: z.string().max(64).nullable(),
  updatedAtMs: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  cachedVersions: z.array(persistedCachedVersionSchema).min(1).max(32),
})
type PersistedPackRecord = z.infer<typeof persistedPackSchema>

const persistedCatalogSchema = z.strictObject({
  version: z.literal(1),
  owner: z.strictObject({
    userId: z.string().min(1).max(128),
    characterId: z.string().min(1).max(128),
  }),
  nextGeneration: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  packs: z.array(persistedPackSchema).max(64),
})
type PersistedCatalog = z.infer<typeof persistedCatalogSchema>

interface StagedCandidate {
  stageId: string
  stageRoot: string
  action: 'install' | 'upgrade'
  packId: string
  name: string
  description: string | null
  version: string
  previousVersion: string | null
  archiveDigest: string
  fileCount: number
  totalBytes: number
  placeIds: string[]
  placeLabels: Record<string, string>
  souvenirIds: string[]
  assetIds: string[]
  dependencies: ContentPackDependency[]
  retention: ReturnType<typeof resolveContentPackRetention>
  manifest: WorldContentManifest
  createdAtMs: number
  fingerprint: ContentPackFingerprint
}

interface ActiveMediaEntry {
  packId: string
  filePath: string
  mime: ContentPackAssetMime
  sha256: string
  bytes: number
}

interface VerifiedMedia {
  bytes: Buffer
  mime: ContentPackAssetMime
}

interface ActiveLoadedPack {
  packId: string
  version: string
  input: WorldPackInput
  mediaBySha: Map<string, ActiveMediaEntry>
  souvenirAssetById: Map<string, { sha256: string; mime: 'image/png' | 'image/webp'; bytes: number }>
  assetById: Map<string, { sha256: string; mime: ContentPackAssetMime; bytes: number }>
  dependencies: readonly ContentPackDependency[]
}

export interface ContentPackServiceOptions {
  dataDir: string
  owner: ContentPackHistoryOwner
  clock: Clock
  builtinRegistry: WorldRegistry
  worldRegistry: MutableWorldRegistry
  chooseDirectory(): Promise<string | null>
  getLifeItems(): readonly WorldItemRecord[]
  getLifeOutings(): readonly WorldOutingRecord[]
  isPackBusy?(packId: string): boolean
  onBeforeRetirePack?(packId: string, scope?: { removedPlaceIds?: readonly string[]; removedSouvenirIds?: readonly string[] }): void
  onRetirePack?(packId: string): void
  onChanged?(): void
}

function fsErrorCode(err: unknown, missingCode: ContentPackErrorCode = 'invalid-file-path'): ContentPackErrorCode {
  const code = (err as NodeJS.ErrnoException | null | undefined)?.code
  if (code === 'EACCES' || code === 'EPERM') return 'permission-denied'
  if (code === 'ENOENT' || code === 'ENOTDIR') return missingCode
  return 'unavailable'
}

const sha256 = (value: Uint8Array | string) => createHash('sha256').update(value).digest('hex')
const canonicalPath = (value: string) => (process.platform === 'win32' ? resolve(value).toLowerCase() : resolve(value))

function ownerHash(owner: ContentPackHistoryOwner): string {
  return sha256(JSON.stringify([owner.userId, owner.characterId]))
}

function safeDirectoryExists(path: string): boolean {
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (!stat) return false
  if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error('CONTENT_PACK_PATH_ESCAPE')
  return true
}

function assertSafeDir(root: string, target: string): string {
  const base = resolve(root)
  const dir = resolve(target)
  const rel = relative(base, dir)
  if (rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) {
    throw new Error('CONTENT_PACK_PATH_ESCAPE')
  }
  if (!safeDirectoryExists(base) || canonicalPath(realpathSync(base)) !== canonicalPath(base)) {
    throw new Error('CONTENT_PACK_PATH_ESCAPE')
  }
  let current = base
  for (const segment of rel ? rel.split(sep) : []) {
    current = join(current, segment)
    if (!safeDirectoryExists(current)) mkdirSync(current)
  }
  if (canonicalPath(realpathSync(dir)) !== canonicalPath(dir)) {
    throw new Error('CONTENT_PACK_PATH_ESCAPE')
  }
  return dir
}

function atomicWriteFile(root: string, targetPath: string, bytes: Buffer): void {
  assertSafeDir(root, dirname(targetPath))
  if (existsSync(targetPath)) {
    const stat = lstatSync(targetPath)
    if (stat.isSymbolicLink() || !stat.isFile() || stat.nlink !== 1) {
      throw new Error('CONTENT_PACK_PATH_ESCAPE')
    }
  }
  const tmp = join(dirname(targetPath), `.${randomUUID()}.tmp`)
  try {
    const fd = openSync(tmp, 'wx', 0o600)
    try {
      writeFileSync(fd, bytes)
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    renameSync(tmp, targetPath)
  } catch (error) {
    removeTransientPath(tmp)
    throw error
  }
}

function removeTransientPath(path: string, recursive = false): void {
  try {
    rmSync(path, { recursive, force: true })
  } catch {
    console.warn('Could not remove a temporary content pack path')
  }
}

function computeArchiveDigest(files: readonly { path: string; sha256: string; bytes: number }[]): string {
  const sorted = [...files].sort((a, b) => a.path.localeCompare(b.path))
  return sha256(JSON.stringify(sorted.map((f) => [f.path, f.sha256, f.bytes])))
}

function readFixedSizeFile(fd: number, size: number): Buffer | null {
  const bytes = Buffer.allocUnsafe(size)
  for (let offset = 0; offset < size;) {
    const count = readSync(fd, bytes, offset, size - offset, null)
    if (count === 0) return null
    offset += count
  }
  return readSync(fd, Buffer.alloc(1), 0, 1, null) === 0 ? bytes : null
}

function fileStatKey(stat: BigIntStats): string {
  return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`
}

interface CollectedDirectory {
  candidateFiles: ContentPackCandidateFile[]
  buffers: Map<string, Buffer>
  mediaFailures: Map<string, 'asset-too-large' | 'asset-dimension-invalid' | 'unsupported-asset-mime'>
  archiveDigest: string
  earlyError?: { code: ContentPackErrorCode; reason: string; packId: string | null }
}

function collectDirectoryCandidate(sourceDir: string): CollectedDirectory {
  const candidateFiles: ContentPackCandidateFile[] = []
  const buffers = new Map<string, Buffer>()
  const mediaFailures = new Map<string, 'asset-too-large' | 'asset-dimension-invalid' | 'unsupported-asset-mime'>()

  let resolvedRoot: string
  let rootStat
  try {
    resolvedRoot = resolve(sourceDir)
    rootStat = lstatSync(resolvedRoot)
  } catch (err) {
    return {
      candidateFiles,
      buffers,
      mediaFailures,
      archiveDigest: '0'.repeat(64),
      earlyError: { code: fsErrorCode(err, 'invalid-file-path'), reason: 'source-dir-missing', packId: null },
    }
  }

  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    return {
      candidateFiles,
      buffers,
      mediaFailures,
      archiveDigest: '0'.repeat(64),
      earlyError: { code: 'symlink-or-link-escape', reason: 'root-symlink', packId: null },
    }
  }

  let realRoot: string
  try {
    realRoot = realpathSync(resolvedRoot)
  } catch (err) {
    return {
      candidateFiles,
      buffers,
      mediaFailures,
      archiveDigest: '0'.repeat(64),
      earlyError: { code: fsErrorCode(err, 'symlink-or-link-escape'), reason: 'root-realpath-error', packId: null },
    }
  }
  const realRootCanonical = canonicalPath(realRoot)
  if (realRootCanonical !== canonicalPath(resolvedRoot)) {
    return {
      candidateFiles,
      buffers,
      mediaFailures,
      archiveDigest: '0'.repeat(64),
      earlyError: { code: 'symlink-or-link-escape', reason: 'root-realpath-mismatch', packId: null },
    }
  }

  let totalBytes = 0
  let visitedEntries = 0
  const walk = (absDir: string, relPrefix: string, depth: number): { code: ContentPackErrorCode; reason: string } | undefined => {
    const names: string[] = []
    try {
      const dir = opendirSync(absDir)
      try {
        for (let entry = dir.readSync(); entry; entry = dir.readSync()) {
          if (++visitedEntries > MAX_DIRECTORY_ENTRIES) return { code: 'pack-too-large', reason: 'too-many-files' }
          names.push(entry.name)
        }
      } finally {
        dir.closeSync()
      }
    } catch (err) {
      return { code: fsErrorCode(err, 'missing-pack-file'), reason: relPrefix || '.' }
    }
    for (const name of names.sort((a, b) => a.localeCompare(b))) {
      const relPath = relPrefix ? `${relPrefix}/${name}` : name
      const fullPath = join(absDir, name)
      let st
      try {
        st = lstatSync(fullPath, { bigint: true })
      } catch {
        return { code: 'invalid-file-path', reason: relPath }
      }
      if (st.isSymbolicLink()) {
        candidateFiles.push({
          path: relPath,
          kind: 'symlink',
          outsideRoot: true,
          bytes: 0,
          sha256: '0'.repeat(64),
        })
        continue
      }
      let realChildCanonical: string
      try {
        realChildCanonical = canonicalPath(realpathSync(fullPath))
      } catch {
        return { code: 'symlink-or-link-escape', reason: relPath }
      }
      if (realChildCanonical !== realRootCanonical && !realChildCanonical.startsWith(realRootCanonical + sep)) {
        candidateFiles.push({
          path: relPath,
          kind: 'other',
          outsideRoot: true,
          bytes: 0,
          sha256: '0'.repeat(64),
        })
        continue
      }
      if (st.isDirectory()) {
        if (depth >= MAX_DIRECTORY_DEPTH) return { code: 'pack-too-large', reason: 'too-many-files' }
        const subError = walk(fullPath, relPath, depth + 1)
        if (subError) return subError
        continue
      }
      if (!st.isFile()) {
        candidateFiles.push({
          path: relPath,
          kind: 'other',
          outsideRoot: true,
          bytes: 0,
          sha256: '0'.repeat(64),
        })
        continue
      }
      if (st.nlink !== 1n) {
        candidateFiles.push({
          path: relPath,
          kind: 'hardlink',
          outsideRoot: true,
          bytes: Number(st.size),
          sha256: '0'.repeat(64),
        })
        continue
      }
      if (candidateFiles.length >= CONTENT_PACK_MAX_FILES) {
        return { code: 'pack-too-large', reason: 'too-many-files' }
      }
      let bytes: Buffer
      try {
        const fd = openSync(fullPath, 'r')
        try {
          const opened = fstatSync(fd, { bigint: true })
          if (!opened.isFile() || opened.nlink !== 1n || opened.dev !== st.dev || opened.ino !== st.ino
            || canonicalPath(realpathSync(fullPath)) !== canonicalPath(fullPath)) {
            return { code: 'symlink-or-link-escape', reason: relPath }
          }
          if (opened.size > BigInt(CONTENT_PACK_MAX_TOTAL_BYTES - totalBytes)) {
            return { code: 'pack-too-large', reason: 'pack-byte-limit-exceeded' }
          }
          const raw = readFixedSizeFile(fd, Number(opened.size))
          if (!raw || fileStatKey(fstatSync(fd, { bigint: true })) !== fileStatKey(opened)) {
            return { code: 'artifact-integrity-mismatch', reason: relPath }
          }
          bytes = raw
        } finally {
          closeSync(fd)
        }
      } catch (err) {
        return { code: fsErrorCode(err, 'missing-pack-file'), reason: relPath }
      }
      totalBytes += bytes.length
      const digest = sha256(bytes)
      buffers.set(relPath, bytes)
      const mime = mimeForPackAssetPath(relPath)
      let media: ContentPackCandidateFile['media']
      if (mime) {
        const inspected = inspectPackMediaBytes(bytes, mime)
        if (inspected.ok) {
          media = {
            mime: inspected.mime,
            width: inspected.width,
            height: inspected.height,
            ...(inspected.hasAudio !== undefined ? { hasAudio: inspected.hasAudio } : {}),
          }
        } else {
          mediaFailures.set(relPath, inspected.code)
        }
      }
      candidateFiles.push({
        path: relPath,
        kind: 'regular',
        outsideRoot: false,
        bytes: bytes.length,
        sha256: digest,
        ...(relPath.endsWith('.json') ? { text: bytes.toString('utf8') } : {}),
        ...(media ? { media } : {}),
      })
    }
    return undefined
  }

  const walkError = walk(realRoot, '', 0)
  if (walkError) {
    return {
      candidateFiles,
      buffers,
      mediaFailures,
      archiveDigest: '0'.repeat(64),
      earlyError: { ...walkError, packId: null },
    }
  }

  const archiveDigest = computeArchiveDigest(candidateFiles)
  return { candidateFiles, buffers, mediaFailures, archiveDigest }
}

function buildWorldPackInput(directoryId: string, candidateFiles: readonly ContentPackCandidateFile[]): WorldPackInput {
  const files: Record<string, unknown> = {}
  for (const file of candidateFiles) {
    if (file.path.endsWith('.json')) {
      files[file.path] = file.text ?? ''
    } else {
      files[file.path] = {
        bytes: file.bytes,
        sha256: file.sha256,
        ...(file.media ? { media: file.media } : {}),
      }
    }
  }
  return { directoryId, builtin: false, files }
}

function extractPlaceLabels(manifest: WorldContentManifest, candidateFiles: readonly ContentPackCandidateFile[]): Record<string, string> {
  const byPath = new Map(candidateFiles.map((f) => [f.path, f]))
  const labels: Record<string, string> = {}
  for (const placePath of manifest.content.places) {
    const entry = byPath.get(placePath)
    if (!entry?.text) continue
    try {
      const parsed = worldPlaceDefinitionSchema.parse(JSON.parse(entry.text))
      labels[parsed.id] = parsed.name.zh
    } catch {
      // Validated earlier by preflightContentPackCandidate.
    }
  }
  return labels
}

function extractMediaMaps(
  input: WorldPackInput,
  packId: string,
  candidateFiles: readonly ContentPackCandidateFile[],
): Pick<ActiveLoadedPack, 'mediaBySha' | 'souvenirAssetById' | 'assetById'> {
  const mediaBySha = new Map<string, ActiveMediaEntry>()
  const souvenirAssetById = new Map<string, { sha256: string; mime: 'image/png' | 'image/webp'; bytes: number }>()
  const assetById = new Map<string, { sha256: string; mime: ContentPackAssetMime; bytes: number }>()
  const fileByPath = new Map(candidateFiles.map((f) => [f.path, f]))
  const parsed = parseWorldPack(input)

  for (const asset of parsed.assets) {
    if (typeof asset.file !== 'string') continue
    const file = fileByPath.get(asset.file)
    if (!file || !file.media) continue
    mediaBySha.set(asset.sha256, {
      packId,
      filePath: asset.file,
      mime: file.media.mime,
      sha256: asset.sha256,
      bytes: file.bytes,
    })
    assetById.set(asset.id, { sha256: asset.sha256, mime: file.media.mime, bytes: file.bytes })
  }

  for (const item of parsed.souvenirs) {
    const file = fileByPath.get(item.file)
    if (!file) continue
    mediaBySha.set(item.sha256, {
      packId,
      filePath: item.file,
      mime: item.mime,
      sha256: item.sha256,
      bytes: file.bytes,
    })
    souvenirAssetById.set(item.id, { sha256: item.sha256, mime: item.mime, bytes: file.bytes })
  }

  for (const layer of parsed.animationLayers ?? []) {
    if (typeof layer.file !== 'string') continue
    const file = fileByPath.get(layer.file)
    if (!file) continue
    mediaBySha.set(layer.sha256, {
      packId,
      filePath: layer.file,
      mime: layer.mime,
      sha256: layer.sha256,
      bytes: file.bytes,
    })
  }

  return { mediaBySha, souvenirAssetById, assetById }
}

function writeDirectoryPayload(targetRoot: string, buffers: ReadonlyMap<string, Buffer>): void {
  mkdirSync(targetRoot)
  for (const [relPath, bytes] of buffers) {
    const dest = resolve(targetRoot, ...relPath.split('/'))
    inside(targetRoot, dest)
    mkdirSync(dirname(dest), { recursive: true })
    const fd = openSync(dest, 'wx', 0o600)
    try {
      writeFileSync(fd, bytes)
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
  }
}

function syncDirectoryPayload(dir: string): void {
  // Windows does not expose directory fsync through Node. File contents are flushed on every platform.
  if (process.platform === 'win32') return
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) syncDirectoryPayload(join(dir, entry.name))
  }
  const fd = openSync(dir, 'r')
  try {
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}

function matchesPayload(dir: string, expected: CollectedDirectory): boolean {
  const actual = collectDirectoryCandidate(dir)
  return !actual.earlyError && actual.archiveDigest === expected.archiveDigest
    && actual.candidateFiles.length === expected.candidateFiles.length
    && actual.buffers.size === expected.buffers.size
    && [...expected.buffers].every(([path, bytes]) => actual.buffers.get(path)?.equals(bytes))
}

function publishDirectoryPayload(dest: string, payload: CollectedDirectory, beforePublish: () => void, commit: () => void): void {
  const hadPrevious = safeDirectoryExists(dest)
  if (hadPrevious && matchesPayload(dest, payload)) {
    beforePublish()
    commit()
    return
  }

  const swap = join(dirname(dest), `.staging-swap-${randomUUID()}`)
  const previous = `${swap}-previous`
  let movedPrevious = false
  let movedPayload = false
  try {
    writeDirectoryPayload(swap, payload.buffers)
    if (!matchesPayload(swap, payload)) throw new Error('CONTENT_PACK_PAYLOAD_MISMATCH')
    syncDirectoryPayload(swap)
    beforePublish()
    if (hadPrevious) {
      safeDirectoryExists(dest)
      renameSync(dest, previous)
      movedPrevious = true
    }
    renameSync(swap, dest)
    movedPayload = true
    commit()
  } catch (error) {
    if (movedPayload) renameSync(dest, swap)
    if (movedPrevious) renameSync(previous, dest)
    throw error
  } finally {
    removeTransientPath(swap, true)
  }
  if (movedPrevious) removeTransientPath(previous, true)
}

export function createContentPacks(options: ContentPackServiceOptions) {
  const root = join(options.dataDir, 'content-packs', ownerHash(options.owner))
  const stagingRoot = join(root, '.staging')
  const packagesRoot = join(root, 'packages')
  const catalogPath = join(root, 'catalog.json')

  assertSafeDir(options.dataDir, root)
  // Staging artifacts never survive process restart without explicit re-selection.
  if (existsSync(stagingRoot)) rmSync(stagingRoot, { recursive: true, force: true })
  assertSafeDir(root, stagingRoot)
  assertSafeDir(root, packagesRoot)

  let initialLoadError: ContentPackErrorCode | null = null
  const quarantineCorruptCatalog = (): void => {
    try {
      const st = lstatSync(catalogPath)
      if (!st.isSymbolicLink() && st.isFile()) {
        const quarantinePath = join(root, `catalog.corrupt-${options.clock.nowMs()}-${randomUUID()}.json`)
        renameSync(catalogPath, quarantinePath)
      } else {
        rmSync(catalogPath, { force: true })
      }
    } catch {
      try {
        if (existsSync(catalogPath)) rmSync(catalogPath, { force: true })
      } catch {
        // Ignore cleanup failure; startup still recovers to an empty catalog.
      }
    }
  }

  const readCatalog = (): PersistedCatalog => {
    if (!existsSync(catalogPath)) {
      try {
        if (lstatSync(catalogPath).isSymbolicLink()) rmSync(catalogPath, { force: true })
      } catch {
        // Absent catalogPath on first startup is normal.
      }
      return { version: 1, owner: options.owner, nextGeneration: 1, packs: [] }
    }
    try {
      const bytes = readFileSync(regular(options.dataDir, catalogPath, MAX_CATALOG_BYTES))
      const parsed = persistedCatalogSchema.parse(JSON.parse(bytes.toString('utf8')))
      if (parsed.owner.userId !== options.owner.userId || parsed.owner.characterId !== options.owner.characterId) {
        throw new Error('CONTENT_PACK_OWNER_MISMATCH')
      }
      return parsed
    } catch {
      initialLoadError = 'artifact-integrity-mismatch'
      quarantineCorruptCatalog()
      return { version: 1, owner: options.owner, nextGeneration: 1, packs: [] }
    }
  }

  const serializeCatalog = (next: PersistedCatalog): Buffer => {
    const bytes = Buffer.from(JSON.stringify(persistedCatalogSchema.parse(next)), 'utf8')
    if (bytes.length > MAX_CATALOG_BYTES) throw new Error('CONTENT_PACK_CATALOG_LIMIT')
    return bytes
  }

  const writeCatalog = (next: PersistedCatalog, serialized = serializeCatalog(next)): void =>
    atomicWriteFile(options.dataDir, catalogPath, serialized)

  let catalog = readCatalog()
  let activeLoaded = new Map<string, ActiveLoadedPack>()
  let pendingProposal: StagedCandidate | null = null
  let lastReceipt: ContentPackReceiptView | null = initialLoadError
    ? { action: 'enable', packId: null, status: 'rejected', error: initialLoadError, atMs: options.clock.nowMs() }
    : null
  let busyFlag = false
  let pendingPick: Promise<void> | undefined
  let closed = false
  let mediaCacheBytes = 0
  const mediaCache = new Map<string, { path: string; statKey: string; media: VerifiedMedia }>()
  const retainedAvailability = new Map<string, string>()
  const historyPath = join(options.dataDir, contentPackHistoryPath(options.owner))
  let historyCache: { statKey: string | null; history: ContentPackHistory | null; assets: Map<string, RetainedAssetMeta> } | undefined

  const clearMediaCaches = (): void => {
    mediaCache.clear()
    mediaCacheBytes = 0
    retainedAvailability.clear()
    historyCache = undefined
  }

  const safeFileStat = (path: string, maxBytes: number): BigIntStats | null => {
    try {
      const stat = lstatSync(inside(options.dataDir, path), { bigint: true, throwIfNoEntry: false })
      return stat?.isFile() && stat.nlink === 1n && stat.size <= BigInt(maxBytes)
        && canonicalPath(realpathSync(path)) === canonicalPath(path) ? stat : null
    } catch {
      return null
    }
  }

  const scopedHistory = () => {
    const stat = safeFileStat(historyPath, 16 * 1024 * 1024)
    const statKey = stat && fileStatKey(stat)
    if (historyCache?.statKey === statKey) return historyCache
    let history: ContentPackHistory | null = null
    if (stat) {
      try {
        history = readContentPackHistory(options.dataDir, options.owner)
      } catch {
        history = null
      }
    }
    const assets = new Map<string, RetainedAssetMeta>()
    for (const pack of history?.packs ?? []) {
      if (pack.retention.historicalAssets !== 'retain-verified-media') continue
      for (const [sha, meta] of Object.entries(pack.retainedAssets)) {
        if (!assets.has(sha)) assets.set(sha, meta)
      }
    }
    retainedAvailability.clear()
    historyCache = { statKey, history, assets }
    return historyCache
  }

  const packVersionDir = (packId: string, version: string) =>
    join(packagesRoot, packId, 'versions', version)

  const versionOf = (pack: PersistedPackRecord, version: string | null): PersistedCachedVersion | undefined => {
    if (version) return pack.cachedVersions.find((v) => v.version === version)
    return undefined
  }

  const primaryCachedVersion = (pack: PersistedPackRecord): PersistedCachedVersion =>
    versionOf(pack, pack.activeVersion)
    ?? versionOf(pack, pack.selectedVersion)
    ?? [...pack.cachedVersions].sort((a, b) => comparePackSemver(b.version, a.version))[0]!

  const builtinSummaries = (): ContentPackActiveSummary[] =>
    options.builtinRegistry.allPlaces().reduce<ContentPackActiveSummary[]>((acc, place) => {
      let existing = acc.find((item) => item.packId === place.source.packId)
      if (!existing) {
        existing = {
          packId: place.source.packId,
          version: place.source.packVersion,
          placeIds: [],
          souvenirIds: [],
          assetIds: options.builtinRegistry.builtinAssetIdsForPack(place.source.packId),
        }
        acc.push(existing)
      }
      ;(existing.placeIds as string[]).push(place.id)
      for (const souvenir of place.souvenirs) {
        ;(existing.souvenirIds as string[]).push(souvenir.id)
      }
      return acc
    }, [])

  const activeSummaries = (excludePackId?: string): ContentPackActiveSummary[] => {
    const list: ContentPackActiveSummary[] = builtinSummaries()
    for (const pack of catalog.packs) {
      if (pack.id === excludePackId || pack.status !== 'active' || !pack.activeVersion) continue
      const cached = versionOf(pack, pack.activeVersion)
      if (!cached) continue
      list.push({
        packId: pack.id,
        version: cached.version,
        placeIds: cached.placeIds,
        souvenirIds: cached.souvenirIds,
        assetIds: cached.assetIds,
        dependencies: cached.dependencies,
      })
    }
    return list
  }

  const installedSummaries = (
    packIdToAllowCachedVersionRollback?: string,
  ): ContentPackInstalledSummary[] =>
    catalog.packs.map((pack) => {
      const cached = primaryCachedVersion(pack)
      return {
        packId: pack.id,
        activeVersion: pack.status === 'active' ? pack.activeVersion : null,
        highestApprovedVersion: packIdToAllowCachedVersionRollback === pack.id ? null : pack.highestApprovedVersion,
        cachedVersions: pack.cachedVersions.map((v) => ({ version: v.version, archiveDigest: v.archiveDigest })),
        dependencies: cached.dependencies,
      }
    })

  const buildInstalledHistoryEntry = (
    pack: PersistedPackRecord,
    version: PersistedCachedVersion,
    versionDir: string,
    items: readonly WorldItemRecord[],
  ): { entry: ContentPackHistoryEntry; blobs: Map<string, Buffer> } => {
    const blobs = new Map<string, Buffer>()
    const retainedAssets: Record<string, RetainedAssetMeta> = {}
    const existingHistory = readContentPackHistory(options.dataDir, options.owner).packs.find((p) => p.packId === pack.id)
    if (version.retention.historicalAssets === 'retain-verified-media') {
      if (existingHistory?.retention.historicalAssets === 'retain-verified-media') {
        for (const [sha, meta] of Object.entries(existingHistory.retainedAssets)) {
          if (readContentPackHistoryMedia(options.dataDir, options.owner, sha)) {
            retainedAssets[sha] = {
              ...meta,
              souvenirIds: [...meta.souvenirIds],
              allowSaveExport: meta.allowSaveExport ?? existingHistory.retention.allowSaveExport,
            }
          }
        }
      }
      const relevantItems = items.filter((item) =>
        item.source.packId === pack.id || version.souvenirIds.includes(item.kind),
      )
      if ((relevantItems.length > 0 || Object.keys(retainedAssets).length > 0) && existsSync(versionDir)) {
        try {
          const dirStat = lstatSync(versionDir)
          const realVersionDir = realpathSync(versionDir)
          if (!dirStat.isSymbolicLink() && dirStat.isDirectory() && canonicalPath(realVersionDir) === canonicalPath(resolve(versionDir))) {
            const pinnedByPath = new Map(version.files.map((f) => [f.path, f]))
            const readPinnedFile = (relPath: string): Buffer | null => {
              const pinned = pinnedByPath.get(relPath)
              if (!pinned) return null
              try {
                const absPath = resolve(realVersionDir, ...relPath.split('/'))
                const raw = readFileSync(regular(realVersionDir, absPath, Math.min(pinned.bytes, CONTENT_PACK_MAX_TOTAL_BYTES)))
                if (raw.length !== pinned.bytes || sha256(raw) !== pinned.sha256) return null
                return raw
              } catch {
                return null
              }
            }
            const manifestRaw = readPinnedFile('manifest.json')
            const manifest = manifestRaw ? worldContentManifestSchema.parse(JSON.parse(manifestRaw.toString('utf8'))) : null
            if (manifest && manifest.id === pack.id && manifest.version === version.version) {
              const assetsRaw = readPinnedFile(manifest.content.assets)
              const parsedAssets = assetsRaw ? worldAssetsSchema.parse(JSON.parse(assetsRaw.toString('utf8'))) : null
              if (parsedAssets) {
                const parsedPlaces: ReturnType<typeof worldPlaceDefinitionSchema.parse>[] = []
                for (const placePath of manifest.content.places) {
                  const placeRaw = readPinnedFile(placePath)
                  if (!placeRaw) continue
                  try {
                    parsedPlaces.push(worldPlaceDefinitionSchema.parse(JSON.parse(placeRaw.toString('utf8'))))
                  } catch {
                    // Ignore individually corrupted place definitions while retaining other intact souvenirs.
                  }
                }
                const acquiredByAsset = new Map<string, Set<string>>()
                for (const item of relevantItems) {
                  const place = parsedPlaces.find((p) => p.souvenirs.some((s) => s.id === item.kind))
                  const souvenirDef = place?.souvenirs.find((s) => s.id === item.kind)
                  if (!souvenirDef?.art) continue
                  const ids = acquiredByAsset.get(souvenirDef.art) ?? new Set<string>()
                  ids.add(item.kind)
                  acquiredByAsset.set(souvenirDef.art, ids)
                }
                for (const asset of parsedAssets.souvenirs ?? []) {
                  const existingMeta = retainedAssets[asset.sha256]
                  const acquiredIds = acquiredByAsset.get(asset.id)
                  if (!existingMeta && !acquiredIds) continue
                  const pinnedSouvenir = pinnedByPath.get(asset.file)
                  if (!pinnedSouvenir || pinnedSouvenir.sha256 !== asset.sha256) continue
                  const raw = readPinnedFile(asset.file)
                  if (!raw || raw.length !== pinnedSouvenir.bytes) continue
                  try {
                    validateRetainedRasterBytes(raw, pinnedSouvenir.sha256, asset.mime, pinnedSouvenir.bytes)
                  } catch {
                    continue
                  }
                  retainedAssets[pinnedSouvenir.sha256] = {
                    mime: asset.mime,
                    bytes: raw.length,
                    souvenirIds: [...new Set([...(existingMeta?.souvenirIds ?? []), ...(acquiredIds ?? [])])],
                    allowSaveExport: version.retention.allowSaveExport,
                  }
                  blobs.set(pinnedSouvenir.sha256, raw)
                }
              }
            }
          }
        } catch {
          // Ignore malformed or missing cached payload directories.
        }
      }
    }
    return {
      entry: {
        packId: pack.id,
        lastKnownVersion: version.version,
        placeIds: [...version.placeIds],
        placeLabels: { ...version.placeLabels },
        souvenirIds: [...version.souvenirIds],
        retention: { ...version.retention },
        retainedAssets,
        updatedAtMs: options.clock.nowMs(),
      },
      blobs,
    }
  }

  const persistPackHistorySnapshot = (
    pack: PersistedPackRecord,
    version: PersistedCachedVersion,
    items = options.getLifeItems(),
  ): void => {
    const dir = packVersionDir(pack.id, version.version)
    if (!existsSync(dir)) return
    const { entry, blobs } = buildInstalledHistoryEntry(pack, version, dir, items)
    writeContentPackHistoryEntry(options.dataDir, options.owner, entry, blobs)
    clearMediaCaches()
  }

  const validateVersionDirectory = (
    packId: string,
    cached: PersistedCachedVersion,
    versionDir: string,
    opts?: { excludeSelfFromActive?: boolean; allowCachedRollback?: boolean; otherActivePacks?: readonly ContentPackActiveSummary[] },
  ): { ok: true; loaded: ActiveLoadedPack } | { ok: false; code: ContentPackErrorCode } => {
    if (!existsSync(versionDir)) return { ok: false, code: 'missing-pack-file' }
    const collected = collectDirectoryCandidate(versionDir)
    if (collected.earlyError) return { ok: false, code: collected.earlyError.code }
    if (collected.archiveDigest !== cached.archiveDigest || collected.candidateFiles.length !== cached.files.length) {
      return { ok: false, code: 'artifact-integrity-mismatch' }
    }
    const sortedActual = [...collected.candidateFiles].sort((a, b) => a.path.localeCompare(b.path))
    const sortedExpected = [...cached.files].sort((a, b) => a.path.localeCompare(b.path))
    for (let i = 0; i < sortedActual.length; i++) {
      const a = sortedActual[i]!
      const e = sortedExpected[i]!
      if (a.path !== e.path || a.sha256 !== e.sha256 || a.bytes !== e.bytes) {
        return { ok: false, code: 'artifact-integrity-mismatch' }
      }
    }
    const activeList = opts?.otherActivePacks ?? activeSummaries(opts?.excludeSelfFromActive ? packId : undefined)
    const preflight = preflightContentPackCandidate({
      directoryId: packId,
      files: collected.candidateFiles,
      archiveDigest: collected.archiveDigest,
      expectedArchiveDigest: cached.archiveDigest,
      activePacks: activeList,
      installedPacks: installedSummaries(opts?.allowCachedRollback ? packId : undefined),
      hostApi: CONTENT_PACK_HOST_API,
    })
    if (!preflight.ok) return { ok: false, code: preflight.code }
    if (collected.mediaFailures.size > 0) {
      const firstFailure = collected.mediaFailures.values().next().value
      if (firstFailure) return { ok: false, code: firstFailure }
    }
    const input = buildWorldPackInput(packId, collected.candidateFiles)
    try {
      const maps = extractMediaMaps(input, packId, collected.candidateFiles)
      return {
        ok: true,
        loaded: {
          packId,
          version: cached.version,
          input,
          ...maps,
          dependencies: cached.dependencies,
        },
      }
    } catch {
      return { ok: false, code: 'invalid-manifest' }
    }
  }

  const syncRegistry = (): void => {
    clearMediaCaches()
    options.worldRegistry.replaceExternalPacks([...activeLoaded.values()].map((item) => item.input))
  }

  const initializeActivePacksOnStartup = (): void => {
    let catalogDirty = false
    const stagedActive: ActiveLoadedPack[] = []
    const verifiedRecords: { pack: PersistedPackRecord; cached: PersistedCachedVersion; loaded: ActiveLoadedPack }[] = []

    for (const pack of catalog.packs) {
      if (pack.status !== 'active' || !pack.activeVersion) continue
      const cached = versionOf(pack, pack.activeVersion)
      if (!cached) {
        pack.status = 'failed'
        pack.activeVersion = null
        pack.lastError = 'missing-pack-file'
        pack.updatedAtMs = options.clock.nowMs()
        catalogDirty = true
        continue
      }
      const verified = validateVersionDirectory(pack.id, cached, packVersionDir(pack.id, cached.version), {
        excludeSelfFromActive: true,
        allowCachedRollback: true,
        otherActivePacks: builtinSummaries(),
      })
      if (!verified.ok) {
        pack.status = 'failed'
        pack.activeVersion = null
        pack.lastError = verified.code
        pack.updatedAtMs = options.clock.nowMs()
        catalogDirty = true
        continue
      }
      verifiedRecords.push({ pack, cached, loaded: verified.loaded })
      stagedActive.push(verified.loaded)
    }

    // Re-check cross-pack dependencies & duplicate namespaces iteratively until fixed point.
    let changed = true
    while (changed) {
      changed = false
      const activeVersionMap = new Map([
        ...builtinSummaries().map((pack) => [pack.packId, pack.version] as const),
        ...verifiedRecords.map((item) => [item.pack.id, item.cached.version] as const),
      ])
      const seenPlaces = new Set<string>(options.builtinRegistry.allPlaces().map((p) => p.id))
      const seenSouvenirs = new Set<string>(options.builtinRegistry.allPlaces().flatMap((p) => p.souvenirs.map((s) => s.id)))
      for (let i = verifiedRecords.length - 1; i >= 0; i--) {
        const current = verifiedRecords[i]!
        let failureCode: ContentPackErrorCode | null = null
        for (const dep of current.cached.dependencies) {
          const depVer = activeVersionMap.get(dep.id)
          if (!depVer) {
            failureCode = 'dependency-missing'
            break
          }
          if (!satisfiesPackDependency(depVer, dep.version)) {
            failureCode = 'dependency-version-mismatch'
            break
          }
        }
        if (!failureCode && current.cached.placeIds.some((pid) => seenPlaces.has(pid))) {
          failureCode = 'duplicate-place'
        }
        if (!failureCode && current.cached.souvenirIds.some((sid) => seenSouvenirs.has(sid))) {
          failureCode = 'duplicate-souvenir'
        }
        if (failureCode) {
          current.pack.status = 'failed'
          current.pack.activeVersion = null
          current.pack.lastError = failureCode
          current.pack.updatedAtMs = options.clock.nowMs()
          verifiedRecords.splice(i, 1)
          catalogDirty = true
          changed = true
        } else {
          for (const pid of current.cached.placeIds) seenPlaces.add(pid)
          for (const sid of current.cached.souvenirIds) seenSouvenirs.add(sid)
        }
      }
    }

    activeLoaded = new Map(verifiedRecords.map((item) => [item.pack.id, item.loaded]))
    syncRegistry()
    if (catalogDirty) writeCatalog(catalog)
  }

  initializeActivePacksOnStartup()

  const stageFromDirectoryInternal = (sourceDir: string): { ok: true; proposal: StagedCandidate } | { ok: false; code: ContentPackErrorCode; packId: string | null } => {
    if (pendingProposal && existsSync(pendingProposal.stageRoot)) {
      rmSync(pendingProposal.stageRoot, { recursive: true, force: true })
      pendingProposal = null
    }

    const collected = collectDirectoryCandidate(sourceDir)
    if (collected.earlyError) {
      return { ok: false, code: collected.earlyError.code, packId: collected.earlyError.packId }
    }

    const rawManifestEntry = collected.candidateFiles.find((f) => f.path === 'manifest.json')
    let parsedCandidateId: string | null = null
    if (rawManifestEntry?.text) {
      try {
        const rawJson = JSON.parse(rawManifestEntry.text) as Record<string, unknown>
        if (typeof rawJson.id === 'string' && packIdSchema.safeParse(rawJson.id).success) {
          parsedCandidateId = rawJson.id
        }
      } catch {
        // Ignored; preflight handles malformed manifest JSON.
      }
    }

    const existing = parsedCandidateId ? catalog.packs.find((p) => p.id === parsedCandidateId) : undefined
    const activeForPreflight = existing ? activeSummaries(existing.id) : activeSummaries()
    const preflight = preflightContentPackCandidate({
      directoryId: parsedCandidateId ?? 'candidate',
      files: collected.candidateFiles,
      archiveDigest: collected.archiveDigest,
      activePacks: activeForPreflight,
      installedPacks: installedSummaries(),
      hostApi: CONTENT_PACK_HOST_API,
    })
    if (!preflight.ok) {
      return { ok: false, code: preflight.code, packId: preflight.packId }
    }
    if (collected.mediaFailures.size > 0) {
      const firstFailure = collected.mediaFailures.values().next().value!
      return { ok: false, code: firstFailure, packId: preflight.manifest.id }
    }

    const input = buildWorldPackInput(preflight.manifest.id, collected.candidateFiles)
    try {
      parseWorldPack(input)
    } catch {
      return { ok: false, code: 'invalid-manifest', packId: preflight.manifest.id }
    }

    const stageId = randomUUID()
    const stageRoot = join(stagingRoot, stageId)
    try {
      assertSafeDir(root, stagingRoot)
      writeDirectoryPayload(stageRoot, collected.buffers)
    } catch (err) {
      if (existsSync(stageRoot)) rmSync(stageRoot, { recursive: true, force: true })
      return { ok: false, code: fsErrorCode(err, 'unavailable'), packId: preflight.manifest.id }
    }

    const now = options.clock.nowMs()
    const placeLabels = extractPlaceLabels(preflight.manifest, collected.candidateFiles)
    const proposal: StagedCandidate = {
      stageId,
      stageRoot,
      action: existing ? 'upgrade' : 'install',
      packId: preflight.manifest.id,
      name: preflight.manifest.name?.zh ?? preflight.manifest.id,
      description: preflight.manifest.description?.zh ?? null,
      version: preflight.manifest.version,
      previousVersion: existing ? (existing.activeVersion ?? existing.selectedVersion) : null,
      archiveDigest: preflight.archiveDigest,
      fileCount: preflight.fileCount,
      totalBytes: preflight.totalBytes,
      placeIds: preflight.placeIds,
      placeLabels,
      souvenirIds: preflight.souvenirIds,
      assetIds: preflight.assetIds,
      dependencies: preflight.dependencies,
      retention: preflight.retention,
      manifest: preflight.manifest,
      createdAtMs: now,
      fingerprint: {
        algorithm: 'sha256',
        archiveDigest: preflight.archiveDigest,
        totalBytes: preflight.totalBytes,
        files: collected.candidateFiles.map((f) => ({ path: f.path, sha256: f.sha256, bytes: f.bytes })),
      },
    }
    pendingProposal = proposal
    return { ok: true, proposal }
  }

  const dependentsOfActive = (packId: string, candidateNextVersion?: string): { blockingCode?: 'dependency-missing' | 'dependency-version-mismatch' } => {
    for (const pack of catalog.packs) {
      if (pack.id === packId || pack.status !== 'active' || !pack.activeVersion) continue
      const cached = versionOf(pack, pack.activeVersion)
      if (!cached) continue
      for (const dep of cached.dependencies) {
        if (dep.id !== packId) continue
        if (!candidateNextVersion) return { blockingCode: 'dependency-missing' }
        if (!satisfiesPackDependency(candidateNextVersion, dep.version)) {
          return { blockingCode: 'dependency-version-mismatch' }
        }
      }
    }
    return {}
  }

  const commitStagedApproval = (stageId: string, archiveDigest: string): ContentPackErrorCode | undefined => {
    const proposal = pendingProposal
    const action = proposal?.action ?? 'install'
    if (!proposal || proposal.stageId !== stageId) {
      lastReceipt = { action, packId: null, status: 'rejected', error: 'approval-rejected', atMs: options.clock.nowMs() }
      return 'approval-rejected'
    }
    if (proposal.archiveDigest !== archiveDigest) {
      lastReceipt = { action, packId: proposal.packId, status: 'rejected', error: 'artifact-integrity-mismatch', atMs: options.clock.nowMs() }
      return 'artifact-integrity-mismatch'
    }

    const existing = catalog.packs.find((p) => p.id === proposal.packId)
    if (options.isPackBusy?.(proposal.packId)) {
      lastReceipt = { action, packId: proposal.packId, status: 'rejected', error: 'active-pack-busy', atMs: options.clock.nowMs() }
      return 'active-pack-busy'
    }
    if (existing && existing.status === 'active') {
      const depCheck = dependentsOfActive(proposal.packId, proposal.version)
      if (depCheck.blockingCode) {
        lastReceipt = { action, packId: proposal.packId, status: 'rejected', error: depCheck.blockingCode, atMs: options.clock.nowMs() }
        return depCheck.blockingCode
      }
    }

    // Re-read & re-verify staged bytes before trusting them (TOCTOU barrier).
    const recollected = collectDirectoryCandidate(proposal.stageRoot)
    if (recollected.earlyError) {
      lastReceipt = { action, packId: proposal.packId, status: 'rejected', error: recollected.earlyError.code, atMs: options.clock.nowMs() }
      return recollected.earlyError.code
    }
    const rePreflight = preflightContentPackCandidate({
      directoryId: proposal.packId,
      files: recollected.candidateFiles,
      archiveDigest: recollected.archiveDigest,
      expectedArchiveDigest: archiveDigest,
      activePacks: existing ? activeSummaries(existing.id) : activeSummaries(),
      installedPacks: installedSummaries(),
      hostApi: CONTENT_PACK_HOST_API,
    })
    if (!rePreflight.ok) {
      lastReceipt = { action, packId: proposal.packId, status: 'rejected', error: rePreflight.code, atMs: options.clock.nowMs() }
      return rePreflight.code
    }
    if (recollected.mediaFailures.size > 0) {
      const code = recollected.mediaFailures.values().next().value!
      lastReceipt = { action, packId: proposal.packId, status: 'rejected', error: code, atMs: options.clock.nowMs() }
      return code
    }

    const input = buildWorldPackInput(proposal.packId, recollected.candidateFiles)
    let maps: Pick<ActiveLoadedPack, 'mediaBySha' | 'souvenirAssetById' | 'assetById'>
    try {
      maps = extractMediaMaps(input, proposal.packId, recollected.candidateFiles)
    } catch {
      lastReceipt = { action, packId: proposal.packId, status: 'rejected', error: 'invalid-manifest', atMs: options.clock.nowMs() }
      return 'invalid-manifest'
    }

    const prevCached = existing?.status === 'active' && existing.activeVersion
      ? versionOf(existing, existing.activeVersion)
      : undefined
    const removedPlaceIds = prevCached
      ? prevCached.placeIds.filter((pid) => !rePreflight.placeIds.includes(pid))
      : []
    const removedSouvenirIds = prevCached
      ? prevCached.souvenirIds.filter((sid) => !rePreflight.souvenirIds.includes(sid))
      : []
    const hadRemovedScope = removedPlaceIds.length > 0 || removedSouvenirIds.length > 0
    const now = options.clock.nowMs()
    const candidateCatalog = structuredClone(catalog)
    const generation = candidateCatalog.nextGeneration++
    const cachedVersion: PersistedCachedVersion = {
      version: proposal.version,
      instanceId: randomUUID(),
      generation,
      archiveDigest: rePreflight.archiveDigest,
      approvedAtMs: now,
      name: proposal.name,
      description: proposal.description,
      fileCount: rePreflight.fileCount,
      totalBytes: rePreflight.totalBytes,
      retention: rePreflight.retention,
      placeIds: [...rePreflight.placeIds],
      placeLabels: { ...proposal.placeLabels },
      souvenirIds: [...rePreflight.souvenirIds],
      assetIds: [...rePreflight.assetIds],
      dependencies: [...rePreflight.dependencies],
      files: recollected.candidateFiles.map((f) => ({ path: f.path, sha256: f.sha256, bytes: f.bytes })),
    }

    const candidatePack = candidateCatalog.packs.find((pack) => pack.id === proposal.packId)
    if (!candidatePack) {
      candidateCatalog.packs.push({
        id: proposal.packId,
        status: 'active',
        activeVersion: proposal.version,
        selectedVersion: proposal.version,
        highestApprovedVersion: proposal.version,
        enabledIntent: true,
        lastError: null,
        updatedAtMs: now,
        cachedVersions: [cachedVersion],
      })
    } else {
      const nextCached = candidatePack.cachedVersions.filter((v) => v.version !== proposal.version)
      nextCached.push(cachedVersion)
      candidatePack.status = 'active'
      candidatePack.activeVersion = proposal.version
      candidatePack.selectedVersion = proposal.version
      if (comparePackSemver(proposal.version, candidatePack.highestApprovedVersion) > 0) {
        candidatePack.highestApprovedVersion = proposal.version
      }
      candidatePack.enabledIntent = true
      candidatePack.lastError = null
      candidatePack.updatedAtMs = now
      candidatePack.cachedVersions = nextCached
    }

    let serialized: Buffer
    try {
      serialized = serializeCatalog(candidateCatalog)
    } catch {
      lastReceipt = { action, packId: proposal.packId, status: 'rejected', error: 'pack-too-large', atMs: now }
      return 'pack-too-large'
    }

    const destVersionDir = packVersionDir(proposal.packId, proposal.version)
    let historyItems: readonly WorldItemRecord[] = []
    try {
      assertSafeDir(packagesRoot, dirname(destVersionDir))
      publishDirectoryPayload(destVersionDir, recollected, () => {
        if (existing && prevCached) {
          historyItems = options.getLifeItems()
          persistPackHistorySnapshot(existing, prevCached, historyItems)
        }
      }, () => writeCatalog(candidateCatalog, serialized))
    } catch (err) {
      const code = fsErrorCode(err, 'unavailable')
      lastReceipt = { action, packId: proposal.packId, status: 'rejected', error: code, atMs: now }
      return code
    }

    try {
      if (hadRemovedScope && existing && prevCached && options.onBeforeRetirePack) {
        options.onBeforeRetirePack(proposal.packId, { removedPlaceIds, removedSouvenirIds })
        // Settling an outing can award a souvenir. Its old version is still cached.
        const items = options.getLifeItems()
        const previousIds = new Set(historyItems.map((item) => item.id))
        if (items.some((item) => item.source.packId === existing.id && !previousIds.has(item.id))) {
          persistPackHistorySnapshot(existing, prevCached, items)
        }
      }
    } finally {
      catalog = candidateCatalog
      activeLoaded.set(proposal.packId, {
        packId: proposal.packId,
        version: proposal.version,
        input,
        ...maps,
        dependencies: rePreflight.dependencies,
      })
      syncRegistry()
      removeTransientPath(proposal.stageRoot, true)
      pendingProposal = null
      lastReceipt = { action, packId: proposal.packId, status: 'ok', error: null, atMs: now }
      if (hadRemovedScope) options.onRetirePack?.(proposal.packId)
    }
    return undefined
  }

  const enablePack = (packId: string, requestedVersion?: string): ContentPackErrorCode | undefined => {
    const existing = catalog.packs.find((p) => p.id === packId)
    if (!existing) {
      lastReceipt = { action: 'enable', packId, status: 'rejected', error: 'pack-not-found', atMs: options.clock.nowMs() }
      return 'pack-not-found'
    }
    if (options.isPackBusy?.(packId)) {
      lastReceipt = { action: 'enable', packId, status: 'rejected', error: 'active-pack-busy', atMs: options.clock.nowMs() }
      return 'active-pack-busy'
    }
    const targetVersion = requestedVersion ?? existing.selectedVersion ?? primaryCachedVersion(existing).version
    const cached = versionOf(existing, targetVersion)
    if (!cached) {
      const errCode: ContentPackErrorCode =
        requestedVersion && /^\d+\.\d+\.\d+$/.test(requestedVersion) && comparePackSemver(requestedVersion, existing.highestApprovedVersion) < 0
          ? 'downgrade-rejected'
          : 'pack-not-found'
      lastReceipt = { action: 'enable', packId, status: 'rejected', error: errCode, atMs: options.clock.nowMs() }
      return errCode
    }
    if (existing.status === 'active' && existing.activeVersion === cached.version) {
      return undefined
    }
    if (existing.status === 'active') {
      const depCheck = dependentsOfActive(packId, cached.version)
      if (depCheck.blockingCode) {
        lastReceipt = { action: 'enable', packId, status: 'rejected', error: depCheck.blockingCode, atMs: options.clock.nowMs() }
        return depCheck.blockingCode
      }
    }

    const verified = validateVersionDirectory(packId, cached, packVersionDir(packId, cached.version), {
      excludeSelfFromActive: true,
      allowCachedRollback: true,
    })
    if (!verified.ok) {
      if (existing.status !== 'active') {
        existing.status = 'failed'
        existing.activeVersion = null
        existing.lastError = verified.code
        existing.updatedAtMs = options.clock.nowMs()
        writeCatalog(catalog)
      }
      lastReceipt = { action: 'enable', packId, status: 'rejected', error: verified.code, atMs: options.clock.nowMs() }
      return verified.code
    }

    let hadRemovedScope = false
    if (existing.status === 'active' && existing.activeVersion && existing.activeVersion !== cached.version) {
      const prevCached = versionOf(existing, existing.activeVersion)
      if (prevCached) {
        const removedPlaceIds = prevCached.placeIds.filter((pid) => !cached.placeIds.includes(pid))
        const removedSouvenirIds = prevCached.souvenirIds.filter((sid) => !cached.souvenirIds.includes(sid))
        hadRemovedScope = removedPlaceIds.length > 0 || removedSouvenirIds.length > 0
        if (hadRemovedScope) {
          options.onBeforeRetirePack?.(packId, { removedPlaceIds, removedSouvenirIds })
        }
        persistPackHistorySnapshot(existing, prevCached)
      }
    }

    const now = options.clock.nowMs()
    existing.status = 'active'
    existing.activeVersion = cached.version
    existing.selectedVersion = cached.version
    existing.enabledIntent = true
    existing.lastError = null
    existing.updatedAtMs = now
    writeCatalog(catalog)

    activeLoaded.set(packId, verified.loaded)
    syncRegistry()
    if (hadRemovedScope) {
      options.onRetirePack?.(packId)
    }
    lastReceipt = { action: 'enable', packId, status: 'ok', error: null, atMs: now }
    return undefined
  }

  const disablePack = (packId: string): ContentPackErrorCode | undefined => {
    const existing = catalog.packs.find((p) => p.id === packId)
    if (!existing) {
      lastReceipt = { action: 'disable', packId, status: 'rejected', error: 'pack-not-found', atMs: options.clock.nowMs() }
      return 'pack-not-found'
    }
    if (options.isPackBusy?.(packId)) {
      lastReceipt = { action: 'disable', packId, status: 'rejected', error: 'active-pack-busy', atMs: options.clock.nowMs() }
      return 'active-pack-busy'
    }
    if (existing.status === 'active') {
      const depCheck = dependentsOfActive(packId)
      if (depCheck.blockingCode) {
        lastReceipt = { action: 'disable', packId, status: 'rejected', error: depCheck.blockingCode, atMs: options.clock.nowMs() }
        return depCheck.blockingCode
      }
    }

    const currentVersion = versionOf(existing, existing.activeVersion) ?? primaryCachedVersion(existing)
    if (existing.status === 'active') {
      options.onBeforeRetirePack?.(packId)
      persistPackHistorySnapshot(existing, currentVersion)
    }

    const now = options.clock.nowMs()
    existing.status = 'installed-disabled'
    existing.activeVersion = null
    existing.enabledIntent = false
    existing.lastError = null
    existing.updatedAtMs = now
    writeCatalog(catalog)

    activeLoaded.delete(packId)
    syncRegistry()
    options.onRetirePack?.(packId)
    lastReceipt = { action: 'disable', packId, status: 'ok', error: null, atMs: now }
    return undefined
  }

  const removePack = (packId: string): ContentPackErrorCode | undefined => {
    const existingIndex = catalog.packs.findIndex((p) => p.id === packId)
    if (existingIndex < 0) {
      lastReceipt = { action: 'remove', packId, status: 'rejected', error: 'pack-not-found', atMs: options.clock.nowMs() }
      return 'pack-not-found'
    }
    const existing = catalog.packs[existingIndex]!
    if (options.isPackBusy?.(packId)) {
      lastReceipt = { action: 'remove', packId, status: 'rejected', error: 'active-pack-busy', atMs: options.clock.nowMs() }
      return 'active-pack-busy'
    }
    if (existing.status === 'active') {
      const depCheck = dependentsOfActive(packId)
      if (depCheck.blockingCode) {
        lastReceipt = { action: 'remove', packId, status: 'rejected', error: depCheck.blockingCode, atMs: options.clock.nowMs() }
        return depCheck.blockingCode
      }
    }

    const currentVersion = versionOf(existing, existing.activeVersion) ?? primaryCachedVersion(existing)
    options.onBeforeRetirePack?.(packId)
    persistPackHistorySnapshot(existing, currentVersion)

    existing.status = 'removing'
    writeCatalog(catalog)

    activeLoaded.delete(packId)
    syncRegistry()
    options.onRetirePack?.(packId)

    const packRoot = join(packagesRoot, packId)
    if (existsSync(packRoot)) rmSync(packRoot, { recursive: true, force: true })

    catalog.packs.splice(existingIndex, 1)
    writeCatalog(catalog)
    lastReceipt = { action: 'remove', packId, status: 'ok', error: null, atMs: options.clock.nowMs() }
    return undefined
  }

  const cancelStaged = (stageId?: string): ContentPackErrorCode | undefined => {
    if (!pendingProposal) return undefined
    if (stageId && pendingProposal.stageId !== stageId) {
      lastReceipt = { action: 'cancel', packId: null, status: 'rejected', error: 'pack-not-found', atMs: options.clock.nowMs() }
      return 'pack-not-found'
    }
    const cancelledId = pendingProposal.packId
    if (existsSync(pendingProposal.stageRoot)) {
      rmSync(pendingProposal.stageRoot, { recursive: true, force: true })
    }
    pendingProposal = null
    lastReceipt = { action: 'cancel', packId: cancelledId, status: 'cancelled', error: null, atMs: options.clock.nowMs() }
    return undefined
  }

  const verifyMedia = (path: string, stat: BigIntStats, sha: string, mime: ContentPackAssetMime): VerifiedMedia | null => {
    try {
      const fd = openSync(path, 'r')
      let bytes: Buffer | null
      try {
        const key = fileStatKey(stat)
        const opened = fstatSync(fd, { bigint: true })
        if (!opened.isFile() || opened.nlink !== 1n || fileStatKey(opened) !== key) return null
        bytes = readFixedSizeFile(fd, Number(stat.size))
        if (fileStatKey(fstatSync(fd, { bigint: true })) !== key) return null
      } finally {
        closeSync(fd)
      }
      if (!bytes || sha256(bytes) !== sha) return null
      const inspected = inspectPackMediaBytes(bytes, mime)
      return inspected.ok && !inspected.hasAudio ? { bytes, mime } : null
    } catch {
      return null
    }
  }

  const removeCachedMedia = (sha: string): void => {
    const cached = mediaCache.get(sha)
    if (!cached) return
    mediaCacheBytes -= cached.media.bytes.length
    mediaCache.delete(sha)
  }

  const readAuthorizedMedia = (path: string, sha: string, expected: { mime: ContentPackAssetMime; bytes: number }): VerifiedMedia | null => {
    const stat = safeFileStat(path, expected.bytes)
    if (!stat || stat.size !== BigInt(expected.bytes)) return null
    const statKey = fileStatKey(stat)
    const cached = mediaCache.get(sha)
    if (cached?.path === path && cached.statKey === statKey && cached.media.mime === expected.mime) {
      mediaCache.delete(sha)
      mediaCache.set(sha, cached)
      return { bytes: Buffer.from(cached.media.bytes), mime: cached.media.mime }
    }

    removeCachedMedia(sha)
    const media = verifyMedia(path, stat, sha, expected.mime)
    if (media && media.bytes.length <= MAX_MEDIA_CACHE_BYTES) {
      while (mediaCache.size >= MAX_MEDIA_CACHE_ENTRIES || mediaCacheBytes + media.bytes.length > MAX_MEDIA_CACHE_BYTES) {
        removeCachedMedia(mediaCache.keys().next().value!)
      }
      mediaCache.set(sha, { path, statKey, media: { bytes: Buffer.from(media.bytes), mime: media.mime } })
      mediaCacheBytes += media.bytes.length
    }
    return media
  }

  const readMedia = (sha256Hex: string): VerifiedMedia | null => {
    if (closed || !/^[a-f0-9]{64}$/.test(sha256Hex)) return null
    for (const active of activeLoaded.values()) {
      const entry = active.mediaBySha.get(sha256Hex)
      if (!entry) continue
      const fullPath = resolve(packVersionDir(active.packId, active.version), ...entry.filePath.split('/'))
      const media = readAuthorizedMedia(fullPath, sha256Hex, entry)
      if (media) return media
    }
    const meta = scopedHistory().assets.get(sha256Hex)
    const retained = meta && readAuthorizedMedia(join(options.dataDir, contentPackHistoryBlobPath(sha256Hex)), sha256Hex, meta)
    if (retained) return retained
    removeCachedMedia(sha256Hex)
    return null
  }

  const retainedMediaLookup = (assets: ReadonlyMap<string, RetainedAssetMeta>) => {
    const checked = new Map<string, boolean>()
    return (sha: string): boolean => {
      const existing = checked.get(sha)
      if (existing !== undefined) return existing
      const meta = assets.get(sha)
      if (!meta) return false
      const path = join(options.dataDir, contentPackHistoryBlobPath(sha))
      const stat = safeFileStat(path, CONTENT_PACK_MAX_RASTER_BYTES)
      const statKey = stat && fileStatKey(stat)
      // Only positive verifications survive a snapshot. A transient file lock
      // or a repair within one filesystem tick can leave the stat key unchanged.
      const verified = !!stat && stat.size === BigInt(meta.bytes)
        && (retainedAvailability.get(sha) === statKey || !!verifyMedia(path, stat, sha, meta.mime))
      if (verified && statKey) retainedAvailability.set(sha, statKey)
      else retainedAvailability.delete(sha)
      checked.set(sha, verified)
      return verified
    }
  }

  const retainedSouvenirMedia = (items: readonly WorldItemRecord[]): Record<string, string> | undefined => {
    const { history, assets } = scopedHistory()
    if (!history) return undefined
    const hasRetainedMedia = retainedMediaLookup(assets)
    const activeSouvenirIds = new Set<string>()
    for (const active of activeLoaded.values()) {
      for (const souvenirId of active.souvenirAssetById.keys()) activeSouvenirIds.add(souvenirId)
    }

    const result: Record<string, string> = {}
    for (const item of items) {
      if (item.kind.startsWith('lca.') || activeSouvenirIds.has(item.kind)) continue
      const entry = history.packs.find((p) => p.packId === item.source.packId)
        ?? history.packs.find((p) => p.souvenirIds.includes(item.kind))
      if (!entry || entry.retention.historicalAssets !== 'retain-verified-media') continue
      const matchedAsset = Object.entries(entry.retainedAssets).find(([, meta]) => meta.souvenirIds.includes(item.kind))
      if (!matchedAsset) continue
      const [sha] = matchedAsset
      if (!hasRetainedMedia(sha)) continue
      const mediaUrl = toContentMediaUrl(sha)
      result[item.id] = mediaUrl
      result[item.kind] = mediaUrl
    }
    return Object.keys(result).length > 0 ? result : undefined
  }

  const buildMissingPacks = (lifeView?: WorldLifeView): MissingContentPackView[] => {
    const outings = lifeView?.outings ?? options.getLifeOutings()
    const items = lifeView?.items ?? options.getLifeItems()
    const { history, assets } = scopedHistory()
    const historyPacks = history?.packs ?? []
    const hasRetainedMedia = retainedMediaLookup(assets)
    const installedIds = new Set(catalog.packs.map((p) => p.id))
    const historyByPackId = new Map(historyPacks.map((p) => [p.packId, p]))

    const grouped = new Map<string, {
      lastKnownVersion: string
      placeLabels: Set<string>
      outingCount: number
      souvenirCount: number
      retainedMediaCount: number
    }>()

    const ensureGroup = (packId: string, versionHint?: string) => {
      let group = grouped.get(packId)
      if (!group) {
        const hist = historyByPackId.get(packId)
        group = {
          lastKnownVersion: versionHint ?? hist?.lastKnownVersion ?? '1.0.0',
          placeLabels: new Set<string>(hist ? Object.values(hist.placeLabels) : []),
          outingCount: 0,
          souvenirCount: 0,
          retainedMediaCount: 0,
        }
        grouped.set(packId, group)
      }
      return group
    }

    for (const outing of outings) {
      if (outing.worldId !== 'local' || outing.place.startsWith('lca.')) continue
      const sourcePack = !outing.source.packId.startsWith('lca.') ? outing.source.packId : undefined
      const inferredPack = sourcePack
        ?? historyPacks.find((h) => h.placeIds.includes(outing.place))?.packId
      if (!inferredPack || installedIds.has(inferredPack)) continue
      const group = ensureGroup(inferredPack, outing.source.packVersion)
      group.outingCount++
    }

    const countedRetainedHashes = new Map<string, Set<string>>()
    for (const item of items) {
      if (item.worldId !== 'local' || (item.kind.startsWith('lca.') && item.place.startsWith('lca.'))) continue
      const sourcePack = !item.source.packId.startsWith('lca.') ? item.source.packId : undefined
      const inferredPack = sourcePack
        ?? historyPacks.find((h) => h.souvenirIds.includes(item.kind) || h.placeIds.includes(item.place))?.packId
      if (!inferredPack || installedIds.has(inferredPack)) continue
      const group = ensureGroup(inferredPack, item.source.packVersion)
      group.souvenirCount++
      if (item.tombstone?.placeLabel) group.placeLabels.add(item.tombstone.placeLabel)
      const hist = historyByPackId.get(inferredPack)
      if (hist?.retention.historicalAssets === 'retain-verified-media') {
        const matched = Object.entries(hist.retainedAssets).find(([, meta]) => meta.souvenirIds.includes(item.kind))
        if (matched && hasRetainedMedia(matched[0])) {
          let seen = countedRetainedHashes.get(inferredPack)
          if (!seen) {
            seen = new Set<string>()
            countedRetainedHashes.set(inferredPack, seen)
          }
          if (!seen.has(matched[0])) {
            seen.add(matched[0])
            group.retainedMediaCount++
          }
        }
      }
    }

    return [...grouped.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([packId, group]) => ({
        packId,
        lastKnownVersion: group.lastKnownVersion,
        placeLabels: [...group.placeLabels].slice(0, 32),
        outingCount: group.outingCount,
        souvenirCount: group.souvenirCount,
        retainedMediaCount: group.retainedMediaCount,
        historicalFallback: group.retainedMediaCount > 0 ? 'retained-media' : 'text-tombstone',
      }))
  }

  const projectItem = (pack: PersistedPackRecord): ContentPackItemView => {
    const primary = primaryCachedVersion(pack)
    return {
      id: pack.id,
      name: primary.name,
      description: primary.description,
      status: pack.status,
      activeVersion: pack.activeVersion,
      enabledIntent: pack.enabledIntent,
      cachedVersions: [...pack.cachedVersions]
        .sort((a, b) => comparePackSemver(b.version, a.version))
        .map((v) => ({ version: v.version, approvedAtMs: v.approvedAtMs })),
      placeIds: [...primary.placeIds],
      souvenirIds: [...primary.souvenirIds],
      retention: { ...primary.retention },
      archiveDigest: primary.archiveDigest,
      fileCount: primary.fileCount,
      totalBytes: primary.totalBytes,
      lastError: pack.lastError as ContentPackErrorCode | null,
      updatedAtMs: pack.updatedAtMs,
    }
  }

  const pendingProposalView = (): ContentPackPendingProposalView | null => {
    if (!pendingProposal) return null
    return {
      stageId: pendingProposal.stageId,
      packId: pendingProposal.packId,
      name: pendingProposal.name,
      version: pendingProposal.version,
      previousVersion: pendingProposal.previousVersion,
      action: pendingProposal.action,
      archiveDigest: pendingProposal.archiveDigest,
      fileCount: pendingProposal.fileCount,
      totalBytes: pendingProposal.totalBytes,
      placeIds: [...pendingProposal.placeIds],
      retention: { ...pendingProposal.retention },
      createdAtMs: pendingProposal.createdAtMs,
    }
  }

  return {
    busy: () => busyFlag,
    whenIdle: async () => {
      if (pendingPick) await pendingPick.catch(() => undefined)
    },
    view: (lifeView?: WorldLifeView): ContentPacksView => ({
      busy: busyFlag,
      items: catalog.packs.map(projectItem),
      pendingProposal: pendingProposalView(),
      missingPacks: buildMissingPacks(lifeView),
      lastReceipt: lastReceipt ? { ...lastReceipt } : null,
    }),
    readMedia,
    retainedSouvenirMedia,
    packPlacesMap: (): ReadonlyMap<string, readonly string[]> =>
      new Map(catalog.packs.map((p) => [p.id, primaryCachedVersion(p).placeIds])),
    hasPack: (packId: string) => catalog.packs.some((p) => p.id === packId),
    activePackIds: () => [...activeLoaded.keys()],
    exportHistory: (): Map<string, Buffer> => {
      const items = options.getLifeItems()
      const extra = catalog.packs.map((pack) => {
        const version = versionOf(pack, pack.activeVersion) ?? primaryCachedVersion(pack)
        return buildInstalledHistoryEntry(pack, version, packVersionDir(pack.id, version.version), items)
      })
      return exportContentPackHistory(options.dataDir, options.owner, extra)
    },
    stageFromDirectory: (sourceDir: string): { ok: true; proposal: ContentPackPendingProposalView } | { ok: false; error: ContentPackErrorCode } => {
      if (closed || busyFlag) return { ok: false, error: 'unavailable' }
      const result = stageFromDirectoryInternal(sourceDir)
      if (!result.ok) {
        lastReceipt = { action: 'install', packId: result.packId, status: 'rejected', error: result.code, atMs: options.clock.nowMs() }
        options.onChanged?.()
        return { ok: false, error: result.code }
      }
      options.onChanged?.()
      return { ok: true, proposal: pendingProposalView()! }
    },
    dispatch: (command: ContentPackCommand): ContentPackErrorCode | undefined => {
      if (closed) return 'unavailable'
      if (command.type === 'content.pack.dismiss') {
        lastReceipt = null
        options.onChanged?.()
        return undefined
      }
      if (command.type === 'content.pack.cancel') {
        const err = cancelStaged(command.stageId)
        options.onChanged?.()
        return err
      }
      if (busyFlag) return 'unavailable'
      if (command.type === 'content.pack.install') {
        busyFlag = true
        options.onChanged?.()
        pendingPick = (async () => {
          try {
            const picked = await options.chooseDirectory()
            if (closed) return
            if (!picked) {
              lastReceipt = { action: 'install', packId: null, status: 'cancelled', error: null, atMs: options.clock.nowMs() }
              return
            }
            const result = stageFromDirectoryInternal(picked)
            if (!result.ok) {
              lastReceipt = { action: 'install', packId: result.packId, status: 'rejected', error: result.code, atMs: options.clock.nowMs() }
            }
          } catch (err) {
            if (!closed) {
              lastReceipt = {
                action: 'install',
                packId: null,
                status: 'rejected',
                error: fsErrorCode(err, 'unavailable'),
                atMs: options.clock.nowMs(),
              }
            }
          } finally {
            busyFlag = false
            pendingPick = undefined
            options.onChanged?.()
          }
        })()
        return undefined
      }
      let err: ContentPackErrorCode | undefined
      if (command.type === 'content.pack.approve') {
        err = commitStagedApproval(command.stageId, command.archiveDigest)
      } else if (command.type === 'content.pack.enable') {
        err = enablePack(command.packId, command.version)
      } else if (command.type === 'content.pack.disable') {
        err = disablePack(command.packId)
      } else if (command.type === 'content.pack.remove') {
        err = removePack(command.packId)
      }
      options.onChanged?.()
      return err
    },
    close: () => {
      closed = true
      clearMediaCaches()
      if (existsSync(stagingRoot)) rmSync(stagingRoot, { recursive: true, force: true })
    },
  }
}

export type ContentPacksService = ReturnType<typeof createContentPacks>
