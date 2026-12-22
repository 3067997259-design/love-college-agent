import { createHash } from 'node:crypto'
import type {
  AppCommand, BookReadingView, PublicErrorCode, WorldActivityIntent, WorldDecisionReason,
  WorldItemRecord, WorldLifeActionContext, WorldOutingRecord, WorldPlaceId, WorldScenePreview, WorldVisitDecision,
} from '../../shared'
import { WORLD_VISIT_RULE_VERSION } from '../../shared'
import type { Clock } from '../clock'
import { deriveDaypart } from '../clock/daypart'
import type { Scheduler } from '../scheduler'
import type { SessionStore } from '../store/session'
import { boundLifeProjection } from './schema'
import { worldLifeStateSchema } from '../../shared/world-schema'
import { createBuiltinWorldRegistry } from '../world/builtin'
import type { WorldRegistry } from '../world/registry'
import { returnNotice } from './reference'
import type { LifeWorkService } from './work/service'
import { createVisit, observeVisit } from './visits'
import { openChronicle } from './chronicle'
import { digest, type LifeCalendar } from './ledger'
import { endPresence, joinTrip, together, travelRef } from './attendance'
import { bookmarkPaper } from '../../shared/world-scenes'
const DAY = 86_400_000
/** She takes her walk some time in this afternoon window, once you have been away a while. */
const WALK_WINDOW = { start: '14:00', end: '18:00' } as const
const WALK_IDLE_MS = 15 * 60000
/** Only the built-in life tool can send these. They are not renderer commands. */
type TravelCommand =
  | { type: 'trip.propose'; place?: WorldPlaceId; intent: WorldActivityIntent; response: 'accept' | 'decline' | 'later' }
  | { type: 'trip.join' | 'trip.leave' | 'trip.cancel'; target: string }
type Caller = WorldLifeActionContext & { target?: string; party?: 'solo' | 'together' }

