import { createHash } from 'node:crypto'
import type { VisualSnapshotV2 } from 'lca-entelecheia'
import {
  RC1_MAX_CHARACTERS,
  RC1_RESERVED_KEYS,
  RC1_SCHEMA,
  RC1_WORKFLOW,
  SNAPSHOT_V2_SCHEMA,
  type Rc1Character,
  type Rc1SceneRequest,
  type Rc1Target,
  type VisualLateReason,
} from '../../../shared/atelier-rc1'
import type {
  PageVisualSlot,
  Tier0PaperArtifactSpec,
  Tier0PaperSpec,
  Tier1AtelierState,
} from '../../../shared/world-atelier'
import type { VisualMomentFacts } from '../engine/entelecheia-bridge'
import { encodeRc1Request, encodeSnapshotV2Request } from '../atelier/rc1-wire'

const DAYPART_TIME_LABEL: Record<VisualMomentFacts['daypart'], string> = {
  morning: '清晨微光',
  day: '白昼晴光',
  evening: '黄昏落日',
  night: '夜色灯影',
}

/**
 * Sanitize any internal LCA identifier into a strict `lca.scene/1` ID:
 * `/^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/` and never in `RC1_RESERVED_KEYS`.
 */
export function sanitizeRc1Id(raw: string, fallbackPrefix = 'id'): string {
  const cleaned = raw.replace(/[^A-Za-z0-9._:-]/g, '_').replace(/^[^A-Za-z0-9]+/, '')
  let id = cleaned.length > 0 ? cleaned.slice(0, 96) : `${fallbackPrefix}_${createHash('sha256').update(raw).digest('hex').slice(0, 12)}`
  if (RC1_RESERVED_KEYS.has(id)) {
    id = `${fallbackPrefix}_${id}`.slice(0, 96)
  }
  return id
}

function sanitizeSingleLine(raw: string, maxChars: number): string {
  const withoutControls = [...raw]
    .filter((ch) => {
      const code = ch.codePointAt(0) ?? 0
      if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return code === 0x09 || code === 0x0a || code === 0x0d
      if ((code >= 0x202a && code <= 0x202e) || (code >= 0x2066 && code <= 0x2069)) return false
      return true
    })
    .join('')
  const compact = withoutControls
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return [...compact].slice(0, maxChars).join('')
}

/**
 * Four-Gate Epistemic & Camera Filter:
 *   Gate 1: Fact established at `<= facts.atTick`
 *   Gate 2: Observer witnessed (`public` or `observerId` in `witnessedBy`)
 *   Gate 3: Container/camera unoccluded (`private_container` stripped COMPLETELY before prompt or negative text)
 *   Gate 4: Outbound authorization (checked during RC1 compilation)
 */
export function filterVisibleVisualFacts(facts: VisualMomentFacts) {
  const visibleEntities = facts.entities.filter(e => {
    // Gate 1: established on or before page tick
    if (e.establishedAtTick > facts.atTick) return false
    // Gate 2: observer must have witnessed non-public entity
    const witnessed = e.witnessedBy.includes(facts.observerId)
    if (e.visibility !== 'public' && !witnessed) return false
    // Gate 3: unoccluded by private container (H08: hidden bag petal NEVER enters prompt OR negative prompt)
    if (e.visibility === 'private_container' && !witnessed) return false
    return true
  })

  const visibleEvents = facts.entries.filter(ev => {
    if (ev.atTick > facts.atTick) return false
    if (ev.visibility === 'private' && !ev.witnessIds.includes(facts.observerId)) return false
    return true
  })

  const visibleActors = facts.actors.filter(a => a.placeId === facts.placeId)
  return { visibleEntities, visibleEvents, visibleActors }
}

/**
 * Tier 0 offline native paper representation — 100% deterministic, zero Atelier dependency.
 * Every artifact carries `contrastOutline: true` for red-green color-weakness readability.
 */
export function buildTier0Paper(facts: VisualMomentFacts): Tier0PaperSpec {
  const { visibleEntities } = filterVisibleVisualFacts(facts)
  const artifacts: Tier0PaperArtifactSpec[] = visibleEntities.map(e => ({
    entityId: e.entityId,
    stateRevision: e.stateRevision,
    variant: e.artifactVariant,
    label: e.labelAtPage,
    contrastOutline: true,
    ...(e.descriptionAtPage ? { caption: e.descriptionAtPage } : {}),
  }))

  const activeDraft = facts.worldDraft && facts.worldDraft.placeId === facts.placeId
    ? facts.worldDraft
    : null

  return {
    backdropKey: `${facts.placeId}:${facts.daypart}`,
    placeId: facts.placeId,
    placeLabel: facts.placeLabel,
    daypart: facts.daypart,
    weather: facts.weather,
    artifacts,
    ...(activeDraft ? {
      worldDraftStage: activeDraft.stage,
      surfaceTraces: [...activeDraft.surfaceTraces],
    } : {}),
  }
}

