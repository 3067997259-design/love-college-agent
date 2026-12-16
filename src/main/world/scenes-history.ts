import { readPaperCloseup } from './paper'
import { keptIllustrationSchema, MAX_ILLUSTRATIONS, type IllustrationPlate, type KeptIllustration } from '../../shared/world-illustrations'
import { isKept, verifyPlatePng } from './illustration-image'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { artifactDescriptorSchema, artifactRefSchema, type ArtifactDescriptor } from '../../shared/artifact-providers'
import { EXTENSION_ERRORS, extensionIdSchema, extensionLabelSchema, extensionTimeSchema } from '../../shared/extension-contract'
import { worldIdSchema, worldPlaceIdSchema } from '../../shared/world-schema'
import { historyExportBudget, managedArtifactsRuntimePath } from '../extensions/history'
import { BackupFailure, MAX_UNPACKED_BYTES } from '../backup/schema'
import { regular } from '../backup/paths'
import { offerForStoredArtifact, validateArtifactBytes, validatePng } from '../artifacts/managed-store'
import type { WorldScenesHistoricalVignette } from './scenes'

export interface ScenesHistoryOwner { userId: string; characterId: string }

const ownerSchema = z.strictObject({ userId: z.string().min(1).max(128), characterId: z.string().min(1).max(128) })
const digest = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex')
const distinct = (values: readonly string[]) => new Set(values).size === values.length
const sameOwner = (a: ScenesHistoryOwner, b: ScenesHistoryOwner) => a.userId === b.userId && a.characterId === b.characterId

export const worldScenesRuntimePath = (owner: ScenesHistoryOwner) => 'world-scenes/' + digest(JSON.stringify([owner.userId, owner.characterId]))
export const scenesHistoryPath = (owner: ScenesHistoryOwner) =>
  'world-scenes-history/' + digest(JSON.stringify([owner.userId, owner.characterId])) + '.json'

export const scenesHistoryBlobPath = (sha256: string) =>
  'world-scenes-history/blobs/' + sha256 + '.blob'

export const validScenesHistoryPath = (path: string, owner: ScenesHistoryOwner) =>
  path === scenesHistoryPath(owner) || /^world-scenes-history\/blobs\/[a-f0-9]{64}\.blob$/.test(path)

export const historicalVignetteSchema = z.strictObject({
  visitId: extensionIdSchema,
  worldId: worldIdSchema,
  placeId: worldPlaceIdSchema,
  dayKey: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  daypart: z.enum(['day', 'evening', 'night']),
  status: z.enum(['idle', 'ready', 'failed', 'outcome_unknown', 'static-fallback']),
  generationId: extensionIdSchema.nullable(),
  taskId: extensionIdSchema.nullable(),
  artifact: artifactRefSchema.nullable(),
  fallbackAssetKey: z.string().min(1).max(160).nullable(),
  sourceLabel: extensionLabelSchema,
  hidden: z.boolean(),
  error: z.enum(EXTENSION_ERRORS).nullable(),
  atMs: extensionTimeSchema,
})

const historicalArtifactSchema = z.strictObject({
  descriptor: artifactDescriptorSchema.refine(
    descriptor =>
      descriptor.mime === 'image/png'
      && descriptor.usage === 'illustration'
      && descriptor.worldEffect === 'none'
      && descriptor.scope.worldId !== null,
    'invalid-scene-history-artifact',
  ),
  hidden: z.boolean(),
})

/** Scoped read-only scene vignette archive. Excludes settings, secrets, paths, and live provider authority. */
export const worldScenesHistorySchema = z.strictObject({
  version: z.literal(1),
  owner: ownerSchema,
  vignettes: z.array(historicalVignetteSchema).max(4096).refine(rows => distinct(rows.map(row => row.visitId))),
  artifacts: z.array(historicalArtifactSchema).max(4096).refine(rows => distinct(rows.map(row => row.descriptor.ref.id))),
  illustrations: z.array(keptIllustrationSchema).max(MAX_ILLUSTRATIONS)
    .refine(rows => distinct(rows.map(row => row.plate.id)) && rows.every(isKept)).optional(),
})

export type WorldScenesHistory = z.infer<typeof worldScenesHistorySchema>

const empty = (owner: ScenesHistoryOwner): WorldScenesHistory => ({ version: 1, owner, vignettes: [], artifacts: [] })

