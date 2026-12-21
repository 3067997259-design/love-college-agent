import { z } from 'zod'
import {
  artifactRefSchema,
  type ArtifactRef,
} from '../../shared/artifact-providers'
import {
  EXTENSION_ERRORS,
  extensionIdSchema,
  extensionLabelSchema,
  type ExtensionError,
  type ExtensionScope,
} from '../../shared/extension-contract'
import { LOCAL_WORLD_ID, type WorldItemRecord, type WorldOutingRecord } from '../../shared/world'
import { worldIdSchema, worldPlaceIdSchema } from '../../shared/world-schema'
import {
  bookmarkPaper,
  worldSceneCommandSchema,
  worldSceneImageTargetSchema,
  worldSceneLimitSchema,
  worldScenesViewSchema,
  worldSceneVignetteStatusSchema,
  type WorldScenesView,
  type WorldSceneVignetteView,
} from '../../shared/world-scenes'
import type { ArtifactBudget } from '../artifacts/budget'
import type { ArtifactHub } from '../artifacts/hub'
import type { SceneInspector } from '../artifacts/scene-gate'
import type { Clock } from '../clock'
import type { ImageServiceConfig } from '../config/providers'
import { appearanceVersion } from '../life/ledger'
import type { WorldRegistry } from './registry'

const dayKeySchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
const artDaypartSchema = z.enum(['day', 'evening', 'night'])
const sceneOwnerSchema = z.strictObject({
  userId: z.string().min(1).max(128),
  characterId: z.string().min(1).max(128),
})

export const worldSceneFactSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('settings'),
    owner: sceneOwnerSchema.optional(),
    worldId: worldIdSchema.optional(),
    revision: z.number().int().nonnegative(),
    enabled: z.boolean(),
    target: worldSceneImageTargetSchema.nullable(),
    limit: worldSceneLimitSchema.nullable(),
    atMs: z.number().int().nonnegative(),
  }),
  z.strictObject({
    kind: z.literal('vignette'),
    owner: sceneOwnerSchema.optional(),
    visitId: extensionIdSchema,
    worldId: worldIdSchema,
    placeId: worldPlaceIdSchema,
    dayKey: dayKeySchema,
    daypart: artDaypartSchema,
    status: worldSceneVignetteStatusSchema,
    generationId: extensionIdSchema.nullable(),
    taskId: extensionIdSchema.nullable(),
    artifact: artifactRefSchema.nullable(),
    fallbackAssetKey: z.string().min(1).max(160).nullable(),
    sourceLabel: extensionLabelSchema,
    historical: z.boolean().optional(),
    error: z.enum(EXTENSION_ERRORS).nullable(),
    atMs: z.number().int().nonnegative(),
  }),
])
export type WorldSceneFact = z.infer<typeof worldSceneFactSchema>

export interface WorldScenesHistoricalVignette {
  owner?: { userId: string; characterId: string }
  visitId: string
  worldId: string
  placeId: string
  dayKey: string
  daypart: 'day' | 'evening' | 'night'
  status: z.infer<typeof worldSceneVignetteStatusSchema>
  generationId: string | null
  taskId: string | null
  artifact: ArtifactRef | null
  fallbackAssetKey: string | null
  sourceLabel: string
  hidden: boolean
  error: ExtensionError | null
  atMs: number
}

const DAYPART_LABEL: Record<'day' | 'evening' | 'night', string> = {
  day: '白天',
  evening: '傍晚',
  night: '夜里',
}

const dayKeyFor = (clock: Clock, ms: number) => clock.iso(ms + 8 * 3_600_000).slice(0, 10)

/**
 * Read-only legacy vignette & `.lca-save` historical playback store.
 * Live illustration generation has migrated to `PageVisualSlot` + `VisualCompiler` + `AtelierService` (`lca.scene/1`).
 * Existing historical vignettes from older `.lca-save` archives remain readable and re-exportable with zero mutation.
 */