export function buildSlotId(facts: Pick<VisualMomentFacts, 'worldId' | 'branchId' | 'dayOfBook' | 'sceneId'>): string {
  return `slot:${facts.worldId}:${facts.branchId}:d${facts.dayOfBook}:${sanitizeRc1Id(facts.sceneId, 'scene')}`
}

export function buildPageVisualSlot(
  facts: VisualMomentFacts,
  tier1Atelier: Tier1AtelierState,
  options?: { canRequestRender?: boolean; legacyHistoryPhotoUrl?: string | null },
): PageVisualSlot {
  return {
    slotId: buildSlotId(facts),
    worldId: facts.worldId,
    branchId: facts.branchId,
    epoch: facts.epoch,
    dayOfBook: facts.dayOfBook,
    atTick: facts.atTick,
    eventId: facts.eventId,
    sceneId: facts.sceneId,
    sceneRevision: facts.sceneRevision,
    observerId: facts.observerId,
    perspective: facts.perspective,
    tier0Paper: buildTier0Paper(facts),
    tier1Atelier,
    canRequestRender: options?.canRequestRender ?? false,
    ...(options?.legacyHistoryPhotoUrl !== undefined ? { legacyHistoryPhotoUrl: options.legacyHistoryPhotoUrl } : {}),
  }
}

export type CompileRc1Result =
  | { ok: true; request: Rc1SceneRequest; canonicalBody: string; sha256: string }
  | { ok: false; status: 'refused_local_only' | 'failed'; refusalReason: string; code: string }

/**
 * Compile a `VisualMomentFacts` snapshot into a strictly validated `lca.scene/1` wire request.
 * Enforces all 4 hard gates:
 *   1. Fact established at `<= atTick`
 *   2. Observer witnessed
 *   3. Private containers stripped BEFORE prompt composition (zero mention in positive OR negative prompt)
 *   4. Outbound external-send authorization + refusal on unsupported hard constraints (never silent downgrade)
 */