const checked = (bytes: Buffer, owner: ScenesHistoryOwner): WorldScenesHistory => {
  if (bytes.length > 16 * 1024 * 1024) throw new Error('WORLD_SCENES_HISTORY_LIMIT')
  const value = worldScenesHistorySchema.parse(JSON.parse(bytes.toString('utf8')))
  if (!sameOwner(value.owner, owner) || value.artifacts.some(row => !sameOwner(row.descriptor.scope.owner, owner))) {
    throw new Error('WORLD_SCENES_HISTORY_SCOPE')
  }
  const byId = new Map(value.artifacts.map(({ descriptor }) => [descriptor.ref.id, descriptor]))
  for (const { descriptor } of value.artifacts) {
    const origin = descriptor.origin
    if (origin.kind === 'provider' && origin.sceneReceipt && (origin.sceneReceipt.imageHash !== descriptor.ref.sha256 ||
      origin.sceneReceipt.requestHash !== origin.requestHash)) throw new Error('WORLD_SCENES_RECEIPT_MISMATCH')
  }
  for (const row of value.vignettes) {
    if (!row.artifact) continue
    const descriptor = byId.get(row.artifact.id)
    if (descriptor && (descriptor.scope.worldId !== row.worldId || descriptor.ref.sha256 !== row.artifact.sha256 ||
      (descriptor.origin.kind === 'provider' && descriptor.origin.sceneReceipt && descriptor.origin.sceneReceipt.visitId !== row.visitId))) {
      throw new Error('WORLD_SCENES_VISIT_MISMATCH')
    }
  }
  return value
}

const validateBytes = (descriptor: ArtifactDescriptor, bytes: Buffer) => {
  validatePng(bytes)
  validateArtifactBytes(offerForStoredArtifact(descriptor), bytes)
  if (descriptor.origin.kind === 'provider' && descriptor.origin.sceneReceipt?.observer === 'local.paper-pixels.v1' &&
    !readPaperCloseup(bytes)) throw new Error('WORLD_SCENES_INVALID_PAPER')
}

export function hasWorldScenesHistoryArtifact(root: string, descriptor: ArtifactDescriptor): boolean {
  return existsSync(join(root, scenesHistoryBlobPath(descriptor.ref.sha256)))
}

export function readWorldScenesHistoryArtifact(root: string, descriptor: ArtifactDescriptor): Buffer {
  const bytes = readFileSync(regular(root, join(root, scenesHistoryBlobPath(descriptor.ref.sha256)), 16 * 1024 * 1024))
  validateBytes(descriptor, bytes)
  return bytes
}

export function readHistoricalPlate(root: string, plate: IllustrationPlate): Buffer {
  return verifyPlatePng(plate, readFileSync(regular(root, join(root, scenesHistoryBlobPath(plate.sha256)), plate.bytes)))
}

export function readWorldScenesHistory(root: string, owner: ScenesHistoryOwner): WorldScenesHistory {
  const path = join(root, scenesHistoryPath(owner))
  return existsSync(path) ? checked(readFileSync(regular(root, path, 16 * 1024 * 1024)), owner) : empty(owner)
}

