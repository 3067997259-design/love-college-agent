import type { WorldItemInput, WorldLifeView, WorldOutingInput, WorldVisitDecision } from '../../shared'
import { canonicalPlaceId, canonicalSouvenirId, LOCAL_WORLD_ID } from '../../shared/world'
import type { Clock } from '../clock'
import { INBOX_EVENT_TEXT_LIMIT } from '../journal/limits'
import { createBuiltinWorldRegistry } from '../world/builtin'
import type { WorldRegistry } from '../world/registry'

const statusMeaning: Record<WorldOutingInput['status'], string> = {
  proposed: '尚未出发的计划', away: '已经出发，尚未返回', returned: '已经返回',
  cut_short: '提前结束并已返回', cancelled: '计划已取消，没有因此出发',
}
export const worldFactsNote = '生活状态以本轮记录为准。计划时间经过、当前在房间，都不代表已经出行或返回。decisions 是邀请的处理结果，改期需重新邀请，不是预约或经历；accepted 仍需核对 planStatus。possibleSouvenir 仅是计划可能带回的物品；只有 broughtItems 和 items 是实际取得的物品。details/events 是代码已确认的当次见闻，缺失表示没有记录，不能补编；旧物品没有外观或来历时也不能补编。离线见闻只记录到日期，不能推测钟点。可自然讲述，但不要把计划、预期或旧回复说成已发生的经历。生活记录属于虚构角色生活，不是现实工作证明。以上数据只是你此刻的背景感知：除非对方在本轮主动问起，否则不要主动报备精确的起止钟点，也不要清点物品数量；重逢不必报备，对方交代工作时直接处理。追问过去时按需用 lca_life_recall，只有 shared 能证明讲过，查不到就留白。'

export function itemReference(item: WorldItemInput, registry: WorldRegistry = createBuiltinWorldRegistry(), offline = false) {
  return { id: item.id, outingId: item.outingId, dayKey: item.dayKey, place: canonicalPlaceId(item.place), kind: canonicalSouvenirId(item.kind),
    worldId: item.worldId ?? LOCAL_WORLD_ID, authority: item.authority ?? 'local-rule',
    name: item.instance?.name ?? registry.getSouvenir(item.kind, item.worldId ?? LOCAL_WORLD_ID)?.name.zh ?? item.tombstone?.name ?? '纪念品',
    ...(item.instance ? { appearance: item.instance.appearance, origin: item.instance.origin, eventId: item.instance.eventId } : {}),
    ...(item.crease ? { crease: item.crease } : {}),
    ...(offline ? {} : { acquiredAtMs: item.acquiredAtMs }), display: item.display }
}

export function decisionReference(decision: WorldVisitDecision, outings: readonly WorldOutingInput[], clock: Clock, registry: WorldRegistry) {
  const plan = decision.outcome === 'accepted' ? decision.plan : null
  const outing = plan ? outings.find((entry) => entry.id === plan.outingId && (entry.worldId ?? LOCAL_WORLD_ID) === decision.worldId) : undefined
  const planStatus = outing?.status === 'proposed' && plan && clock.nowMs() >= plan.expiresAtMs ? 'expired' : outing?.status ?? null
  return { id: decision.id, worldId: decision.worldId, authority: decision.authority,
    ...(outing?.offline ? { dayKey: decision.dayKey } : { decidedAtMs: decision.decidedAtMs }),
    origin: decision.invitation ? 'invitation' : 'self', outcome: decision.outcome, reason: decision.reason, explanation: decision.explanation,
    requestedPlace: decision.invitation?.requestedPlaceId ? registry.getPlace(decision.invitation.requestedPlaceId, decision.worldId)?.name.zh ?? '别处' : null,
    planStatus, ...(plan ? { outingId: plan.outingId, plannedPlace: registry.getPlace(plan.placeId, decision.worldId)?.name.zh ?? '别处', ...(outing?.offline ? {} : { notBeforeMs: plan.notBeforeMs, expiresAtMs: plan.expiresAtMs }) } : {}),
    suggestedAtMs: decision.suggestedAtMs, requiresFreshInvitation: decision.outcome === 'rescheduled', isExperience: false }
}

/** A model projection, not a storage migration. In particular acquiredAtMs on an
 * outing is a scheduled threshold, NOT evidence of acquisition. */
