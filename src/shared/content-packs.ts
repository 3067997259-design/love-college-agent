import { z } from 'zod'

/** Safe hash-addressed protocol URL for verified content pack media served by main. */
export const CONTENT_MEDIA_URL_PATTERN = /^lca-media:\/\/content\/([a-f0-9]{64})$/
export const contentMediaUrlSchema = z.string().regex(CONTENT_MEDIA_URL_PATTERN)

export function toContentMediaUrl(sha256: string): string {
  if (!/^[a-f0-9]{64}$/.test(sha256)) throw new Error('INVALID_CONTENT_MEDIA_HASH')
  return `lca-media://content/${sha256}`
}

export function parseContentMediaHash(url: string): string | null {
  const match = CONTENT_MEDIA_URL_PATTERN.exec(url)
  return match ? match[1] : null
}

export const CONTENT_PACK_MAX_TOTAL_BYTES = 64 * 1024 * 1024
export const CONTENT_PACK_MAX_RASTER_BYTES = 16 * 1024 * 1024
export const CONTENT_PACK_MAX_VIDEO_BYTES = 12 * 1024 * 1024
export const CONTENT_PACK_MAX_DIMENSION = 4096
export const CONTENT_PACK_MAX_FILES = 256

export const CONTENT_PACK_RASTER_MIMES = ['image/png', 'image/webp'] as const
export const CONTENT_PACK_VIDEO_MIMES = ['video/webm'] as const
export const CONTENT_PACK_ALLOWED_MIMES = [...CONTENT_PACK_RASTER_MIMES, ...CONTENT_PACK_VIDEO_MIMES] as const

export type ContentPackRasterMime = typeof CONTENT_PACK_RASTER_MIMES[number]
export type ContentPackVideoMime = typeof CONTENT_PACK_VIDEO_MIMES[number]
export type ContentPackAssetMime = typeof CONTENT_PACK_ALLOWED_MIMES[number]

export const contentPackRasterMimeSchema = z.enum(CONTENT_PACK_RASTER_MIMES)
export const contentPackVideoMimeSchema = z.enum(CONTENT_PACK_VIDEO_MIMES)
export const contentPackAssetMimeSchema = z.enum(CONTENT_PACK_ALLOWED_MIMES)

export const CONTENT_PACK_HOST_API = { major: 1, minor: 1 } as const
export const contentPackHostApiSchema = z.strictObject({
  major: z.literal(1),
  minimumMinor: z.union([z.literal(0), z.literal(1)]),
})
export type ContentPackHostApi = z.infer<typeof contentPackHostApiSchema>

const hasControlChars = (value: string) =>
  [...value].some((char) => char.charCodeAt(0) <= 31 || char.charCodeAt(0) === 127)

const packIdSchema = z.string().regex(/^[a-z][a-z0-9.-]{0,63}$/)
const placeIdSchema = z.string().regex(/^[a-z][a-z0-9.-]{0,191}$/)
const souvenirIdSchema = z.string().regex(/^[a-z][a-z0-9.-]{0,255}$/)
const semverSchema = z.string().regex(/^\d+\.\d+\.\d+$/)
const hash64Schema = z.string().regex(/^[a-f0-9]{64}$/)
const itemIdSchema = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.:@/-]{0,199}$/)
const timeSchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)
const labelSchema = z.string().min(1).max(160).refine((value) => !hasControlChars(value))
const descriptionTextSchema = z.string().trim().min(1).max(240).refine((value) => !hasControlChars(value))
const relativeFileSchema = z.string().min(1).max(160).refine((value) =>
  !value.includes('\\') && !value.startsWith('/') && !value.includes(':')
  && !hasControlChars(value)
  && value.split('/').every((part) => part !== '..' && part !== '.' && part !== ''))

export const contentPackDependencySchema = z.strictObject({
  id: packIdSchema,
  version: z.string().regex(/^(?:\^|~)?\d+\.\d+\.\d+$/),
})
export type ContentPackDependency = z.infer<typeof contentPackDependencySchema>

/**
 * Policy declared in manifest for what happens to historical media after uninstall or .lca-save export.
 * Allowing private-save export requires retaining verified media hashes on removal.
 */
export const contentPackRetentionSchema = z.strictObject({
  historicalAssets: z.enum(['retain-verified-media', 'text-only']),
  allowSaveExport: z.boolean(),
  license: z.string().trim().min(1).max(120).refine((value) => !hasControlChars(value)).optional(),
}).refine(
  (value) => !value.allowSaveExport || value.historicalAssets === 'retain-verified-media',
  'save-export-requires-retained-media',
)
export type ContentPackRetention = z.infer<typeof contentPackRetentionSchema>

export const resolvedContentPackRetentionSchema = z.strictObject({
  historicalAssets: z.enum(['retain-verified-media', 'text-only']),
  allowSaveExport: z.boolean(),
  license: z.string().min(1).max(120).nullable(),
})
export type ResolvedContentPackRetention = z.infer<typeof resolvedContentPackRetentionSchema>