export function exportWorldScenesHistory(
  root: string,
  owner: ScenesHistoryOwner,
  vignettes: readonly WorldScenesHistoricalVignette[],
  artifacts: readonly { descriptor: ArtifactDescriptor; hidden: boolean }[],
  maxBytes = historyExportBudget.getStore() ?? MAX_UNPACKED_BYTES,
  illustrations: readonly KeptIllustration[] = [],
): Map<string, Buffer> {
  const keptArtifacts: { descriptor: ArtifactDescriptor; hidden: boolean }[] = []
  const blobs = new Map<string, { source: string; bytes: number }>()
  const keptArtifactIds = new Set<string>()

  for (const item of artifacts) {
    if (!sameOwner(item.descriptor.scope.owner, owner)) continue
    if (item.descriptor.mime !== 'image/png' || item.descriptor.usage !== 'illustration' || item.descriptor.scope.worldId === null) continue
    const origin = item.descriptor.origin
    if (origin.kind !== 'provider' || !origin.sceneReceipt) continue
    const scoped = join(root, managedArtifactsRuntimePath(owner), 'blobs', item.descriptor.ref.sha256 + '.blob')
    const liveBlob = existsSync(scoped) ? scoped : join(root, 'managed-artifacts', 'blobs', item.descriptor.ref.sha256 + '.blob')
    const archivedBlob = join(root, scenesHistoryBlobPath(item.descriptor.ref.sha256))
    const blobSource = existsSync(liveBlob) ? liveBlob : existsSync(archivedBlob) ? archivedBlob : null
    if (!blobSource) continue
    const archivePath = scenesHistoryBlobPath(item.descriptor.ref.sha256)
    blobs.set(archivePath, { source: blobSource, bytes: item.descriptor.bytes })
    keptArtifacts.push({ descriptor: structuredClone(item.descriptor), hidden: item.hidden })
    keptArtifactIds.add(item.descriptor.ref.id)
  }

  const normalizedVignettes = vignettes
    .filter(item => !item.owner || sameOwner(item.owner, owner))
    .map((item) => {
      const hasBlob = !!(item.artifact && keptArtifactIds.has(item.artifact.id))
      const downgraded = item.status === 'generating' || (item.status === 'ready' && !hasBlob)
      const status = downgraded ? (item.fallbackAssetKey ? 'static-fallback' as const : 'failed' as const) : item.status
      return {
        visitId: item.visitId,
        worldId: item.worldId,
        placeId: item.placeId,
        dayKey: item.dayKey,
        daypart: item.daypart,
        status,
        generationId: item.generationId,
        taskId: item.taskId,
        artifact: hasBlob ? item.artifact : null,
        fallbackAssetKey: item.fallbackAssetKey,
        sourceLabel: item.sourceLabel,
        hidden: hasBlob ? item.hidden : false,
        error: downgraded ? (item.error ?? 'unavailable') : item.error,
        atMs: item.atMs,
      }
    })

  if (!normalizedVignettes.length && !keptArtifacts.length && !illustrations.length) return new Map()

  const value = worldScenesHistorySchema.parse({
    version: 1,
    owner,
    vignettes: normalizedVignettes,
    artifacts: keptArtifacts,
    ...(illustrations.length ? { illustrations } : {}),
  })
  for (const { plate } of value.illustrations ?? []) {
    const archivePath = scenesHistoryBlobPath(plate.sha256)
    const live = join(root, managedArtifactsRuntimePath(owner), 'blobs', plate.sha256 + '.blob')
    // No substitution from the legacy global store. A lost plate must not vanish silently on export.
    blobs.set(archivePath, { source: existsSync(live) ? live : join(root, archivePath), bytes: plate.bytes })
  }
  const metadataBytes = Buffer.from(JSON.stringify(value), 'utf8')
  checked(metadataBytes, owner)
  const files = new Map<string, Buffer>([[scenesHistoryPath(owner), metadataBytes]])
  let remaining = maxBytes - metadataBytes.length
  if (remaining < 0) throw new BackupFailure('file-too-large')
  for (const [path, blob] of blobs) {
    if (blob.bytes > remaining) throw new BackupFailure('file-too-large')
    files.set(path, readFileSync(regular(root, blob.source, Math.min(blob.bytes, 16 * 1024 * 1024))))
    remaining -= blob.bytes
  }
  inspectWorldScenesHistory(files, owner)
  return files
}

export function inspectWorldScenesHistory(files: Map<string, Buffer>, owner: ScenesHistoryOwner): WorldScenesHistory {
  const bytes = files.get(scenesHistoryPath(owner))
  const value = bytes ? checked(bytes, owner) : empty(owner)
  const expected = new Set<string>(bytes ? [scenesHistoryPath(owner)] : [])
  for (const { descriptor } of value.artifacts) expected.add(scenesHistoryBlobPath(descriptor.ref.sha256))
  for (const { plate } of value.illustrations ?? []) {
    const path = scenesHistoryBlobPath(plate.sha256)
    const content = files.get(path)
    if (!content) throw new Error('ILLUSTRATION_HISTORY_MISSING')
    verifyPlatePng(plate, content)
    expected.add(path)
  }
  if ([...files.keys()].some(path => path.startsWith('world-scenes-history/') && !expected.has(path))) {
    throw new Error('WORLD_SCENES_HISTORY_EXTRA')
  }
  for (const { descriptor } of value.artifacts) {
    const content = files.get(scenesHistoryBlobPath(descriptor.ref.sha256))
    if (!content) throw new Error('WORLD_SCENES_HISTORY_MISSING')
    validateBytes(descriptor, content)
  }
  return value
}
