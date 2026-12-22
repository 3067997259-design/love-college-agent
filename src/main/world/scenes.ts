import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import {
  artifactRefSchema,
  type ArtifactBudgetPolicy,
  type ArtifactProviderBinding,
  type ArtifactRef,
  type ArtifactTaskState,
} from '../../shared/artifact-providers'
import {
  EXTENSION_ERRORS,
  extensionIdSchema,
  extensionLabelSchema,
  type ExtensionError,
  type ExtensionScope,
} from '../../shared/extension-contract'
import { LOCAL_WORLD_ID } from '../../shared/world'
import { worldIdSchema, worldPlaceIdSchema } from '../../shared/world-schema'
import type { SceneInspector } from '../artifacts/scene-gate'
import { createVisitReview } from './scene-review'
import { appearanceVersion } from '../life/ledger'
import { bookmarkPaper, validateSceneBrief } from '../../shared/world-scene-facts'
import {
  sceneBriefSchema,
  sceneCacheKeyForBrief,
  worldSceneCommandSchema,
  worldSceneImageTargetSchema,
  worldSceneLimitSchema,
  worldScenesViewSchema,
  worldSceneVignetteStatusSchema,
  type SceneBrief,
  type WorldSceneImageTarget,
  type WorldSceneLimitConfig,
  type WorldScenesView,
  type WorldSceneTargetOption,
  type WorldSceneVignetteView,
} from '../../shared/world-scenes'
import type { WorldItemRecord, WorldOutingRecord } from '../../shared/world'
import type { Clock } from '../clock'
import type { ImageServiceConfig } from '../config/providers'
import type { ArtifactBudget } from '../artifacts/budget'
import { openArtifactFacts } from '../artifacts/facts'
import { artifactFactSchema, type ArtifactFact } from '../artifacts/ledger'
import { regular } from '../backup/paths'
import { managedArtifactsRuntimePath, retiredLegacyRuntimePath, sameHistoryOwner } from '../extensions/history'
import { worldScenesRuntimePath } from './scenes-history'
import { openRuntimeFacts, type ArtifactHub } from '../artifacts/hub'
import { ArtifactFailure } from '../artifacts/managed-store'
import { createFlareImageExecutor, FLARE_IMAGE_DECLARATION, type SceneExecutorPayload } from './flare-image-provider'
import type { WorldRegistry } from './registry'
import { extensionDigest } from '../../../dsh/lca-bridge/v2-files.js'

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
    settingsRevision: z.number().int().nonnegative().optional(),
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
type VignetteFact = Extract<WorldSceneFact, { kind: 'vignette' }>

export interface CompiledVisitScene {
  brief: SceneBrief
  placeName: string
  detailLabels: string[]
  itemLabels: string[]
  fallbackAssetKey: string | null
  daypart: 'day' | 'evening' | 'night'
  dayKey: string
  sourceLabel: string
}

const DAYPART_LABEL: Record<'day' | 'evening' | 'night', string> = {
  day: '白天',
  evening: '傍晚',
  night: '夜里',
}

const dayKeyFor = (clock: Clock, ms: number) => clock.iso(ms + 8 * 3600000).slice(0, 10)
const stableProvider = ({ instance: _instance, ...binding }: ArtifactProviderBinding) => {
  void _instance
  return binding
}

// The static book needs the approved location artwork, not a generation
// request. Both paths use the same cutoff and observed detail selection.
function visitArtwork(outing: WorldOutingRecord, registry: WorldRegistry, clock: Clock, nowMs: number) {
  const visit = outing.visit
  if (!visit || !['away', 'returned', 'cut_short'].includes(outing.status) || visit.departedAtMs > nowMs) return null
  const place = registry.getPlace(outing.place, outing.worldId)
  if (!place || place.authority === 'presentation') return null

  const daypart: 'day' | 'evening' | 'night' = visit.selection.daypart === 'morning' ? 'day' : visit.selection.daypart
  const ceil = outing.settledAtMs === null ? nowMs : Math.min(nowMs, outing.settledAtMs)
  const happenedDetails = visit.details.filter(d => d.atMs <= ceil)
  const templateIds = new Set(place.content?.details.map(t => t.id) ?? [])
  const validDetails = happenedDetails.filter(d => templateIds.has(d.templateId))
  const art = registry.artForPlace(outing.place, daypart, outing.worldId, validDetails.map(d => d.templateId))
  const fallbackAssetKey = art?.key ?? null
  const dayKey = dayKeyFor(clock, visit.departedAtMs)
  const sourceLabel = `${place.name.zh} · ${DAYPART_LABEL[daypart]}`.slice(0, 120)
  return { visit, place, daypart, ceil, happenedDetails, validDetails, fallbackAssetKey, dayKey, sourceLabel }
}

/**
 * Pure verified-fact compiler for runtime `visit-scene` generation.
 * Accepts ONLY active/settled outing & item facts plus WorldRegistry pack definitions;
 * never reads chat, memory, diary prose, user profile, or external reading text.
 */
