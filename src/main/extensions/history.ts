import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { artifactDescriptorSchema, type ArtifactDescriptor } from '../../shared/artifact-providers'
import { extensionIdSchema, extensionTimeSchema } from '../../shared/extension-contract'
import { extensionRecordSchema, type ExtensionRecordsView } from '../../shared/extension-records'
import type { ExtensionPortsView } from '../../shared/extension-ports'
import { AsyncLocalStorage } from 'node:async_hooks'
import { BackupFailure, MAX_UNPACKED_BYTES } from '../backup/schema'
import { regular } from '../backup/paths'
import { managedArtifactsRuntimePath, offerForStoredArtifact, validateArtifactBytes } from '../artifacts/managed-store'

// Existing main-process callbacks wrap the exporters without forwarding arguments.
export const historyExportBudget = new AsyncLocalStorage<number>()
export interface HistoryOwner { userId: string; characterId: string }
const ownerSchema = z.strictObject({ userId: z.string().min(1).max(128), characterId: z.string().min(1).max(128) })
const digest = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex')
const ownerHash = (owner: HistoryOwner) => digest(JSON.stringify([owner.userId, owner.characterId]))
export const extensionPortsRuntimePath = (owner: HistoryOwner) => 'extension-ports/' + ownerHash(owner)
export { managedArtifactsRuntimePath }
// Survives removal of the live directories so a restart cannot re-import pre-restore authority.
export const retiredLegacyRuntimePath = (owner: HistoryOwner) => 'runtime-resources/retired-legacy/' + ownerHash(owner)
export const historyPath = (owner: HistoryOwner) => 'extension-history/' + ownerHash(owner) + '.json'
const blobPath = (hash: string) => 'extension-history/blobs/' + hash + '.blob'
export const validExtensionHistoryPath = (path: string, owner: HistoryOwner) => path === historyPath(owner) || /^extension-history\/blobs\/[a-f0-9]{64}\.blob$/.test(path)
const distinct = (values: string[]) => new Set(values).size === values.length
const collectionSchema = z.strictObject({
  id: extensionIdSchema, title: z.string().min(1).max(160), asOfMs: extensionTimeSchema, complete: z.boolean(), summary: z.string().min(1).max(32000),
  items: z.array(extensionRecordSchema).max(1024).refine(items => distinct(items.map(item => item.id))),
})
/** Deliberately excludes executable bindings/configuration, leases, grants,
 * pending choices, events, model inputs, operations and provider task queues. */
export const extensionHistorySchema = z.strictObject({
  version: z.literal(1), owner: ownerSchema,
  collections: z.array(collectionSchema).max(64).refine(rows => distinct(rows.map(row => row.id))),
  artifacts: z.array(z.strictObject({ descriptor: artifactDescriptorSchema, hidden: z.boolean() })).max(4096)
    .refine(rows => distinct(rows.map(row => row.descriptor.ref.id))),
})
export type ExtensionHistory = z.infer<typeof extensionHistorySchema>
const empty = (owner: HistoryOwner): ExtensionHistory => ({ version: 1, owner, collections: [], artifacts: [] })
export const sameHistoryOwner = (a: HistoryOwner, b: HistoryOwner) => a.userId === b.userId && a.characterId === b.characterId
const checked = (bytes: Buffer, owner: HistoryOwner) => {
  if (bytes.length > 16 * 1024 * 1024) throw new Error('EXTENSION_HISTORY_LIMIT')
  const value = extensionHistorySchema.parse(JSON.parse(bytes.toString('utf8')))
  if (!sameHistoryOwner(value.owner, owner) || value.artifacts.some(row => !sameHistoryOwner(row.descriptor.scope.owner, owner))) throw new Error('EXTENSION_HISTORY_SCOPE')
  return value
}
export function readExtensionHistory(root: string, owner: HistoryOwner): ExtensionHistory {
  const path = join(root, historyPath(owner))
  return existsSync(path) ? checked(readFileSync(regular(root, path, 16 * 1024 * 1024)), owner) : empty(owner)
}
export function historyCollections(history: ExtensionHistory): ExtensionRecordsView[] {
  return history.collections.map(collection => ({ bindingId: 'archive', available: false, snapshot: { ...collection,
    cursor: 'archive.' + collection.id, previousCursor: null, health: 'stale', tombstones: [] } }))
}
const validateBytes = (descriptor: ArtifactDescriptor, bytes: Buffer) => validateArtifactBytes(offerForStoredArtifact(descriptor), bytes)
export function readHistoryArtifact(root: string, descriptor: ArtifactDescriptor): Buffer {
  const bytes = readFileSync(regular(root, join(root, blobPath(descriptor.ref.sha256)), 64 * 1024 * 1024))
  validateBytes(descriptor, bytes); return bytes
}

