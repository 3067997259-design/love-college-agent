import { describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createManualClock } from '../../src/main/clock'
import { applyPendingRestore, queueRestore } from '../../src/main/backup/restore'
import { continuityTargets } from '../../src/main/backup/continuity'
import { ensureContinuityIdentity } from '../../src/main/continuity/identity'
import { extensionPortsRuntimePath, historyPath, managedArtifactsRuntimePath } from '../../src/main/extensions/history'
import { readingHistoryPath, worldReadingRuntimePath } from '../../src/main/world/reading-history'
import { scenesHistoryPath, worldScenesRuntimePath } from '../../src/main/world/scenes-history'
import { contentPackHistoryPath, contentPacksRuntimePath } from '../../src/main/world/content-pack-history'
import JSZip from 'jszip'
import { randomUUID } from 'node:crypto'
import { exportPrivateSave, validatePrivateSave, sha256 } from '../../src/main/backup/archive'
import type { SessionStore } from '../../src/main/store/session'
import { journalLocation } from '../../src/main/journal/file'
import { DATABASES, MAX_UNPACKED_BYTES } from '../../src/main/backup/schema'
import { idleTimer } from '../../src/main/pomodoro/schema'
import type { JournalInput } from '../../src/main/journal/schema'

const owner = { userId: 'test-user', characterId: 'test-character' }
async function fixture(events: JournalInput[] = []) {
  const journal = Buffer.from([{ type: 'session/header', ...owner, sessionId: 'session' }, ...events].map((row, index) => JSON.stringify({ ...row, version: 1, seq: index + 1, atMs: 1000 })).join('\n') + '\n')
  const key = sha256(JSON.stringify([owner.userId, owner.characterId])); const files = new Map<string, Buffer>([['journals/' + key + '/2026-10-16.jsonl', journal], ...DATABASES.map((name): [string, Buffer] => [name, Buffer.from('schema validation belongs to native SQLite stage')])])
  const manifest = { formatVersion: 1, kind: 'lca-private-save', archiveId: randomUUID(), savedAtMs: 1000, owner, source: 'fake', activeDayKey: '2026-10-16', activeSessionId: 'session', pomodoro: idleTimer(), pomodoroPause: null, fileFilteringEnabled: false,
    counts: { pageCount: 1, messageCount: 0, memoryCount: 0, deliveryCount: 0 }, files: [...files].map(([path, data]) => ({ path, bytes: data.length, sha256: sha256(data) })) }
  const zip = new JSZip(); zip.file('manifest.json', JSON.stringify(manifest), { createFolders: false }); for (const [path, bytes] of files) zip.file(path, bytes, { createFolders: false })
  return { manifest, zip, bytes: () => zip.generateAsync({ type: 'nodebuffer' }) }
}
describe('legacy restore transaction migration', () => {
  it.each(['pre-continuity', 'shared-runtime'])('retires scoped state and resumes rollback of a %s transaction', async version => {
    const { manifest } = await fixture()
    const root = mkdtempSync(join(tmpdir(), 'lca-legacy-restore-')), restoreId = randomUUID(), safetyId = randomUUID()
    const clock = createManualClock(2000), stage = join(root, '.backup-staging', restoreId)
    const live = [extensionPortsRuntimePath, managedArtifactsRuntimePath, worldReadingRuntimePath, worldScenesRuntimePath, contentPacksRuntimePath].map(path => path(owner))
    const base = [manifest.files[0].path.split('/').slice(0, 2).join('/'), ...DATABASES, ...DATABASES.flatMap(n => [n + '-wal', n + '-shm'])]
    const shared = ['extension-ports', 'managed-artifacts', 'world-reading', 'world-scenes', 'content-packs']
    const previous = version === 'shared-runtime' ? ['content-packs', 'world-reading'] : []
    if (version === 'shared-runtime') base.push('dsh-sessions.json', historyPath(owner), readingHistoryPath(owner), scenesHistoryPath(owner),
      contentPackHistoryPath(owner), ...continuityTargets(ensureContinuityIdentity(root, owner).owner), ...shared)
    for (const name of previous) {
      const old = join(stage, 'rollback', name)
      mkdirSync(old, { recursive: true })
      writeFileSync(join(old, 'before'), name)
    }
    for (const name of live) {
      mkdirSync(join(stage, 'payload', name), { recursive: true })
      writeFileSync(join(stage, 'payload', name, 'unlisted'), 'staging-only')
      mkdirSync(join(root, name), { recursive: true })
      writeFileSync(join(root, name, 'before'), name)
    }
    for (const name of ['dsh-sessions.json', historyPath(owner)]) {
      const file = join(stage, 'payload', name)
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, 'staging-only')
    }
    const ledger = join(stage, 'transaction.json')
    writeFileSync(join(stage, 'manifest.json'), JSON.stringify(manifest))
    writeFileSync(ledger, JSON.stringify({ phase: 'committed', targets: base, previous }))
    queueRestore(root, restoreId, safetyId)
    expect((await applyPendingRestore(root, owner, 'fake', clock))?.status).toBe('restored')
    for (const name of ['dsh-sessions.json', historyPath(owner)]) {
      expect(existsSync(join(root, name))).toBe(false)
      expect(readFileSync(join(stage, 'payload', name), 'utf8')).toBe('staging-only')
    }
    const extended = JSON.parse(readFileSync(ledger, 'utf8'))
    expect(extended.targets.slice(0, base.length)).toEqual(base)
    for (const name of live) {
      expect(extended.previous).toContain(name)
      expect(existsSync(join(root, name))).toBe(false)
      expect(existsSync(join(stage, 'payload', name, 'unlisted'))).toBe(true)
    }
    // Model a stop after the moves and before the committed phase write.
    writeFileSync(ledger, JSON.stringify({ ...extended, phase: 'applying' }))
    queueRestore(root, restoreId, safetyId)
    expect((await applyPendingRestore(root, owner, 'fake', clock))?.status).toBe('failed')
    expect(JSON.parse(readFileSync(ledger, 'utf8')).phase).toBe('rolled-back')
    for (const name of previous) expect(readFileSync(join(root, name, 'before'), 'utf8')).toBe(name)
    for (const name of live.filter(name => !previous.includes(name.split('/')[0]))) {
      expect(readFileSync(join(root, name, 'before'), 'utf8')).toBe(name)
    }
    expect(await applyPendingRestore(root, owner, 'fake', clock)).toBeNull()
  })
})

