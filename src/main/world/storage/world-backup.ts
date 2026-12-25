import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import { regular } from '../../backup/paths'
import { validateWorldSqliteFile } from './world-sqlite'

export interface WorldBackupOwner {
  userId: string
  characterId: string
}

const SQLITE_HEADER = Buffer.from('SQLite format 3\0', 'ascii')
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const MAX_WORLD_SQLITE_BYTES = 128 * 1024 * 1024
const MAX_CANDIDATE_INDEX_BYTES = 4 * 1024 * 1024
const MAX_CANDIDATE_PNG_BYTES = 16 * 1024 * 1024
const CANDIDATE_FILE_NAME_RE = /^cand_[0-9a-f]{12,64}\.png$/

export const worldOwnerKey = (owner: WorldBackupOwner): string =>
  createHash('sha256').update(JSON.stringify([owner.userId, owner.characterId])).digest('hex')

export const worldRuntimeSqlitePath = (owner: WorldBackupOwner): string =>
  `world/${worldOwnerKey(owner)}/world.sqlite`

export const worldAtelierCandidatesIndexPath = (owner: WorldBackupOwner): string =>
  `world/${worldOwnerKey(owner)}/atelier/atelier-candidates.json`

export const validWorldAtelierCandidatePngPath = (path: string, owner: WorldBackupOwner): boolean => {
  const prefix = `world/${worldOwnerKey(owner)}/atelier/candidates/`
  if (!path.startsWith(prefix)) return false
  const rest = path.slice(prefix.length)
  return CANDIDATE_FILE_NAME_RE.test(rest)
}

export const worldRuntimeWalPaths = (owner: WorldBackupOwner): readonly string[] => {
  const base = worldRuntimeSqlitePath(owner)
  return [base, `${base}-wal`, `${base}-shm`]
}

export const validWorldBackupPath = (path: string, owner: WorldBackupOwner): boolean =>
  path === worldRuntimeSqlitePath(owner)
  || path === worldAtelierCandidatesIndexPath(owner)
  || validWorldAtelierCandidatePngPath(path, owner)

const restoreEpochFilePath = (root: string, owner: WorldBackupOwner): string =>
  join(root, `.world-restore-epoch-${worldOwnerKey(owner)}.json`)

const restoreEpochSchema = z.strictObject({
  minEpoch: z.number().int().positive(),
})

export function readWorldSqliteEpoch(dbPath: string): number {
  if (!existsSync(dbPath)) return 0
  try {
    return validateWorldSqliteFile(dbPath).epoch
  } catch {
    return 0
  }
}

export function recordRestoredWorldMinEpoch(root: string, owner: WorldBackupOwner, minEpoch: number): void {
  const target = restoreEpochFilePath(root, owner)
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, JSON.stringify({ minEpoch: Math.max(1, Math.floor(minEpoch)) }), { mode: 0o600, flush: true })
}

export function consumeRestoredWorldMinEpoch(root: string, owner: WorldBackupOwner): number | undefined {
  const target = restoreEpochFilePath(root, owner)
  if (!existsSync(target)) return undefined
  try {
    const parsed = restoreEpochSchema.parse(JSON.parse(readFileSync(regular(root, target, 1024), 'utf8')))
    unlinkSync(target)
    return parsed.minEpoch
  } catch {
    try { unlinkSync(target) } catch { /* ignore */ }
    return undefined
  }
}

/**
 * Exports a clean single-file SQLite snapshot (`VACUUM INTO`) into a bounded in-memory Buffer
 * keyed at `world/<ownerHash>/world.sqlite` for inclusion in `.lca-save`.
 */
export function exportWorldSqliteSnapshot(
  root: string,
  owner: WorldBackupOwner,
  exportToPath: (destinationPath: string) => void,
): Map<string, Buffer> {
  const stagingDir = join(root, '.backup-staging')
  mkdirSync(stagingDir, { recursive: true })
  const tmpPath = join(stagingDir, `world-export-${randomUUID()}.sqlite`)
  try {
    exportToPath(tmpPath)
    validateWorldSqliteFile(tmpPath)
    const bytes = readFileSync(regular(root, tmpPath, MAX_WORLD_SQLITE_BYTES))
    if (bytes.length < 100 || !bytes.subarray(0, 16).equals(SQLITE_HEADER)) {
      throw new Error('WORLD_SQLITE_INVALID_HEADER')
    }
    const entries = new Map<string, Buffer>([[worldRuntimeSqlitePath(owner), bytes]])
    // Include portable LCA book illustration candidates & debut anchors (excludes DPAPI atelier-config.json and atelier-home)
    const indexRel = worldAtelierCandidatesIndexPath(owner)
    const indexAbs = join(root, indexRel)
    if (existsSync(indexAbs)) {
      const indexBytes = readFileSync(regular(root, indexAbs, MAX_CANDIDATE_INDEX_BYTES))
      const parsed = JSON.parse(indexBytes.toString('utf8')) as Array<{
        fileName?: unknown
        sha256?: unknown
        status?: unknown
      }>
      if (Array.isArray(parsed)) {
        const portableRecords: unknown[] = []
        for (const rec of parsed) {
          if (
            !rec
            || typeof rec !== 'object'
            || typeof rec.fileName !== 'string'
            || !CANDIDATE_FILE_NAME_RE.test(rec.fileName)
            || typeof rec.sha256 !== 'string'
            || !/^[0-9a-f]{64}$/.test(rec.sha256)
            || rec.status === 'rejected'
          ) {
            continue
          }
          const pngRel = `world/${worldOwnerKey(owner)}/atelier/candidates/${rec.fileName}`
          const pngAbs = join(root, pngRel)
          if (!existsSync(pngAbs)) continue
          const pngBytes = readFileSync(regular(root, pngAbs, MAX_CANDIDATE_PNG_BYTES))
          if (
            pngBytes.length < 24
            || !pngBytes.subarray(0, 8).equals(PNG_SIGNATURE)
            || createHash('sha256').update(pngBytes).digest('hex') !== rec.sha256
          ) {
            continue
          }
          portableRecords.push(rec)
          entries.set(pngRel, pngBytes)
        }
        if (portableRecords.length > 0) {
          entries.set(indexRel, Buffer.from(JSON.stringify(portableRecords, null, 2), 'utf8'))
        }
      }
    }
    return entries
  } finally {
    for (const suffix of ['', '-wal', '-shm', '-journal']) {
      const candidate = tmpPath + suffix
      if (existsSync(candidate)) {
        try { unlinkSync(candidate) } catch { /* ignore cleanup errors */ }
      }
    }
  }
}

