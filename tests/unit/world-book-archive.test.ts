import { afterEach, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { exportArchiveFile, exportPrivateSave, openArchiveFile, sha256, validatePrivateSave } from '../../src/main/backup/archive'
import { writeBook } from '../../src/main/backup/blocks'
import { applyPendingRestore, queueRestore, readRestoreReceipt } from '../../src/main/backup/restore'
import { BLOCK_BYTES, MAX_BOOK_BYTES, MAX_BOOK_FILES, type BookManifest } from '../../src/main/backup/schema'
import { createBackupService } from '../../src/main/backup/service'
import { createManualClock } from '../../src/main/clock'
import { openSessionStore } from '../../src/main/store/session'
import { openMemoryRepository } from '../../src/main/memory/repository'
import { openEvidenceVault } from '../../src/main/mail/evidence-vault'
import { openDocumentVault } from '../../src/main/documents/vault'
import { journalLocation } from '../../src/main/journal/file'
import type { AppCommand } from '../../src/shared'

const fault = vi.hoisted(() => ({ diskFull: false, stop: '' }))
vi.mock('node:fs', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs')>()
  return { ...fs,
    statfsSync: (path: string, options: { bigint: true }) => fault.diskFull ? { bavail: 0n, bsize: 4096n } : fs.statfsSync(path, options),
    renameSync(from: string, to: string) {
      if (fault.stop === 'rollback' && (from.endsWith(join('payload', 'projections.sqlite')) || from.includes(sep + 'rollback' + sep))) throw new Error('simulated crash')
      if (fault.stop === 'publish' && from.endsWith('.lca-save.tmp')) throw new Error('simulated rename failure')
      if (fault.stop === 'commit' && from.endsWith('transaction.json.tmp') && JSON.parse(fs.readFileSync(from, 'utf8')).phase === 'committed') throw new Error('simulated commit failure')
      return fs.renameSync(from, to)
    },
  }
})
afterEach(() => { fault.diskFull = false; fault.stop = '' })

const owner = { userId: 'sample-user', characterId: 'sample-character' }
const clock = createManualClock(1767578400000)
const fresh = () => mkdtempSync(join(tmpdir(), 'lca-v3-'))
const invalid = { code: 'backup-invalid' }
const full = { code: 'backup-no-space' }
const open = (root: string, word: string) => {
  const store = openSessionStore(root, owner, clock)
  const memory = openMemoryRepository(root, store), mail = openEvidenceVault(root, owner), documents = openDocumentVault(root, owner)
  store.append({ type: 'user/message', id: word, text: word, requestId: word, commandHash: word })
  return { root, store, clock, source: 'fake' as const, fileFilteringEnabled: false,
    close: () => { documents.close(); mail.close(); memory.close(); store.close() } }
}

async function fixture(pad = false) {
  const root = fresh(), book = open(root, 'original')
  const zip = await exportPrivateSave(book)
  book.close()
  const legacy = join(root, 'legacy.lca-save')
  writeFileSync(legacy, zip.bytes)
  const checked = await validatePrivateSave(zip.bytes, owner, 'fake')
  const files = new Map<string, Buffer>()
  const first = checked.manifest.files[0]
  if (pad) {
    const page = Buffer.concat([Buffer.alloc(BLOCK_BYTES + 77, 32), Buffer.from(JSON.stringify({
      ...owner, sessionId: 'earlier', version: 1, seq: 1, atMs: 1000, type: 'session/header',
    }) + '\n')])
    files.set(first.path.replace('2026-01-05', '2025-12-31'), page)
    checked.manifest.counts.pageCount++
  }
  for (const [path, data] of checked.files) files.set(path, data)
  const file = join(root, 'large.lca-save'), fd = openSync(file, 'wx')
  try {
    const manifest = await writeBook(fd, { ...checked.manifest, formatVersion: 3,
      files: [...files].map(([path, data]) => ({ path, bytes: data.length, sha256: sha256(data) })) }, entry => files.get(entry.path)!)
    return { legacy, root, manifest, files, file, first }
  } finally { closeSync(fd) }
}