export function compileVisitSceneBrief(input: {
  outing: WorldOutingRecord
  items: readonly WorldItemRecord[]
  registry: WorldRegistry
  clock: Clock
  nowMs: number
}): CompiledVisitScene | null {
  const { outing, items, registry, clock, nowMs } = input
  const artwork = visitArtwork(outing, registry, clock, nowMs)
  if (!artwork) return null
  const { visit, place, daypart, ceil, happenedDetails, validDetails, fallbackAssetKey, dayKey, sourceLabel } = artwork
  const detailIdSet = new Set(happenedDetails.map(d => d.id))
  const validDetailIdSet = new Set(validDetails.map(d => d.id))

  const eventTemplates = new Map((place.content?.events ?? []).map(t => [t.id, t]))
  const happenedEvents = visit.events.filter(
    e => e.atMs <= ceil && eventTemplates.has(e.templateId) && e.detailFactIds.every(id => validDetailIdSet.has(id)),
  )
  const happenedEventIdSet = new Set(happenedEvents.map(e => e.id))

  const visitItems = items.filter(item =>
    item.outingId === outing.id &&
    item.worldId === outing.worldId &&
    item.place === outing.place &&
    item.source.packId === outing.source.packId &&
    item.source.packVersion === outing.source.packVersion &&
    item.authority === outing.authority &&
    item.acquiredAtMs >= visit.departedAtMs &&
    item.acquiredAtMs <= ceil &&
    item.instance?.visitId === outing.id &&
    happenedEventIdSet.has(item.instance.eventId) &&
    eventTemplates.get(happenedEvents.find(e => e.id === item.instance!.eventId)!.templateId)?.souvenirId === item.kind,
  )

  const detailLabels = validDetails.map(d => place.content?.details.find(t => t.id === d.templateId)?.text.zh ?? d.templateId)
  const itemLabels = visitItems.map(item => registry.getSouvenir(item.kind, item.worldId)?.name.zh ?? item.kind)

  const sceneInfo = registry.sceneLayoutForPlace(outing.place, outing.worldId)
  if (sceneInfo && sceneInfo.layout.location.packId === outing.source.packId &&
    sceneInfo.layout.location.packVersion === outing.source.packVersion) {
    const bg = sceneInfo.layout.backgrounds.find(b => b.daypart === daypart) ?? sceneInfo.layout.backgrounds[0]
    const variants: Array<{ slotId: string; variantId: string; factId: string }> = []
    for (const slot of sceneInfo.layout.detailSlots) {
      if (variants.length >= 4) break
      const candidates = slot.variants.filter(v => validDetails.some(d => d.templateId === v.detailTemplateId))
      if (!candidates.length) continue
      const preferred = candidates.find(v => v.id.endsWith(`-${daypart}`)) ?? candidates[0]
      const fact = validDetails.find(d => d.templateId === preferred.detailTemplateId)
      if (fact && detailIdSet.has(fact.id)) {
        variants.push({ slotId: slot.id, variantId: preferred.id, factId: fact.id })
      }
    }
    const objectAnchors = sceneInfo.layout.anchors.filter(a => a.role === 'object')
    const paperItems = visitItems.flatMap(item => {
      const paper = bookmarkPaper(item)
      if (!paper || outing.settledAtMs === null || outing.settledAtMs > nowMs || !['returned', 'cut_short'].includes(outing.status)) return []
      return [{ instanceId: item.id, eventId: item.instance!.eventId, anchorId: 'paper-inset',
        bookmark: { paper, version: appearanceVersion(item) } }]
    })
    const briefItems = visitItems.filter(item => !bookmarkPaper(item))
      .slice(0, Math.min(16, objectAnchors.length))
      .map((item, idx) => ({ instanceId: item.id, eventId: item.instance!.eventId, anchorId: objectAnchors[idx].id }))
    const candidate: SceneBrief = {
      schemaVersion: 1,
      kind: 'visit-scene',
      visitId: outing.id,
      location: sceneInfo.layout.location,
      layoutHash: sceneInfo.layoutHash,
      promptVersion: '2.0.0',
      worldEffect: 'none',
      daypart,
      backgroundId: bg.id,
      depictsCharacter: false,
      detailFactIds: validDetails.slice(0, 32).map(d => d.id),
      eventFactIds: happenedEvents.slice(0, 64).map(e => e.id),
      variants,
      items: [...briefItems, ...paperItems].slice(0, 16),
    }
    const validated = validateSceneBrief(candidate, sceneInfo.layout, place, sceneInfo.layoutHash, {
      place,
      outing,
      items,
      nowMs,
    })
    return { brief: validated, placeName: place.name.zh, detailLabels, itemLabels, fallbackAssetKey, daypart, dayKey, sourceLabel }
  }

  const location = {
    worldId: outing.worldId,
    placeId: outing.place,
    packId: outing.source.packId,
    packVersion: outing.source.packVersion,
    layoutId: `${outing.place}.fallback`,
    layoutVersion: '1.0.0',
  }
  const syntheticLayoutHash = extensionDigest({ kind: 'fallback-scene-layout', ...location })
  const brief = sceneBriefSchema.parse({
    schemaVersion: 1,
    kind: 'visit-scene',
    visitId: outing.id,
    location,
    layoutHash: syntheticLayoutHash,
    promptVersion: '2.0.0',
    worldEffect: 'none',
    daypart,
    backgroundId: fallbackAssetKey ?? `${outing.place}-${daypart}`,
    depictsCharacter: false,
    detailFactIds: validDetails.slice(0, 32).map(d => d.id),
    eventFactIds: happenedEvents.slice(0, 64).map(e => e.id),
    variants: [],
    items: [],
  })
  return { brief, placeName: place.name.zh, detailLabels, itemLabels, fallbackAssetKey, daypart, dayKey, sourceLabel }
}