/**
 * Validates any `world/<ownerHash>/world.sqlite` entry carried inside a `.lca-save` archive.
 * If `stagedPayloadRoot` is supplied, also executes full `quick_check` + table inspection via `better-sqlite3`.
 */
export function inspectWorldSqliteArchive(
  files: Map<string, Buffer>,
  owner: WorldBackupOwner,
  stagedPayloadRoot?: string,
): { present: boolean; epoch?: number } {
  const expected = worldRuntimeSqlitePath(owner)
  const expectedIndex = worldAtelierCandidatesIndexPath(owner)
  for (const path of files.keys()) {
    if (path.startsWith('world/') && !validWorldBackupPath(path, owner)) {
      throw new Error('WORLD_BACKUP_UNEXPECTED_PATH')
    }
  }
  const indexBytes = files.get(expectedIndex)
  const pngPathsInArchive = [...files.keys()].filter((p) => validWorldAtelierCandidatePngPath(p, owner))
  if (pngPathsInArchive.length > 0 && !indexBytes) {
    throw new Error('WORLD_BACKUP_ORPHAN_CANDIDATE_PNG')
  }
  if (indexBytes) {
    if (indexBytes.length > MAX_CANDIDATE_INDEX_BYTES) throw new Error('WORLD_BACKUP_CANDIDATE_INDEX_TOO_LARGE')
    let parsed: unknown
    try {
      parsed = JSON.parse(indexBytes.toString('utf8'))
    } catch {
      throw new Error('WORLD_BACKUP_INVALID_CANDIDATE_INDEX')
    }
    if (!Array.isArray(parsed)) throw new Error('WORLD_BACKUP_INVALID_CANDIDATE_INDEX')
    const expectedPngs = new Set<string>()
    for (const item of parsed) {
      if (
        !item
        || typeof item !== 'object'
        || typeof (item as { fileName?: unknown }).fileName !== 'string'
        || !CANDIDATE_FILE_NAME_RE.test((item as { fileName: string }).fileName)
        || typeof (item as { sha256?: unknown }).sha256 !== 'string'
        || !/^[0-9a-f]{64}$/.test((item as { sha256: string }).sha256)
      ) {
        throw new Error('WORLD_BACKUP_INVALID_CANDIDATE_RECORD')
      }
      const pngPath = `world/${worldOwnerKey(owner)}/atelier/candidates/${(item as { fileName: string }).fileName}`
      const pngBytes = files.get(pngPath)
      if (
        !pngBytes
        || pngBytes.length < 24
        || pngBytes.length > MAX_CANDIDATE_PNG_BYTES
        || !pngBytes.subarray(0, 8).equals(PNG_SIGNATURE)
        || createHash('sha256').update(pngBytes).digest('hex') !== (item as { sha256: string }).sha256
      ) {
        throw new Error('WORLD_BACKUP_INVALID_CANDIDATE_PNG')
      }
      expectedPngs.add(pngPath)
    }
    if (pngPathsInArchive.some((p) => !expectedPngs.has(p))) {
      throw new Error('WORLD_BACKUP_ORPHAN_CANDIDATE_PNG')
    }
  }
  const bytes = files.get(expected)
  if (!bytes) return { present: false }
  if (bytes.length < 100 || bytes.length > MAX_WORLD_SQLITE_BYTES || !bytes.subarray(0, 16).equals(SQLITE_HEADER)) {
    throw new Error('WORLD_BACKUP_INVALID_SQLITE')
  }
  if (stagedPayloadRoot) {
    const info = validateWorldSqliteFile(join(stagedPayloadRoot, expected))
    return { present: true, epoch: info.epoch }
  }
  return { present: true }
}
