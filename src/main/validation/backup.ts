import { replayLife } from '../life/ledger'
import { worldLifeStateSchema } from '../../shared/world-schema'
import Database from 'better-sqlite3'
import JSZip from 'jszip'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { createManualClock } from '../clock'
import { openSessionStore } from '../store/session'
import { openMemoryRepository } from '../memory/repository'
import { openEvidenceVault } from '../mail/evidence-vault'
import { openDocumentVault } from '../documents/vault'
import { exportPrivateSave, stagePrivateSave, validatePrivateSave } from '../backup/archive'
import { applyPendingRestore, queueRestore } from '../backup/restore'
import { journalLocation } from '../journal/file'
import { createDesk } from '../legacy-flow/desk'
import { appliedDeskChanges } from '../legacy-flow/changes'
import { createLife } from '../life/service'
import { createScheduler } from '../scheduler'
import type { AppCommand } from '../../shared'
import { createAcquiringWorld } from './world-fixture'
import { probeExtensionHistoryBackup } from './extension-history'

export async function probeBackup(root: string) {
  const clock = createManualClock(0); clock.advanceBy(clock.parse('2026-10-16T20:00:00+08:00'))
  const owner = { userId: 'local-user', characterId: 'default-character' }
  const store = openSessionStore(root, owner, clock); const memory = openMemoryRepository(root, store); const evidence = openEvidenceVault(root, owner); const documents = openDocumentVault(root, owner)
  let stage = 0
  try {
    const scheduler = createScheduler(clock)
    const life = createLife({ store, clock, scheduler, world: createAcquiringWorld(), working: () => false, changed: () => {}, emit: () => {} })
    const send = (body: Record<string, unknown>) => life.dispatch({ ...body, protocolVersion: 1, epoch: 'probe', requestId: 'probe' } as AppCommand)
    try {
      if (send({ type: 'life.propose', place: 'coast' }) || send({ type: 'life.depart', outingId: life.view().outings[0].id })) throw new Error('SAVE_LIFE_FIXTURE_FAILED')
      clock.advanceBy(60 * 60000); life.reconcile()
    } finally { life.close(); scheduler.dispose() }
    const savedLife = life.view()
    if (savedLife.outings.length !== 1 || savedLife.items.length !== 1 || !savedLife.items[0].instance || !savedLife.outings[0].visit?.events.length || savedLife.items[0].source.packId !== 'lca.place.coast') throw new Error('SAVE_EMPTY_LIFE_FIXTURE')
    const desk = createDesk(join(root, 'desk'))
    // Desk history as the retired heart flow left it (each change names its flow): an applied write and a failed one.
    const flowId = randomUUID()
    const change = (path: string, after: string, status: 'applied' | 'failed') => {
      const id = randomUUID(); store.append({ type: 'desk/change', id, flowId, path, before: null, after, pending: true })
      if (status === 'applied') desk.write(path, after)
      store.append({ type: 'desk/settled', id, status })
    }
    change('saved.txt', '字'.repeat(21_333) + 'x', 'applied'); change('failed.txt', 'NEVER_WRITTEN', 'failed')
    store.append({ type: 'user/message', id: 'saved-message', text: 'SYNTHETIC_SAVED_EXPERIENCE', requestId: 'saved-message', commandHash: 'probe' })
    const sourceRef = documents.put(new Uint8Array(Buffer.from('SYNTHETIC_PRIVATE_DOCUMENT')), 'text')
    const privateRef = evidence.put('synthetic', { uidValidity: '1', uid: 1, senderAddress: 'fixture@example.invalid', senderName: 'SYNTHETIC_SENDER', subject: 'SYNTHETIC_SUBJECT', body: 'RAW_ONLY_SAVED_MAIL', sentAtMs: clock.nowMs(), receivedAtMs: clock.nowMs() }, [])
    mkdirSync(join(root, 'connections'), { recursive: true }); writeFileSync(join(root, 'connections/mcp.json'), 'APPLICATION_CONFIGURATION_CANARY')
    mkdirSync(join(root, 'secrets'), { recursive: true }); writeFileSync(join(root, 'secrets/providers.json'), 'APPLICATION_CREDENTIAL_CANARY')
    const otherOwner = { ...owner, userId: 'other-user' }; const otherStore = openSessionStore(root, otherOwner, clock)
    otherStore.append({ type: 'user/message', id: 'other', text: 'OTHER_USER_MUST_NOT_EXPORT', requestId: 'other', commandHash: 'probe' }); otherStore.close()
    const saved = await exportPrivateSave({ root, store, clock, source: 'fake', fileFilteringEnabled: true, credentials: ['APPLICATION_CREDENTIAL_CANARY'] }); stage = 1
    const validated = await validatePrivateSave(saved.bytes, owner, 'fake')
    if (validated.files.size !== 5 || [...validated.files.keys()].some((name) => /secrets|connections|settings|debug/.test(name))) throw new Error('SAVE_WHITELIST_FAILED')
    if ([...validated.files.values()].some((bytes) => bytes.includes(Buffer.from('OTHER_USER_MUST_NOT_EXPORT')))) throw new Error('SAVE_OTHER_OWNER_EXPORTED')
    const differentOwner = { ...owner, characterId: 'other' }
    if (!(await validatePrivateSave(saved.bytes, differentOwner, 'fake').then(() => false, () => true))) throw new Error('SAVE_SCOPE_FAILED')
    const bad = await JSZip.loadAsync(saved.bytes); bad.file('manifest.json', (await bad.file('manifest.json')!.async('string')).replace('SYNTHETIC_NEVER', 'INVALID'))
    const first = saved.manifest.files[0]; bad.file(first.path, 'tampered', { createFolders: false })
    if (!(await validatePrivateSave(await bad.generateAsync({ type: 'nodebuffer' }), owner, 'fake').then(() => false, () => true))) throw new Error('SAVE_HASH_FAILED')
    const staged = await stagePrivateSave(root, saved.bytes, owner, 'fake'); stage = 2
    store.append({ type: 'user/message', id: 'after-save', text: 'AFTER_SAVE_SHOULD_BE_REWOUND', requestId: 'after-save', commandHash: 'probe' })
    const safety = await exportPrivateSave({ root, store, clock, source: 'fake', fileFilteringEnabled: false }); writeFileSync(join(root, 'safety.lca-save'), safety.bytes)
    const otherDocuments = openDocumentVault(root, otherOwner); const otherRef = otherDocuments.put(new Uint8Array(Buffer.from('OTHER_USER_AFTER_SAVE')), 'text'); otherDocuments.close()
    memory.close(); evidence.close(); documents.close(); store.close()
    const sessionIndex = JSON.stringify({ day: [{ id: 'P6_POST_SAVE_MEMBER_ROOT', cwd: 'synthetic-project' }] })
    writeFileSync(join(root, 'dsh-sessions.json'), sessionIndex)
    const oldBytes = readFileSync(join(journalLocation(root, owner, clock).folder, '2026-10-16.jsonl'))
    queueRestore(root, staged.restoreId, safety.manifest.archiveId); clock.advanceBy(24 * 60 * 60_000)
    const applied = await applyPendingRestore(root, owner, 'fake', clock)
    if (applied?.status !== 'restored') throw new Error('SAVE_RESTORE_FAILED'); stage = 3
    if (existsSync(join(root, 'dsh-sessions.json')) || readFileSync(join(root, '.backup-staging', staged.restoreId, 'rollback', 'dsh-sessions.json'), 'utf8') !== sessionIndex) throw new Error('SAVE_DSH_INDEX_NOT_RETIRED')
    const nextStore = openSessionStore(root, owner, clock); const nextDocuments = openDocumentVault(root, owner); const nextEvidence = openEvidenceVault(root, owner)
    try {
      const restoredState = replayLife(nextStore.history!(), owner)
      if (JSON.stringify(worldLifeStateSchema.parse(restoredState)) !== JSON.stringify(worldLifeStateSchema.parse(savedLife))) throw new Error('SAVE_LIFE_RECORDS_FAILED')
      const restoredScheduler = createScheduler(clock)
      const restoredLife = createLife({ store: nextStore, clock, scheduler: restoredScheduler, restored: true, working: () => false, changed: () => {}, emit: () => {} })
      try {
        if (JSON.stringify(restoredLife.view().outings) !== JSON.stringify(savedLife.outings) || JSON.stringify(restoredLife.view().items) !== JSON.stringify(savedLife.items) || restoredLife.view().settledUntilMs !== clock.nowMs()) throw new Error('SAVE_LIFE_RESTORE_GAP_FAILED')
      } finally { restoredLife.close(); restoredScheduler.dispose() }
      const restoredDesk = createDesk(join(root, 'restored-desk'))
      for (const [path, text] of new Map(appliedDeskChanges(nextStore.history!()).map((row) => [row.path, row.after] as const))) restoredDesk.write(path, text)
      if (restoredDesk.read('saved.txt') !== '字'.repeat(21_333) + 'x' || restoredDesk.read('failed.txt') !== null || restoredDesk.read('invalid.txt') !== null) throw new Error('DESK_SNAPSHOT_RESTORE_FAILED')
      if (JSON.stringify(nextStore.history?.()).includes('AFTER_SAVE_SHOULD_BE_REWOUND') || !JSON.stringify(nextStore.history?.()).includes('SYNTHETIC_SAVED_EXPERIENCE')) throw new Error('SAVE_CHAT_FAILED')
      if (Buffer.from(nextDocuments.read(sourceRef).bytes).toString() !== 'SYNTHETIC_PRIVATE_DOCUMENT' || nextEvidence.read(privateRef, nextStore.scope).excerpt !== 'RAW_ONLY_SAVED_MAIL') throw new Error('SAVE_PRIVATE_RESTORE_FAILED')
      const oldDb = new Database(join(root, '.backup-staging', staged.restoreId, 'rollback', 'documents.sqlite'), { readonly: true }); oldDb.close()
    } finally { nextStore.close(); nextDocuments.close(); nextEvidence.close() }
    const otherRestored = openDocumentVault(root, otherOwner)
    try { if (Buffer.from(otherRestored.read(otherRef).bytes).toString() !== 'OTHER_USER_AFTER_SAVE') throw new Error('SAVE_OTHER_USER_REWOUND') } finally { otherRestored.close() }
    if (!readFileSync(join(root, '.backup-staging', staged.restoreId, 'rollback', 'journals', journalLocation(root, owner, clock).folder.split(/[\\/]/).at(-1)!, '2026-10-16.jsonl')).equals(oldBytes)) throw new Error('SAVE_ROLLBACK_LOST')
    stage = 4
    // Simulate interruption after a directory move, before commit. Next boot must roll back, never accept a partial restore.
    const interrupted = await stagePrivateSave(root, saved.bytes, owner, 'fake'); queueRestore(root, interrupted.restoreId, randomUUID())
    const relativeJournal = saved.manifest.files[0].path.split('/').slice(0, 2).join('/'); const rollback = join(interrupted.stage, 'rollback', relativeJournal)
    mkdirSync(join(rollback, '..'), { recursive: true }); renameSync(join(root, relativeJournal), rollback)
    const targets = [relativeJournal, 'projections.sqlite', 'campus.sqlite', 'documents.sqlite', 'memory.sqlite', ...['projections.sqlite', 'campus.sqlite', 'documents.sqlite', 'memory.sqlite'].flatMap((name) => [name + '-wal', name + '-shm'])]
    writeFileSync(join(interrupted.stage, 'transaction.json'), JSON.stringify({ phase: 'applying', targets, previous: targets.filter((name) => name === relativeJournal || existsSync(join(root, name))) }))
    const rejected = await applyPendingRestore(root, owner, 'fake', clock)
    if (rejected?.status !== 'failed' || !existsSync(join(root, relativeJournal))) throw new Error('SAVE_CRASH_RECOVERY_FAILED')
    // An unsafe DSH index must reject the restore before replacing the book, not silently keep old members.
    const unsafe = await stagePrivateSave(root, saved.bytes, owner, 'fake'); queueRestore(root, unsafe.restoreId, randomUUID())
    const currentJournal = readFileSync(join(root, relativeJournal, '2026-10-16.jsonl'))
    mkdirSync(join(root, 'dsh-sessions.json'))
    const unsafeResult = await applyPendingRestore(root, owner, 'fake', clock)
    if (unsafeResult?.status !== 'failed' || !readFileSync(join(root, relativeJournal, '2026-10-16.jsonl')).equals(currentJournal)) throw new Error('SAVE_UNSAFE_INDEX_PARTIAL_RESTORE')
    renameSync(join(root, 'dsh-sessions.json'), join(root, 'unsafe-index-probe-preserved'))
    const interruptedIndex = await stagePrivateSave(root, saved.bytes, owner, 'fake'); queueRestore(root, interruptedIndex.restoreId, randomUUID())
    writeFileSync(join(root, 'dsh-sessions.json'), sessionIndex)
    const indexTargets = [...targets, 'dsh-sessions.json'], indexPrevious = indexTargets.filter((name) => existsSync(join(root, name)))
    mkdirSync(join(interruptedIndex.stage, 'rollback'), { recursive: true })
    renameSync(join(root, 'dsh-sessions.json'), join(interruptedIndex.stage, 'rollback/dsh-sessions.json'))
    writeFileSync(join(interruptedIndex.stage, 'transaction.json'), JSON.stringify({ phase: 'applying', targets: indexTargets, previous: indexPrevious }))
    if ((await applyPendingRestore(root, owner, 'fake', clock))?.status !== 'failed' || readFileSync(join(root, 'dsh-sessions.json'), 'utf8') !== sessionIndex) throw new Error('SAVE_INDEX_CRASH_ROLLBACK_FAILED')
    const credentialStore = openSessionStore(root, owner, clock); const credentialVault = openDocumentVault(root, owner)
    try {
      credentialVault.put(new Uint8Array(Buffer.from('APPLICATION_CREDENTIAL_CANARY')), 'text')
      if (!(await exportPrivateSave({ root, store: credentialStore, clock, source: 'fake', fileFilteringEnabled: false, credentials: ['APPLICATION_CREDENTIAL_CANARY'] }).then(() => false, () => true))) throw new Error('SAVE_EMBEDDED_CREDENTIAL_EXPORTED')
    } finally { credentialVault.close(); credentialStore.close() }
    stage = 100
    const extensionHistory = await probeExtensionHistoryBackup(join(root, 'extension-history-probe'))
    return { ok: true, probe: 'backup', nonEmptyLifeRestored: true, lifeRestoreGapSkipped: true, sqliteBackupApi: true, privateSourcesPreserved: true, applicationSecretsExcluded: true, embeddedKnownCredentialRefused: true, manifestHashesChecked: true, scopeChecked: true, otherUserPreserved: true, actualRestore: true, preRestoreDataPreserved: true, interruptedRestoreRolledBack: true, rejectedDeskWritesNotRestored: true, multibyteDeskBoundary: true, dshSessionsRetiredTransactionally: true, unsafeSessionIndexRefusesRestore: true, interruptedSessionRetirementRolledBack: true, extensionHistory }
  } catch { return { ok: false, probe: 'backup', stage } }
  finally { try { memory.close(); evidence.close(); documents.close(); store.close() } catch { /* Probe may have closed all handles before replacement. */ } }
}
