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
const MAX_WORLD_SQLITE_BYTES = 128 * 1024 * 1024

export const worldOwnerKey = (owner: WorldBackupOwner): string =>
  createHash('sha256').update(JSON.stringify([owner.userId, owner.characterId])).digest('hex')

export const worldRuntimeSqlitePath = (owner: WorldBackupOwner): string =>
  `world/${worldOwnerKey(owner)}/world.sqlite`

export const worldRuntimeWalPaths = (owner: WorldBackupOwner): readonly string[] => {
  const base = worldRuntimeSqlitePath(owner)
  return [base, `${base}-wal`, `${base}-shm`]
}

export const validWorldBackupPath = (path: string, owner: WorldBackupOwner): boolean =>
  path === worldRuntimeSqlitePath(owner)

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
    return new Map([[worldRuntimeSqlitePath(owner), bytes]])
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
  for (const path of files.keys()) {
    if (path.startsWith('world/') && path !== expected) {
      throw new Error('WORLD_BACKUP_UNEXPECTED_PATH')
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
