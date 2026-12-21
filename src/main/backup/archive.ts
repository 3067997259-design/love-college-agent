import { createLifeLedger } from '../life/ledger'
import Database from 'better-sqlite3'
import JSZip from 'jszip'
import { createHash, randomUUID } from 'node:crypto'
import { closeSync, existsSync, fstatSync, fsyncSync, lstatSync, openSync, readFileSync, readdirSync, realpathSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { crc32, inflateRawSync } from 'node:zlib'
import { dirname, join, resolve } from 'node:path'
import type { Clock } from '../clock'
import type { SessionStore } from '../store/session'
import type { OnboardingView, SaveCapacity } from '../../shared'
import { assetPath, validateGlb } from '../storage/assets'
import { parseJournalContent, journalLocation } from '../journal/file'
import { projectJournal } from '../journal/projection'
import { projectMemory } from '../memory/projection'
import { DATABASES, BackupFailure, MAX_ARCHIVE_BYTES, MAX_UNPACKED_BYTES, MAX_BOOK_BYTES, MAX_BOOK_FILES, MAX_FILE_BYTES, MAX_INDEX_BYTES, zipManifestSchema, type SaveManifest } from './schema'
import { checkBookSize, extractBook, hasBookHeader, readBookIndex, writeBook, type BookHeader } from './blocks'
import { backupFailure, databaseSpace, requireRestoreSpace, requireSpace } from './space'
import { directory, privateWriteParent, regular } from './paths'
import { validateDeskChanges } from '../legacy-flow/changes'
import { workRecords } from '../life/work/records'
import { validateOpticalRecords } from '../optical/records'
import { inspectContinuity, validContinuityPath, type ContinuityArchive } from './continuity'
import { historyExportBudget, inspectExtensionHistory, validExtensionHistoryPath } from '../extensions/history'
import { inspectWorldReadingHistory, validReadingHistoryPath } from '../world/reading-history'
import { inspectWorldScenesHistory, validScenesHistoryPath } from '../world/scenes-history'
import { inspectContentPackHistory, validContentPackHistoryPath } from '../world/content-pack-history'
import { inspectWorldSqliteArchive, validWorldBackupPath } from '../world/storage/world-backup'

export const sha256 = (value: Uint8Array | string) => createHash('sha256').update(value).digest('hex')
const ownerKey = (owner: SaveManifest['owner']) => sha256(JSON.stringify([owner.userId, owner.characterId]))
const validPath = (path: string, key: string) => (DATABASES as readonly string[]).includes(path) || new RegExp('^journals/' + key + '/\\d{4}-\\d{2}-\\d{2}\\.jsonl$').test(path) || /^artifacts\/[a-f0-9]{64}\.(md|ics|glb|png|jpg|webp|zip)$/.test(path)
const tableSchemas: Record<typeof DATABASES[number], Record<string, readonly string[]>> = {
  'projections.sqlite': { session_projections: ['user_id', 'character_id', 'session_id', 'journal_seq', 'state_json'] },
  'campus.sqlite': { private_mail_evidence: ['owner', 'ref', 'content_hash', 'source_key', 'payload', 'quotes'], campus_projections: ['owner', 'record_count', 'state_json'] },
  'documents.sqlite': { private_documents: ['owner', 'ref', 'hash', 'format', 'bytes'] },
  'memory.sqlite': { memory_projection: ['owner', 'record_count', 'state_json'] },
}
export function checkDatabase(path: string, name: typeof DATABASES[number], owner: SaveManifest['owner'], prune = false, allowOtherOwners = false) {
  const db = new Database(path, { readonly: !prune, fileMustExist: true })
  try {
    db.pragma('trusted_schema = OFF')
    if (db.pragma('quick_check', { simple: true }) !== 'ok') throw new BackupFailure('backup-invalid')
    const schema = tableSchemas[name]
    const objects = db.prepare("SELECT type,name FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%'").all() as { type: string; name: string }[]
    if (objects.some((entry) => entry.type !== 'table' || !(entry.name in schema))) throw new BackupFailure('backup-invalid')
    if ((db.prepare("SELECT sql FROM sqlite_schema WHERE type='table'").all() as { sql: string }[]).some((row) => /\b(CHECK|REFERENCES|GENERATED|VIRTUAL|DEFAULT)\b/i.test(row.sql))) throw new BackupFailure('backup-invalid')
    for (const [table, columns] of Object.entries(schema)) {
      const actual = db.pragma('table_info(' + table + ')') as { name: string }[]
      if (JSON.stringify(actual.map((column) => column.name)) !== JSON.stringify(columns)) throw new BackupFailure('backup-invalid')
      // Identifiers above are program constants, never archive SQL or user-provided table names.
      const predicate = name === 'projections.sqlite' ? 'user_id<>? OR character_id<>?' : 'owner<>?'
      const args = name === 'projections.sqlite' ? [owner.userId, owner.characterId] : [ownerKey(owner)]
      if (prune) db.prepare('DELETE FROM ' + table + ' WHERE ' + predicate).run(...args)
      else if (!allowOtherOwners && (db.prepare('SELECT count(*) AS count FROM ' + table + ' WHERE ' + predicate).get(...args) as { count: number }).count) throw new BackupFailure('backup-scope-mismatch')
    }
    if (prune) { db.exec('VACUUM'); db.pragma('wal_checkpoint(TRUNCATE)') }
  } finally { db.close() }
}
export function mergeOtherOwners(path: string, previous: string, name: typeof DATABASES[number], owner: SaveManifest['owner']) {
  checkDatabase(previous, name, owner, false, true)
  const source = new Database(previous, { readonly: true, fileMustExist: true }); const target = new Database(path, { fileMustExist: true })
  try {
    source.pragma('trusted_schema = OFF'); target.pragma('trusted_schema = OFF')
    target.transaction(() => {
      for (const [table, columns] of Object.entries(tableSchemas[name])) {
        const predicate = name === 'projections.sqlite' ? 'user_id<>? OR character_id<>?' : 'owner<>?'
        const args = name === 'projections.sqlite' ? [owner.userId, owner.characterId] : [ownerKey(owner)]
        const insert = target.prepare('INSERT INTO ' + table + ' VALUES (' + columns.map(() => '?').join(',') + ')')
        for (const row of source.prepare('SELECT * FROM ' + table + ' WHERE ' + predicate).all(...args) as Record<string, unknown>[]) insert.run(...columns.map((column) => row[column]))
      }
    })(); target.pragma('wal_checkpoint(TRUNCATE)')
  } finally { source.close(); target.close() }
}
function noCredentials(bytes: Buffer, credentials: readonly string[]) {
  if (credentials.some((secret) => secret.length >= 8 && bytes.includes(Buffer.from(secret)))) throw new BackupFailure('export-failed')
}
function inspectZip(bytes: Buffer) {
  if (bytes.length > MAX_ARCHIVE_BYTES || bytes.length < 22) throw new BackupFailure('file-too-large')
  let end = -1
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65_557); i--) if (bytes.readUInt32LE(i) === 0x06054b50 && i + 22 + bytes.readUInt16LE(i + 20) === bytes.length) { end = i; break }
  if (end < 0 || bytes.readUInt16LE(end + 4) || bytes.readUInt16LE(end + 6)) throw new BackupFailure('backup-invalid')
  const count = bytes.readUInt16LE(end + 10); const size = bytes.readUInt32LE(end + 12); const start = bytes.readUInt32LE(end + 16)
  if (!count || count > 2001 || bytes.readUInt16LE(end + 8) !== count || start + size !== end) throw new BackupFailure('backup-invalid')
  let offset = start; let total = 0; const names = new Map<string, { size: number; read(): Buffer }>()
  for (let i = 0; i < count; i++) {
    if (offset + 46 > end || bytes.readUInt32LE(offset) !== 0x02014b50 || bytes.readUInt16LE(offset + 8) & 1) throw new BackupFailure('backup-invalid')
    const method = bytes.readUInt16LE(offset + 10); const expanded = bytes.readUInt32LE(offset + 24); const length = bytes.readUInt16LE(offset + 28)
    const next = offset + 46 + length + bytes.readUInt16LE(offset + 30) + bytes.readUInt16LE(offset + 32)
    if (next > end || ![0, 8].includes(method) || expanded > 128 * 1024 * 1024 || (bytes.readUInt32LE(offset + 38) >>> 16 & 0xf000) === 0xa000) throw new BackupFailure('backup-invalid')
    const name = bytes.subarray(offset + 46, offset + 46 + length).toString('utf8')
    if (names.has(name) || name.startsWith('/') || name.includes('\\') || name.split('/').some((part) => !part || part === '.' || part === '..') || name.includes(':')) throw new BackupFailure('backup-invalid')
    const local = bytes.readUInt32LE(offset + 42), packed = bytes.readUInt32LE(offset + 20), crc = bytes.readUInt32LE(offset + 16)
    if (local + 30 > start || bytes.readUInt32LE(local) !== 0x04034b50 || bytes.readUInt16LE(local + 6) & 1 ||
      bytes.readUInt16LE(local + 8) !== method || bytes.readUInt16LE(local + 26) !== length ||
      bytes.subarray(local + 30, local + 30 + length).toString('utf8') !== name) throw new BackupFailure('backup-invalid')
    const body = local + 30 + length + bytes.readUInt16LE(local + 28)
    if (body + packed > start || (name === 'manifest.json' && expanded > 1024 * 1024)) throw new BackupFailure('backup-invalid')
    names.set(name, { size: expanded, read() {
      const raw = bytes.subarray(body, body + packed)
      const data = method === 0 ? raw : inflateRawSync(raw, { maxOutputLength: Math.max(1, expanded) })
      if (data.length !== expanded || crc32(data) !== crc) throw new BackupFailure('backup-invalid')
      return data
    } })
    total += expanded; if (total > MAX_UNPACKED_BYTES) throw new BackupFailure('file-too-large'); offset = next
  }
  if (offset !== end || !names.has('manifest.json')) throw new BackupFailure('backup-invalid')
  return names
}
export type SaveOptions = { root: string; store: SessionStore; clock: Clock; source: 'real' | 'fake'; fileFilteringEnabled: boolean; credentials?: readonly string[]; onboarding?: OnboardingView; continuity?(remainingBytes?: number): Promise<ContinuityArchive>; extensionHistory?(remainingBytes?: number): Map<string, Buffer>; readingHistory?(remainingBytes?: number): Map<string, Buffer>; scenesHistory?(remainingBytes?: number): Map<string, Buffer>; contentPackHistory?(remainingBytes?: number): Map<string, Buffer>; worldSnapshot?(remainingBytes?: number): Map<string, Buffer> }
async function collectSave(options: SaveOptions, streaming: boolean) {
  const { root, store, clock } = options; const archiveId = randomUUID()
  const owner = { userId: store.scope.userId, characterId: store.scope.characterId }; const key = ownerKey(owner)
  const files = new Map<string, Buffer>(); const allRecords = store.history?.() ?? store.records()
  const ledger = createLifeLedger(owner)
  const pages: SaveManifest['files'] = []
  let journalBytes = 0, total = 0
  const budget = () => streaming ? Math.min(MAX_UNPACKED_BYTES, MAX_BOOK_BYTES - journalBytes) : MAX_UNPACKED_BYTES - journalBytes
  const addFile = (path: string, bytes: Buffer) => {
    total += bytes.length - (files.get(path)?.length ?? 0)
    if (total > budget() || bytes.length > MAX_FILE_BYTES) throw new BackupFailure('file-too-large')
    noCredentials(bytes, options.credentials ?? [])
    files.set(path, bytes)
  }
  const historyFiles = (callback?: (remainingBytes?: number) => Map<string, Buffer>) => {
    const remaining = budget() - total
    return callback ? historyExportBudget.run(remaining, callback, remaining) : []
  }
  validateDeskChanges(allRecords)
  workRecords(allRecords)
  validateOpticalRecords(allRecords)
  const folder = journalLocation(root, owner, clock).folder
  const activeDayKey = store.dayKey?.() ?? journalLocation(root, owner, clock).dayKey
  for (const name of readdirSync(folder).filter((name) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(name) && name <= activeDayKey + '.jsonl').sort()) {
    const path = 'journals/' + key + '/' + name
    const bytes = readFileSync(regular(root, join(folder, name), MAX_FILE_BYTES))
    journalBytes += bytes.length
    if (journalBytes > (streaming ? MAX_BOOK_BYTES : MAX_UNPACKED_BYTES) || pages.length >= MAX_BOOK_FILES) throw new BackupFailure('file-too-large')
    noCredentials(bytes, options.credentials ?? [])
    for (const row of parseJournalContent(bytes.toString('utf8'), owner)) ledger.ingest(row)
    pages.push({ path, bytes: bytes.length, sha256: sha256(bytes) })
  }
  const artifacts = allRecords.flatMap((row) => row.type === 'campus/exported' ? row.artifacts : row.type === 'document/completed' ? [row.artifact] : [])
  for (const row of allRecords) if (row.type === 'asset/stored' || row.type === 'flow/computer-frame') {
    const path = assetPath(row.asset); const bytes = readFileSync(regular(root, join(root, path), 32 * 1024 * 1024))
    if (bytes.length !== row.asset.byteLength || sha256(bytes) !== row.asset.sha256) throw new BackupFailure('backup-invalid'); addFile(path, bytes)
  }
  for (const artifact of artifacts) {
    if (!validPath(artifact.relativePath, key)) throw new BackupFailure('backup-invalid')
    const bytes = readFileSync(regular(root, join(root, artifact.relativePath), 32 * 1024 * 1024))
    if (sha256(bytes) !== artifact.sha256) throw new BackupFailure('backup-invalid'); addFile(artifact.relativePath, bytes)
  }
  requireSpace(root, 2 * databaseSpace(root))
  const stage = directory(root, join(root, '.backup-staging', archiveId))
  try {
    for (const name of DATABASES) {
      const path = join(root, name); if (!existsSync(path)) continue
      regular(root, path, MAX_FILE_BYTES); const destination = join(stage, name)
      const db = new Database(path, { readonly: true, fileMustExist: true })
      try { await db.backup(destination) } finally { db.close() }
      checkDatabase(destination, name, owner, true); addFile(name, readFileSync(destination))
    }
  } finally {
    for (const name of DATABASES) for (const suffix of ['', '-wal', '-shm', '-journal']) {
      const file = join(stage, name + suffix)
      if (existsSync(file)) unlinkSync(regular(root, file, Number.MAX_SAFE_INTEGER))
    }
    rmdirSync(stage)
  }
  const continuity = await options.continuity?.(budget() - total)
  if (continuity) {
    inspectContinuity(continuity, owner)
    for (const [path, bytes] of continuity.files) addFile(path, bytes)
  }
  for (const [path, bytes] of historyFiles(options.extensionHistory)) {
    if (!validExtensionHistoryPath(path, owner) || files.has(path)) throw new BackupFailure('export-failed')
    addFile(path, bytes)
  }
  const extensionHistory = inspectExtensionHistory(files, owner)
  for (const [path, bytes] of historyFiles(options.readingHistory)) {
    if (!validReadingHistoryPath(path, owner) || files.has(path)) throw new BackupFailure('export-failed')
    addFile(path, bytes)
  }
  inspectWorldReadingHistory(files, owner)
  for (const [path, bytes] of historyFiles(options.scenesHistory)) {
    if (!validScenesHistoryPath(path, owner) || files.has(path)) throw new BackupFailure('export-failed')
    addFile(path, bytes)
  }
  inspectWorldScenesHistory(files, owner)
  for (const [path, bytes] of historyFiles(options.contentPackHistory)) {
    if (!validContentPackHistoryPath(path, owner) || files.has(path)) throw new BackupFailure('export-failed')
    addFile(path, bytes)
  }
  inspectContentPackHistory(files, owner)
  for (const [path, bytes] of historyFiles(options.worldSnapshot)) {
    if (!validWorldBackupPath(path, owner) || files.has(path)) throw new BackupFailure('export-failed')
    addFile(path, bytes)
  }
  inspectWorldSqliteArchive(files, owner)
  const header: BookHeader = { formatVersion: 3, continuity: continuity?.metadata, kind: 'lca-private-save', archiveId, savedAtMs: clock.nowMs(), owner, source: options.source,
    activeDayKey, activeSessionId: store.scope.sessionId,
    pomodoro: (() => { const view = store.projection().pomodoro; if (view.status === 'running' && view.endsAtMs !== null) view.remainingMs = Math.max(0, view.endsAtMs - clock.nowMs()); return view })(),
    pomodoroPause: store.projection().pomodoroPause, fileFilteringEnabled: options.fileFilteringEnabled, onboarding: options.onboarding ?? store.projection().onboarding,
    counts: { pageCount: pages.length, messageCount: allRecords.filter((row) => row.type === 'user/message' || row.type === 'narrator/failure' || row.type === 'assistant/message' && row.text).length,
      memoryCount: continuity ? continuity.metadata.memoryCount + projectMemory(allRecords).items.filter(item => item.kind === 'experience').length : projectMemory(allRecords).items.length, deliveryCount: new Set([...artifacts.map((artifact) => artifact.view.id), ...extensionHistory.artifacts.map(row => row.descriptor.ref.id)]).size },
    files: [...pages, ...[...files].map(([path, bytes]) => ({ path, bytes: bytes.length, sha256: sha256(bytes) }))],
  }
  const load = (file: SaveManifest['files'][number]) => {
    if (!file.path.startsWith('journals/')) return files.get(file.path)!
    const bytes = readFileSync(regular(root, join(root, file.path), file.bytes))
    if (bytes.length !== file.bytes || sha256(bytes) !== file.sha256) throw new BackupFailure('export-failed')
    return bytes
  }
  return { header, load, total: checkBookSize(header.files) }
}