function changedIndex(file: string, mutate: (index: BookManifest) => void) {
  const bytes = readFileSync(file)
  const end = bytes.length - 36
  const position = end - bytes.readUInt32LE(bytes.length - 4)
  const decoded = JSON.parse(bytes.subarray(position, end).toString('utf8'))
  mutate(decoded)
  const index = Buffer.from(JSON.stringify(decoded))
  const length = Buffer.alloc(4)
  length.writeUInt32LE(index.length)
  return Buffer.concat([bytes.subarray(0, position), index, Buffer.from(sha256(index), 'hex'), length])
}

it('preflights v1 and v3 without staging, bounds blocks by size and month, and restores the exact original bytes', async () => {
  const f = await fixture(true), target = fresh()
  const v1 = await openArchiveFile(f.legacy, owner, 'fake')
  expect(v1.capacity).toMatchObject({ formatVersion: 1, fileCount: 5, blockCount: 0 })
  const v3 = await openArchiveFile(f.file, owner, 'fake')
  expect(v3.capacity).toEqual({ formatVersion: 3, fileCount: 6, blockCount: 4, archiveBytes: readFileSync(f.file).length,
    unpackedBytes: [...f.files.values()].reduce((sum, value) => sum + value.length, 0) })
  expect(v3.staged).toBeUndefined()
  expect(f.manifest.blocks.map(b => b.group)).toEqual(['2025-12', '2025-12', '2026-01', 'data'])
  expect(f.manifest.blocks[0].bytes).toBe(BLOCK_BYTES)
  const staged = (await openArchiveFile(f.file, owner, 'fake', target)).staged!
  queueRestore(target, staged.restoreId, randomUUID(), staged.manifestHash)
  expect((await applyPendingRestore(target, owner, 'fake', clock))?.status).toBe('restored')
  expect(readRestoreReceipt(target)?.manifest.formatVersion).toBe(3)
  for (const [path, bytes] of f.files) if (path.startsWith('journals/')) expect(sha256(readFileSync(join(target, path)))).toBe(sha256(bytes))
  expect(await applyPendingRestore(target, owner, 'fake', clock)).toBeNull()
})

it('refuses corruption, truncation, reordered blocks, wrong file hashes, foreign paths, mixed scope and inconsistent totals', async () => {
  const f = await fixture(), target = fresh(), bad = join(f.root, 'bad.lca-save')
  const raw = readFileSync(f.file), flipped = Buffer.from(raw)
  flipped[9] ^= 1
  for (const bytes of [flipped, raw.subarray(0, -1), changedIndex(f.file, m => m.blocks.reverse()),
    changedIndex(f.file, m => m.blocks[0].bytes++), changedIndex(f.file, m => m.blocks[0].stored++),
    changedIndex(f.file, m => m.blocks[0].bytes = BLOCK_BYTES + 1), changedIndex(f.file, m => m.blocks[0].group = '1999-02'),
    changedIndex(f.file, m => m.files[0].sha256 = '0'.repeat(64)), changedIndex(f.file, m => m.files[0].path = '../other.jsonl'),
    changedIndex(f.file, m => m.files[0].path = 'journals/' + '0'.repeat(64) + '/2026-01-05.jsonl'),
    changedIndex(f.file, m => m.files.push(m.files[0])), changedIndex(f.file, m => m.archiveId = randomUUID()),
    changedIndex(f.file, m => m.counts.messageCount++), changedIndex(f.file, m => m.activeSessionId = 'not-original')]) {
    writeFileSync(bad, bytes)
    await expect(openArchiveFile(bad, owner, 'fake', target)).rejects.toMatchObject(invalid)
    expect(existsSync(join(target, '.restore-pending.json'))).toBe(false)
  }
  expect(readdirSync(join(target, '.backup-staging'))).toEqual([])
  for (const wrong of [{ ...owner, characterId: 'other' }, { ...owner, userId: 'other' }]) {
    await expect(openArchiveFile(f.file, wrong, 'fake', target)).rejects.toMatchObject({ code: 'backup-scope-mismatch' })
  }
  await expect(openArchiveFile(f.file, owner, 'real')).rejects.toMatchObject({ code: 'backup-scope-mismatch' })
  const { checkBookSize } = await import('../../src/main/backup/blocks')
  expect(() => checkBookSize(Array.from({ length: MAX_BOOK_FILES + 1 }, () => ({ ...f.first, path: 'empty', bytes: 0 })))).toThrow()
  expect(() => checkBookSize([{ ...f.first, bytes: MAX_BOOK_BYTES + 1 }])).toThrow()
})