/** Capture only current safe views plus immutable owned files. The backend and
 * service mappings are not opened, copied, initialized or downgraded here. */
export function exportExtensionHistory(root: string, owner: HistoryOwner, ports: ExtensionPortsView | undefined,
  artifacts: ExtensionHistory['artifacts'], maxBytes = historyExportBudget.getStore() ?? MAX_UNPACKED_BYTES): Map<string, Buffer> {
  const collections = new Map<string, ExtensionHistory['collections'][number]>()
  for (const entry of ports?.records ?? []) {
    const id = entry.bindingId === 'archive' ? entry.snapshot.id : digest(JSON.stringify(['records', entry.bindingId, entry.snapshot.id]))
    const { title, asOfMs, complete, summary, items } = entry.snapshot
    collections.set(id, { id, title, asOfMs, complete, summary, items })
  }
  for (const entry of ports?.schedules ?? []) {
    const id = digest(JSON.stringify(['schedules', entry.bindingId]))
    collections.set(id, { id, title: '日程历史', asOfMs: entry.snapshot.asOfMs, complete: entry.snapshot.complete,
      summary: '存档时的日程记录。恢复后只供阅读；重新连接并核对后才能关联新的专注。',
      items: entry.snapshot.items.map(item => ({ id: item.id, version: item.version, source: item.source, title: item.title, category: '日程',
        status: { label: ({ proposed: '待确认', confirmed: '已确认', completed: '已完成', cancelled: '已取消', superseded: '已被替换' })[item.state], tone: 'muted' },
        fields: [{ label: '时间', value: item.time.kind === 'unknown' ? '时间待定' : item.time.kind === 'deadline'
          ? new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short', timeZone: item.time.timeZone }).format(item.time.atMs) + ' · ' + item.time.timeZone
          : new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short', timeZone: item.time.timeZone }).formatRange(item.time.startsAtMs, item.time.endsAtMs) + ' · ' + item.time.timeZone }], originalIds: [] })) })
  }
  const value = extensionHistorySchema.parse({ version: 1, owner, collections: [...collections.values()], artifacts })
  const bytes = Buffer.from(JSON.stringify(value)); checked(bytes, owner)
  let remaining = maxBytes - bytes.length
  if (remaining < 0) throw new BackupFailure('file-too-large')
  const files = new Map<string, Buffer>([[historyPath(owner), bytes]])
  for (const { descriptor } of value.artifacts) {
    const name = blobPath(descriptor.ref.sha256)
    if (files.has(name)) continue
    if (descriptor.bytes > remaining) throw new BackupFailure('file-too-large')
    remaining -= descriptor.bytes
    const scoped = join(root, managedArtifactsRuntimePath(owner), 'blobs', descriptor.ref.sha256 + '.blob')
    const path = existsSync(scoped) ? scoped : join(root, 'managed-artifacts', 'blobs', descriptor.ref.sha256 + '.blob')
    const source = existsSync(path) ? path : join(root, name)
    const content = readFileSync(regular(root, source, Math.min(descriptor.bytes, 64 * 1024 * 1024)))
    validateBytes(descriptor, content); files.set(name, content)
  }
  return files
}
export function inspectExtensionHistory(files: Map<string, Buffer>, owner: HistoryOwner): ExtensionHistory {
  const bytes = files.get(historyPath(owner)), value = bytes ? checked(bytes, owner) : empty(owner)
  const expected = new Set([...(bytes ? [historyPath(owner)] : []), ...value.artifacts.map(row => blobPath(row.descriptor.ref.sha256))])
  if ([...files.keys()].some(path => path.startsWith('extension-history/') && !expected.has(path))) throw new Error('EXTENSION_HISTORY_EXTRA')
  for (const { descriptor } of value.artifacts) { const content = files.get(blobPath(descriptor.ref.sha256)); if (!content) throw new Error('EXTENSION_HISTORY_MISSING'); validateBytes(descriptor, content) }
  return value
}