const toBudgetPolicy = (limit: WorldSceneLimitConfig | null): ArtifactBudgetPolicy => {
  if (!limit) return { dailyCalls: 0, dailyMaximum: null }
  if (limit.mode === 'count') return { dailyCalls: limit.dailyCalls, dailyMaximum: null }
  if (limit.mode === 'cost') return { dailyCalls: 4096, dailyMaximum: limit.dailyMaximum }
  return { dailyCalls: 0, dailyMaximum: null, unlimited: true }
}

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
  const { clock, atomic, budget, hub, registry } = options
  const settingsRoot = options.settingsRoot ?? join(options.dataDir, 'runtime-resources', 'world-scenes-settings')
  const activeOwner = (worldId: string = LOCAL_WORLD_ID) => {
    const scope = options.worldScope(worldId)
    return scope ? { userId: scope.owner.userId, characterId: scope.owner.characterId } : null
  }
  const runtimeOwner = activeOwner()
  const path = runtimeOwner ? worldScenesRuntimePath(runtimeOwner) : 'world-scenes'
  const legacy = runtimeOwner && !existsSync(join(options.dataDir, retiredLegacyRuntimePath(runtimeOwner))) ? join(options.dataDir, 'world-scenes') : null
  let settingsLedger: ReturnType<typeof openArtifactFacts<WorldSceneFact>> | null = null
  let vignetteLedger: ReturnType<typeof openArtifactFacts<WorldSceneFact>> | null = null
  try {
    settingsLedger = openArtifactFacts(settingsRoot, 'settings', worldSceneFactSchema as z.ZodType<WorldSceneFact>)
    vignetteLedger = openRuntimeFacts(options.dataDir, path, worldSceneFactSchema, legacy, rows => {
      let adoptOwnerless = false
      if (rows.some(row => row.kind === 'vignette' && !row.owner)) {
        // Remember the first adoption even after restore retires that owner's scoped ledger.
        const claim = join(legacy!, 'legacy-vignette-owner.json')
        if (!existsSync(claim) && !readdirSync(legacy!).some(name => /^[a-f0-9]{64}$/.test(name) && existsSync(join(legacy!, name, 'facts.jsonl')))) {
          try { writeFileSync(claim, JSON.stringify(runtimeOwner), { flag: 'wx', mode: 0o600, flush: true }) }
          catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error }
        }
        if (existsSync(claim)) {
          const claimed = sceneOwnerSchema.parse(JSON.parse(readFileSync(regular(options.dataDir, claim, 2048), 'utf8')))
          adoptOwnerless = sameHistoryOwner(claimed, runtimeOwner!)
        }
      }
      return rows.filter(row => row.kind === 'vignette' && (row.owner ? sameHistoryOwner(row.owner, runtimeOwner!) : adoptOwnerless))
        .map(row => ({ ...row, owner: row.owner ?? runtimeOwner! }))
    })
  } catch {
    settingsLedger = null
    vignetteLedger = null
  }

  let closed = !settingsLedger || !vignetteLedger
  const scopedSettings = new Map<string, {
    revision: number
    enabled: boolean
    target: WorldSceneImageTarget | null
  }>()
  let sharedLimit: WorldSceneLimitConfig | null = null
  const vignettes = new Map<string, VignetteFact>()
  const interruptedPriorTasks = new Map<string, string>()
  const historicalVignettes = new Map<string, WorldScenesHistoricalVignette>()
  const inFlight = new Map<string, Promise<ExtensionError | undefined>>()
  const activeRuns = new Map<string, { packId: string; aborted: boolean }>()
  let hostBinding: ArtifactProviderBinding | null = null
  let currentImageConfig: ImageServiceConfig | null = null

  const ownerKey = (owner?: { userId: string; characterId: string } | null) =>
    owner ? `${owner.userId}\u0000${owner.characterId}` : ''
  const vignetteKey = (owner: { userId: string; characterId: string } | null | undefined, visitId: string) =>
    `${ownerKey(owner)}::${visitId}`
  const applySettings = (row: Extract<WorldSceneFact, { kind: 'settings' }>) => {
    if (row.owner) {
      const key = `${ownerKey(row.owner)}::${row.worldId ?? LOCAL_WORLD_ID}`
      scopedSettings.set(key, { revision: row.revision, enabled: row.enabled, target: row.target })
    }
    if (row.limit !== null) sharedLimit = row.limit
  }
  const currentSettings = (worldId: string = LOCAL_WORLD_ID, owner = activeOwner()) => {
    const settings = owner ? scopedSettings.get(`${ownerKey(owner)}::${worldId}`) : undefined
    return { ...(settings ?? { revision: 0, enabled: false, target: null }), limit: sharedLimit }
  }

  if (settingsLedger && vignetteLedger) {
    for (const row of settingsLedger.records()) {
      if (row.kind === 'settings') applySettings(row)
    }
    const fallbackOwner = activeOwner()
    for (const row of vignetteLedger.records()) {
      if (row.kind === 'vignette') {
        const key = vignetteKey(row.owner ?? fallbackOwner, row.visitId)
        const previous = vignettes.get(key)
        if (row.status !== 'generating') interruptedPriorTasks.delete(key)
        else if (previous?.status !== 'generating' && previous?.taskId) interruptedPriorTasks.set(key, previous.taskId)
        else if (row.taskId && row.taskId !== previous?.taskId) interruptedPriorTasks.delete(key)
        vignettes.set(key, row)
      }
    }
    try {
      budget.configure(toBudgetPolicy(sharedLimit))
    } catch {
      /* Preserve prior budget state if ledger was locked or degraded. */
    }
  }

  const hostExecutor = createFlareImageExecutor({
    clock,
    readConfig: () => options.readImageService(),
  })

  const syncImageProvider = async () => {
    if (closed) return
    currentImageConfig = await options.readImageService()
    if (currentImageConfig) {
      hostBinding = hub.registerHostProvider(FLARE_IMAGE_DECLARATION, hostExecutor)
    } else {
      hub.withdrawHostProvider(FLARE_IMAGE_DECLARATION.id)
      hostBinding = null
    }
    options.changed()
  }

  const availableTargets = (): WorldSceneTargetOption[] => {
    const targets: WorldSceneTargetOption[] = []
    targets.push({
      key: 'service',
      label: currentImageConfig ? `图片服务（${currentImageConfig.model}）` : '图片生成服务',
      target: { kind: 'service' },
      available: !!currentImageConfig && !!hostBinding,
    })
    for (const entry of hub.view().providers) {
      if (entry.declaration.kinds.includes('image')) {
        targets.push({
          key: `provider:${entry.binding.bindingId}:${entry.binding.id}`,
          label: entry.declaration.name,
          target: { kind: 'provider', provider: entry.binding },
          available: entry.available,
        })
      }
    }
    return targets
  }

  const resolveBindingForTarget = (target: WorldSceneImageTarget | null): ArtifactProviderBinding | null => {
    if (!target) return null
    if (target.kind === 'service') return currentImageConfig && hostBinding ? hostBinding : null
    const match = hub.view().providers.find(
      entry => entry.available && entry.declaration.kinds.includes('image')
        && entry.binding.id === target.provider.id
        && entry.binding.bindingId === target.provider.bindingId
        && entry.binding.version === target.provider.version,
    )
    return match ? match.binding : null
  }

  const outingStillActive = (id: string) =>
    options.life.facts().outings.some(
      o => o.id === id && ['away', 'returned', 'cut_short'].includes(o.status) && Boolean(registry.getPlace(o.place, o.worldId)),
    )

  const appendFact = (fact: WorldSceneFact) => {
    if (!settingsLedger || !vignetteLedger || closed) return
    if (fact.kind === 'settings') {
      atomic(() => {
        settingsLedger!.append(fact)
      })
      applySettings(fact)
      return
    }
    const owner = fact.owner ?? activeOwner() ?? undefined
    const enriched = owner && !fact.owner ? { ...fact, owner } : fact
    atomic(() => {
      vignetteLedger!.append(enriched)
    })
    vignettes.set(vignetteKey(owner, enriched.visitId), enriched)
  }

  const isActiveTask = (task?: ArtifactTaskState) =>
    task?.status === 'reserved' || task?.status === 'submitting' || task?.status === 'pending'

  const availableTaskOutput = (task?: ArtifactTaskState): ArtifactRef | undefined => {
    if (task?.status !== 'ready' || !task.output) return undefined
    const info = hub.artifactInfo(task.output.id)
    return info?.available && info.descriptor.ref.sha256 === task.output.sha256 ? task.output : undefined
  }

  function validOutput(ref: ArtifactRef, visitId: string, briefHash?: string) {
    const info = hub.artifactInfo(ref.id)
    const origin = info?.descriptor.origin
    return !!info?.available && info.descriptor.ref.sha256 === ref.sha256 && origin?.kind === 'provider' &&
      origin.sceneReceipt?.visitId === visitId && (!briefHash || origin.sceneReceipt.briefHash === briefHash)
  }

  const withTaskOutcome = (fact: VignetteFact, task?: ArtifactTaskState, output?: ArtifactRef): VignetteFact => {
    const artifact = output ?? fact.artifact
    const status = output ? 'ready'
      : isActiveTask(task) ? 'generating'
      : task?.status === 'outcome_unknown' ? 'outcome_unknown'
      : artifact ? 'ready'
      : fact.fallbackAssetKey ? 'static-fallback' : 'failed'
    return {
      ...fact,
      status,
      taskId: task?.id ?? fact.taskId,
      generationId: task?.generationId ?? fact.generationId,
      artifact,
      error: output || status === 'generating' ? null : task?.error ?? 'unavailable',
      atMs: clock.nowMs(),
    }
  }

  const readInterruptedTaskFacts = (): readonly ArtifactFact[] => {
    const root = join(options.dataDir, runtimeOwner ? managedArtifactsRuntimePath(runtimeOwner) : 'managed-artifacts')
    if (!existsSync(join(root, 'facts.jsonl'))) return []
    try {
      return openArtifactFacts(root, 'facts', artifactFactSchema).records()
    } catch {
      // A damaged task log cannot establish a visit/task association.
      return []
    }
  }

  const updateGeneratingVignettes = (recovering = false): boolean => {
    if (closed) return false
    const generating = [...vignettes].filter(([, fact]) =>
      (fact.status === 'generating' || fact.status === 'outcome_unknown' && !!fact.taskId)
      && !inFlight.has(fact.visitId) && !activeRuns.has(fact.visitId))
    if (generating.length === 0) return false
    const tasks = new Map(hub.view().tasks.map(task => [task.id, task]))
    let interruptedTasks: readonly ArtifactFact[] | undefined
    let updated = false
    for (const [key, fact] of generating) {
      const scope = options.worldScope(fact.worldId)
      if (fact.owner && runtimeOwner && !sameHistoryOwner(fact.owner, runtimeOwner)) continue
      const currentScope = scope && (!fact.owner || sameHistoryOwner(fact.owner, scope.owner)) ? scope : null
      // Older generating facts copied the prior task ID before dispatching a replacement.
      const priorTaskId = recovering ? interruptedPriorTasks.get(key) : undefined
      const recordedTaskId = fact.taskId === priorTaskId ? null : fact.taskId
      let task = currentScope && recordedTaskId ? tasks.get(recordedTaskId) : undefined
      if (!task && recovering && currentScope && fact.status === 'generating') {
        // A crash can occur before start() returns an ID. The public hub view omits request metadata.
        interruptedTasks ??= readInterruptedTaskFacts()
        const scopeHash = extensionDigest(currentScope)
        let latestId: string | undefined
        const matching = new Map<string, ArtifactTaskState>()
        for (const row of interruptedTasks) {
          if (row.kind !== 'task' || row.request.cache?.namespace !== 'world-scene'
            || row.request.cache.visitId !== fact.visitId || row.state.id === priorTaskId
            || extensionDigest(row.request.scope) !== scopeHash) continue
          matching.set(row.state.id, row.state)
          if (row.state.revision === 1 && row.state.createdAtMs >= fact.atMs) latestId = row.state.id
        }
        const recorded = recordedTaskId ? matching.get(recordedTaskId) : undefined
        const candidate = recorded ?? (latestId ? matching.get(latestId) : undefined)
        if (candidate) task = tasks.get(candidate.id) ?? (isActiveTask(candidate) ? undefined : candidate)
      }
      if (fact.status === 'outcome_unknown' &&
          (!task || task.generationId !== fact.generationId || task.status === 'outcome_unknown' || isActiveTask(task))) continue
      if (isActiveTask(task) && fact.taskId === task?.id && fact.generationId === task?.generationId) continue
      appendFact(withTaskOutcome(fact, task, availableTaskOutput(task)))
      updated = true
    }
    return updated
  }

  updateGeneratingVignettes(true)
  interruptedPriorTasks.clear()

  const canInspect = (brief: SceneBrief) => !!options.inspectScene ||
    (brief.kind === 'visit-scene' && brief.items.length === 1 && !!brief.items[0].bookmark)

  const unbindSceneRecovery = hub.bindSceneRecovery(request => {
    const cache = request.cache, worldId = request.scope.worldId, owner = request.scope.owner
    if (closed || worldId === null || cache?.namespace !== 'world-scene' || !cache.visitId) return
    const { visitId } = cache
    const key = vignetteKey(owner, visitId)
    const fact = vignettes.get(key)
    if (!fact?.owner || fact.worldId !== worldId || fact.taskId !== request.id ||
        fact.generationId !== request.generationId || !['generating', 'outcome_unknown'].includes(fact.status)) return
    const initialSettings = currentSettings(worldId, owner)
    if (fact.settingsRevision !== undefined && fact.settingsRevision !== initialSettings.revision) return
    if (fact.settingsRevision === undefined && settingsLedger?.records().some(row =>
      row.kind === 'settings' && row.owner && sameHistoryOwner(row.owner, owner) &&
      (row.worldId ?? LOCAL_WORLD_ID) === worldId && row.atMs > request.createdAtMs)) return
    const currentBrief = () => {
      if (closed || vignettes.get(key) !== fact || historicalVignettes.has(key) ||
          inFlight.has(visitId) || activeRuns.has(visitId) ||
          extensionDigest(options.worldScope(worldId)) !== extensionDigest(request.scope)) return
      const settings = currentSettings(worldId, owner)
      const binding = resolveBindingForTarget(settings.target)
      if (!settings.enabled || !settings.limit || settings.revision !== initialSettings.revision ||
          !binding || extensionDigest(stableProvider(binding)) !== extensionDigest(cache.provider)) return
      const facts = options.life.facts()
      const outing = facts.outings.find(row => row.id === visitId && row.worldId === worldId && row.place === fact.placeId)
      const compiled = outing && compileVisitSceneBrief({ outing, items: facts.items, registry, clock, nowMs: clock.nowMs() })
      if (!compiled || extensionDigest(compiled.brief) !== cache.parametersHash || !canInspect(compiled.brief)) return
      const payload: SceneExecutorPayload = {
        brief: compiled.brief, placeName: compiled.placeName, detailLabels: compiled.detailLabels, itemLabels: compiled.itemLabels,
      }
      const inputMatches = ([undefined, 'lighting', 'unexpected-content'] as const).some(correction =>
        extensionDigest({ kind: 'text', text: JSON.stringify({ ...payload, correction }), references: [] }) === request.inputHash)
      return inputMatches ? compiled.brief : undefined
    }
    const brief = currentBrief()
    if (!brief) return
    const valid = () => !!currentBrief()
    return { valid, gate: createVisitReview({ brief, briefHash: cache.parametersHash, clock, inspect: options.inspectScene, valid }).gate }
  })

  const executeForVisit = async (visitId: string, opts: { regenerate: boolean }): Promise<ExtensionError | undefined> => {
    if (closed || !settingsLedger || !vignetteLedger) return 'unavailable'
    const facts = options.life.facts()
    const outing = facts.outings.find(row => row.id === visitId)
    if (!outing || !outing.visit || !['away', 'returned', 'cut_short'].includes(outing.status)) return 'not-found'
    const compiled = compileVisitSceneBrief({
      outing,
      items: facts.items,
      registry,
      clock,
      nowMs: clock.nowMs(),
    })
    if (!compiled) return 'invalid'

    const settings = currentSettings(outing.worldId)
    const binding = resolveBindingForTarget(settings.target)
    const scope = options.worldScope(outing.worldId)
    if (!settings.enabled || !settings.limit || !binding || !scope) return 'inactive'

    const owner = { userId: scope.owner.userId, characterId: scope.owner.characterId }
    if (runtimeOwner && !sameHistoryOwner(owner, runtimeOwner)) return 'inactive'
    const vKey = vignetteKey(owner, visitId)
    const previous = vignettes.get(vKey)
    if (previous?.status === 'outcome_unknown') return 'outcome-unknown'
    const authorizedBriefHash = extensionDigest(compiled.brief)
    const prior = previous?.artifact && validOutput(previous.artifact, visitId, authorizedBriefHash) ? previous : undefined
    const generating: VignetteFact = {
      kind: 'vignette',
      owner,
      visitId,
      worldId: outing.worldId,
      placeId: outing.place,
      dayKey: compiled.dayKey,
      daypart: compiled.daypart,
      status: 'generating',
      settingsRevision: settings.revision,
      generationId: null,
      taskId: null,
      artifact: prior?.artifact ?? null,
      fallbackAssetKey: compiled.fallbackAssetKey,
      sourceLabel: compiled.sourceLabel,
      error: null,
      atMs: clock.nowMs(),
    }

    const runState = { packId: outing.source.packId, aborted: false }
    activeRuns.set(visitId, runState)
    try {
      appendFact(generating)
      options.changed()
      const payload: SceneExecutorPayload = {
        brief: compiled.brief,
        placeName: compiled.placeName,
        detailLabels: compiled.detailLabels,
        itemLabels: compiled.itemLabels,
      }
      const cacheKey = sceneCacheKeyForBrief(compiled.brief, {
        kind: 'visit-scene',
        artifact: {
          namespace: 'world-scene',
          scope,
          provider: stableProvider(binding),
          inputHash: extensionDigest({ kind: 'text', text: JSON.stringify(payload), references: [] }),
          parametersHash: authorizedBriefHash,
          visitId,
        },
        authorizedBriefHash,
      })
      if (cacheKey.namespace !== 'visit-scene') throw new ArtifactFailure('invalid')
      const isBuiltinPack = Boolean(registry.packForPlace(outing.place, outing.worldId)?.builtin)
      const fallback = isBuiltinPack && compiled.fallbackAssetKey && registry.hasAdoptedAsset(compiled.fallbackAssetKey, outing.worldId)
        ? { kind: 'builtin' as const, assetId: compiled.fallbackAssetKey }
        : { kind: 'none' as const }

      const maximumCost = settings.limit.mode === 'cost'
        ? { currency: settings.limit.dailyMaximum.currency, micros: settings.limit.costPerImageMicros }
        : null

      const valid = () => {
        if (closed || runState.aborted || currentSettings(outing.worldId).revision !== settings.revision ||
          extensionDigest(options.worldScope(outing.worldId)) !== extensionDigest(scope)) return false
        const current = options.life.facts()
        const live = current.outings.find(o => o.id === visitId)
        if (!live) return false
        const fresh = compileVisitSceneBrief({ outing: live, items: current.items, registry, clock, nowMs: clock.nowMs() })
        return !!fresh && extensionDigest(fresh.brief) === authorizedBriefHash
      }
      if (!canInspect(compiled.brief)) throw new ArtifactFailure('unsupported-capability')
      const review = createVisitReview({ brief: compiled.brief, briefHash: authorizedBriefHash, clock, inspect: options.inspectScene, valid })
      const attempt = (correction?: SceneExecutorPayload['correction']) => {
        const permit = hub.issueInput({
          scope, conversation: null, text: JSON.stringify({ ...payload, correction }),
          sources: [], usage: 'illustration', valid,
        })
        return hub.start(permit, {
          kind: 'image',
          mime: 'image/png',
          maximumBytes: 16 * 1024 * 1024,
          maximumCost,
          timeoutMs: 30_000,
          cache: {
            namespace: 'world-scene',
            parametersHash: cacheKey.artifact.parametersHash,
            visitId,
          },
          fallback,
          bypassCache: opts.regenerate || !!correction,
          sceneGate: review.gate,
          providerOverride: binding,
        })
      }
      let result = await attempt()
      if (review.correction && valid() && result.taskId &&
        hub.view().tasks.some(t => t.id === result.taskId && t.status === 'failed' && t.error === 'invalid')) {
        result = await attempt(review.correction)
      }

      if (closed || runState.aborted || !outingStillActive(visitId)) {
        if (!closed) {
          appendFact({
            kind: 'vignette',
            owner,
            visitId,
            worldId: outing.worldId,
            placeId: outing.place,
            dayKey: compiled.dayKey,
            daypart: compiled.daypart,
            status: prior?.artifact ? 'ready' : 'failed',
            generationId: prior?.generationId ?? null,
            taskId: prior?.taskId ?? null,
            artifact: prior?.artifact ?? null,
            fallbackAssetKey: compiled.fallbackAssetKey,
            sourceLabel: compiled.sourceLabel,
            error: prior?.artifact ? null : 'cancelled',
            atMs: clock.nowMs(),
          })
          options.changed()
        }
        return 'cancelled'
      }
      const latestTask = result.taskId ? hub.view().tasks.find(t => t.id === result.taskId) : undefined
      const output = result.artifact?.ref ?? availableTaskOutput(latestTask)
      const next = withTaskOutcome({
        ...generating,
        taskId: result.taskId ?? prior?.taskId ?? null,
        generationId: prior?.generationId ?? output?.id ?? null,
      }, latestTask, output)
      appendFact(next)
      options.changed()
      return next.error ?? undefined
    } catch (error) {
      if (closed || runState.aborted || !outingStillActive(visitId)) {
        if (!closed) {
          appendFact({
            kind: 'vignette',
            owner,
            visitId,
            worldId: outing.worldId,
            placeId: outing.place,
            dayKey: compiled.dayKey,
            daypart: compiled.daypart,
            status: prior?.artifact ? 'ready' : 'failed',
            generationId: prior?.generationId ?? null,
            taskId: prior?.taskId ?? null,
            artifact: prior?.artifact ?? null,
            fallbackAssetKey: compiled.fallbackAssetKey,
            sourceLabel: compiled.sourceLabel,
            error: prior?.artifact ? null : 'cancelled',
            atMs: clock.nowMs(),
          })
          options.changed()
        }
        return 'cancelled'
      }
      const code = error instanceof ArtifactFailure ? error.code : 'unavailable'
      appendFact({
        kind: 'vignette',
        owner,
        visitId,
        worldId: outing.worldId,
        placeId: outing.place,
        dayKey: compiled.dayKey,
        daypart: compiled.daypart,
        status: prior?.artifact ? 'ready' : (compiled.fallbackAssetKey ? 'static-fallback' : 'failed'),
        generationId: prior?.generationId ?? null,
        taskId: prior?.taskId ?? null,
        artifact: prior?.artifact ?? null,
        fallbackAssetKey: compiled.fallbackAssetKey,
        sourceLabel: compiled.sourceLabel,
        error: code,
        atMs: clock.nowMs(),
      })
      options.changed()
      return code
    } finally {
      activeRuns.delete(visitId)
    }
  }

  const runForVisit = (visitId: string, opts: { regenerate: boolean }): Promise<ExtensionError | undefined> => {
    updateGeneratingVignettes()
    if (vignettes.get(vignetteKey(activeOwner(), visitId))?.status === 'outcome_unknown') return Promise.resolve('outcome-unknown')
    if (inFlight.has(visitId) || vignettes.get(vignetteKey(activeOwner(), visitId))?.status === 'generating') {
      return Promise.resolve('busy')
    }
    const promise = executeForVisit(visitId, opts).finally(() => {
      inFlight.delete(visitId)
      if (!closed && !opts.regenerate) reconcile()
    })
    inFlight.set(visitId, promise)
    return promise
  }

  const reconcile = () => {
    if (closed) return
    if (updateGeneratingVignettes()) options.changed()
    const owner = activeOwner()
    if (!owner) return
    const facts = options.life.facts()
    for (const outing of facts.outings) {
      // A catch-up interval is not an instruction to render past scenes.
      if (outing.offline || options.life.endedWhileAway?.(outing.id)) continue
      if (!outing.visit || !['away', 'returned', 'cut_short'].includes(outing.status)) continue
      const settings = currentSettings(outing.worldId, owner)
      if (!settings.enabled || !settings.limit) continue
      if (!options.inspectScene && (outing.item !== 'lca.place.bookstore.bookmark' || outing.settledAtMs === null)) continue
      const vKey = vignetteKey(owner, outing.id)
      if (historicalVignettes.has(vKey) || vignettes.has(vKey) || inFlight.has(outing.id)) continue
      if (!options.worldScope(outing.worldId) || !resolveBindingForTarget(settings.target)) continue
      const compiled = compileVisitSceneBrief({ outing, items: facts.items, registry, clock, nowMs: clock.nowMs() })
      if (!compiled || !canInspect(compiled.brief)) continue
      void runForVisit(outing.id, { regenerate: false })
      break
    }
  }

  const view = (client?: string): WorldScenesView => {
    updateGeneratingVignettes()
    const summary = (() => {
      try {
        const s = budget.todaySummary()
        return { dayKey: s.dayKey, reservedCalls: s.reservedCalls, reservedMicros: s.reservedMicros }
      } catch {
        return { dayKey: dayKeyFor(clock, clock.nowMs()), reservedCalls: 0, reservedMicros: null }
      }
    })()

    const fallbackMediaFor = (key: string | null, worldId: string) => (key ? registry.mediaUrlForAssetKey(key, worldId) : undefined)
    const currentOwner = activeOwner()
    const currentOwnerKey = ownerKey(currentOwner)
    const facts = options.life.facts()
    // A visit may still be needed at the gift shelf long after it has
    // left the recent schedule. Bound compilation and token issuance too.
    const trips = new Map(facts.outings.map(trip => [trip.id, trip]))
    const days = new Map<string, string>()
    for (const hist of historicalVignettes.values()) {
      if (ownerKey(hist.owner ?? currentOwner) === currentOwnerKey) days.set(hist.visitId, hist.dayKey)
    }
    for (const trip of facts.outings) {
      if (trip.visit && ['away', 'returned', 'cut_short'].includes(trip.status)) days.set(trip.id, dayKeyFor(clock, trip.startsAtMs))
    }
    const recent = [...days.keys()].reverse().sort((a, b) => days.get(b)!.localeCompare(days.get(a)!))
    const keepsakes = facts.items.filter(item => bookmarkPaper(item) && days.has(item.outingId))
    const selected = new Set([...recent.slice(0, 1), ...keepsakes.filter(row => row.crease).map(row => row.outingId),
      ...keepsakes.map(row => row.outingId), ...recent])
    const visible = new Set([...selected].slice(0, 64))
    const projected = new Map<string, WorldSceneVignetteView>()
    for (const hist of historicalVignettes.values()) {
      if (!visible.has(hist.visitId) || ownerKey(hist.owner ?? currentOwner) !== currentOwnerKey) continue
      const info = hist.artifact ? hub.artifactInfo(hist.artifact.id) : null
      const validFallback = hist.fallbackAssetKey && registry.hasAdoptedAsset(hist.fallbackAssetKey, hist.worldId) ? hist.fallbackAssetKey : null
      const fallbackMediaUrl = fallbackMediaFor(validFallback, hist.worldId)
      const trip = trips.get(hist.visitId)
      const live = trip && info?.descriptor.origin.kind === 'provider' &&
        info.descriptor.origin.sceneReceipt?.observer === 'local.paper-pixels.v1'
        ? compileVisitSceneBrief({ outing: trip, items: facts.items, registry, clock, nowMs: clock.nowMs() }) : null
      const downgraded = !hist.artifact || !validOutput(hist.artifact, hist.visitId, live ? extensionDigest(live.brief) : undefined)
      const effectiveStatus = hist.status === 'ready' && downgraded ? (validFallback ? 'static-fallback' : 'failed') : hist.status
      const viewToken = hist.status === 'ready' && !downgraded && hist.artifact && info?.available && !hist.hidden ? hub.issueViewToken(hist.artifact.id, client) : null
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
      const existing = vignettes.get(vignetteKey(currentOwner, outing.id))
      const settings = currentSettings(outing.worldId, currentOwner)
      const compiled = !existing && !settings.enabled
        ? visitArtwork(outing, registry, clock, clock.nowMs())
        : compileVisitSceneBrief({ outing, items: facts.items, registry, clock, nowMs: clock.nowMs() })
      if (!compiled) {
        if (existing) {
          const info = existing.artifact ? hub.artifactInfo(existing.artifact.id) : null
          const validFallback = existing.fallbackAssetKey && registry.hasAdoptedAsset(existing.fallbackAssetKey, existing.worldId) ? existing.fallbackAssetKey : null
          const fallbackMediaUrl = fallbackMediaFor(validFallback, existing.worldId)
          const downgraded = !!existing.artifact || existing.status === 'ready'
          const effectiveStatus = downgraded ? (validFallback ? 'static-fallback' : 'failed') : existing.status
          const viewToken = null
          projected.set(outing.id, {
            visitId: existing.visitId,
            worldId: existing.worldId,
            placeId: existing.placeId,
            dayKey: existing.dayKey,
            daypart: existing.daypart,
            status: effectiveStatus,
            generationId: existing.generationId,
            taskId: existing.taskId,
            artifact: existing.artifact,
            viewToken,
            hidden: info?.hidden ?? false,
            fallbackAssetKey: validFallback,
            ...(fallbackMediaUrl ? { fallbackMediaUrl } : {}),
            sourceLabel: existing.sourceLabel,
            canRegenerate: false,
            error: downgraded && !existing.error ? 'unavailable' : existing.error,
          })
        }
        continue
      }
      const fallbackMediaUrl = fallbackMediaFor(compiled.fallbackAssetKey, outing.worldId)
      const canRegenerate = 'brief' in compiled && canInspect(compiled.brief) && existing?.status !== 'outcome_unknown' && settings.enabled && !!settings.limit && !inFlight.has(outing.id) && existing?.status !== 'generating'
        && !!options.worldScope(outing.worldId) && !!resolveBindingForTarget(settings.target)
      if (existing && 'brief' in compiled) {
        const info = existing.artifact ? hub.artifactInfo(existing.artifact.id) : null
        const missingReadyBlob = existing.status === 'ready' && (!existing.artifact ||
          !validOutput(existing.artifact, outing.id, extensionDigest(compiled.brief)))
        const effectiveStatus = missingReadyBlob ? (compiled.fallbackAssetKey ? 'static-fallback' : 'failed') : existing.status
        const viewToken = !missingReadyBlob && existing.status === 'ready' && existing.artifact && info?.available
          ? hub.issueViewToken(existing.artifact.id, client)
          : null
        projected.set(outing.id, {
          visitId: existing.visitId,
          worldId: existing.worldId,
          placeId: existing.placeId,
          dayKey: existing.dayKey,
          daypart: existing.daypart,
          status: effectiveStatus,
          generationId: existing.generationId,
          taskId: existing.taskId,
          artifact: existing.artifact,
          viewToken,
          hidden: info?.hidden ?? false,
          fallbackAssetKey: compiled.fallbackAssetKey,
          ...(fallbackMediaUrl ? { fallbackMediaUrl } : {}),
          sourceLabel: compiled.sourceLabel,
          canRegenerate,
          error: missingReadyBlob && !existing.error ? 'unavailable' : existing.error,
        })
      } else {
        projected.set(outing.id, {
          visitId: outing.id,
          worldId: outing.worldId,
          placeId: outing.place,
          dayKey: compiled.dayKey,
          daypart: compiled.daypart,
          status: compiled.fallbackAssetKey ? 'static-fallback' : 'idle',
          generationId: null,
          taskId: null,
          artifact: null,
          viewToken: null,
          hidden: false,
          fallbackAssetKey: compiled.fallbackAssetKey,
          ...(fallbackMediaUrl ? { fallbackMediaUrl } : {}),
          sourceLabel: compiled.sourceLabel,
          canRegenerate,
          error: null,
        })
      }
    }

    // The trusted paper is a separate inset. A restored page may have no
    // generator or no longer have the pack, but still owns its item record.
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
        ...currentSettings(LOCAL_WORLD_ID, currentOwner),
        availableTargets: availableTargets(),
        usageToday: summary,
      },
      items: recent.flatMap(id => projected.get(id) ?? []),
    })
  }

  return {
    syncImageProvider,
    reconcile,
    view,
    busy: () => inFlight.size > 0,
    idle: async () => {
      while (inFlight.size > 0) {
        await Promise.allSettled([...inFlight.values()])
      }
    },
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
      for (const item of vignettes.values()) {
        if (ownerKey(item.owner ?? currentOwner) !== currentOwnerKey) continue
        if (rows.has(item.visitId)) continue
        const info = item.artifact ? hub.artifactInfo(item.artifact.id) : null
        rows.set(item.visitId, {
          visitId: item.visitId,
          worldId: item.worldId,
          placeId: item.placeId,
          dayKey: item.dayKey,
          daypart: item.daypart,
          status: item.status,
          generationId: item.generationId,
          taskId: item.taskId,
          artifact: item.artifact,
          fallbackAssetKey: item.fallbackAssetKey,
          sourceLabel: item.sourceLabel,
          hidden: info?.hidden ?? false,
          error: item.error,
          atMs: item.atMs,
        })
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
      if (closed || !settingsLedger || !vignetteLedger) return 'unavailable'
      if (!client.startsWith('book:')) return 'permission-denied'
      const parsed = worldSceneCommandSchema.safeParse(raw)
      if (!parsed.success) return 'invalid'
      const cmd = parsed.data
      if (cmd.type === 'world.scenes.configure') {
        const owner = activeOwner()
        if (!owner) return 'inactive'
        const settings = currentSettings(LOCAL_WORLD_ID, owner)
        if (cmd.expectedRevision !== settings.revision) return 'stale-version'
        if (cmd.enabled) {
          if (!cmd.target || !cmd.limit || !resolveBindingForTarget(cmd.target)) return 'inactive'
        }
        const nextRevision = settings.revision + 1
        appendFact({
          kind: 'settings',
          owner,
          worldId: LOCAL_WORLD_ID,
          revision: nextRevision,
          enabled: cmd.enabled,
          target: cmd.target,
          limit: cmd.limit,
          atMs: clock.nowMs(),
        })
        budget.configure(toBudgetPolicy(sharedLimit))
        options.changed()
        reconcile()
        return undefined
      }
      if (historicalVignettes.has(vignetteKey(activeOwner(), cmd.visitId))) return 'permission-denied'
      updateGeneratingVignettes()
      const facts = options.life.facts()
      const outing = facts.outings.find(row => row.id === cmd.visitId)
      const settings = currentSettings(outing?.worldId)
      if (!settings.enabled || !settings.limit || !resolveBindingForTarget(settings.target)) return 'inactive'
      if (vignettes.get(vignetteKey(activeOwner(), cmd.visitId))?.status === 'outcome_unknown') return 'outcome-unknown'
      if (inFlight.has(cmd.visitId) || vignettes.get(vignetteKey(activeOwner(), cmd.visitId))?.status === 'generating') return 'busy'
      if (!outing || !outing.visit) return 'not-found'
      if (!options.worldScope(outing.worldId)) return 'inactive'
      const compiled = compileVisitSceneBrief({
        outing,
        items: facts.items,
        registry,
        clock,
        nowMs: clock.nowMs(),
      })
      if (!compiled) return 'invalid'
      if (!canInspect(compiled.brief)) return 'unsupported-capability'
      void runForVisit(cmd.visitId, { regenerate: true })
      return undefined
    },
    triggerVisitNow: async (visitId: string, regenerate = false) => runForVisit(visitId, { regenerate }),
    retirePack: (packId: string) => {
      let touched = false
      for (const run of activeRuns.values()) {
        if (run.packId === packId) {
          run.aborted = true
          touched = true
        }
      }
      if (touched) options.changed()
    },
    close: () => {
      closed = true
      unbindSceneRecovery()
      inFlight.clear()
      activeRuns.clear()
    },
  }
}

export type WorldScenesService = ReturnType<typeof createWorldScenes>
