import { existsSync, lstatSync, statfsSync } from 'node:fs'
import { join } from 'node:path'
import { BackupFailure, DATABASES, type SaveManifest } from './schema'

const reserve = 16 * 1024 ** 2

export function requireSpace(folder: string, needed: number) {
  const { bavail, bsize } = statfsSync(folder, { bigint: true })
  if (bavail * bsize < BigInt(needed + reserve)) throw new BackupFailure('backup-no-space')
}

export function databaseSpace(root: string) {
  let bytes = 0
  for (const name of DATABASES) for (const suffix of ['', '-wal']) {
    const file = join(root, name + suffix)
    if (existsSync(file)) bytes += lstatSync(file).size
  }
  return bytes
}

// Renames on the profile volume do not copy data. Budget for SQLite merging,
// rebuilding native continuity data and per-file allocation before any move.
export function requireRestoreSpace(root: string, manifest: SaveManifest, extracting: boolean) {
  let needed = 2 * databaseSpace(root)
  for (const file of manifest.files) {
    if (extracting) needed += file.bytes + 4096
    if (file.path.endsWith('.sqlite') || file.path.startsWith('continuity/')) needed += 2 * file.bytes
  }
  requireSpace(root, needed)
}

export function backupFailure(error: unknown, fallback: 'backup-invalid' | 'export-failed' | 'restore-failed') {
  if (error instanceof BackupFailure) return error
  return new BackupFailure((error as NodeJS.ErrnoException | undefined)?.code === 'ENOSPC' ? 'backup-no-space' : fallback)
}
