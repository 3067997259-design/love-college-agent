import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { AppCommand, BackupView, OnboardingView, PublicErrorCode } from '../../shared'
import type { Clock } from '../clock'
import type { SessionStore } from '../store/session'
import { BackupFailure, type SaveManifest } from './schema'
import { directory } from './paths'
import { discardStagedSave, exportArchiveFile, openArchiveFile } from './archive'
import { requireRestoreSpace } from './space'
import { dismissRestoreReceipt, queueRestore, readRestoreReceipt } from './restore'
import type { ContinuityArchive } from './continuity'

export function createBackupService(options: { root: string; store: SessionStore; clock: Clock; source: 'real' | 'fake'; fileFilteringEnabled(): boolean; credentials?: readonly string[]; onboarding?(): OnboardingView; continuity?(): Promise<ContinuityArchive>; extensionHistory?(): Map<string, Buffer>; readingHistory?(): Map<string, Buffer>; scenesHistory?(): Map<string, Buffer>; contentPackHistory?(): Map<string, Buffer>; worldSnapshot?(): Map<string, Buffer>;
  canStart(): boolean; freeze(): Promise<() => void>; chooseExport(name: string): Promise<string | null>; chooseImport(): Promise<string | null>; restart(): void; changed(): void }) {
  const receipt = readRestoreReceipt(options.root)
  let view: BackupView = existsSync(join(options.root, '.restore-error.json')) ? { status: 'failed', error: { code: 'restore-failed', retryable: true } } : receipt ? { status: receipt.status, operationId: receipt.restoreId, archiveId: receipt.manifest.archiveId, safetyBackupId: receipt.safetyBackupId,
    incoming: { ...receipt.manifest.counts, savedAtMs: receipt.manifest.savedAtMs, source: receipt.manifest.source }, ...(receipt.status === 'failed' ? { error: { code: 'restore-failed', retryable: true } } : {}) } : { status: 'idle' }
  let worker: Promise<void> | undefined; let disposed = false; let staged: { restoreId: string; manifest: SaveManifest; manifestHash: string } | undefined; let restarting = false
  const run = (status: BackupView['status'], work: () => Promise<void>) => {
    view = { status, operationId: randomUUID() }; options.changed()
    worker = work().catch((cause: unknown) => { view = { ...view, status: 'failed', error: { code: cause instanceof BackupFailure ? cause.code : 'internal', retryable: true } } }).finally(() => { worker = undefined; options.changed() })
  }
  const exportNow = (path: string | ((id: string) => string)) => exportArchiveFile({ ...options, fileFilteringEnabled: options.fileFilteringEnabled(), onboarding: options.onboarding?.() ?? options.store.projection().onboarding }, path)
  const discard = () => { if (staged && !restarting) discardStagedSave(options.root, staged); staged = undefined }
  return {
    view: () => structuredClone(view), isBusy: () => !!worker || restarting,
    dispatch: (command: AppCommand): PublicErrorCode | undefined => {
      if (disposed || worker || restarting) return 'unavailable'
      if (command.type === 'backup.cancel') { discard(); dismissRestoreReceipt(options.root); view = { status: 'idle' }; options.changed(); return }
      if (!options.canStart()) return 'unavailable'
      if (command.type === 'backup.export') {
        discard()
        run('exporting', async () => {
          const file = await options.chooseExport('Love-College-Agent-' + randomUUID().slice(0, 8) + '.lca-save')
          if (!file || disposed) { view = { status: 'idle' }; return }
          const release = await options.freeze()
          try { const result = await exportNow(file); view = { status: 'exported', capacity: result.capacity, operationId: view.operationId, archiveId: result.manifest.archiveId, exportedAtMs: result.manifest.savedAtMs } }
          finally { release() }
        }); return
      }
      if (command.type === 'backup.import' || command.type === 'backup.inspect') {
        discard()
        run('validating', async () => {
          const file = await options.chooseImport(); if (!file || disposed) { view = { status: 'idle' }; return }
          const { capacity, staged: result } = await openArchiveFile(file, options.store.scope, options.source, command.type === 'backup.import' ? options.root : undefined)
          if (!result) { view = { status: 'idle', capacity }; return }
          staged = result; view = { status: 'awaiting-confirmation', capacity, operationId: view.operationId, restoreId: result.restoreId,
            incoming: { ...result.manifest.counts, savedAtMs: result.manifest.savedAtMs, source: result.manifest.source } }
        }); return
      }
      if (command.type === 'backup.restore') {
        if (!staged || command.restoreId !== staged.restoreId || view.status !== 'awaiting-confirmation') return 'invalid-command'
        const candidate = staged
        run('restoring', async () => {
          const release = await options.freeze()
          try {
            requireRestoreSpace(options.root, candidate.manifest, false)
            const folder = directory(options.root, join(options.root, 'backups'))
            const safety = await exportNow(id => join(folder, 'pre-restore-' + id + '.lca-save'))
            requireRestoreSpace(options.root, candidate.manifest, false)
            queueRestore(options.root, candidate.restoreId, safety.manifest.archiveId, candidate.manifestHash)
            view = { status: 'restoring', operationId: view.operationId, restoreId: candidate.restoreId, safetyBackupId: safety.manifest.archiveId }; restarting = true; options.changed(); options.restart()
          } finally { if (!restarting) release() }
        }); return
      }
      return 'invalid-command'
    },
    idle: async () => { await worker }, close: async () => { disposed = true; await worker; discard() },
  }
}
export type BackupService = ReturnType<typeof createBackupService>