export interface LifeReadingPort {
  view(): readonly BookReadingView[]
  completedToday(dayKey: string): boolean
  hasReadyUnread(): boolean
  ensureDailyRead(dayKey: string): boolean
}
export const calendarDay = (clock: Clock, at = clock.nowMs()) => clock.iso(at + 8 * 3600000).slice(0, 10)
export function createLife(options: { store: SessionStore; clock: Clock; scheduler: Scheduler; working(caller?: WorldLifeActionContext): boolean; changed(): void; emit(id: string, facts: string): void; restored?: boolean; work?: LifeWorkService; reading?: LifeReadingPort; world?: WorldRegistry; retainedSouvenirMedia?(items: readonly WorldItemRecord[]): Readonly<Record<string, string>> | undefined }) {
  const { clock, store } = options; const rows = () => store.history?.() ?? store.records()
  const world = options.world ?? createBuiltinWorldRegistry()
  let readingPort = options.reading
  const book = openChronicle(store, clock)
  const previous = book.initial
  let state = previous ?? worldLifeStateSchema.parse({ dayKey: calendarDay(clock), userSchedule: 'auto', locationId: 'room', settledUntilMs: clock.nowMs(), agenda: [], outings: [], items: [] })
  const pendingFacts = new Map<string, string>()
  let departureCaller: WorldLifeActionContext | undefined
  const sources = () => digest(JSON.stringify(world.walkPlaces().map(p => p.id).sort().map(id => world.getPlace(id, 'local'))))
  let preview: WorldScenePreview | undefined
  let previewCounter = 0
  let interrupted = false
  let suspended = false
  const arrangeSill = () => {
    const visible = new Set(state.items.filter(item => !!world.getSouvenir(item.kind, item.worldId) || !!item.tombstone).slice(-3).map(item => item.id))
    for (const item of state.items) item.display = visible.has(item.id) ? 'desk' : 'drawer'
  }
  const save = (turnId?: string, span?: LifeCalendar, at = clock.nowMs()) => {
    // Every saved mutation is an observed watermark, including a delayed explicit departure.
    state.settledUntilMs = Math.max(state.settledUntilMs, at)
    state.outings = state.outings.slice(-500); state.items = state.items.slice(-500)
    if (state.decisions) {
      const pending = new Set(state.outings.filter((outing) => outing.status === 'proposed').map((outing) => outing.id))
      const protectedIds = new Set(state.decisions.filter((decision) => decision.outcome === 'accepted' && pending.has(decision.plan.outingId)).map((decision) => decision.id))
      const other = state.decisions.filter((decision) => !protectedIds.has(decision.id))
      const retained = new Set(other.slice(Math.max(0, other.length - Math.max(0, 500 - protectedIds.size))).map((decision) => decision.id))
      state.decisions = state.decisions.filter((decision) => protectedIds.has(decision.id) || retained.has(decision.id))
    }
    arrangeSill(); boundLifeProjection(state)
    state = worldLifeStateSchema.parse(state)
    book.persist(state, turnId, span)
    options.changed()
    for (const [id, facts] of pendingFacts) options.emit(id, facts)
    pendingFacts.clear()
  }
  // A running chat or a delegated job may delay a NEW walk. Neither teleports
  // her home. Desk producers already require her to actually be in her room.
  const needsRoom = () => store.projection().sleeping || store.projection().mode === 'work' ||
    store.projection().pomodoro.phase === 'focus' || (state.dayKey === calendarDay(clock) && state.userSchedule === 'work')
  const working = (caller = departureCaller) => options.working(caller) || needsRoom() || store.projection().mode !== 'rest'
  const digestFor = (day: string) => createHash('sha256').update(JSON.stringify([store.scope.userId, store.scope.characterId, day])).digest('hex')
  /** Her walk varies a little: she is not a 60-minute metronome. Explicit trips keep the fixed hour. */
  const walkDuration = (day: string) => 30 * 60000 + parseInt(digestFor(day).slice(2, 4), 16) % 25 * 60000
  const makeOuting = (day: string, at: number, offline: boolean, place?: WorldPlaceId, durationMs = 60 * 60000): WorldOutingRecord | undefined => {
    const digest = digestFor(day)
    const destinations = world.walkPlaces()
    const destination = place === undefined ? destinations[parseInt(digest.slice(0, 2), 16) % destinations.length] : world.getPlace(place)
    if (!destination) return undefined
    const baseId = 'outing:' + digest
    let id = baseId
    for (let attempt = 2; state.outings.some(outing => outing.id === id); attempt++) id = baseId + ':' + attempt
    return { id, place: destination.id, worldId: destination.worldId, authority: 'local-rule', source: { ...destination.source }, startsAtMs: at, returnsAtMs: at + durationMs, acquiredAtMs: at + Math.round(durationMs * 0.6), item: null, status: 'proposed', settledAtMs: null, offline }
  }
  const decisionFor = (outing: WorldOutingRecord) => state.decisions?.find((decision): decision is Extract<WorldVisitDecision, { outcome: 'accepted' }> => decision.outcome === 'accepted' && decision.plan.outingId === outing.id)
  const decide = (outing: WorldOutingRecord, at: number, invited: boolean, place?: string, reason: WorldDecisionReason = invited ? 'invitation' : 'free-time', intent?: WorldActivityIntent) => {
    const day = calendarDay(clock, at), afternoon = clock.parse(day + 'T14:00:00+08:00')
    const rescheduled = ['working', 'sleeping', 'lights-out', 'already-visited', 'outside-hours', 'prefers-later'].includes(reason)
    const messages: Record<WorldDecisionReason, string> = {
      'prefers-staying': '这次想先留下来。', 'prefers-later': '想换个时间再去，先不定下来。',
      'free-time': '现在有空，想出去走走。', invitation: '现在有空，可以去走走；还没有出发。', working: '现在还在忙，等空下来再确认出行吧。', sleeping: '现在要休息，醒来后再确认出行吧。',
      'lights-out': '已经熄灯了，明天再确认出行吧。', 'already-away': '现在正在外面，先把这趟走完。', 'pending-plan': '已经有一个还没出发的安排，先确认那个吧。',
      'already-visited': '今天已经出去过了，改天再走走吧。', 'outside-hours': '现在不是适合出门的时候，换个时间再确认吧。', 'no-destination': '暂时没有可以去的地点。',
    }
    const id = 'decision:' + createHash('sha256').update(JSON.stringify([store.scope.userId, store.scope.characterId, at, place ?? null, reason, invited, ...(intent ? [intent, outing.id] : [])])).digest('hex')
    const base = { schemaVersion: 1 as const, id, ruleVersion: WORLD_VISIT_RULE_VERSION, dayKey: day, decidedAtMs: at,
      worldId: outing.worldId, authority: 'local-rule' as const, source: { ...outing.source },
      invitation: invited ? { id: 'invitation:' + id.slice(9), requestedAtMs: at, requestedPlaceId: place ?? null } : null, reason, explanation: messages[reason], ...(intent ? { intent } : {}) }
    const decision: WorldVisitDecision = reason === 'invitation' || reason === 'free-time'
      ? { ...base, outcome: 'accepted', plan: { outingId: outing.id, placeId: outing.place, notBeforeMs: at, expiresAtMs: clock.parse(day + 'T21:00:00+08:00') }, suggestedAtMs: null }
      : rescheduled ? { ...base, outcome: 'rescheduled', plan: null, suggestedAtMs: at < afternoon && reason !== 'lights-out' && reason !== 'already-visited' ? afternoon : afternoon + DAY }
        : { ...base, outcome: 'declined', plan: null, suggestedAtMs: null }
    state.decisions ??= []
    if (!state.decisions.some((old) => old.id === id)) state.decisions.push(decision)
    return decision
  }
  const beginVisit = (outing: WorldOutingRecord) => {
    const decision = decisionFor(outing), destination = world.getPlace(outing.place, outing.worldId)
    // A pre-0B proposal can still depart, but acquires no invented rich story.
    if (!decision || !destination || outing.visit) return
    outing.source = { ...destination.source }
    outing.visit = createVisit(outing, destination, state.outings, store.scope, calendarDay(clock, outing.startsAtMs), deriveDaypart(outing.startsAtMs), decision.id)
    outing.item = outing.visit.plannedEvent?.souvenir?.templateId ?? null
  }
  const expireProposals = (now: number) => {
    let changed = false
    for (const outing of state.outings) if (outing.status === 'proposed' && (book.withdrawn(decisionFor(outing)?.id ?? '') || calendarDay(clock, outing.startsAtMs) !== calendarDay(clock, now) || now >= (decisionFor(outing)?.plan.expiresAtMs ?? Infinity))) {
      outing.status = 'cancelled'; outing.settledAtMs = now; changed = true
    }
    return changed
  }
  const depart = (outing: WorldOutingRecord, now: number, caller?: WorldLifeActionContext) => {
    if (!world.getPlace(outing.place, outing.worldId) || outing.authority !== 'local-rule' || outing.status !== 'proposed' || working(caller) || store.projection().pomodoro.status === 'running' || store.projection().lightsOut || state.outings.some((other) => other.status === 'away')) return false
    const delay = Math.max(0, now - outing.startsAtMs); outing.startsAtMs += delay; outing.returnsAtMs += delay; outing.acquiredAtMs += delay
    preview = undefined
    outing.status = 'away'; departureCaller = caller; beginVisit(outing); state.locationId = outing.place; return true
  }
  const observe = (outing: WorldOutingRecord, at: number) => {
    if (!observeVisit(outing, at)) return false
    const present = together(outing), event = outing.visit!.events.at(-1)!
    if (present && event.atMs >= present.joinedAtMs) present.witnessedIds.push(event.id)
    return true
  }
  const settle = (outing: WorldOutingRecord, at: number, cutShort: boolean, evidence: 'observe' | 'recorded-only' = 'observe', chosen = false, silent = false) => {
    if (outing.status !== 'away' && !outing.offline) return
    // A close or suspend can advance the watermark without a scheduler tick.
    // Restoring a plan must not turn that timestamp into a new encounter.
    if (evidence === 'observe') observe(outing, at)
    endPresence(outing, at, !cutShort || chosen ? 'return' : 'interrupted')
    departureCaller = undefined
    preview = undefined
    outing.status = cutShort ? 'cut_short' : 'returned'; outing.settledAtMs = at; state.locationId = state.outings.findLast((other) => other.status === 'away')?.place ?? 'room'
    const selected = outing.visit?.plannedEvent?.souvenir, event = outing.visit?.events.find((entry) => entry.templateId === outing.visit?.plannedEvent?.templateId)
    if (at >= outing.acquiredAtMs && outing.item && (!outing.visit || (selected && event)) && !state.items.some((item) => item.outingId === outing.id)) {
      const placeDef = world.getPlace(outing.place, outing.worldId), souvenirDef = world.getSouvenir(outing.item, outing.worldId)
      const tombstone = souvenirDef ? {
        name: selected?.name ?? souvenirDef.name.zh,
        placeLabel: placeDef?.name.zh ?? '别处',
        worldLabel: outing.worldId,
        sketchFallback: souvenirDef.sketch,
      } : undefined
      state.items.push({ id: 'item:' + outing.id, outingId: outing.id, dayKey: calendarDay(clock, outing.startsAtMs), place: outing.place, kind: outing.item, worldId: outing.worldId, authority: outing.authority, source: { ...outing.source }, acquiredAtMs: outing.acquiredAtMs, display: 'desk',
        ...(selected && event ? { instance: { schemaVersion: 1, ...selected, visitId: outing.id, eventId: event.id, origin: event.text } } : {}),
        ...(tombstone ? { tombstone } : {}) })
      arrangeSill()
    }
    if (!outing.offline && !chosen && !silent) pendingFacts.set(outing.id + ':return', returnNotice(outing, state.items, clock, world))
  }
  // Opening the app counts as being here: she does not walk out the moment you arrive.
  let startedAtMs = clock.nowMs()
  // The walk waits for a free afternoon moment instead of one fixed check, so a busy minute no
  // longer cancels the day. She stays in while a pomodoro runs: breaks are for talking with you.
  const walk = (item: (typeof state)['agenda'][number], today: string, now: number) => {
    const todays = state.outings.filter((outing) => outing.status !== 'cancelled' && calendarDay(clock, outing.startsAtMs) === today)
    if (todays.some((outing) => outing.status !== 'proposed')) { item.state = 'settled'; return true }
    if (now >= clock.parse(today + 'T' + WALK_WINDOW.end + ':00+08:00')) { item.state = 'skipped'; return true }
    // A proposal you are still deciding on stays yours to confirm.
    if (todays.length || working() || store.projection().pomodoro.status === 'running') return false
    const present = Math.max(startedAtMs, rows().findLast((row) => row.type === 'user/message')?.atMs ?? 0)
    if (now - present < WALK_IDLE_MS) return false
    const durationMs = walkDuration(today)
    const outing = makeOuting(today, now, false, undefined, durationMs)
    if (!outing || state.outings.some((old) => old.id === outing.id)) return false
    decide(outing, now, false)
    if (!depart(outing, now)) return false
    state.outings.push(outing); item.state = 'settled'; return true
  }
  const reconcile = (boundary: 'start' | 'resume' | 'tick' = 'tick') => {
    if (interrupted) throw new Error('LIFE_REOPEN_REQUIRED')
    if (suspended) return
    const startup = boundary !== 'tick'
    const now = clock.nowMs(), from = state.settledUntilMs
    if (now < from) { arrangeSill(); return }
    const restoring = (boundary === 'start' && options.restored) || book.restoring
    const sourceHash = startup ? sources() : undefined
    const anchor = startup && (!book.calendar || sourceHash !== book.calendar.sources)
    const wasLightsOut = store.projection().lightsOut; let changed = expireProposals(now)
    const overlapping = state.outings.filter((outing) => outing.status === 'away')
    // A crash or a suspended system cannot witness new events on the user's behalf.
    if (startup) for (const outing of overlapping) {
      if (endPresence(outing, from, 'disconnect')) changed = true
    }
    // Never infer the unobserved part of an old or restored trip.
    if (overlapping.length > 1 || restoring || (anchor && now > from)) {
      for (const outing of overlapping) {
        settle(outing, Math.max(outing.startsAtMs, from), true, 'recorded-only')
        changed = true
      }
      state.locationId = 'room'
    }
    const away = state.outings.findLast((outing) => outing.status === 'away')
    if (wasLightsOut) preview = undefined
    if (away) {
      if (wasLightsOut || needsRoom()) { settle(away, startup ? from : now, true, 'observe', false, startup); changed = true }
      else if (now >= away.returnsAtMs) { settle(away, away.returnsAtMs, false, 'observe', false, startup); changed = true }
      else if (observe(away, now)) changed = true
    }
    const today = calendarDay(clock)
    if (today !== state.dayKey || !state.agenda.length) {
      state.dayKey = today; state.userSchedule = 'auto'; state.agenda = ([['read', '09:00'], ['write', '11:00'], ['walk', WALK_WINDOW.start]] as const).map(([kind, time]) => ({ kind, atMs: clock.parse(today + 'T' + time + ':00+08:00'), state: 'planned' })); changed = true
    }
    if (startup) {
      // The online scheduler can still start today's work on its next tick.
      // A missed time alone is never evidence of reading or writing.
      for (const item of state.agenda) if (item.state === 'planned' && item.atMs <= now) {
        if (item.kind !== 'walk') item.state = 'skipped'
        else if (state.outings.some(o => calendarDay(clock, o.startsAtMs) === today && o.visit)) item.state = 'settled'
        else if (now >= item.atMs + 4 * 3600000) item.state = 'skipped'
      }
      const kind = restoring ? 'restore' : anchor ? 'anchor' : 'gap'
      const span: LifeCalendar | undefined = kind === 'gap' && now === from ? undefined :
        { version: 1, kind, fromMs: kind === 'gap' ? from : now, sources: sourceHash! }
      save(undefined, span, now)
      return
    }
    for (const item of state.agenda) if (item.kind !== 'walk' && (options.work?.completed(item.kind, today) || (item.kind === 'read' && readingPort?.completedToday(today))) && item.state !== 'settled') { item.state = 'settled'; changed = true }
    if (!wasLightsOut && !store.projection().sleeping && !options.working()) for (const item of state.agenda) {
      if (item.kind !== 'walk' && item.state !== 'settled' && now >= item.atMs && options.work?.view().materials.length && options.work.view().source !== 'none') {
        // Only create today's online work. Offline date reconciliation above never invokes a producer.
        options.work.ensure(item.kind, today)
        if (item.state !== 'planned') { item.state = 'planned'; changed = true }
        continue
      }
      if (item.kind === 'read' && item.state !== 'settled' && now >= item.atMs && readingPort?.hasReadyUnread()) {
        readingPort.ensureDailyRead(today)
        if (item.state !== 'planned') { item.state = 'planned'; changed = true }
        continue
      }
      if (item.state !== 'planned' || now < item.atMs) continue
      if (item.kind === 'walk') { if (walk(item, today, now)) changed = true; continue }
      // Missing materials/model are skipped, never passed off as a completed work.
      item.state = 'skipped'; changed = true
    }
    if (changed) save()
    else if (now - state.settledUntilMs >= 60000) {
      state.settledUntilMs = book.checkpoint()
    }
  }
  const crossBoundary = (boundary: 'start' | 'resume') => {
    const before = boundary === 'resume' ? structuredClone(state) : undefined
    startedAtMs = clock.nowMs()
    try { reconcile(boundary) } catch (error) {
      // Append may already have committed. Do not issue a second write from
      // close() or a later tick with a stale base. Reopen the journal first.
      interrupted = true
      options.scheduler.cancel('life.settle')
      if (before) state = before
      else book.close()
      throw error
    }
  }
  // A live user message must still be the most recent authored input. Neither
  // an autonomous turn, a quoted page nor an old tool result grants participation.
  const authored = (caller?: Caller) => !!caller?.userMessageId &&
    store.records().findLast(r => r.type === 'user/message')?.id === caller.userMessageId
  // A suggestion she made herself needs a subsequent reply, even when she
  // proposed it during a user turn. An older plan can outlive its original page.
  const proposedThisTurn = (id: string, caller: Caller) => store.records().findLast(row =>
    row.type === 'life/delta' && row.turnId === caller.turnId && row.patch.decisions?.some(d => d.id === id))
  const disconnect = () => {
    const away = state.outings.findLast(o => o.status === 'away')
    if (away && together(away)) {
      const at = Math.max(state.settledUntilMs, clock.nowMs())
      if (clock.nowMs() >= state.settledUntilMs) observe(away, Math.min(away.returnsAtMs, at))
      endPresence(away, at, 'disconnect')
    }
    preview = undefined
  }
  const returnEarly = (caller?: Caller): PublicErrorCode | undefined => {
    const now = clock.nowMs(), away = state.outings.findLast(t => t.status === 'away')
    if (suspended || interrupted || !away || now < state.settledUntilMs ||
      (caller && ((caller.target !== undefined && caller.target !== travelRef(away)) || (together(away) && !authored(caller))))) return 'unavailable'
    settle(away, Math.min(now, away.returnsAtMs), now < away.returnsAtMs, 'observe', !!caller)
    save(caller?.turnId)
  }
  crossBoundary('start')
  options.scheduler.schedule('life.settle', clock.nowMs() + 60000, () => reconcile(), { everyMs: 60000 })
  return {
    world,
    endedWhileAway: book.endedWhileAway,
    recall: book.lookup,
    showScene(request: { place?: string; outingId?: string } | null, caller: WorldLifeActionContext) {
      if (!authored(caller) || suspended || interrupted || store.projection().lightsOut) return false
      if (!request) { preview = undefined; options.changed(); return true }
      const now = clock.nowMs()
      if (now < state.settledUntilMs || (!request.place && !request.outingId)) return false
      const trip = state.outings.findLast(o => o.visit && o.authority === 'local-rule' &&
        (o.status === 'returned' || o.status === 'cut_short') && (o.settledAtMs ?? Infinity) <= now &&
        (!request.place || o.place === request.place) && (!request.outingId || o.id === request.outingId))
      if (!trip?.visit) return false
      const site = world.getPlace(trip.place, trip.worldId)
      // Never substitute art from an unrelated installed version on an old page.
      if (!site || site.source.packId !== trip.source.packId || site.source.packVersion !== trip.source.packVersion) return false
      const details = trip.visit.details
      preview = { id: 'look-' + ++previewCounter, outingId: trip.id, place: trip.place, label: site.name.zh,
        dayKey: calendarDay(clock, trip.startsAtMs), detail: details[0]?.text,
        art: world.artForPlace(trip.place, trip.visit.selection.daypart, trip.worldId, details.map(d => d.templateId)) }
      options.changed()
      return true
    },
    // An observed local event only. No renderer/model command or day-based timer.
    recordBookmarkCrease(itemId: string) {
      const atMs = clock.nowMs()
      const item = state.items.find(row => row.id === itemId)
      if (interrupted || suspended || !item || item.crease || !bookmarkPaper(item) || item.place !== 'lca.place.bookstore' ||
        atMs < state.settledUntilMs || atMs <= item.acquiredAtMs || state.locationId !== 'room' ||
        store.projection().lightsOut || working()) return false
      const trip = state.outings.find(row => row.id === item.outingId)
      if (!trip || trip.settledAtMs === null || trip.settledAtMs >= atMs ||
        !['returned', 'cut_short'].includes(trip.status) || trip.item !== item.kind ||
        !trip.visit?.events.some(event => event.id === item.instance!.eventId && event.atMs <= item.acquiredAtMs)) return false
      item.crease = { atMs, corner: 'bottom-right' }
      save()
      return true
    },
    attachReading: (port: LifeReadingPort) => { readingPort = port },
    facts: () => ({ outings: structuredClone(state.outings), items: structuredClone(state.items) }),
    view: () => {
      const retained = options.retainedSouvenirMedia?.(state.items)
      const interludes = book.interludes()
      const view = structuredClone(state)
      const now = clock.nowMs()
      if (now < state.settledUntilMs) {
        // The immutable journal still includes later visits. Keep their
        // motives, findings and encounters out of earlier projections.
        const later = new Set<string>()
        const projected = new Set<string>()
        const intended = new Set(view.decisions?.flatMap(decision =>
          decision.outcome === 'accepted' && decision.intent ? [decision.plan.outingId] : []) ?? [])
        for (const trip of view.outings) {
          const visit = trip.visit
          // Direct legacy outings have no intent. Preserve their archived projection.
          if (!visit || (!intended.has(trip.id) && !trip.attendance && !visit.choice && !visit.events.some(event => event.contacts))) continue
          projected.add(trip.id)
          if (trip.startsAtMs > now) {
            later.add(trip.id)
            continue
          }
          visit.events = visit.events.filter(e => e.atMs <= now)
          if (trip.attendance) {
            const seen = new Set([...visit.details, ...visit.events].map(e => e.id))
            trip.attendance = trip.attendance.filter(a => a.joinedAtMs <= now)
            if (!trip.attendance.length) delete trip.attendance
            for (const row of trip.attendance ?? []) {
              row.witnessedIds = row.witnessedIds.filter(id => seen.has(id))
              if (row.leftAtMs !== null && row.leftAtMs > now) { row.leftAtMs = null; row.end = null }
            }
          }
          if ((trip.status === 'returned' || trip.status === 'cut_short') && trip.settledAtMs !== null && trip.settledAtMs > now) {
            trip.status = 'away'; trip.settledAtMs = null
          }
        }
        view.outings = view.outings.filter(o => !later.has(o.id))
        if (view.decisions) view.decisions = view.decisions.filter(d => d.decidedAtMs <= now && (d.outcome !== 'accepted' || !later.has(d.plan.outingId)))
        const active = view.outings.findLast(o => o.status === 'away')
        const awayIds = new Set(view.outings.filter(o => o.status === 'away').map(o => o.id))
        view.locationId = active?.place ?? 'room'
        view.items = view.items.filter(item => !later.has(item.outingId) && !awayIds.has(item.outingId) &&
          (!projected.has(item.outingId) || item.acquiredAtMs <= now))
      }
      if (view.decisions) {
        const revoked = new Set<string>()
        view.decisions = view.decisions.filter(d => {
          if (!book.withdrawn(d.id)) return true
          if (d.outcome === 'accepted') revoked.add(d.plan.outingId)
          return false
        })
        view.outings = view.outings.filter(o => !revoked.has(o.id) || (o.status !== 'proposed' && o.status !== 'cancelled'))
      }
      return {
        ...view,
        ...(preview && !store.projection().lightsOut && now >= state.settledUntilMs ? { preview: structuredClone(preview) } : {}),
        ...(interludes.length ? { interludes } : {}),
        ...(options.work ? { work: options.work.view() } : {}),
        ...(readingPort ? { readings: readingPort.view() } : {}),
        ...(retained && Object.keys(retained).length > 0 ? { retainedSouvenirMedia: retained } : {}),
      }
    },
    reconcile: () => reconcile(),
    suspend(checkpoint = true) {
      if (suspended || interrupted) return
      suspended = true
      if (checkpoint) { disconnect(); save() }
    },
    resume() {
      suspended = false
      crossBoundary('resume')
    },
    retirePack: (
      packId: string,
      scope?: { removedPlaceIds?: readonly string[]; removedSouvenirIds?: readonly string[] },
    ): boolean => {
      if (interrupted || suspended || clock.nowMs() < state.settledUntilMs) return false
      const now = clock.nowMs()
      if (preview && state.outings.find(o => o.id === preview!.outingId)?.source.packId === packId) preview = undefined
      const placeSet = scope?.removedPlaceIds ? new Set(scope.removedPlaceIds) : undefined
      const souvenirSet = scope?.removedSouvenirIds ? new Set(scope.removedSouvenirIds) : undefined
      let changed = false
      for (const outing of state.outings) {
        if (outing.worldId !== 'local') continue
        if (outing.source.packId !== packId) continue
        if (scope) {
          const matchesPlace = placeSet?.has(outing.place) ?? false
          const matchesSouvenir = Boolean(outing.item && souvenirSet?.has(outing.item))
          if (!matchesPlace && !matchesSouvenir) continue
        }
        if (outing.status === 'proposed') {
          outing.status = 'cancelled'
          outing.settledAtMs = now
          changed = true
        } else if (outing.status === 'away') {
          settle(outing, now, true)
          changed = true
        }
      }
      if (changed) save()
      return changed
    },
    returnEarly,
    dispatch: (command: AppCommand | TravelCommand, caller?: Caller): PublicErrorCode | undefined => {
      if (interrupted || suspended || clock.nowMs() < state.settledUntilMs) return 'unavailable'
      if (caller?.userMessageId && !authored(caller)) return 'unavailable'
      if (expireProposals(clock.nowMs())) save()
      if (store.projection().lightsOut && command.type !== 'life.propose' && command.type !== 'trip.propose') return 'unavailable'
      if (command.type === 'trip.cancel') {
        const plan = state.outings.find(t => t.status === 'proposed' && travelRef(t) === command.target)
        if (!plan || !authored(caller)) return 'unavailable'
        plan.status = 'cancelled'; plan.settledAtMs = clock.nowMs()
        save(caller?.turnId); return
      }
      if (command.type === 'trip.join' || command.type === 'trip.leave') {
        const trip = state.outings.find(t => t.status === 'away' && travelRef(t) === command.target)
        const at = clock.nowMs()
        if (!trip?.visit || !authored(caller) || at >= trip.returnsAtMs || needsRoom()) return 'unavailable'
        const join = command.type === 'trip.join'
        if (!!together(trip) === join || (join && (trip.attendance?.length ?? 0) >= 32)) return 'unavailable'
        // A late timer cannot turn a just-missed event into a joint one, or
        // drop an event that was already due before the user left.
        observe(trip, at)
        preview = undefined
        if (join) joinTrip(trip, at, 'join')
        else endPresence(trip, at, 'leave')
        save(caller?.turnId, undefined, at); return
      }
      if (command.type === 'life.schedule') {
        const away = state.outings.findLast(t => t.status === 'away')
        // No implicit recall through the model's "work day" tool. The manual
        // work-day control remains an explicit change of the day's arrangement.
        if (away && command.schedule === 'work' && caller) return 'unavailable'
        state.userSchedule = command.schedule
        if (away && command.schedule === 'work') settle(away, clock.nowMs(), true)
        save(); return
      }
      if (command.type === 'life.propose' || command.type === 'trip.propose') {
        const offer = command.type === 'trip.propose' ? command : undefined
        if (offer?.intent.actorId === 'user' && !authored(caller)) return 'unavailable'
        if (command.place !== undefined && (typeof command.place !== 'string' || !world.getPlace(command.place))) return 'invalid-command'
        const now = clock.nowMs(), today = calendarDay(clock), place = command.place === undefined ? undefined : world.getPlace(command.place)!.id
        const hour = Number(clock.iso(now + 8 * 3600000).slice(11, 13)), projection = store.projection()
        const reason: WorldDecisionReason = projection.lightsOut ? 'lights-out' : projection.sleeping ? 'sleeping'
          : state.outings.some((outing) => outing.status === 'away') ? 'already-away'
            : state.outings.some((outing) => outing.status === 'proposed') ? 'pending-plan'
              : working(caller) || projection.pomodoro.status === 'running' ? 'working'
                : state.outings.some((outing) => calendarDay(clock, outing.startsAtMs) === today && ['away', 'returned', 'cut_short'].includes(outing.status)) ? 'already-visited'
                  : hour < 8 || hour >= 21 ? 'outside-hours'
                    : offer?.response === 'decline' ? 'prefers-staying' : offer?.response === 'later' ? 'prefers-later' : 'invitation'
        const outing = makeOuting(today, now, false, place)
        if (!outing) return 'unavailable'
        decide(outing, now, true, place, reason, offer?.intent)
        if (reason === 'invitation') state.outings.push(outing)
        save(caller?.turnId); return
      }
      if (command.type === 'life.depart') {
        const outing = state.outings.find(t => t.id === command.outingId && t.status === 'proposed')
        if (!outing || (caller?.target !== undefined && caller.target !== travelRef(outing))) return 'unavailable'
        const decision = decisionFor(outing), intent = decision?.intent
        const invited = intent?.participantIds.includes('user')
        const accompanying = caller?.party === 'together'
        if ((invited && !caller?.party) || ((invited || accompanying) && !authored(caller))) return 'unavailable'
        if (accompanying && decision && caller && (!invited || intent?.actorId === 'taozi') &&
          proposedThisTurn(decision.id, caller)) return 'unavailable'
        // A pre-0B plan has no immutable visit facts on which to base joint observation.
        if (accompanying && !decision) return 'unavailable'
        const at = clock.nowMs()
        if (!depart(outing, at, caller)) return 'unavailable'
        if (accompanying && !joinTrip(outing, at, 'departure')) throw Error('LIFE_INVALID_DEPARTURE')
        save(caller?.turnId, undefined, at); return
      }
      if (command.type === 'life.return') return returnEarly(caller)
      return 'invalid-command'
    },
    close: () => {
      try { if (!interrupted && !suspended) { disconnect(); save() } } finally { options.scheduler.cancel('life.settle'); book.close() }
    },
  }
}
export type LifeService = ReturnType<typeof createLife>
