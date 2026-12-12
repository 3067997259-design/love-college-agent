import { z } from 'zod'
import { viewSchema } from '../pomodoro/schema'
import { onboardingSchema } from '../onboarding/schema'

export const DATABASES = ['projections.sqlite', 'campus.sqlite', 'documents.sqlite', 'memory.sqlite'] as const
export const MANAGED_NAMES = ['journals', 'artifacts', ...DATABASES, ...DATABASES.flatMap((name) => [name + '-wal', name + '-shm'])] as const
export const MAX_ARCHIVE_BYTES = 128 * 1024 * 1024
export const MAX_UNPACKED_BYTES = 512 * 1024 * 1024
// Legacy ZIP limits stay independent of the bounded v3 stream.
export const BLOCK_BYTES = 4 * 1024 * 1024
export const MAX_BLOCK_STORED = BLOCK_BYTES + 64 * 1024
export const MAX_BOOK_BYTES = 4 * 1024 ** 3
export const MAX_BOOK_STORED = 2 * 1024 ** 3
export const MAX_BOOK_FILES = 16_384
export const MAX_INDEX_BYTES = 12 * 1024 ** 2
export const MAX_FILE_BYTES = 128 * 1024 ** 2

const digest = z.string().regex(/^[a-f0-9]{64}$/)
const fileSchema = z.strictObject({ path: z.string().min(1).max(240), bytes: z.number().int().nonnegative().max(MAX_FILE_BYTES), sha256: digest })
const base = z.strictObject({ kind: z.literal('lca-private-save'), archiveId: z.string().uuid(), savedAtMs: z.number().int().nonnegative(),
  owner: z.strictObject({ userId: z.string().min(1).max(128), characterId: z.string().min(1).max(128) }), source: z.enum(['real', 'fake']),
  activeDayKey: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), activeSessionId: z.string().min(1).max(128),
  pomodoro: viewSchema, pomodoroPause: z.enum(['manual', 'lights']).nullable(), fileFilteringEnabled: z.boolean(),
  onboarding: onboardingSchema.optional(),
  continuity: z.strictObject({ dataRootId: z.string().min(1).max(128), memoryCount: z.number().int().nonnegative(), workCount: z.number().int().nonnegative() }).optional(),
  counts: z.strictObject({ pageCount: z.number().int().nonnegative(), messageCount: z.number().int().nonnegative(), memoryCount: z.number().int().nonnegative(), deliveryCount: z.number().int().nonnegative() }),
})
export const zipManifestSchema = base.extend({
  formatVersion: z.union([z.literal(1), z.literal(2)]),
  files: z.array(fileSchema).min(1).max(2000),
}).refine(value => (value.formatVersion === 2) === !!value.continuity, 'Continuity metadata must match the archive version')
export const blockSchema = z.strictObject({
  group: z.string().regex(/^(?:data|\d{4}-\d{2})$/),
  bytes: z.number().int().positive().max(BLOCK_BYTES),
  stored: z.number().int().positive().max(MAX_BLOCK_STORED),
  sha256: digest,
})
export const bookManifestSchema = base.extend({
  formatVersion: z.literal(3),
  files: z.array(fileSchema).min(1).max(MAX_BOOK_FILES),
  blocks: z.array(blockSchema).min(1).max(MAX_BOOK_FILES + MAX_BOOK_BYTES / BLOCK_BYTES),
})
export const manifestSchema = z.union([bookManifestSchema, zipManifestSchema])
export type BookManifest = z.infer<typeof bookManifestSchema>
export type SaveManifest = z.infer<typeof manifestSchema>
export class BackupFailure extends Error { constructor(readonly code: 'backup-invalid' | 'backup-scope-mismatch' | 'backup-no-space' | 'export-failed' | 'restore-failed' | 'file-too-large' | 'unavailable') { super('PRIVATE_SAVE_FAILED') } }