async function legacyZip({ header, total, load }: Awaited<ReturnType<typeof collectSave>>) {
  const manifest = zipManifestSchema.parse({ ...header, formatVersion: header.continuity ? 2 : 1 })
  const manifestJson = JSON.stringify(manifest)
  if (total + Buffer.byteLength(manifestJson) > MAX_UNPACKED_BYTES) throw new BackupFailure('file-too-large')
  const zip = new JSZip(); zip.file('manifest.json', manifestJson, { createFolders: false })
  for (const file of manifest.files) zip.file(file.path, load(file), { createFolders: false })
  const bytes = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 6 } })
  if (bytes.length > MAX_ARCHIVE_BYTES) throw new BackupFailure('file-too-large')
  return { manifest, bytes }
}
// In-memory ZIP entry point retained for old format fixtures and native probes.
export async function exportPrivateSave(options: SaveOptions) {
  return legacyZip(await collectSave(options, false))
}

function checkPaths(manifest: SaveManifest | BookHeader, owner: SaveManifest['owner'], source: SaveManifest['source']) {
  if (manifest.owner.userId !== owner.userId || manifest.owner.characterId !== owner.characterId || manifest.source !== source) throw new BackupFailure('backup-scope-mismatch')
  const key = ownerKey(owner), paths = new Set<string>()
  for (const { path } of manifest.files) {
    if (paths.has(path) || !(validPath(path, key) || manifest.continuity && validContinuityPath(path) || validExtensionHistoryPath(path, owner) ||
      validReadingHistoryPath(path, owner) || validScenesHistoryPath(path, owner) || validContentPackHistoryPath(path, owner) || validWorldBackupPath(path, owner))) throw new BackupFailure('backup-invalid')
    paths.add(path)
  }
  if (DATABASES.some(name => !paths.has(name)) || !paths.has('journals/' + key + '/' + manifest.activeDayKey + '.jsonl')) throw new BackupFailure('backup-invalid')
}

