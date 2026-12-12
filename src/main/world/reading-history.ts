import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { extensionHashSchema, extensionIdSchema, extensionOwnerSchema } from '../../shared/extension-contract'
import { readingBindingSchema, readingMaterialSchema, readingProgressReceiptSchema, summarizeReadingProgress, type ReadingBinding, type ReadingMaterial, type ReadingProgressReceipt } from '../../shared/world-reading'
import { worldPlaceDefinitionSchema, worldProvenanceSchema } from '../../shared/world-schema'
import type { RegisteredWorldPlace } from './registry'
import { regular } from '../backup/paths'

export interface ReadingHistoryOwner { userId: string; characterId: string }
const ownerSchema = z.strictObject({ userId: z.string().min(1).max(128), characterId: z.string().min(1).max(128) })
const digest = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex')
export const worldReadingRuntimePath = (owner: ReadingHistoryOwner) => 'world-reading/' + digest(JSON.stringify([owner.userId, owner.characterId]))
export const readingHistoryPath = (owner: ReadingHistoryOwner) => 'world-reading-history/' + digest(JSON.stringify([owner.userId, owner.characterId])) + '.json'
export const readingHistoryNotePath = (sha256: string) => 'world-reading-history/notes/' + sha256 + '.md'
export const validReadingHistoryPath = (path: string, owner: ReadingHistoryOwner) => path === readingHistoryPath(owner) || /^world-reading-history\/notes\/[a-f0-9]{64}\.md$/.test(path)

const distinct = (values: readonly string[]) => new Set(values).size === values.length
const deskNotePathSchema = z.string().regex(/^阅读笔记\/[a-f0-9]{16}\/\d{1,5}\.md$/)

export const registeredWorldPlaceSchema = z.strictObject({
  ...worldPlaceDefinitionSchema.shape,
  ...worldProvenanceSchema.shape,
})

export const readingNoteRecordSchema = z.strictObject({
  receiptId: extensionIdSchema,
  stepIndex: z.number().int().min(1).max(99_999),
  deskPath: deskNotePathSchema,
  sha256: extensionHashSchema,
  bytes: z.number().int().min(1).max(512 * 1024),
})
export type ReadingNoteRecord = z.infer<typeof readingNoteRecordSchema>

export const worldReadingHistoryEntrySchema = z.strictObject({
  binding: readingBindingSchema,
  material: readingMaterialSchema,
  placeSnapshot: registeredWorldPlaceSchema,
  receipts: z.array(readingProgressReceiptSchema).max(2048).refine(rows => distinct(rows.map(row => row.id))),
  notes: z.array(readingNoteRecordSchema).max(2048).refine(rows => distinct(rows.map(row => row.receiptId)) && distinct(rows.map(row => row.deskPath))),
}).refine(entry => {
  if (entry.material.state === 'available') return false
  const book = entry.binding.book, place = entry.placeSnapshot
  if (place.id !== book.placeId || place.worldId !== book.worldId || place.authority !== book.authority
    || place.source.packId !== book.source.packId || place.source.packVersion !== book.source.packVersion) return false
  const receiptById = new Map(entry.receipts.map(r => [r.id, r]))
  for (const note of entry.notes) {
    const receipt = receiptById.get(note.receiptId)
    if (!receipt || receipt.outputSha256 !== note.sha256) return false
  }
  try {
    summarizeReadingProgress(entry.binding, entry.material, entry.receipts)
    return true
  } catch {
    return false
  }
}, 'invalid-reading-history-entry')
export type WorldReadingHistoryEntry = z.infer<typeof worldReadingHistoryEntrySchema>

/** Deliberately excludes local file paths, original book prose and live ReadingGrants. */
export const worldReadingHistorySchema = z.strictObject({
  version: z.literal(1),
  owner: ownerSchema,
  entries: z.array(worldReadingHistoryEntrySchema).max(512).refine(rows => distinct(rows.map(row => row.binding.id))),
})
export type WorldReadingHistory = z.infer<typeof worldReadingHistorySchema>

const empty = (owner: ReadingHistoryOwner): WorldReadingHistory => ({ version: 1, owner, entries: [] })
const sameHistoryOwner = (a: ReadingHistoryOwner, b: ReadingHistoryOwner) => a.userId === b.userId && a.characterId === b.characterId
const sameFullOwner = (a: z.infer<typeof extensionOwnerSchema>, b: z.infer<typeof extensionOwnerSchema>) =>
  a.userId === b.userId && a.characterId === b.characterId && a.profileId === b.profileId && a.dataRootId === b.dataRootId