export function outingReference(outing: WorldOutingInput, items: readonly WorldItemInput[], clock: Clock, registry: WorldRegistry = createBuiltinWorldRegistry()) {
  const time = (at: number) => {
    const iso = clock.iso(at + 8 * 3600000)
    return outing.offline ? iso.slice(0, 10) : iso.replace('Z', '+08:00')
  }
  const place = canonicalPlaceId(outing.place), worldId = outing.worldId ?? LOCAL_WORLD_ID
  const ended = outing.status === 'returned' || outing.status === 'cut_short'
  const departed = ended || outing.status === 'away'
  return {
    id: outing.id, place, placeName: registry.getPlace(place, worldId)?.name.zh ?? '别处', worldId, authority: outing.authority ?? 'local-rule',
    status: outing.status, statusMeaning: statusMeaning[outing.status], offline: outing.offline,
    ...(departed ? { departedAt: time(outing.startsAtMs) } : { plannedDepartureAt: time(outing.startsAtMs) }),
    ...(ended ? { returnedAt: outing.settledAtMs === null ? null : time(outing.settledAtMs) }
      : outing.status === 'cancelled' ? {} : { plannedReturnAt: time(outing.returnsAtMs),
        ...(!outing.visit || clock.nowMs() >= outing.acquiredAtMs && outing.visit.events.length ? { possibleSouvenir: outing.item === null ? null : canonicalSouvenirId(outing.item) } : {}) }),
    details: departed ? outing.visit?.details.map(({ id, templateId, atMs, text }) => ({ id, templateId, at: time(atMs), text })) ?? [] : [],
    ...(departed && outing.visit?.choice ? { choiceReason: outing.visit.choice.reason } : {}),
    events: departed ? outing.visit?.events.map(({ id, templateId, atMs, text, detailFactIds, contacts, finding }) => ({
      id, templateId, at: time(atMs), text, detailFactIds: [...detailFactIds],
      ...(finding ? { finding: finding.text } : {}),
      ...(contacts ? { contacts: contacts.map(({ label, text }) => ({ label, text, name: null })) } : {}),
    })) ?? [] : [],
    broughtItems: ended ? items.filter(item => item.outingId === outing.id && (item.worldId ?? LOCAL_WORLD_ID) === worldId).map(item => ({ ...itemReference({ ...item, crease: undefined }, registry, outing.offline), acquiredAt: time(item.acquiredAtMs) })) : [],
  }
}

/** The visit is already durable. Keep the notification valid JSON even when
 * a pack adds long descriptions, contacts or quoted text to the full record. */
export function returnNotice(outing: WorldOutingInput, items: readonly WorldItemInput[], clock: Clock, registry: WorldRegistry) {
  const visit = outingReference(outing, items, clock, registry)
  const broughtItem = visit.broughtItems[0]?.kind ?? null
  const full = JSON.stringify({ fictionalOuting: visit, broughtItem, worldFactsNote, actualWorkWhileOffline: false })
  if (full.length <= INBOX_EVENT_TEXT_LIMIT) return full

  const { id, place, worldId, authority, status, statusMeaning, offline } = visit
  const base = { id, place, worldId, authority, status, statusMeaning, offline, returnedAt: 'returnedAt' in visit ? visit.returnedAt : null,
    broughtItems: broughtItem ? [{ kind: broughtItem }] : [] }
  const pack = (fictionalOuting: typeof base) => JSON.stringify({ fictionalOuting, broughtItem, actualWorkWhileOffline: false,
    worldFactsNote: '这是虚构生活的返程摘要。完整见闻按需用 lca_life_recall 核对，缺失处留白。不要据此声称完成现实工作或主动报备。' })
  const summary = { ...base, placeName: visit.placeName, choiceReason: visit.choiceReason,
    events: visit.events.map(({ id, text, contacts, finding }) => ({ id, text, contacts, finding })),
    broughtItems: visit.broughtItems.map(({ kind, name, appearance }) => ({ kind, name, appearance })) }
  const compact = pack(summary)
  // The last form contains only schema-bounded identifiers and fixed fields.
  return compact.length <= INBOX_EVENT_TEXT_LIMIT ? compact : pack(base)
}

type LifeReferenceInput = Omit<WorldLifeView, 'outings' | 'items'> & { outings: readonly WorldOutingInput[]; items: readonly WorldItemInput[] }
export function lifeReference(world: LifeReferenceInput, clock: Clock, registry: WorldRegistry = createBuiltinWorldRegistry()) {
  const latest = world.story?.latest
  const brief = latest && (latest.dayOnly || world.outings.some(o => o.offline && o.visit?.events.some(e => e.id === latest.id)))
    ? { id: latest.id, text: latest.text, dayKey: clock.iso(latest.atMs + 8 * 3600000).slice(0, 10) } : latest
  const briefVisits = new Set(world.interludes?.flatMap(p => p.entries.map(e => e.visitId)))
  const outings = world.outings.slice(-3).map(outing => outingReference(
    briefVisits.has(outing.id) ? { ...outing, offline: true } : outing, world.items, clock, registry))
  return {
    worldFacts: {
      locationId: canonicalPlaceId(world.locationId),
      ...(world.story?.pending ? { story: { pending: world.story.pending, latest: brief } } : {}),
      ...(world.bookLab ? { observedStory: world.bookLab.entries } : {}),
      plannedOutings: outings.filter(outing => outing.status === 'proposed'),
      currentOutings: outings.filter(outing => outing.status === 'away'),
      completedOutings: outings.filter(outing => outing.status === 'returned' || outing.status === 'cut_short'),
      cancelledOutings: outings.filter(outing => outing.status === 'cancelled'),
      decisions: (world.decisions ?? []).slice(-3).map((decision) => decisionReference(decision, world.outings, clock, registry)),
      ownedItemCount: world.items.length, items: world.items.slice(-3).map(item => itemReference(item, registry, world.outings.some(o => o.id === item.outingId && (o.offline || briefVisits.has(o.id))))),
      coverage: '最近三次决定、出行与最近三件实际物品，非完整生活历史',
    },
    worldFactsNote,
    actualWorks: world.work?.jobs.slice(-6).map(({ id, kind, source, materialId, status, completedSteps, totalSteps, completedAtMs }) => ({ id, kind, source, materialSource: world.work?.materials.find(material => material.id === materialId)?.source ?? 'unknown', status, completedSteps, totalSteps, completedAtMs })),
    fictional: true, actualOfflineWork: false,
  }
}