it('refuses insufficient space before extraction, before safety backup and after restart, leaving the live book alone', async () => {
  const f = await fixture(), target = fresh(), book = open(target, 'keep-me')
  const path = join(target, f.first.path), old = readFileSync(path), restart = vi.fn()
  const service = createBackupService({ ...book, fileFilteringEnabled: () => false, freeze: async () => () => {},
    canStart: () => true, chooseExport: async () => null, chooseImport: async () => f.file, restart, changed() {} })
  const send = async (type: 'backup.inspect' | 'backup.import' | 'backup.restore' | 'backup.cancel') => {
    expect(service.dispatch({ type, restoreId: service.view().restoreId, epoch: 'test', protocolVersion: 1, requestId: type } as AppCommand)).toBeUndefined()
    await service.idle()
    return service.view()
  }
  try {
    fault.diskFull = true
    expect((await send('backup.inspect')).capacity?.formatVersion).toBe(3)
    expect((await send('backup.import')).error).toMatchObject(full)
    expect(existsSync(join(target, '.backup-staging'))).toBe(false)
    fault.diskFull = false
    const staged = await send('backup.import')
    expect(staged.status).toBe('awaiting-confirmation')
    await send('backup.cancel')
    expect(existsSync(join(target, '.backup-staging', staged.restoreId!))).toBe(false)
    await send('backup.import')
    fault.diskFull = true
    expect((await send('backup.restore')).error).toMatchObject(full)
    expect(restart).not.toHaveBeenCalled()
    expect(existsSync(join(target, '.restore-pending.json'))).toBe(false)
  } finally { await service.close(); book.close() }
  fault.diskFull = false
  const staged = (await openArchiveFile(f.file, owner, 'fake', target)).staged!
  queueRestore(target, staged.restoreId, randomUUID(), staged.manifestHash)
  fault.diskFull = true
  expect((await applyPendingRestore(target, owner, 'fake', clock))?.status).toBe('failed')
  expect(readFileSync(path)).toEqual(old)
})

it.each(['rollback', 'commit'])('recovers all previous files after interrupted %s and never repeats a replacement', async point => {
  const f = await fixture(), target = fresh()
  open(target, 'keep-me').close()
  const path = join(target, f.first.path), old = readFileSync(path)
  const originals = new Map(f.manifest.files.map(row => [row.path, sha256(readFileSync(join(target, row.path)))]))
  const staged = (await openArchiveFile(f.file, owner, 'fake', target)).staged!
  const safetyId = randomUUID()
  queueRestore(target, staged.restoreId, safetyId, staged.manifestHash)
  fault.stop = point
  if (point === 'rollback') {
    await expect(applyPendingRestore(target, owner, 'fake', clock)).rejects.toMatchObject({ code: 'restore-failed' })
    expect(existsSync(join(target, '.restore-pending.json'))).toBe(true)
    fault.stop = ''
  }
  expect(await applyPendingRestore(target, owner, 'fake', clock)).toMatchObject({ status: 'failed', safetyBackupId: safetyId })
  for (const [name, digest] of originals) expect(sha256(readFileSync(join(target, name)))).toBe(digest)
  expect(readFileSync(path)).toEqual(old)
  expect(await applyPendingRestore(target, owner, 'fake', clock)).toBeNull()
})

