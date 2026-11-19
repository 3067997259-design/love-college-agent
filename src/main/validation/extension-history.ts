import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createManualClock } from '../clock'
import { openSessionStore } from '../store/session'
import { openMemoryRepository } from '../memory/repository'
import { digest, openEvidenceVault } from '../mail/evidence-vault'
import { createCampusService } from '../campus/service'
import { createScheduler } from '../scheduler'
import { openDocumentVault } from '../documents/vault'
import { createManagedArtifactStore } from '../artifacts/managed-store'
import { extensionPortsRuntimePath, managedArtifactsRuntimePath, exportExtensionHistory, historyPath, readExtensionHistory, readHistoryArtifact } from '../extensions/history'
import { exportPrivateSave, stagePrivateSave, validatePrivateSave } from '../backup/archive'
import { applyPendingRestore, queueRestore } from '../backup/restore'
import type { ArtifactDescriptor, ArtifactOffer } from '../../shared/artifact-providers'
import type { ExtensionPortsView } from '../../shared/extension-ports'

/** Called only from the existing isolated developer backup probe. No service is
 * installed or launched, and every DB/config/file here is a synthetic fixture. */
export async function probeExtensionHistoryBackup(root: string) {
  mkdirSync(root, { recursive: true })
  const source = join(root, 'source'), target = join(root, 'restored')
  mkdirSync(source); mkdirSync(target)
  const clock = createManualClock(1794230000000), owner = { userId: 'history-fixture', characterId: 'taozi' }
  const store = openSessionStore(source, owner, clock), memory = openMemoryRepository(source, store), evidence = openEvidenceVault(source, owner), documents = openDocumentVault(source, owner)
  try {
    store.append({ type: 'user/message', id: 'saved', text: 'SYNTHETIC_NONEMPTY_HISTORY_BOOK', requestId: 'saved', commandHash: 'fixture' })
    const legacyMail = { uidValidity: '1', uid: 1, senderAddress: 'artifact-abcdef-1@student-hub.local', senderName: 'Student Hub', subject: '旧校园事项', body: 'SYNTHETIC_PRIVATE_LEGACY_SOURCE', sentAtMs: clock.nowMs(), receivedAtMs: clock.nowMs() }
    const evidenceRef = evidence.put('legacy-source', legacyMail, [])
    const ordinaryRef = evidence.put('ordinary-source', { ...legacyMail, senderName: '课程助教', senderAddress: 'ta@synthetic.local' }, [])
    if (!evidence.isLegacyCampusSource?.(evidenceRef, store.scope) || evidence.isLegacyCampusSource(ordinaryRef, store.scope)) throw new Error('LEGACY_CLASSIFICATION_FAILED')
    for (const id of ['sh:history', 'c:history']) store.append({ type: 'campus/proposed', calendarUid: id + '.original',
      candidate: { id, revision: 1, source: 'fake', createdAtMs: clock.nowMs(), kind: 'deadline', title: '旧校园事项', deadlineIso: null, plannedCompletionIso: null, status: 'candidate', sourceLabel: '旧来源', evidenceRef } })
    store.append({ type: 'mail/processed', sharedWithMain: true, sourceKey: digest('legacy-notice'), contentHash: digest(legacyMail.body), evidenceRef, result: 'notice' })
    const bytes = Buffer.from('BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:history-original-uid\r\nSEQUENCE:9\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n')
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    const offer: ArtifactOffer = { id: 'history-ics', version: 1, title: '历史校园文件', mime: 'text/calendar', bytes: bytes.length, sha256, sources: [], usage: 'deliverable', worldEffect: 'none', createdAtMs: clock.nowMs(), expiresAtMs: clock.nowMs() + 1000 }
    createManagedArtifactStore(source, undefined, owner).write(offer, bytes)
    const descriptor: ArtifactDescriptor = { ref: { id: 'original-artifact-id', sha256 }, title: offer.title, mime: offer.mime, bytes: offer.bytes, sources: [], usage: 'deliverable', worldEffect: 'none', createdAtMs: clock.nowMs(),
      scope: { owner: { ...owner, profileId: 'old-profile', dataRootId: 'old-data-root' }, worldId: null, projectId: null },
      origin: { kind: 'import', bindingId: 'old-binding', instance: { pluginId: 'synthetic', instanceId: 'instance', generation: 1 }, operationId: 'old-export' } }
    const ports: ExtensionPortsView = { revision: 1, events: [], originals: [], decisions: [], schedules: [], records: [{ bindingId: 'old-binding', available: true,
      snapshot: { id: 'campus', title: '校园记录', cursor: 'read', previousCursor: null, asOfMs: clock.nowMs(), complete: true, health: 'ready', summary: '已确认事项的历史快照。', tombstones: [],
        items: [{ id: 'undated', version: 1, source: { bindingId: 'old-binding', id: 'item', version: 1, sha256 }, title: '无日期任务', category: '任务', status: { label: '已确认', tone: 'neutral' }, fields: [{ label: '截止', value: '未提供日期' }], originalIds: [] }] } }] }
    const legacy = await exportPrivateSave({ root: source, store, clock, source: 'fake', fileFilteringEnabled: true })
    const saved = await exportPrivateSave({ root: source, store, clock, source: 'fake', fileFilteringEnabled: true,
      extensionHistory: () => exportExtensionHistory(source, owner, ports, [{ descriptor, hidden: false }]) })
    const checked = await validatePrivateSave(saved.bytes, owner, 'fake')
    if (checked.manifest.counts.deliveryCount !== 1 || !checked.files.has(historyPath(owner))) throw new Error('HISTORY_NOT_IN_SAVE')
    const backend = join(root, 'independent-backend.sqlite'), backendBytes = Buffer.from('SYNTHETIC_NEWER_BACKEND_DO_NOT_ROLL_BACK')
    writeFileSync(backend, backendBytes)
    mkdirSync(join(target, 'connections')); writeFileSync(join(target, 'connections', 'extension-services.json'), 'SYNTHETIC_LOCAL_CONFIG_KEEP')
    const staged = await stagePrivateSave(target, saved.bytes, owner, 'fake')
    queueRestore(target, staged.restoreId, randomUUID())
    if ((await applyPendingRestore(target, owner, 'fake', clock))?.status !== 'restored') throw new Error('HISTORY_RESTORE_FAILED')
    const history = readExtensionHistory(target, owner)
    if (history.collections[0]?.items[0]?.title !== '无日期任务' || history.artifacts[0]?.descriptor.ref.id !== descriptor.ref.id
      || !readHistoryArtifact(target, descriptor).equals(bytes)) throw new Error('HISTORY_RESTORE_CHANGED')
    const restored = openSessionStore(target, owner, clock)
    const restoredEvidence = openEvidenceVault(target, owner), scheduler = createScheduler(clock)
    const campus = createCampusService({ store: restored, clock, scheduler, vault: restoredEvidence, source: { source: 'fake', blocked: false, readUnseen: async () => ({ messages: [], unseenCount: 0 }) }, privacy: null, followMain: () => true, changed() {}, emit() {} })
    try {
      if (!restored.records().some(row => row.type === 'user/message' && row.text === 'SYNTHETIC_NONEMPTY_HISTORY_BOOK')) throw new Error('HISTORY_CORE_BOOK_LOST')
      if (campus.candidates().length !== 2 || campus.candidates().some(row => !row.readOnly) || campus.mainContext().length) throw new Error('LEGACY_RESTORE_WRITABLE')
      if (!restoredEvidence.read(evidenceRef, restored.scope).excerpt.includes(legacyMail.body)) throw new Error('LEGACY_ORIGINAL_LOST')
      if (campus.dispatch({ protocolVersion: 1, epoch: 'fixture', requestId: 'old-choice', type: 'candidate.confirm', candidateId: 'c:history', expectedRevision: 1 }) !== 'unavailable') throw new Error('LEGACY_RESTORE_CHOICE_ALLOWED')
    } finally { await campus.close(); scheduler.dispose(); restoredEvidence.close(); restored.close() }
    // Rewind the SAME profile after it has accumulated later live state.
    const future = Buffer.from('SYNTHETIC_T2_LIVE_AUTHORITY')
    for (const name of [extensionPortsRuntimePath(owner), managedArtifactsRuntimePath(owner)]) {
      mkdirSync(join(target, name), { recursive: true }); writeFileSync(join(target, name, 'future.fixture'), future)
    }
    const sameDirectory = await stagePrivateSave(target, saved.bytes, owner, 'fake')
    queueRestore(target, sameDirectory.restoreId, randomUUID())
    if ((await applyPendingRestore(target, owner, 'fake', clock))?.status !== 'restored') throw new Error('SAME_DIRECTORY_RESTORE_FAILED')
    for (const name of [extensionPortsRuntimePath(owner), managedArtifactsRuntimePath(owner)]) {
      if (existsSync(join(target, name)) || !readFileSync(join(sameDirectory.stage, 'rollback', name, 'future.fixture')).equals(future)) throw new Error('FUTURE_RUNTIME_NOT_RETIRED')
    }
    if (!readHistoryArtifact(target, descriptor).equals(bytes) || readExtensionHistory(target, owner).collections[0]?.items[0]?.title !== '无日期任务') throw new Error('SAME_DIRECTORY_HISTORY_LOST')
    const old = await stagePrivateSave(target, legacy.bytes, owner, 'fake')
    queueRestore(target, old.restoreId, randomUUID())
    if ((await applyPendingRestore(target, owner, 'fake', clock))?.status !== 'restored') throw new Error('LEGACY_HISTORY_RESTORE_FAILED')
    if (existsSync(join(target, historyPath(owner))) || readExtensionHistory(target, owner).collections.length) throw new Error('LATER_HISTORY_NOT_RETIRED')
    if (!readFileSync(backend).equals(backendBytes) || readFileSync(join(target, 'connections', 'extension-services.json'), 'utf8') !== 'SYNTHETIC_LOCAL_CONFIG_KEEP') throw new Error('HISTORY_TOUCHED_BACKEND_OR_CONFIG')
    if (!existsSync(join(old.stage, 'rollback', historyPath(owner)))) throw new Error('HISTORY_PRE_RESTORE_NOT_PRESERVED')
    return { nonEmptyBook: true, noPluginRequired: true, exactLocalIcs: true, backendAndConfigUntouched: true, laterHistoryRetiredReversibly: true, sameDirectoryRuntimeRetiredReversibly: true }
  } finally { memory.close(); evidence.close(); documents.close(); store.close() }
}
