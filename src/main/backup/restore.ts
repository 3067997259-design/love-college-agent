import { existsSync, lstatSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import type { Clock } from '../clock'
import { BackupFailure, DATABASES, MAX_BOOK_FILES, MAX_INDEX_BYTES, manifestSchema, type SaveManifest } from './schema'
import { checkDatabase, mergeOtherOwners, sha256 } from './archive'
import { requireRestoreSpace } from './space'
import { directory, inside, regular } from './paths'
import { continuityIdentityName, continuityIdentitySchema, ensureContinuityIdentity } from '../continuity/identity'
import { continuityTargets, prepareContinuityRestore, type OpenRestoreDatabase } from './continuity'
import { extensionPortsRuntimePath, managedArtifactsRuntimePath, retiredLegacyRuntimePath, historyPath, validExtensionHistoryPath } from '../extensions/history'
import { worldReadingRuntimePath, readingHistoryPath, validReadingHistoryPath } from '../world/reading-history'
import { worldScenesRuntimePath, scenesHistoryPath, validScenesHistoryPath } from '../world/scenes-history'
import { contentPackHistoryPath, contentPacksRuntimePath, validContentPackHistoryPath } from '../world/content-pack-history'
import {
  readWorldSqliteEpoch,
  recordRestoredWorldMinEpoch,
  validWorldAtelierCandidatePngPath,
  worldAtelierCandidatesIndexPath,
  worldRuntimeSqlitePath,
  worldRuntimeWalPaths,
} from '../world/storage/world-backup'

const pendingSchema = z.strictObject({ restoreId: z.string().uuid(), manifestHash: z.string().regex(/^[a-f0-9]{64}$/), safetyBackupId: z.string().uuid() })
const transactionSchema = z.strictObject({ phase: z.enum(['applying', 'committed', 'rolled-back']), targets: z.array(z.string().max(240)).max(MAX_BOOK_FILES + 100), previous: z.array(z.string().max(240)).max(MAX_BOOK_FILES + 100) })
export interface RestoreReceipt { status: 'restored' | 'failed'; restoreId: string; safetyBackupId: string; restoredAtMs: number; manifest: SaveManifest }
const receiptSchema = z.strictObject({ status: z.enum(['restored', 'failed']), restoreId: z.string().uuid(), safetyBackupId: z.string().uuid(), restoredAtMs: z.number().int().nonnegative(), manifest: manifestSchema })
const writeJson = (path: string, value: unknown) => { writeFileSync(path + '.tmp', JSON.stringify(value), { mode: 0o600, flush: true }); renameSync(path + '.tmp', path) }
export function queueRestore(root: string, restoreId: string, safetyBackupId: string, expectedHash?: string) {
  const stage = join(root, '.backup-staging', z.string().uuid().parse(restoreId))
  const bytes = readFileSync(regular(root, join(stage, 'manifest.json'), MAX_INDEX_BYTES))
  const manifestHash = sha256(bytes)
  if (expectedHash && expectedHash !== manifestHash) throw new BackupFailure('backup-invalid')
  writeJson(join(root, '.restore-pending.json'), { restoreId, safetyBackupId, manifestHash })
}
export function readRestoreReceipt(root: string): RestoreReceipt | null {
  const path = join(root, '.restore-receipt.json'); if (!existsSync(path)) return null
  try { return receiptSchema.parse(JSON.parse(readFileSync(regular(root, path, MAX_INDEX_BYTES + 4096), 'utf8'))) } catch { return null }
}
export function dismissRestoreReceipt(root: string) { for (const name of ['.restore-receipt.json', '.restore-error.json']) { const path = join(root, name); if (existsSync(path)) { regular(root, path, MAX_INDEX_BYTES + 4096); unlinkSync(path) } } }
/** Runs before opening any application SQLite connection. Every replacement is reversible. */
async function applyPendingRestoreUnchecked(root: string, owner: SaveManifest['owner'], source: SaveManifest['source'], clock: Clock, openDatabase?: OpenRestoreDatabase): Promise<RestoreReceipt | null> {
  const pendingPath = join(root, '.restore-pending.json'); if (!existsSync(pendingPath)) return null
  const pending = pendingSchema.parse(JSON.parse(readFileSync(regular(root, pendingPath, 2048), 'utf8')))
  const stage = directory(root, join(root, '.backup-staging', pending.restoreId)); const payload = join(stage, 'payload'); const rollback = directory(root, join(stage, 'rollback')); const failed = directory(root, join(stage, 'failed'))
  const bytes = readFileSync(regular(root, join(stage, 'manifest.json'), MAX_INDEX_BYTES)); if (sha256(bytes) !== pending.manifestHash) throw new BackupFailure('backup-invalid')
  const manifest = manifestSchema.parse(JSON.parse(bytes.toString('utf8')))
  if (manifest.owner.userId !== owner.userId || manifest.owner.characterId !== owner.characterId || manifest.source !== source) throw new BackupFailure('backup-scope-mismatch')
  const key = sha256(JSON.stringify([owner.userId, owner.characterId]))
  const journals = 'journals/' + key
  const byPath = new Map(manifest.files.map(file => [file.path, file]))
  const manifestPaths = new Set(byPath.keys())
  const legacyTargets = [journals, ...DATABASES, ...DATABASES.flatMap((name) => [name + '-wal', name + '-shm']), ...manifest.files.filter((file) => file.path.startsWith('artifacts/')).map((file) => file.path)]
  // Retiring the session index belongs to the same reversible transaction as the book. Otherwise a failed
  // best-effort rename could reconnect restored journals to members and originals from after the save.
  const oldSessionTargets = [...legacyTargets, 'dsh-sessions.json']
  const preReadingHistoryTargets = [...new Set([historyPath(owner), ...manifest.files.filter(file => validExtensionHistoryPath(file.path, owner)).map(file => file.path)])]
  const preReadingSessionTargets = [...oldSessionTargets, ...preReadingHistoryTargets]
  const preScenesHistoryTargets = [...new Set([...preReadingHistoryTargets, readingHistoryPath(owner), ...manifest.files.filter(file => validReadingHistoryPath(file.path, owner)).map(file => file.path)])]
  const preScenesSessionTargets = [...oldSessionTargets, ...preScenesHistoryTargets]
  const preContentPacksHistoryTargets = [...new Set([...preScenesHistoryTargets, scenesHistoryPath(owner), ...manifest.files.filter(file => validScenesHistoryPath(file.path, owner)).map(file => file.path)])]
  const preContentPacksSessionTargets = [...oldSessionTargets, ...preContentPacksHistoryTargets]
  const historyTargets = [...new Set([...preContentPacksHistoryTargets, contentPackHistoryPath(owner), ...manifest.files.filter(file => validContentPackHistoryPath(file.path, owner)).map(file => file.path)])]
  const sessionTargets = [...oldSessionTargets, ...historyTargets]
  // Live post-save authority is never restored. Preserve it in the same rollback
  // transaction; archive payloads contain only the scoped read-only history.
  const preReadingRuntimeTargets = ['extension-ports', 'managed-artifacts']
  const preScenesRuntimeTargets = [...preReadingRuntimeTargets, 'world-reading']
  const preContentPacksRuntimeTargets = [...preScenesRuntimeTargets, 'world-scenes']
  const runtimeTargets = [extensionPortsRuntimePath(owner), managedArtifactsRuntimePath(owner), worldReadingRuntimePath(owner),
    worldScenesRuntimePath(owner), contentPacksRuntimePath(owner)]
  const retireOnlyTargets = new Set(['dsh-sessions.json', ...runtimeTargets, ...preContentPacksRuntimeTargets, 'content-packs'])
  // If the identity was already moved when the process died, derive paths from
  // that preserved identity. Rehashing a moved profile's folder would select a
  // different work log and prevent rollback of the original transaction.
  const savedIdentity = join(rollback, continuityIdentityName)
  const restoreOwner = existsSync(savedIdentity)
    ? { ...owner, dataRootId: continuityIdentitySchema.parse(JSON.parse(readFileSync(regular(root, savedIdentity, 256_000), 'utf8'))).dataRootId }
    : ensureContinuityIdentity(root, owner).owner
  const continuity = continuityTargets(restoreOwner)
  const preReadingOldTargets = [...preReadingSessionTargets, ...continuity]
  const preReadingTargets = [...preReadingOldTargets, ...preReadingRuntimeTargets]
  const preScenesOldTargets = [...preScenesSessionTargets, ...continuity]
  const preScenesTargets = [...preScenesOldTargets, ...preScenesRuntimeTargets]
  const preContentPacksOldTargets = [...preContentPacksSessionTargets, ...continuity]
  const preContentPacksTargets = [...preContentPacksOldTargets, ...preContentPacksRuntimeTargets]
  const oldTargets = [...sessionTargets, ...continuity]
  const legacySharedContentPacksTargets = [...oldTargets, ...preContentPacksRuntimeTargets, 'content-packs']
  const legacyScopedContentPacksTargets = [...oldTargets, ...preContentPacksRuntimeTargets, contentPacksRuntimePath(owner)]
  const preWorldTargets = [...oldTargets, ...runtimeTargets]
  const worldSqliteOnlyTargets = [...preWorldTargets, ...worldRuntimeWalPaths(owner)]
  const worldAtelierTargets = [
    worldAtelierCandidatesIndexPath(owner),
    ...manifest.files.filter(file => validWorldAtelierCandidatePngPath(file.path, owner)).map(file => file.path),
  ]
  const targets = [...worldSqliteOnlyTargets, ...worldAtelierTargets]
  const targetSet = new Set(targets)
  const ledgerPath = join(stage, 'transaction.json')
  let transaction: z.infer<typeof transactionSchema> | undefined
  if (existsSync(ledgerPath)) {
    transaction = transactionSchema.parse(JSON.parse(readFileSync(regular(root, ledgerPath, MAX_INDEX_BYTES), 'utf8')))
    const bases = [targets, worldSqliteOnlyTargets, preWorldTargets, legacyScopedContentPacksTargets, legacySharedContentPacksTargets, oldTargets, sessionTargets,
      preContentPacksTargets, preContentPacksOldTargets, preContentPacksSessionTargets, preScenesTargets, preScenesOldTargets,
      preScenesSessionTargets, preReadingTargets, preReadingOldTargets, preReadingSessionTargets, legacyTargets, oldSessionTargets,
      [...oldSessionTargets, ...continuity]]
    const { targets: recorded, previous } = transaction
    const members = new Set(recorded)
    const valid = bases.some(base => recorded.length >= base.length && base.every((name, i) => recorded[i] === name)
      && recorded.slice(base.length).every(name => targetSet.has(name)))
    if (!valid || members.size !== recorded.length || new Set(previous).size !== previous.length || previous.some(name => !members.has(name))) throw new BackupFailure('backup-invalid')
  }
  const move = (from: string, to: string) => { inside(root, from); inside(root, to); directory(root, dirname(from)); directory(root, dirname(to)); renameSync(from, to) }
  let preparedPaths: readonly string[] = []
  const install = (names: readonly string[], recheck: boolean) => {
    const installFile = (name: string) => {
      const path = join(payload, name)
      if (recheck) {
        const file = byPath.get(name)!
        const data = readFileSync(regular(root, path, file.bytes))
        if (data.length !== file.bytes || sha256(data) !== file.sha256) throw new BackupFailure('backup-invalid')
      }
      move(path, join(root, name))
    }
    for (const name of names) {
      if (retireOnlyTargets.has(name)) continue
      if (name === journals) {
        for (const file of manifestPaths) if (file.startsWith(journals + '/')) installFile(file)
      } else if (manifestPaths.has(name)) installFile(name)
      else if (preparedPaths.includes(name) && existsSync(join(payload, name))) move(join(payload, name), join(root, name))
    }
  }
  // A historical shared target can already own the entire rollback subtree.
  // Keep later scoped preimages separate so its original contents stay intact.
  const parentTarget = (name: string) => runtimeTargets.includes(name) && transaction?.targets.includes(name.split('/')[0])
    ? name.split('/')[0] : null
  const preimage = (name: string) => join(parentTarget(name) ? join(stage, 'rollback-scoped') : rollback, name)
  const recover = () => {
    if (!transaction) return
    const previous = new Set(transaction.previous)
    const preservedParents = new Set(transaction.previous.map(parentTarget).filter(Boolean))
    for (const name of transaction.targets.slice().reverse()) {
      const parent = parentTarget(name)
      if (!previous.has(name) && preservedParents.has(name)) continue
      if (parent && previous.has(parent)) continue // Restoring its preimage also restores this child.
      const current = join(root, name); const old = preimage(name)
      if (previous.has(name) && existsSync(old)) { if (existsSync(current)) move(current, join(failed, name)); move(old, current) }
      else if (!previous.has(name) && existsSync(current) && (name === journals || !existsSync(join(payload, name)))) move(current, join(failed, name))
    }
    writeJson(ledgerPath, { ...transaction, phase: 'rolled-back' }); transaction.phase = 'rolled-back'
  }
  const worldSqliteRelative = worldRuntimeSqlitePath(owner)
  const liveWorldEpochBeforeRestore = readWorldSqliteEpoch(join(root, worldSqliteRelative))
  const stagedWorldEpoch = manifestPaths.has(worldSqliteRelative) ? readWorldSqliteEpoch(join(payload, worldSqliteRelative)) : 0
  let success = transaction?.phase === 'committed'
  try {
    if (transaction?.phase === 'applying') { recover(); throw new BackupFailure('restore-failed') }
    if (transaction?.phase === 'rolled-back') throw new BackupFailure('restore-failed')
    if (!success) {
      requireRestoreSpace(root, manifest, false)
      for (const file of manifest.files) {
        const data = readFileSync(regular(root, join(payload, file.path), file.bytes))
        if (data.length !== file.bytes || sha256(data) !== file.sha256) throw new BackupFailure('backup-invalid')
      }
      for (const name of DATABASES) if (manifestPaths.has(name)) {
        checkDatabase(join(payload, name), name, owner)
        if (existsSync(join(root, name))) mergeOtherOwners(join(payload, name), regular(root, join(root, name), 128 * 1024 * 1024), name, owner)
      }
      preparedPaths = await prepareContinuityRestore({ root, stage, payload, manifest, clock, restoreId: pending.restoreId, openDatabase })
      const previous = targets.filter((name) => existsSync(join(root, name)))
      for (const name of previous) if (lstatSync(join(root, name)).isSymbolicLink()) throw new BackupFailure('backup-invalid')
      if (previous.includes('dsh-sessions.json')) regular(root, join(root, 'dsh-sessions.json'), 1024 * 1024)
      transaction = { phase: 'applying', targets, previous }; writeJson(ledgerPath, transaction)
      for (const name of previous) move(join(root, name), preimage(name))
      install(targets, false)
      writeJson(ledgerPath, { ...transaction, phase: 'committed' }); transaction.phase = 'committed'; success = true
    }
    const recorded = new Set(transaction?.targets)
    const added = targets.filter(name => !recorded.has(name))
    if (success && transaction && added.length) {
      if (added.some(name => continuity.includes(name))) {
        if (manifest.continuity) throw new BackupFailure('backup-invalid')
        preparedPaths = await prepareContinuityRestore({ root, stage, payload, manifest, clock, restoreId: pending.restoreId, openDatabase })
      }
      const previous = added.filter(name => existsSync(join(root, name)))
      for (const name of previous) {
        const path = join(root, name), stat = lstatSync(path)
        if (stat.isSymbolicLink() || runtimeTargets.includes(name) && !stat.isDirectory()) throw new BackupFailure('backup-invalid')
        if (name === 'dsh-sessions.json') regular(root, path, 1024 * 1024)
        if (historyTargets.includes(name)) regular(root, path, 64 * 1024 * 1024)
      }
      const nextTargets = [...transaction.targets, ...added]
      transaction = { phase: 'applying', targets: nextTargets, previous: [...transaction.previous, ...previous] }; writeJson(ledgerPath, transaction)
      for (const name of previous) move(join(root, name), preimage(name))
      install(added, true)
      writeJson(ledgerPath, { ...transaction, phase: 'committed' }); transaction.phase = 'committed'
    }
  } catch { if (transaction?.phase === 'applying') { recover(); success = false } else if (success) throw new BackupFailure('restore-failed') }
  // Finish an already-committed pre-1.2 transaction too. Failure here must block startup, never reconnect
  // old members to the restored book; the pending receipt allows a later retry without repeating the restore.
  const sessions = join(root, 'dsh-sessions.json')
  if (success && existsSync(sessions)) { regular(root, sessions, 1024 * 1024); move(sessions, join(rollback, 'dsh-sessions.json')) }
  if (success) {
    directory(root, join(root, retiredLegacyRuntimePath(owner)))
    if (liveWorldEpochBeforeRestore > 0 || stagedWorldEpoch > 0) {
      recordRestoredWorldMinEpoch(root, owner, Math.max(liveWorldEpochBeforeRestore, stagedWorldEpoch) + 1)
    }
  }
  const receipt: RestoreReceipt = { status: success ? 'restored' : 'failed', restoreId: pending.restoreId, safetyBackupId: pending.safetyBackupId, restoredAtMs: clock.nowMs(), manifest }
  writeJson(join(root, '.restore-receipt.json'), receipt); regular(root, pendingPath, 2048); unlinkSync(pendingPath)
  return receipt
}
export async function applyPendingRestore(root: string, owner: SaveManifest['owner'], source: SaveManifest['source'], clock: Clock, openDatabase?: OpenRestoreDatabase): Promise<RestoreReceipt | null> {
  try { return await applyPendingRestoreUnchecked(root, owner, source, clock, openDatabase) }
  catch {
    // If rollback itself was interrupted, keep the pending transaction for a safe retry. Never open a mixed data set.
    const activePending = join(root, '.restore-pending.json')
    if (existsSync(activePending)) {
      const parsed = pendingSchema.safeParse(JSON.parse(readFileSync(regular(root, activePending, 2048), 'utf8')))
      if (parsed.success) {
        const ledger = join(root, '.backup-staging', parsed.data.restoreId, 'transaction.json')
        if (existsSync(ledger)) {
          const phase = transactionSchema.parse(JSON.parse(readFileSync(regular(root, ledger, MAX_INDEX_BYTES), 'utf8'))).phase
          if (phase === 'applying' || phase === 'committed') throw new BackupFailure('restore-failed')
        }
      }
    }
    // A rejected pending plan must not trap the application in a restart loop. Preserve data and the rejected material.
    const pendingPath = join(root, '.restore-pending.json')
    if (existsSync(pendingPath)) {
      const rejected = directory(root, join(root, '.backup-staging', 'rejected'))
      regular(root, pendingPath, 2048); renameSync(pendingPath, join(rejected, 'pending-' + clock.nowMs() + '.json'))
    }
    writeJson(join(root, '.restore-error.json'), { code: 'restore-failed' }); return null
  }
}