export function resolveContentPackRetention(retention?: ContentPackRetention): ResolvedContentPackRetention {
  if (!retention) return { historicalAssets: 'text-only', allowSaveExport: false, license: null }
  return {
    historicalAssets: retention.historicalAssets,
    allowSaveExport: retention.allowSaveExport,
    license: retention.license ?? null,
  }
}

export const CONTENT_PACK_STATES = [
  'staged-approval',
  'installed-disabled',
  'active',
  'failed',
  'removing',
] as const
export type ContentPackState = typeof CONTENT_PACK_STATES[number]

export const CONTENT_PACK_ERROR_CODES = [
  'invalid-manifest',
  'invalid-file-path',
  'symlink-or-link-escape',
  'code-content',
  'prohibited-gif-format',
  'undeclared-pack-file',
  'missing-pack-file',
  'reserved-pack-namespace',
  'builtin-assets-not-allowed',
  'permission-denied',
  'incompatible-host-api',
  'duplicate-pack',
  'duplicate-place',
  'duplicate-souvenir',
  'duplicate-asset',
  'pack-too-large',
  'asset-too-large',
  'unsupported-asset-mime',
  'asset-dimension-invalid',
  'asset-hash-mismatch',
  'artifact-integrity-mismatch',
  'invalid-place-content',
  'invalid-scene-layout',
  'invalid-animation',
  'dependency-missing',
  'dependency-cycle',
  'dependency-version-mismatch',
  'version-conflict',
  'downgrade-rejected',
  'active-pack-busy',
  'approval-rejected',
  'pack-not-found',
  'unavailable',
] as const
export type ContentPackErrorCode = typeof CONTENT_PACK_ERROR_CODES[number]
export const contentPackErrorCodeSchema = z.enum(CONTENT_PACK_ERROR_CODES)

export const contentPackFileDigestSchema = z.strictObject({
  path: relativeFileSchema,
  sha256: hash64Schema,
  bytes: z.number().int().nonnegative().max(CONTENT_PACK_MAX_TOTAL_BYTES),
})
export type ContentPackFileDigest = z.infer<typeof contentPackFileDigestSchema>

export const contentPackFingerprintSchema = z.strictObject({
  algorithm: z.literal('sha256'),
  archiveDigest: hash64Schema,
  totalBytes: z.number().int().nonnegative().max(CONTENT_PACK_MAX_TOTAL_BYTES),
  files: z.array(contentPackFileDigestSchema).min(1).max(CONTENT_PACK_MAX_FILES),
})
export type ContentPackFingerprint = z.infer<typeof contentPackFingerprintSchema>

export const contentPackCachedVersionSchema = z.strictObject({
  version: semverSchema,
  instanceId: itemIdSchema,
  generation: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  archiveDigest: hash64Schema,
  approvedAtMs: timeSchema,
  fileCount: z.number().int().min(1).max(CONTENT_PACK_MAX_FILES),
  totalBytes: z.number().int().nonnegative().max(CONTENT_PACK_MAX_TOTAL_BYTES),
  retention: resolvedContentPackRetentionSchema,
})
export type ContentPackCachedVersion = z.infer<typeof contentPackCachedVersionSchema>

export const contentPackCachedVersionSummarySchema = z.strictObject({
  version: semverSchema,
  approvedAtMs: timeSchema,
})

/** Safe renderer projection for an installed content pack. Never exposes filesystem paths. */
export const contentPackItemViewSchema = z.strictObject({
  id: packIdSchema,
  name: labelSchema,
  description: descriptionTextSchema.nullable(),
  status: z.enum(['installed-disabled', 'active', 'failed', 'removing']),
  activeVersion: semverSchema.nullable(),
  enabledIntent: z.boolean(),
  cachedVersions: z.array(contentPackCachedVersionSummarySchema).max(32),
  placeIds: z.array(placeIdSchema).max(32),
  souvenirIds: z.array(souvenirIdSchema).max(64),
  retention: resolvedContentPackRetentionSchema,
  archiveDigest: hash64Schema,
  fileCount: z.number().int().min(1).max(CONTENT_PACK_MAX_FILES),
  totalBytes: z.number().int().nonnegative().max(CONTENT_PACK_MAX_TOTAL_BYTES),
  lastError: contentPackErrorCodeSchema.nullable(),
  updatedAtMs: timeSchema,
})
export type ContentPackItemView = z.infer<typeof contentPackItemViewSchema>

export const contentPackPendingProposalSchema = z.strictObject({
  stageId: itemIdSchema,
  packId: packIdSchema,
  name: labelSchema,
  version: semverSchema,
  previousVersion: semverSchema.nullable(),
  action: z.enum(['install', 'upgrade']),
  archiveDigest: hash64Schema,
  fileCount: z.number().int().min(1).max(CONTENT_PACK_MAX_FILES),
  totalBytes: z.number().int().nonnegative().max(CONTENT_PACK_MAX_TOTAL_BYTES),
  placeIds: z.array(placeIdSchema).max(32),
  retention: resolvedContentPackRetentionSchema,
  createdAtMs: timeSchema,
})
export type ContentPackPendingProposalView = z.infer<typeof contentPackPendingProposalSchema>