it('keeps the previous export on write failure and rechecks staged files and the confirmed manifest', async () => {
  const f = await fixture(), target = fresh(), book = open(target, 'keep-me')
  const path = join(target, f.first.path), old = readFileSync(path)
  const previous = join(target, 'previous.lca-save')
  writeFileSync(previous, 'previous')
  fault.stop = 'publish'
  try {
    await expect(exportArchiveFile(book, previous)).rejects.toMatchObject({ code: 'export-failed' })
    expect(readFileSync(previous, 'utf8')).toBe('previous')
    expect(readdirSync(target).some(name => name.endsWith('.tmp'))).toBe(false)
  } finally { book.close(); fault.stop = '' }
  const staged = (await openArchiveFile(f.file, owner, 'fake', target)).staged!
  const index = join(staged.stage, 'manifest.json'), saved = readFileSync(index)
  writeFileSync(index, '{}')
  expect(() => queueRestore(target, staged.restoreId, randomUUID(), staged.manifestHash)).toThrow()
  writeFileSync(index, saved)
  queueRestore(target, staged.restoreId, randomUUID(), staged.manifestHash)
  writeFileSync(join(staged.stage, 'payload', f.first.path), 'corrupt')
  expect((await applyPendingRestore(target, owner, 'fake', clock))?.status).toBe('failed')
  expect(readFileSync(path)).toEqual(old)
})

it('uses a v3 safety copy for a long book when restoring a small v1 save, then restores the safety copy', { timeout: 60000 }, async () => {
  const f = await fixture(), target = fresh()
  const initial = open(target, 'before-restore')
  initial.close()
  const { folder } = journalLocation(target, owner, clock)
  const step = 86_400_000
  for (let i = 1; i <= 1501; i++) {
    const atMs = clock.nowMs() - i * step
    const header = { ...owner, version: 1, type: 'session/header', seq: 1, sessionId: 'session-' + i, atMs }
    writeFileSync(join(folder, clock.iso(atMs).slice(0, 10) + '.jsonl'), JSON.stringify(header) + '\n', { flag: 'wx' })
  }
  const book = open(target, 'latest')
  const old = sha256(readFileSync(join(target, f.first.path)))
  const restart = vi.fn()
  const service = createBackupService({ ...book, fileFilteringEnabled: () => false, freeze: async () => () => {},
    canStart: () => true, chooseExport: async () => null, chooseImport: async () => f.legacy, restart, changed() {} })
  const envelope = { epoch: 'test', protocolVersion: 1 as const, requestId: 'test' }
  try {
    expect(service.dispatch({ ...envelope, type: 'backup.import' })).toBeUndefined()
    await service.idle()
    expect(service.view().capacity?.formatVersion).toBe(1)
    expect(service.dispatch({ ...envelope, type: 'backup.restore', restoreId: service.view().restoreId! })).toBeUndefined()
    await service.idle()
    expect(restart).toHaveBeenCalledOnce()
  } finally { await service.close(); book.close() }
  const safety = join(target, 'backups', 'pre-restore-' + service.view().safetyBackupId + '.lca-save')
  expect((await openArchiveFile(safety, owner, 'fake')).capacity).toMatchObject({ formatVersion: 3, fileCount: 1506 })
  expect((await applyPendingRestore(target, owner, 'fake', clock))?.status).toBe('restored')
  expect(readdirSync(folder)).toHaveLength(1)
  const staged = (await openArchiveFile(safety, owner, 'fake', target)).staged!
  queueRestore(target, staged.restoreId, randomUUID(), staged.manifestHash)
  expect((await applyPendingRestore(target, owner, 'fake', clock))?.status).toBe('restored')
  expect(readdirSync(folder)).toHaveLength(1502)
  expect(sha256(readFileSync(join(target, f.first.path)))).toBe(old)
})