export function compileVisualToRc1(
  facts: VisualMomentFacts,
  target: Rc1Target,
  options?: {
    externalAuthorized?: boolean
    requiresUnsupportedHardConstraint?: string | null
    encounterIndex?: number
  },
): CompileRc1Result {
  // Gate 4a: Explicit outbound authorization when Atelier target is external
  if (target.mode === 'external' && !options?.externalAuthorized) {
    return {
      ok: false,
      status: 'refused_local_only',
      code: 'external_not_authorized',
      refusalReason: '当前画室配置为外发模式（external），尚未获得外发预算确认；已留在本地纸面显示，未发出任何外发请求。',
    }
  }

  // Gate 4b: Never silently drop unsupported hard constraints
  if (options?.requiresUnsupportedHardConstraint) {
    return {
      ok: false,
      status: 'refused_local_only',
      code: 'unsupported_hard_constraint',
      refusalReason: `当前画面依赖 lca.scene/1 暂不支持的硬约束（${options.requiresUnsupportedHardConstraint}），已保留离线纸面呈现，不降级外发。`,
    }
  }

  // Gates 1-3: Strip unestablished, unwitnessed, and private-container items completely
  const { visibleEntities, visibleEvents, visibleActors } = filterVisibleVisualFacts(facts)

  const observerId = sanitizeRc1Id(facts.observerId, 'obs')
  const characters: Rc1Character[] = []
  const seenCharIds = new Set<string>()

  // Camera invariant: first_person MUST include observer with visible: false
  if (facts.perspective === 'first_person') {
    characters.push({ id: observerId, visible: false })
    seenCharIds.add(observerId)
  }

  for (const actor of visibleActors) {
    if (characters.length >= RC1_MAX_CHARACTERS) break
    const charId = sanitizeRc1Id(actor.actorId, 'actor')
    if (seenCharIds.has(charId)) continue
    seenCharIds.add(charId)
    const action = sanitizeSingleLine(actor.activitySummary, 240)
    characters.push({
      id: charId,
      visible: actor.actorId === facts.observerId ? false : actor.visibleToObserver,
      ...(action ? { action } : {}),
    })
  }

  // Build clean natural-language scene brief strictly from Gate 1-3 survivors (zero private details / zero negative spoilers)
  const lines: string[] = []
  lines.push(`地点：${sanitizeSingleLine(facts.placeLabel, 64)}，时段：${DAYPART_TIME_LABEL[facts.daypart]}，天气：${sanitizeSingleLine(facts.weather || '晴朗', 32)}。`)

  const visibleOthers = visibleActors.filter(a => a.actorId !== facts.observerId && a.visibleToObserver)
  if (visibleOthers.length > 0) {
    const desc = visibleOthers
      .map(a => `${sanitizeSingleLine(a.appellationAtPage, 32)}（${sanitizeSingleLine(a.activitySummary, 80)}）`)
      .join('；')
    lines.push(`画面中的人物：${desc}。`)
  } else {
    lines.push('画面为静景与日常细节，无额外人物正脸出镜。')
  }

  if (visibleEntities.length > 0) {
    const props = visibleEntities
      .slice(0, 8)
      .map(e => `${sanitizeSingleLine(e.labelAtPage, 40)}[${sanitizeSingleLine(e.artifactVariant, 40)}]`)
      .join('、')
    lines.push(`可见纸上物证与器物：${props}。`)
  }

  if (facts.worldDraft && facts.worldDraft.placeId === facts.placeId && facts.worldDraft.stage !== 'blank') {
    const traceDesc = facts.worldDraft.surfaceTraces.length > 0
      ? `，可见痕迹：${facts.worldDraft.surfaceTraces.join('、')}`
      : ''
    lines.push(`世界草稿状态：${sanitizeSingleLine(facts.worldDraft.label, 48)}（${facts.worldDraft.stage}${traceDesc}）。`)
  }

  const latestEvent = visibleEvents.at(-1)
  if (latestEvent?.summary) {
    lines.push(`当下记事：${sanitizeSingleLine(latestEvent.summary, 160)}。`)
  }

  const requestText = lines.join('\n')
  const payload: Rc1SceneRequest = {
    schema: RC1_SCHEMA,
    workflow: RC1_WORKFLOW,
    target,
    request: requestText,
    scene: {
      world_id: sanitizeRc1Id(facts.worldId, 'world'),
      branch_id: sanitizeRc1Id(facts.branchId, 'branch'),
      event_id: sanitizeRc1Id(facts.eventId ?? `ambient_d${facts.dayOfBook}_t${facts.atTick}`, 'ev'),
      id: sanitizeRc1Id(facts.sceneId, 'scene'),
      revision: Math.max(1, Math.trunc(facts.sceneRevision)),
      place: sanitizeRc1Id(facts.placeId, 'place'),
      time: DAYPART_TIME_LABEL[facts.daypart],
      ...(options?.encounterIndex && options.encounterIndex >= 1 && options.encounterIndex <= 9999
        ? { encounter: Math.trunc(options.encounterIndex) }
        : {}),
    },
    camera: facts.perspective === 'first_person'
      ? { perspective: 'first_person', observer: observerId }
      : { perspective: 'third_person' },
    characters,
  }

  const validated = encodeRc1Request(payload, target)
  if (!validated.ok) {
    return {
      ok: false,
      status: 'failed',
      code: validated.code,
      refusalReason: `场景协议校验未通过（${validated.code}: ${validated.detail}），已保留离线纸面。`,
    }
  }

  return {
    ok: true,
    request: validated.value,
    canonicalBody: validated.canonicalBody,
    sha256: validated.sha256,
  }
}

export interface DebutCharacterAnchor {
  externalId: string
  name: string
  visualAnchor: Record<string, unknown>
}

export type CompileSnapshotV2Result =
  | {
      ok: true
      schema: typeof SNAPSHOT_V2_SCHEMA
      snapshot: VisualSnapshotV2
      canonicalBody: string
      sha256: string
      debutAnchors: DebutCharacterAnchor[]
    }
  | { ok: false; status: 'refused_local_only' | 'failed'; refusalReason: string; code: string }

/**
 * Compile a `VisualSnapshotV2` exported from Entelecheia Core v1 into a capability-negotiated
 * `visual-snapshot/2` public order envelope, preserving `visualIdentityAnchor` and `shot.must_constraints`.
 */