function checked(bytes: Buffer, owner: ReadingHistoryOwner): WorldReadingHistory {
  if (bytes.length > 16 * 1024 * 1024) throw new Error('READING_HISTORY_LIMIT')
  const value = worldReadingHistorySchema.parse(JSON.parse(bytes.toString('utf8')))
  if (!sameHistoryOwner(value.owner, owner)) throw new Error('READING_HISTORY_SCOPE')
  for (const entry of value.entries) {
    if (!sameHistoryOwner(entry.binding.owner, owner) || !sameFullOwner(entry.binding.owner, entry.material.owner)
      || entry.receipts.some(r => !sameFullOwner(r.owner, entry.binding.owner))) {
      throw new Error('READING_HISTORY_SCOPE')
    }
  }
  return value
}

export function readWorldReadingHistory(root: string, owner: ReadingHistoryOwner): WorldReadingHistory {
  const path = join(root, readingHistoryPath(owner))
  return existsSync(path) ? checked(readFileSync(regular(root, path, 16 * 1024 * 1024)), owner) : empty(owner)
}

export function readArchivedReadingNote(root: string, note: ReadingNoteRecord, owner: ReadingHistoryOwner): string {
  const scoped = join(root, worldReadingRuntimePath(owner), 'notes', note.sha256 + '.md')
  const livePath = existsSync(scoped) ? scoped : join(root, 'world-reading', 'notes', note.sha256 + '.md')
  const archivedPath = join(root, readingHistoryNotePath(note.sha256))
  const target = existsSync(livePath) ? livePath : archivedPath
  const bytes = readFileSync(regular(root, target, 512 * 1024))
  if (bytes.length !== note.bytes || digest(bytes) !== note.sha256) throw new Error('READING_NOTE_CORRUPT')
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
}

export interface ExportableReadingEntry {
  binding: ReadingBinding
  material: ReadingMaterial
  placeSnapshot: RegisteredWorldPlace
  receipts: readonly ReadingProgressReceipt[]
  notes: readonly ReadingNoteRecord[]
}

/** Exports safe historical bindings, receipts and verified companion notes without paths, prose or live grants. */
export function exportWorldReadingHistory(root: string, owner: ReadingHistoryOwner, entries: readonly ExportableReadingEntry[]): Map<string, Buffer> {
  if (!entries.length) return new Map()
  const normalized: WorldReadingHistoryEntry[] = entries.map(entry => ({
    binding: structuredClone(entry.binding),
    material: { ...structuredClone(entry.material), state: entry.material.state === 'revoked' ? 'revoked' : 'unavailable' },
    placeSnapshot: structuredClone(entry.placeSnapshot),
    receipts: structuredClone([...entry.receipts]),
    notes: structuredClone([...entry.notes]),
  }))
  const value = worldReadingHistorySchema.parse({ version: 1, owner, entries: normalized })
  const bytes = Buffer.from(JSON.stringify(value), 'utf8')
  checked(bytes, owner)
  const files = new Map<string, Buffer>([[readingHistoryPath(owner), bytes]])
  for (const entry of value.entries) {
    for (const note of entry.notes) {
      const name = readingHistoryNotePath(note.sha256)
      if (files.has(name)) continue
      const text = readArchivedReadingNote(root, note, owner)
      const content = Buffer.from(text, 'utf8')
      if (content.length !== note.bytes || digest(content) !== note.sha256) throw new Error('READING_NOTE_CORRUPT')
      files.set(name, content)
    }
  }
  return files
}

export function inspectWorldReadingHistory(files: Map<string, Buffer>, owner: ReadingHistoryOwner): WorldReadingHistory {
  const bytes = files.get(readingHistoryPath(owner))
  const value = bytes ? checked(bytes, owner) : empty(owner)
  const expected = new Set<string>(bytes ? [readingHistoryPath(owner)] : [])
  for (const entry of value.entries) for (const note of entry.notes) expected.add(readingHistoryNotePath(note.sha256))
  if ([...files.keys()].some(path => path.startsWith('world-reading-history/') && !expected.has(path))) {
    throw new Error('READING_HISTORY_EXTRA')
  }
  for (const entry of value.entries) {
    for (const note of entry.notes) {
      const content = files.get(readingHistoryNotePath(note.sha256))
      if (!content || content.length !== note.bytes || digest(content) !== note.sha256) throw new Error('READING_HISTORY_MISSING')
      new TextDecoder('utf-8', { fatal: true }).decode(content)
    }
  }
  return value
}