describe('untrusted private-save validation before touching current data', () => {
  it('binds photo dimensions and provenance to its actual PNG and owning journal page', async () => {
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a7ioAAAAASUVORK5CYII=', 'base64')
    const asset = { ref: 'asset:' + sha256(png), sha256: sha256(png), format: 'png' as const, byteLength: png.length }; const path = 'artifacts/' + asset.sha256 + '.png'
    for (const change of [{}, { width: 2 }, { sessionId: 'other-session' }, { dayKey: '2026-10-15' }]) {
      const f = await fixture([{ type: 'asset/stored', asset }, { type: 'history/photo', photo: { id: randomUUID(), sessionId: 'session', dayKey: '2026-10-16', reason: 'manual', eventId: 'manual', asset, width: 1, height: 1, ...change } }])
      f.zip.file(path, png, { createFolders: false }); f.manifest.files.push({ path, bytes: png.length, sha256: asset.sha256 }); f.zip.file('manifest.json', JSON.stringify(f.manifest))
      const checked = validatePrivateSave(await f.bytes(), owner, 'fake')
      if (Object.keys(change).length) await expect(checked).rejects.toMatchObject({ code: 'backup-invalid' })
      else await expect(checked).resolves.toHaveProperty('manifest')
    }
  })
  it('rejects non-replayable applied desk snapshots but preserves failed legacy intents', async () => {
    for (const invalid of [{ path: 'a.txt', after: '字'.repeat(22_000) }, { path: 'a.txt', after: 'short\0text' }, { path: '../outside', after: 'text' }, { path: 'a.txt', after: '\ud800' }]) {
      const change: JournalInput = { type: 'desk/change', id: 'write', flowId: 'flow', before: null, ...invalid }
      for (const events of [[change], [{ ...change, pending: true }, { type: 'desk/settled', id: 'write', status: 'applied' }]] as JournalInput[][]) {
        const f = await fixture(events); await expect(validatePrivateSave(await f.bytes(), owner, 'fake')).rejects.toMatchObject({ code: 'backup-invalid' })
      }
      const failed = await fixture([{ ...change, pending: true }, { type: 'desk/settled', id: 'write', status: 'failed' }])
      await expect(validatePrivateSave(await failed.bytes(), owner, 'fake')).resolves.toHaveProperty('manifest')
    }
  })
  it('preserves a completed onboarding profile and validates untrusted names and status', async () => {
    const f = await fixture(); const onboarding = { status: 'completed', userName: '小林', characterName: '小桃', completedAtMs: 1000 }
    f.zip.file('manifest.json', JSON.stringify({ ...f.manifest, onboarding }))
    expect((await validatePrivateSave(await f.bytes(), owner, 'fake')).manifest.onboarding).toEqual(onboarding)
    for (const invalid of [{ ...onboarding, userName: '字'.repeat(21) }, { ...onboarding, characterName: 'a\nb' }, { ...onboarding, status: 'needed' }]) {
      f.zip.file('manifest.json', JSON.stringify({ ...f.manifest, onboarding: invalid })); await expect(validatePrivateSave(await f.bytes(), owner, 'fake')).rejects.toMatchObject({ code: 'backup-invalid' })
    }
  })
  it('validates the complete manifest and rejects a different user, character, or fake/real mode', async () => {
    const f = await fixture(); const bytes = await f.bytes(); expect((await validatePrivateSave(bytes, owner, 'fake')).files.size).toBe(5)
    for (const other of [{ ...owner, userId: 'other' }, { ...owner, characterId: 'other' }]) await expect(validatePrivateSave(bytes, other, 'fake')).rejects.toMatchObject({ code: 'backup-scope-mismatch' })
    await expect(validatePrivateSave(bytes, owner, 'real')).rejects.toMatchObject({ code: 'backup-scope-mismatch' })
  })
  it('refuses a tampered file and a misleading incoming summary', async () => {
    const f = await fixture(); f.zip.file(f.manifest.files[0].path, 'corruption', { createFolders: false })
    await expect(validatePrivateSave(await f.bytes(), owner, 'fake')).rejects.toMatchObject({ code: 'backup-invalid' })
    const other = await fixture(); other.manifest.counts.messageCount = 999; other.zip.file('manifest.json', JSON.stringify(other.manifest))
    await expect(validatePrivateSave(await other.bytes(), owner, 'fake')).rejects.toMatchObject({ code: 'backup-invalid' })
  })
  it('rejects zip-slip paths, symlinks, credentials files and missing required databases', async () => {
    for (const name of ['../escape', '/absolute', 'C:drive', 'secrets/providers.json']) {
      const f = await fixture(); f.zip.file(name, 'untrusted', { createFolders: false })
      await expect(validatePrivateSave(await f.bytes(), owner, 'fake')).rejects.toMatchObject({ code: 'backup-invalid' })
    }
    const link = await fixture(); link.zip.file('link', 'target', { unixPermissions: 0xa1ff, createFolders: false })
    await expect(validatePrivateSave(await link.zip.generateAsync({ type: 'nodebuffer', platform: 'UNIX' }), owner, 'fake')).rejects.toMatchObject({ code: 'backup-invalid' })
    const missing = await fixture(); missing.zip.remove('documents.sqlite'); missing.manifest.files = missing.manifest.files.filter((file) => file.path !== 'documents.sqlite'); missing.zip.file('manifest.json', JSON.stringify(missing.manifest))
    await expect(validatePrivateSave(await missing.bytes(), owner, 'fake')).rejects.toMatchObject({ code: 'backup-invalid' })
  })
  it('rejects oversized expansion from the central directory before inflating any entry', async () => {
    const f = await fixture(); const bytes = await f.bytes(); const central = bytes.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02])); expect(central).toBeGreaterThan(0)
    bytes.writeUInt32LE(0x7fffffff, central + 24)
    await expect(validatePrivateSave(bytes, owner, 'fake')).rejects.toMatchObject({ code: 'backup-invalid' })
  })
})