/** Read-only summary of historical outings/souvenirs whose originating pack is not currently installed. */
export const missingContentPackViewSchema = z.strictObject({
  packId: packIdSchema,
  lastKnownVersion: semverSchema,
  placeLabels: z.array(labelSchema).max(32),
  outingCount: z.number().int().nonnegative(),
  souvenirCount: z.number().int().nonnegative(),
  retainedMediaCount: z.number().int().nonnegative(),
  historicalFallback: z.enum(['retained-media', 'text-tombstone']),
})
export type MissingContentPackView = z.infer<typeof missingContentPackViewSchema>

export const contentPackReceiptSchema = z.strictObject({
  action: z.enum(['install', 'upgrade', 'enable', 'disable', 'remove', 'cancel']),
  packId: packIdSchema.nullable(),
  status: z.enum(['ok', 'rejected', 'cancelled']),
  error: contentPackErrorCodeSchema.nullable(),
  atMs: timeSchema,
})
export type ContentPackReceiptView = z.infer<typeof contentPackReceiptSchema>

export const contentPacksViewSchema = z.strictObject({
  busy: z.boolean(),
  items: z.array(contentPackItemViewSchema).max(64),
  pendingProposal: contentPackPendingProposalSchema.nullable(),
  missingPacks: z.array(missingContentPackViewSchema).max(64),
  lastReceipt: contentPackReceiptSchema.nullable(),
})
export type ContentPacksView = z.infer<typeof contentPacksViewSchema>

export const contentPackCommandSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('content.pack.install') }),
  z.strictObject({ type: z.literal('content.pack.approve'), stageId: itemIdSchema, archiveDigest: hash64Schema }),
  z.strictObject({ type: z.literal('content.pack.enable'), packId: packIdSchema, version: semverSchema.optional() }),
  z.strictObject({ type: z.literal('content.pack.disable'), packId: packIdSchema }),
  z.strictObject({ type: z.literal('content.pack.remove'), packId: packIdSchema }),
  z.strictObject({ type: z.literal('content.pack.cancel'), stageId: itemIdSchema.optional() }),
  z.strictObject({ type: z.literal('content.pack.dismiss') }),
])
export type ContentPackCommand = z.infer<typeof contentPackCommandSchema>

const parseSemverParts = (version: string): [number, number, number] => {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version)
  if (!match) throw new Error(`INVALID_SEMVER:${version}`)
  return [Number(match[1]), Number(match[2]), Number(match[3])]
}

export function comparePackSemver(a: string, b: string): -1 | 0 | 1 {
  const pa = parseSemverParts(a)
  const pb = parseSemverParts(b)
  for (let i = 0; i < 3; i++) {
    if (pa[i] < pb[i]) return -1
    if (pa[i] > pb[i]) return 1
  }
  return 0
}

export function satisfiesPackDependency(version: string, range: string): boolean {
  const match = /^(\^|~)?(\d+\.\d+\.\d+)$/.exec(range)
  if (!match) return false
  const [, op, target] = match
  if (!op) return comparePackSemver(version, target) === 0
  if (comparePackSemver(version, target) < 0) return false
  const [major, minor, patch] = parseSemverParts(version)
  const [reqMajor, reqMinor, reqPatch] = parseSemverParts(target)
  if (op === '~') return major === reqMajor && minor === reqMinor
  if (reqMajor === 0) {
    if (reqMinor === 0) return major === 0 && minor === 0 && patch === reqPatch
    return major === 0 && minor === reqMinor
  }
  return major === reqMajor
}

const PROHIBITED_CODE_EXT_RE = /\.(?:js|cjs|mjs|ts|tsx|jsx|wasm|node|py|pyw|sh|bash|zsh|ps1|psm1|psd1|bat|cmd|vbs|vbe|wsf|wsh|exe|dll|so|dylib|msi|com|scr|pif|cpl|jar|html|htm|xhtml|svg)$/i

export function isProhibitedPackCodePath(relPath: string): boolean {
  return PROHIBITED_CODE_EXT_RE.test(relPath.trim())
}

export function isGifPackPath(relPath: string): boolean {
  return /\.gif$/i.test(relPath.trim())
}

export function mimeForPackAssetPath(relPath: string): ContentPackAssetMime | null {
  const lower = relPath.trim().toLowerCase()
  if (lower.endsWith('.png')) return 'image/png'
  if (lower.endsWith('.webp')) return 'image/webp'
  if (lower.endsWith('.webm')) return 'video/webm'
  return null
}

export function isSafePackRelativePath(relPath: string): boolean {
  return relativeFileSchema.safeParse(relPath).success
}