function capacity(manifest: SaveManifest, archiveBytes: number): SaveCapacity {
  return { formatVersion: manifest.formatVersion, fileCount: manifest.files.length, archiveBytes,
    unpackedBytes: manifest.files.reduce((sum, file) => sum + file.bytes, 0),
    blockCount: manifest.formatVersion === 3 ? manifest.blocks.length : 0 }
}

function openZip(bytes: Buffer, owner: SaveManifest['owner'], source: SaveManifest['source']) {
  const names = inspectZip(bytes)
  const manifest = zipManifestSchema.parse(JSON.parse(names.get('manifest.json')!.read().toString('utf8')))
  checkPaths(manifest, owner, source)
  if (names.size !== manifest.files.length + 1 || manifest.files.some(file => names.get(file.path)?.size !== file.bytes)) throw new BackupFailure('backup-invalid')
  return { manifest, unpack() {
    const files = new Map<string, Buffer>()
    for (const file of manifest.files) {
      const data = names.get(file.path)!.read()
      if (sha256(data) !== file.sha256) throw new BackupFailure('backup-invalid')
      files.set(file.path, data)
    }
    return files
  } }
}

// Both containers pass through the same semantic checks. Page bodies are read
// one at a time. The life ledger checks the chain across page boundaries.
function verifyContents(manifest: SaveManifest, files: Map<string, Buffer>, pageBytes: (path: string) => Buffer, stagedPayloadRoot?: string) {
  const { owner } = manifest
  const extensionHistory = inspectExtensionHistory(files, owner)
  inspectWorldReadingHistory(files, owner)
  inspectWorldScenesHistory(files, owner)
  inspectContentPackHistory(files, owner)
  inspectWorldSqliteArchive(files, owner, stagedPayloadRoot)
  if (manifest.continuity) inspectContinuity({ metadata: manifest.continuity, files: new Map([...files].filter(([path]) => path.startsWith('continuity/'))) }, owner)
  const pages = manifest.files.filter(file => file.path.startsWith('journals/')).sort((a, b) => a.path.localeCompare(b.path))
  const ledger = createLifeLedger(owner)
  const records: ReturnType<typeof parseJournalContent> = []
  const storedAssets = new Set<string>()
  const photos: string[] = []
  for (const { path } of pages) {
    const page = parseJournalContent(pageBytes(path).toString('utf8'), owner), header = page[0]
    if (path.endsWith('/' + manifest.activeDayKey + '.jsonl') && projectJournal(page).scope.sessionId !== manifest.activeSessionId) throw new BackupFailure('backup-invalid')
    for (const row of page) {
      ledger.ingest(row)
      if (row.type === 'asset/stored') storedAssets.add(row.asset.ref)
      if (row.type === 'history/photo') photos.push(row.photo.asset.ref)
      if (row.type !== 'life/delta' && row.type !== 'life/state' && row.type !== 'life/checkpoint' && row.type !== 'developer/book-delta') records.push(row)
    }
    for (const row of page) if (row.type === 'optical/frame') {
      const frame = row.frame; const png = files.get(assetPath(frame.asset))
      if (!png || png.length < 33 || png.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' || png.toString('ascii', 12, 16) !== 'IHDR' || png.readUInt32BE(16) !== frame.width || png.readUInt32BE(20) !== frame.height) throw new BackupFailure('backup-invalid')
    }
    for (const row of page) if (row.type === 'history/photo') {
      const photo = row.photo; const png = files.get(assetPath(photo.asset))
      if (header?.type !== 'session/header' || photo.sessionId !== header.sessionId || !path.endsWith('/' + photo.dayKey + '.jsonl') || !png || png.length < 33 || png.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' || png.toString('ascii', 12, 16) !== 'IHDR' || png.readUInt32BE(16) !== photo.width || png.readUInt32BE(20) !== photo.height) throw new BackupFailure('backup-invalid')
    }
  }
  if (photos.some(ref => !storedAssets.has(ref))) throw new BackupFailure('backup-invalid')
  validateDeskChanges(records)
  workRecords(records)
  validateOpticalRecords(records)
  const memoryCount = manifest.continuity ? manifest.continuity.memoryCount + projectMemory(records).items.filter(item => item.kind === 'experience').length : projectMemory(records).items.length
  if (manifest.counts.pageCount !== pages.length || manifest.counts.messageCount !== records.filter((row) => row.type === 'user/message' || row.type === 'narrator/failure' || row.type === 'assistant/message' && row.text).length || manifest.counts.memoryCount !== memoryCount) throw new BackupFailure('backup-invalid')
  const artifacts = records.flatMap((row) => row.type === 'campus/exported' ? row.artifacts : row.type === 'document/completed' ? [row.artifact] : [])
  if (manifest.counts.deliveryCount !== new Set([...artifacts.map((artifact) => artifact.view.id), ...extensionHistory.artifacts.map(row => row.descriptor.ref.id)]).size) throw new BackupFailure('backup-invalid')
  for (const artifact of artifacts) if (sha256(files.get(artifact.relativePath) ?? Buffer.alloc(0)) !== artifact.sha256) throw new BackupFailure('backup-invalid')
  for (const row of records) if (row.type === 'asset/stored' || row.type === 'flow/computer-frame') { const bytes = files.get(assetPath(row.asset)); if (!bytes || bytes.length !== row.asset.byteLength || sha256(bytes) !== row.asset.sha256) throw new BackupFailure('backup-invalid'); if (row.asset.format === 'glb') validateGlb(bytes); if (row.type === 'flow/computer-frame' && (bytes.length < 33 || bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' || bytes.readUInt32BE(16) !== 800 || bytes.readUInt32BE(20) !== 600)) throw new BackupFailure('backup-invalid') }
}

export async function validatePrivateSave(bytes: Buffer, owner: SaveManifest['owner'], source: 'real' | 'fake') {
  try {
    const zip = openZip(bytes, owner, source), files = zip.unpack()
    verifyContents(zip.manifest, files, path => files.get(path)!)
    return { manifest: zip.manifest, files }
  } catch (cause) { throw backupFailure(cause, 'backup-invalid') }
}

async function stage(root: string, manifest: SaveManifest, unpack: (payload: string) => Promise<void>) {
  requireRestoreSpace(root, manifest, true)
  const restoreId = randomUUID()
  const stage = directory(root, join(root, '.backup-staging', restoreId))
  const payload = directory(root, join(stage, 'payload'))
  const json = JSON.stringify(manifest)
  const result = { restoreId, stage, manifest, manifestHash: sha256(json) }
  try {
    await unpack(payload)
    const byPath = new Map(manifest.files.map(file => [file.path, file]))
    const read = (path: string) => {
      const file = byPath.get(path)!
      const data = readFileSync(regular(root, join(payload, path), file.bytes))
      if (data.length !== file.bytes || sha256(data) !== file.sha256) throw new BackupFailure('backup-invalid')
      return data
    }
    const files = new Map<string, Buffer>()
    for (const file of manifest.files) if (!file.path.startsWith('journals/') && !DATABASES.some(name => name === file.path)) files.set(file.path, read(file.path))
    verifyContents(manifest, files, read, payload)
    for (const name of DATABASES) checkDatabase(join(payload, name), name, manifest.owner)
    writeFileSync(join(stage, 'manifest.json'), json, { flag: 'wx', mode: 0o600, flush: true })
    return result
  } catch (error) {
    discardStagedSave(root, result)
    throw backupFailure(error, 'backup-invalid')
  }
}

// Only the known, unqueued staging files are disposable. Never recursively
// remove a directory or touch a transaction and its preserved preimages.
export function discardStagedSave(root: string, candidate: { restoreId: string; manifest: SaveManifest }) {
  const stage = join(root, '.backup-staging', candidate.restoreId)
  if (existsSync(join(root, '.restore-pending.json')) || existsSync(join(stage, 'transaction.json'))) return
  const parents = new Set<string>()
  const paths = candidate.manifest.files.map(file => join(stage, 'payload', file.path))
  // A read-only SQLite check may create sidecars for the staged WAL-mode copy.
  for (const name of DATABASES) for (const suffix of ['-wal', '-shm']) paths.push(join(stage, 'payload', name + suffix))
  for (const file of candidate.manifest.files) {
    if (file.path.endsWith('.sqlite') && !DATABASES.includes(file.path as typeof DATABASES[number])) {
      for (const suffix of ['-wal', '-shm']) paths.push(join(stage, 'payload', file.path + suffix))
    }
  }
  paths.push(join(stage, 'manifest.json'))
  for (const path of paths) {
    try {
      if (existsSync(path)) unlinkSync(regular(stage, path, MAX_FILE_BYTES))
      for (let cursor = dirname(path); cursor !== stage && cursor.startsWith(stage); cursor = dirname(cursor)) parents.add(cursor)
    } catch { /* Keep unexpected or locked material for inspection. */ }
  }
  for (const folder of [...parents].sort((a, b) => b.length - a.length).concat(stage)) {
    try { if (realpathSync(folder) === folder) rmdirSync(folder) } catch { /* Only remove empty staging directories. */ }
  }
}

function stageZip(root: string, zip: ReturnType<typeof openZip>) {
  return stage(root, zip.manifest, async payload => {
    for (const [path, data] of zip.unpack()) writeFileSync(privateWriteParent(payload, join(payload, path)), data, { flag: 'wx', mode: 0o600 })
  })
}

export async function stagePrivateSave(root: string, bytes: Buffer, owner: SaveManifest['owner'], source: 'real' | 'fake') {
  try { return await stageZip(root, openZip(bytes, owner, source)) }
  catch (error) { throw backupFailure(error, 'backup-invalid') }
}

export async function openArchiveFile(file: string, owner: SaveManifest['owner'], source: SaveManifest['source'], stageRoot?: string) {
  let fd: number | undefined
  try {
    const stat = lstatSync(file)
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) throw new BackupFailure('backup-invalid')
    fd = openSync(file, 'r')
    const current = fstatSync(fd)
    if (current.ino !== stat.ino || current.dev !== stat.dev || current.size !== stat.size) throw new BackupFailure('backup-invalid')
    if (hasBookHeader(fd)) {
      const manifest = readBookIndex(fd)
      checkPaths(manifest, owner, source)
      return { capacity: capacity(manifest, stat.size), staged: stageRoot ? await stage(stageRoot, manifest, payload => extractBook(fd!, manifest, payload)) : undefined }
    }
    if (stat.size > MAX_ARCHIVE_BYTES) throw new BackupFailure('file-too-large')
    const zip = openZip(readFileSync(fd), owner, source)
    return { capacity: capacity(zip.manifest, stat.size), staged: stageRoot ? await stageZip(stageRoot, zip) : undefined }
  } catch (error) { throw backupFailure(error, 'backup-invalid') }
  finally { if (fd !== undefined) closeSync(fd) }
}

export async function exportArchiveFile(options: SaveOptions, destination: string | ((archiveId: string) => string)) {
  const snapshot = await collectSave(options, true).catch(error => { throw backupFailure(error, 'export-failed') })
  const path = resolve(typeof destination === 'string' ? destination : destination(snapshot.header.archiveId)), parent = dirname(path)
  const temporary = join(parent, '.' + randomUUID() + '.lca-save.tmp')
  let created = false
  try {
    if (realpathSync(parent) !== parent || existsSync(path) && (!lstatSync(path).isFile() || lstatSync(path).isSymbolicLink() || lstatSync(path).nlink !== 1)) throw new BackupFailure('export-failed')
    const { header, total, load } = snapshot
    checkPaths(header, options.store.scope, options.source)
    // Keep small saves readable by previous builds. Large books never enter JSZip.
    const chunked = total >= 64 * 1024 ** 2 || header.files.length > 1500
    const legacy = chunked ? null : await legacyZip(snapshot)
    requireSpace(parent, legacy?.bytes.length ?? Math.ceil(total * 1.01) + MAX_INDEX_BYTES)
    const fd = openSync(temporary, 'wx', 0o600)
    created = true
    let manifest: SaveManifest
    try {
      if (legacy) {
        manifest = legacy.manifest
        writeFileSync(fd, legacy.bytes)
      } else manifest = await writeBook(fd, header, load)
      fsyncSync(fd)
    } finally { closeSync(fd) }
    const report = capacity(manifest, lstatSync(temporary).size)
    renameSync(temporary, path)
    created = false
    return { manifest, capacity: report }
  } catch (error) { throw backupFailure(error, 'export-failed') }
  finally {
    if (created && existsSync(temporary)) unlinkSync(regular(parent, temporary, Number.MAX_SAFE_INTEGER))
  }
}