it('stops at the first over-budget section before calling later history readers', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lca-save-limit-')), clock = createManualClock(1000)
  const { folder, dayKey } = journalLocation(root, owner, clock)
  mkdirSync(folder, { recursive: true })
  const scope = { ...owner, sessionId: 'session' }
  const header = { ...scope, type: 'session/header' as const, version: 1 as const, atMs: 1000, seq: 1 }
  const journal = Buffer.from(JSON.stringify(header) + '\n')
  writeFileSync(join(folder, dayKey + '.jsonl'), journal)
  const store: SessionStore = { scope, records: () => [header], close: () => {},
    projection: () => { throw new Error('unexpected projection') }, append: () => { throw new Error('unexpected append') } }
  // Distinct archive paths can share a buffer in this synthetic section.
  const block = Buffer.alloc(8 * 1024 * 1024)
  const extensionHistory = vi.fn(() => new Map(Array.from({ length: 65 }, (_, i) =>
    ['extension-history/blobs/' + i.toString(16).padStart(64, '0') + '.blob', block] as const)))
  const readingHistory = vi.fn()
  await expect(exportPrivateSave({ root, clock, store, source: 'fake', fileFilteringEnabled: true, extensionHistory, readingHistory }))
    .rejects.toMatchObject({ code: 'file-too-large' })
  expect(extensionHistory).toHaveBeenCalledWith(MAX_UNPACKED_BYTES - journal.length)
  expect(readingHistory).not.toHaveBeenCalled()
})