export function compileVisualToSnapshotV2Order(
  facts: VisualMomentFacts,
  snapshot: VisualSnapshotV2,
  target: Rc1Target,
  options?: {
    externalAuthorized?: boolean
    requiresUnsupportedHardConstraint?: string | null
  },
): CompileSnapshotV2Result {
  if (target.mode === 'external' && !options?.externalAuthorized) {
    return {
      ok: false,
      status: 'refused_local_only',
      code: 'external_not_authorized',
      refusalReason: '画室已切为外发模式（external），未获外发预算确认前留在本地纸面显示，未发出外发请求。',
    }
  }

  if (options?.requiresUnsupportedHardConstraint) {
    return {
      ok: false,
      status: 'refused_local_only',
      code: 'unsupported_hard_constraint',
      refusalReason: `画面依赖未支持的硬约束（${options.requiresUnsupportedHardConstraint}），留在离线纸面呈现，不降级外发。`,
    }
  }

  if (
    !snapshot
    || snapshot.format !== SNAPSHOT_V2_SCHEMA
    || snapshot.scope.world !== facts.worldId
    || snapshot.scope.branch !== facts.branchId
    || snapshot.scene.id !== facts.sceneId
  ) {
    return {
      ok: false,
      status: 'failed',
      code: 'snapshot_scope_mismatch',
      refusalReason: 'visual-snapshot/2 快照与页面世界、分支或场景标识不一致，已保留离线纸面。',
    }
  }

  const encoded = encodeSnapshotV2Request(snapshot, target)
  if (!encoded.ok) {
    return {
      ok: false,
      status: 'failed',
      code: encoded.code,
      refusalReason: `visual-snapshot/2 协议校验未通过（${encoded.code}: ${encoded.detail}），已保留离线纸面。`,
    }
  }

  const observerId = snapshot.view.mode === 'first_person' ? snapshot.view.observer : undefined
  const debutAnchors: DebutCharacterAnchor[] = []
  for (const ent of snapshot.entities) {
    if (ent.role !== 'person' || ent.id === 'taozi' || ent.id === observerId) continue
    if (ent.visible === false) continue
    if (!ent.visualIdentityAnchor || typeof ent.visualIdentityAnchor !== 'object') continue
    debutAnchors.push({
      externalId: ent.id,
      name: sanitizeSingleLine(ent.name || ent.id, 64) || ent.id,
      visualAnchor: structuredClone(ent.visualIdentityAnchor) as unknown as Record<string, unknown>,
    })
  }

  return {
    ok: true,
    schema: SNAPSHOT_V2_SCHEMA,
    snapshot,
    canonicalBody: encoded.canonicalBody,
    sha256: encoded.sha256,
    debutAnchors,
  }
}

export interface DeliveryAttributionInput {
  worldId: string
  branchId: string
  epoch: number
  eventId: string | null
  sceneId: string
  sceneRevision: number
  intentGen: number
}

export type DeliveryPlacementResult =
  | { outcome: 'current-candidate' }
  | { outcome: 'historical-late'; lateReason: VisualLateReason }
  | { outcome: 'rejected-scope'; reason: string }

/**
 * Authoritative late-delivery & branch/epoch guard:
 * Never lets an out-of-order or stale-epoch Atelier render hijack the live page.
 */
export function classifyDeliveryPlacement(
  delivery: DeliveryAttributionInput,
  live: {
    worldId: string
    branchId: string
    epoch: number
    eventId: string | null
    sceneId: string
    sceneRevision: number
    intentGen: number
  },
): DeliveryPlacementResult {
  if (delivery.worldId !== live.worldId) {
    return { outcome: 'rejected-scope', reason: 'world_mismatch' }
  }
  if (delivery.branchId !== live.branchId) {
    return { outcome: 'rejected-scope', reason: 'branch_mismatch' }
  }
  if (delivery.epoch !== live.epoch) {
    return { outcome: 'rejected-scope', reason: 'epoch_mismatch' }
  }
  if (delivery.eventId !== live.eventId || delivery.sceneId !== live.sceneId) {
    return { outcome: 'historical-late', lateReason: 'event-advanced' }
  }
  if (delivery.sceneRevision !== live.sceneRevision) {
    return { outcome: 'historical-late', lateReason: 'revision-superseded' }
  }
  if (delivery.intentGen !== live.intentGen) {
    return { outcome: 'historical-late', lateReason: 'intent-replaced' }
  }
  return { outcome: 'current-candidate' }
}
