import type { WorldItemInput, WorldLifeView, WorldOutingInput, WorldVisitDecision } from '../../shared'
import { together, travelRef } from './attendance'
import { canonicalPlaceId, canonicalSouvenirId, LOCAL_WORLD_ID } from '../../shared/world'
import type { Clock } from '../clock'
import { INBOX_EVENT_TEXT_LIMIT } from '../journal/limits'
import { createBuiltinWorldRegistry } from '../world/builtin'
import type { WorldRegistry } from '../world/registry'
import type { openChronicle } from './chronicle'

const statusMeaning: Record<WorldOutingInput['status'], string> = {
  proposed: '尚未出发的计划', away: '已经出发，尚未返回', returned: '已经返回',
  cut_short: '提前结束并已返回', cancelled: '计划已取消，没有因此出发',
}
export const worldFactsNote = [
  '本块仅作心底背景，闲聊时不要主动播报钟点、星期、位置或物品；换话题后不重复已交付的结果。对方交代工作就直接做，重逢无需报备、清点物品或报钟点。',
  '生活记录只证明虚构经历，不能证明现实工作。时间经过、人在房间都不代表已经出行或返回。decisions 是邀请处理，改期要重新邀请，accepted 仍要看 planStatus。possibleSouvenir 是可能取得的物品，只有 broughtItems 和 items 证明取得。',
  '见闻以 details/events 为准，离线只有日期；可以说此刻的感受，不能添写动作、动机、钟点或旧物来历，且须化为第一人称自然表达，不生硬照搬第三人称原句，刚动身时不抢背目的地景物。同一条 details/events 见闻只要在对话里提过一次就算讲完翻篇，后续在当地闲聊或返程时直接回应对方当下的话，绝不换词反复刷同一处景物（如同一道潮线或树影），也不必每轮都描写所在地环境。closedAppointment 已核实约定结果，后来路过同一地点不能证明赴约。没有记录就说不清楚。',
  '邀请不等于同行。用 lca_life_outing 选择同去 together 或独自 solo，也可婉拒、改期（明确现在就走可同轮 depart；计划待出发时自然询问或应下，不说“我已经应下了”这类状态腔）。出发、加入、离开、返程用当前 travelRef。主动邀请用 initiator=taozi，等待对方表态。用户先走用 leave，她留在原处。她自己也回去才用 return。普通聊天、远程工作和翻看旧景（lca_life_scene）都不改变位置。只有明确安排全天才改作息。',
  'togetherNow 表示此刻同行；查共同亲历用 observer=together，只算标记的现场见闻。个人发现、私下交往、事后转述和翻看插图不自动算共同亲历。',
  '追问过去用 lca_life_recall 定向查一次。已过期无需寻找下落。首次讲赴约经过查 kind=revisit，把 retelling 作为完整一句自然融进话里（已讲过则不必重复背原句）。问是否告诉过对方必须查 observer=shared，分开发生日和讲述日，未查到不等于没说过。',
].join('')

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
    ...(decision.intent ? { proposedParty: decision.intent.participantIds.includes('user') ? 'together' : 'solo',
      purpose: decision.intent.purpose, suggestedBy: decision.intent.actorId } : {}),
    origin: decision.invitation && decision.intent?.actorId !== 'taozi' ? 'invitation' : 'self', outcome: decision.outcome, reason: decision.reason, explanation: decision.explanation,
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
  const spans = outing.attendance?.filter(row => row.actorId === 'user')
  const seen = new Set(spans?.flatMap(row => row.witnessedIds))
  return {
    id: outing.id, place, placeName: registry.getPlace(place, worldId)?.name.zh ?? '别处', worldId, authority: outing.authority ?? 'local-rule',
    ...(outing.status === 'proposed' || outing.status === 'away' ? { travelRef: travelRef(outing) } : {}),
    ...(outing.status === 'away' ? { togetherNow: !!together(outing) } : {}),
    ...(spans?.length ? { participation: spans.slice(-3).map(row => ({ arrival: row.arrival, end: row.end })) } : {}),
    status: outing.status, statusMeaning: statusMeaning[outing.status], offline: outing.offline,
    ...(departed ? { departedAt: time(outing.startsAtMs) } : { plannedDepartureAt: time(outing.startsAtMs) }),
    ...(ended ? { returnedAt: outing.settledAtMs === null ? null : time(outing.settledAtMs) }
      : outing.status === 'cancelled' ? {} : { plannedReturnAt: time(outing.returnsAtMs),
        ...(!outing.visit || clock.nowMs() >= outing.acquiredAtMs && outing.visit.events.length ? { possibleSouvenir: outing.item === null ? null : canonicalSouvenirId(outing.item) } : {}) }),
    details: departed ? outing.visit?.details.map(({ id, templateId, atMs, text }) => ({ id, templateId, at: time(atMs), text, ...(seen.has(id) ? { together: true } : {}) })) ?? [] : [],
    ...(departed && outing.visit?.choice ? { choiceReason: outing.visit.choice.reason } : {}),
    events: departed ? outing.visit?.events.map(({ id, templateId, atMs, text, detailFactIds, contacts, finding }) => ({
      id, templateId, at: time(atMs), text, ...(seen.has(id) ? { together: true } : {}), detailFactIds: [...detailFactIds],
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
  const base = { id, place, worldId, authority, status, statusMeaning, offline,
    ...(visit.participation ? { participation: visit.participation } : {}), returnedAt: 'returnedAt' in visit ? visit.returnedAt : null,
    broughtItems: broughtItem ? [{ kind: broughtItem }] : [] }
  const pack = (fictionalOuting: typeof base) => JSON.stringify({ fictionalOuting, broughtItem, actualWorkWhileOffline: false,
    worldFactsNote: '这是虚构生活的返程摘要。只有标明 together 的见闻算两人亲历。完整见闻按需用 lca_life_recall 核对，缺失处留白。不要据此声称完成现实工作或主动报备。' })
  const summary = { ...base, placeName: visit.placeName, choiceReason: visit.choiceReason,
    events: visit.events.map(({ id, text, contacts, finding, together }) => ({ id, text, contacts, finding, together })),
    broughtItems: visit.broughtItems.map(({ kind, name, appearance }) => ({ kind, name, appearance })) }
  const compact = pack(summary)
  // The last form contains only schema-bounded identifiers and fixed fields.
  return compact.length <= INBOX_EVENT_TEXT_LIMIT ? compact : pack(base)
}

type LifeReferenceInput = Omit<WorldLifeView, 'outings' | 'items'> & {
  outings: readonly WorldOutingInput[]; items: readonly WorldItemInput[]
  closedAppointment?: ReturnType<ReturnType<typeof openChronicle>['closedAppointment']>
}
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
      writer: { perspective: 'outside-book', recipient: 'taozi', channel: 'private',
        attending: world.outings.some(o => o.status === 'away' && o.attendance?.some(a => a.actorId === 'user' && a.end === null)) },
      ...(world.story?.pending ? { story: { pending: world.story.pending, latest: brief } } : {}),
      ...(world.closedAppointment ? { closedAppointment: world.closedAppointment } : {}),
      ...(world.bookLab ? { observedStory: world.bookLab.entries } : {}),
      plannedOutings: outings.filter(outing => outing.status === 'proposed'),
      currentOutings: outings.filter(outing => outing.status === 'away'),
      completedOutings: outings.filter(outing => outing.status === 'returned' || outing.status === 'cut_short'),
      cancelledOutings: outings.filter(outing => outing.status === 'cancelled'),
      decisions: (world.decisions ?? []).slice(-3).map((decision) => decisionReference(decision, world.outings, clock, registry)),
      ownedItemCount: world.items.length, items: world.items.slice(-3).map(item => itemReference(item, registry, world.outings.some(o => o.id === item.outingId && (o.offline || briefVisits.has(o.id))))),
      coverage: '最近三次决定、出行与最近三件实际物品，非完整生活历史',
    },
    worldFactsNote: '书写者在书外。私信发给你。locationId 是你在书里的位置，翻页不改变同行状态。' + worldFactsNote,
    actualWorks: world.work?.jobs.slice(-6).map(({ id, kind, source, materialId, status, completedSteps, totalSteps, completedAtMs }) => ({ id, kind, source, materialSource: world.work?.materials.find(material => material.id === materialId)?.source ?? 'unknown', status, completedSteps, totalSteps, completedAtMs })),
    fictional: true, actualOfflineWork: false,
  }
}