export function createWorldScenes(options: {
  dataDir: string
  settingsRoot?: string
  clock: Clock
  atomic<T>(fn: () => T): T
  budget: ArtifactBudget
  hub: ArtifactHub
  life: { facts(): { outings: readonly WorldOutingRecord[]; items: readonly WorldItemRecord[] }; endedWhileAway?(id: string): boolean }
  registry: WorldRegistry
  worldScope(worldId: string): ExtensionScope | null
  readImageService(): Promise<ImageServiceConfig | null>
  inspectScene?: SceneInspector
  changed(): void
}) {
  const { clock, hub, registry } = options
  const historicalVignettes = new Map<string, WorldScenesHistoricalVignette>()
  let closed = false

  const activeOwner = (worldId: string = LOCAL_WORLD_ID) => {
    const scope = options.worldScope(worldId)
    return scope ? { userId: scope.owner.userId, characterId: scope.owner.characterId } : null
  }
  const ownerKey = (owner?: { userId: string; characterId: string } | null) =>
    owner ? `${owner.userId}\u0000${owner.characterId}` : ''
  const vignetteKey = (owner: { userId: string; characterId: string } | null | undefined, visitId: string) =>
    `${ownerKey(owner)}::${visitId}`

  const fallbackMediaFor = (assetKey: string | null, worldId: string) =>
    assetKey ? (registry.mediaUrlForAssetKey(assetKey, worldId) ?? null) : null

  const validHistoricalArtifact = (ref: ArtifactRef | null, visitId: string): boolean => {
    if (!ref) return false
    const info = hub.artifactInfo(ref.id)
    if (!info || !info.available || info.descriptor.ref.sha256 !== ref.sha256) return false
    const receipt = info.descriptor.origin.kind === 'provider' ? info.descriptor.origin.sceneReceipt : undefined
    if (receipt && (receipt.visitId !== visitId || receipt.imageHash !== ref.sha256)) return false
    return true
  }

  const visitFallbackArtwork = (outing: WorldOutingRecord) => {
    const visit = outing.visit
    const nowMs = clock.nowMs()
    if (!visit || !['away', 'returned', 'cut_short'].includes(outing.status) || visit.departedAtMs > nowMs) return null
    const place = registry.getPlace(outing.place, outing.worldId)
    if (!place || place.authority === 'presentation') return null
    const daypart: 'day' | 'evening' | 'night' = visit.selection.daypart === 'morning' ? 'day' : visit.selection.daypart
    const ceil = outing.settledAtMs === null ? nowMs : Math.min(nowMs, outing.settledAtMs)
    const templateIds = new Set(place.content?.details.map(t => t.id) ?? [])
    const validDetails = visit.details.filter(d => d.atMs <= ceil && templateIds.has(d.templateId))
    const art = registry.artForPlace(outing.place, daypart, outing.worldId, validDetails.map(d => d.templateId))
    return {
      daypart,
      dayKey: dayKeyFor(clock, visit.departedAtMs),
      fallbackAssetKey: art?.key ?? null,
      sourceLabel: `${place.name.zh} · ${DAYPART_LABEL[daypart]}`.slice(0, 120),
    }
  }

  const view = (client?: string): WorldScenesView => {
    const currentOwner = activeOwner()
    const currentOwnerKey = ownerKey(currentOwner)
    const facts = options.life.facts()
    const trips = new Map(facts.outings.map(trip => [trip.id, trip]))
    const days = new Map<string, string>()

    for (const hist of historicalVignettes.values()) {
      if (ownerKey(hist.owner ?? currentOwner) === currentOwnerKey) days.set(hist.visitId, hist.dayKey)
    }
    for (const trip of facts.outings) {
      if (trip.visit && ['away', 'returned', 'cut_short'].includes(trip.status)) {
        days.set(trip.id, dayKeyFor(clock, trip.startsAtMs))
      }
    }

    const recent = [...days.keys()].reverse().sort((a, b) => days.get(b)!.localeCompare(days.get(a)!))
    const visible = new Set(recent.slice(0, 64))
    const projected = new Map<string, WorldSceneVignetteView>()

    for (const hist of historicalVignettes.values()) {
      if (!visible.has(hist.visitId) || ownerKey(hist.owner ?? currentOwner) !== currentOwnerKey) continue
      const info = hist.artifact ? hub.artifactInfo(hist.artifact.id) : null
      const validFallback = hist.fallbackAssetKey && registry.hasAdoptedAsset(hist.fallbackAssetKey, hist.worldId)
        ? hist.fallbackAssetKey
        : null
      const fallbackMediaUrl = fallbackMediaFor(validFallback, hist.worldId)
      const downgraded = !hist.artifact || !validHistoricalArtifact(hist.artifact, hist.visitId)
      const effectiveStatus = hist.status === 'ready' && downgraded
        ? (validFallback ? 'static-fallback' : 'failed')
        : hist.status
      const viewToken = hist.status === 'ready' && !downgraded && hist.artifact && info?.available && !hist.hidden
        ? hub.issueViewToken(hist.artifact.id, client)
        : null

      projected.set(hist.visitId, {
        visitId: hist.visitId,
        worldId: hist.worldId,
        placeId: hist.placeId,
        dayKey: hist.dayKey,
        daypart: hist.daypart,
        status: effectiveStatus,
        generationId: hist.generationId,
        taskId: hist.taskId,
        artifact: hist.artifact,
        viewToken,
        hidden: hist.hidden,
        historical: true,
        fallbackAssetKey: validFallback,
        ...(fallbackMediaUrl ? { fallbackMediaUrl } : {}),
        sourceLabel: hist.sourceLabel,
        canRegenerate: false,
        error: hist.status === 'ready' && downgraded && !hist.error ? 'unavailable' : hist.error,
      })
    }

    for (const outing of facts.outings) {
      if (!outing.visit || !['away', 'returned', 'cut_short'].includes(outing.status)) continue
      if (!visible.has(outing.id) || projected.has(outing.id)) continue
      const fallback = visitFallbackArtwork(outing)
      if (!fallback) continue
      const fallbackMediaUrl = fallbackMediaFor(fallback.fallbackAssetKey, outing.worldId)
      projected.set(outing.id, {
        visitId: outing.id,
        worldId: outing.worldId,
        placeId: outing.place,
        dayKey: fallback.dayKey,
        daypart: fallback.daypart,
        status: fallback.fallbackAssetKey ? 'static-fallback' : 'idle',
        generationId: null,
        taskId: null,
        artifact: null,
        viewToken: null,
        hidden: false,
        fallbackAssetKey: fallback.fallbackAssetKey,
        ...(fallbackMediaUrl ? { fallbackMediaUrl } : {}),
        sourceLabel: fallback.sourceLabel,
        canRegenerate: false,
        error: null,
      })
    }

    for (const item of facts.items) {
      const card = projected.get(item.outingId)
      const paper = bookmarkPaper(item)
      if (!card || !paper || card.worldId !== item.worldId || card.placeId !== item.place || card.hidden) continue
      const trip = trips.get(item.outingId)
      if (trip?.settledAtMs && trip.settledAtMs <= clock.nowMs() && ['returned', 'cut_short'].includes(trip.status)
        && trip.visit?.events.some(event => event.id === item.instance?.eventId && event.atMs <= trip.settledAtMs!)) {
        card.bookmark = { paper, version: appearanceVersion(item) }
      }
    }

    return worldScenesViewSchema.parse({
      settings: {
        enabled: false,
        revision: 0,
        target: null,
        limit: null,
        availableTargets: [],
        usageToday: {
          dayKey: dayKeyFor(clock, clock.nowMs()),
          reservedCalls: 0,
          reservedMicros: null,
        },
      },
      items: recent.flatMap(id => projected.get(id) ?? []),
    })
  }

  return {
    syncImageProvider: async () => {},
    reconcile: () => {},
    view,
    busy: () => false,
    idle: async () => {},
    sceneVisitsForDay: (dayKey: string): string[] => {
      const visits: string[] = []
      for (const item of view().items) {
        if (item.dayKey === dayKey && (item.status === 'ready' || item.status === 'static-fallback')) {
          visits.push(item.visitId)
        }
      }
      return visits
    },
    exportHistoricalRecords: (): WorldScenesHistoricalVignette[] => {
      const currentOwner = activeOwner()
      const currentOwnerKey = ownerKey(currentOwner)
      const rows = new Map<string, WorldScenesHistoricalVignette>()
      for (const hist of historicalVignettes.values()) {
        if (ownerKey(hist.owner ?? currentOwner) !== currentOwnerKey) continue
        rows.set(hist.visitId, hist)
      }
      return [...rows.values()]
    },
    loadHistoricalRecords: (items: readonly WorldScenesHistoricalVignette[]) => {
      const fallbackOwner = activeOwner()
      for (const item of items) {
        const owner = item.owner ?? fallbackOwner ?? undefined
        historicalVignettes.set(vignetteKey(owner, item.visitId), owner ? { ...item, owner } : item)
      }
    },
    command: (raw: unknown, client: string): ExtensionError | undefined => {
      if (closed) return 'unavailable'
      if (!client.startsWith('book:')) return 'permission-denied'
      const parsed = worldSceneCommandSchema.safeParse(raw)
      if (!parsed.success) return 'invalid'
      if (parsed.data.type === 'world.scenes.regenerate') {
        if (historicalVignettes.has(vignetteKey(activeOwner(), parsed.data.visitId))) return 'permission-denied'
      }
      return 'unavailable'
    },
    retirePack: (packId: string) => {
      void packId
      // Legacy runtime image runs are retired; static pack fallbacks update automatically from registry.
    },
    close: () => {
      closed = true
    },
  }
}

export type WorldScenesService = ReturnType<typeof createWorldScenes>
