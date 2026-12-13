import { createHash } from 'node:crypto'
import type { AppCommand, BookReadingView, PublicErrorCode, WorldDecisionReason, WorldItemRecord, WorldLifeActionContext, WorldOutingRecord, WorldPlaceId, WorldVisitDecision } from '../../shared'
import { WORLD_VISIT_RULE_VERSION } from '../../shared'
import type { Clock } from '../clock'
import { deriveDaypart } from '../clock/daypart'
import type { Scheduler } from '../scheduler'
import type { SessionStore } from '../store/session'
import { boundLifeProjection } from './schema'
import { worldLifeStateSchema } from '../../shared/world-schema'
import { createBuiltinWorldRegistry } from '../world/builtin'
import type { WorldRegistry } from '../world/registry'
import { outingReference, worldFactsNote } from './reference'
import type { LifeWorkService } from './work/service'
import { createVisit, observeVisit } from './visits'
import { openChronicle } from './chronicle'
import { digest, type LifeCalendar } from './ledger'
import { coast, shop, storyPlace, storyWindow } from './story'
import { openBookLab } from './book-lab'
import { exploresBook, nextBookWindow } from './interlude'
import { choicePlace, swing } from './choices'
import type { WorldChoice } from '../../shared'
import { bookmarkPaper } from '../../shared/world-scene-facts'
const DAY = 86_400_000
/** She takes her walk some time in this afternoon window, once you have been away a while. */
const WALK_WINDOW = { start: '14:00', end: '18:00' } as const
const WALK_IDLE_MS = 15 * 60000
export interface LifeReadingPort {
  view(): readonly BookReadingView[]
  completedToday(dayKey: string): boolean
  hasReadyUnread(): boolean
  ensureDailyRead(dayKey: string): boolean
}
export const calendarDay = (clock: Clock, at = clock.nowMs()) => clock.iso(at + 8 * 3600000).slice(0, 10)
export function createLife(options: { store: SessionStore; clock: Clock; scheduler: Scheduler; working(caller?: WorldLifeActionContext): boolean; changed(): void; emit(id: string, facts: string): void; restored?: boolean; work?: LifeWorkService; reading?: LifeReadingPort; world?: WorldRegistry; bookLab?: boolean | 'interludes'; retainedSouvenirMedia?(items: readonly WorldItemRecord[]): Readonly<Record<string, string>> | undefined }) {
  const { clock, store } = options; const rows = () => store.history?.() ?? store.records()
  const world = options.world ?? createBuiltinWorldRegistry()
  let readingPort = options.reading
  const interludes = options.bookLab === 'interludes'
  const lab = options.bookLab ? openBookLab(store, clock, interludes) : undefined
  const book = lab ? undefined : openChronicle(store, clock)
  const previous = lab?.initial ?? book?.initial
  let state = previous ?? worldLifeStateSchema.parse({ dayKey: calendarDay(clock), userSchedule: 'auto', locationId: 'room', settledUntilMs: clock.nowMs(), agenda: [], outings: [], items: [] })
  const pendingFacts = new Map<string, string>()
  let departureCaller: WorldLifeActionContext | undefined
  const sources = () => digest(JSON.stringify([coast, shop, swing].map(id => world.getPlace(id, 'local'))))
  // Staged observations are local to a single synchronous settlement. Only
  // the complete journal row (including its watermark) is made visible.
  let staged: WorldOutingRecord[] | undefined
  let interrupted = false
  let suspended = false
  const arrangeSill = () => {
    const visible = new Set(state.items.filter(item => !!world.getSouvenir(item.kind, item.worldId) || !!item.tombstone).slice(-3).map(item => item.id))
    for (const item of state.items) item.display = visible.has(item.id) ? 'desk' : 'drawer'
  }
  const save = (turnId?: string, interludeFromMs?: number, span?: LifeCalendar, at = clock.nowMs()) => {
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
    if (lab) lab.persist(state, interludeFromMs)
    else book!.persist(state, turnId, span)
    options.changed()
    for (const [id, facts] of pendingFacts) options.emit(id, facts)
    pendingFacts.clear()
  }
  const working = (caller = departureCaller) => options.working(caller) || store.projection().sleeping || store.projection().mode !== 'rest' || store.projection().pomodoro.phase === 'focus' || (state.dayKey === calendarDay(clock) && state.userSchedule === 'work')
  // Weekdays included. Only a day the user marked as a work day keeps her in.
  const freeDay = (at: number) => state.userSchedule === 'rest' && state.dayKey === calendarDay(clock, at)
  const walkDay = (day: string) => !(state.dayKey === day && state.userSchedule === 'work')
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
  const decide = (outing: WorldOutingRecord, at: number, invited: boolean, place?: string, reason: WorldDecisionReason = invited ? 'invitation' : 'free-time') => {
    const day = calendarDay(clock, at), afternoon = clock.parse(day + 'T14:00:00+08:00')
    const rescheduled = ['working', 'sleeping', 'lights-out', 'already-visited', 'outside-hours'].includes(reason)
    const messages: Record<WorldDecisionReason, string> = {
      'free-time': '现在有空，想出去走走。', invitation: '现在有空，可以去走走；还没有出发。', working: '现在还在忙，等空下来再确认出行吧。', sleeping: '现在要休息，醒来后再确认出行吧。',
      'lights-out': '已经熄灯了，明天再确认出行吧。', 'already-away': '现在正在外面，先把这趟走完。', 'pending-plan': '已经有一个还没出发的安排，先确认那个吧。',
      'already-visited': '今天已经出去过了，改天再走走吧。', 'outside-hours': '现在不是适合出门的时候，换个时间再确认吧。', 'no-destination': '暂时没有可以去的地点。',
    }
    const id = 'decision:' + createHash('sha256').update(JSON.stringify([store.scope.userId, store.scope.characterId, at, place ?? null, reason, invited])).digest('hex')
    const base = { schemaVersion: 1 as const, id, ruleVersion: WORLD_VISIT_RULE_VERSION, dayKey: day, decidedAtMs: at,
      worldId: outing.worldId, authority: 'local-rule' as const, source: { ...outing.source },
      invitation: invited ? { id: 'invitation:' + id.slice(9), requestedAtMs: at, requestedPlaceId: place ?? null } : null, reason, explanation: messages[reason] }
    const decision: WorldVisitDecision = reason === 'invitation' || reason === 'free-time'
      ? { ...base, outcome: 'accepted', plan: { outingId: outing.id, placeId: outing.place, notBeforeMs: at, expiresAtMs: clock.parse(day + 'T21:00:00+08:00') }, suggestedAtMs: null }
      : rescheduled ? { ...base, outcome: 'rescheduled', plan: null, suggestedAtMs: at < afternoon && reason !== 'lights-out' && reason !== 'already-visited' ? afternoon : afternoon + DAY }
        : { ...base, outcome: 'declined', plan: null, suggestedAtMs: null }
    state.decisions ??= []
    if (!state.decisions.some((old) => old.id === id)) state.decisions.push(decision)
    return decision
  }
  const beginVisit = (outing: WorldOutingRecord, choice?: WorldChoice, storyAllowed = true) => {
    const decision = decisionFor(outing), destination = world.getPlace(outing.place, outing.worldId)
    // A pre-0B proposal can still depart, but acquires no invented rich story.
    if (!decision || !destination || outing.visit) return
    outing.source = { ...destination.source }
    const plan = storyAllowed && !choice && outing.worldId === 'local' ? book?.encounter(outing.place, !!decision.invitation, outing.acquiredAtMs, staged) : undefined
    const selected = plan && storyPlace(destination, plan.kind)
    const direct = plan?.kind === 'meeting' && !plan.causeId
    const place = direct ? destination : selected ?? lab?.place(state, destination, !!decision.invitation, outing.startsAtMs, calendarDay(clock, outing.startsAtMs)) ?? destination
    const authored = !decision.invitation && (selected || choice)
    const relevant = authored ? (other: WorldOutingRecord) =>
      !!(other.visit?.story || other.visit?.choice || other.visit?.events.some(e => e.contacts) || decisionFor(other)?.invitation) : undefined
    outing.visit = createVisit(outing, place, state.outings, store.scope, calendarDay(clock, outing.startsAtMs), deriveDaypart(outing.startsAtMs), decision.id, relevant)
    if (choice) {
      outing.visit.choice = choice
      decision.explanation = choice.reason
    }
    if (selected && outing.visit.plannedEvent) {
      outing.visit.story = plan
      if (direct) outing.visit.plannedEvent.text = '店主和她约好，这几天再来看看刚到的那箱旧书。' + outing.visit.plannedEvent.text
    }
    outing.item = outing.visit.plannedEvent?.souvenir?.templateId ?? null
  }
  const expireProposals = (now: number) => {
    let changed = false
    for (const outing of state.outings) if (outing.status === 'proposed' && (book?.withdrawn(decisionFor(outing)?.id ?? '') || calendarDay(clock, outing.startsAtMs) !== calendarDay(clock, now) || now >= (decisionFor(outing)?.plan.expiresAtMs ?? Infinity))) {
      outing.status = 'cancelled'; outing.settledAtMs = now; changed = true
    }
    return changed
  }
  const depart = (outing: WorldOutingRecord, now: number, caller?: WorldLifeActionContext, choice?: WorldChoice, storyAllowed = true) => {
    if (!world.getPlace(outing.place, outing.worldId) || outing.authority !== 'local-rule' || outing.status !== 'proposed' || working(caller) || store.projection().pomodoro.status === 'running' || store.projection().lightsOut || state.outings.some((other) => other.status === 'away')) return false
    const delay = Math.max(0, now - outing.startsAtMs); outing.startsAtMs += delay; outing.returnsAtMs += delay; outing.acquiredAtMs += delay
    outing.status = 'away'; departureCaller = caller; beginVisit(outing, choice, storyAllowed); state.locationId = outing.place; return true
  }
  const observe = (outing: WorldOutingRecord, at: number) => {
    if (!observeVisit(outing, at)) return false
    // A routine stop at the shop is not an additional encounter draw.
    if (outing.visit?.story || outing.visit?.choice || decisionFor(outing)?.invitation || freeDay(outing.startsAtMs)) {
      book?.observe(outing, staged)
    }
    return true
  }
  const settle = (outing: WorldOutingRecord, at: number, cutShort: boolean, evidence: 'observe' | 'recorded-only' = 'observe') => {
    if (outing.status !== 'away' && !outing.offline) return
    // A close or suspend can advance the watermark without a scheduler tick.
    // Restoring a plan must not turn that timestamp into a new encounter.
    if (evidence === 'observe') observe(outing, at)
    departureCaller = undefined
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
    if (!interludes && !staged && !outing.offline) pendingFacts.set(outing.id + ':return', JSON.stringify({ fictionalOuting: outingReference(outing, state.items, clock, world), broughtItem: state.items.find((item) => item.outingId === outing.id)?.kind ?? null, worldFactsNote, actualWorkWhileOffline: false }))
  }
  // Opening the app counts as being here: she does not walk out the moment you arrive.
  let startedAtMs = clock.nowMs()
  const nextWindow = (after: number) => nextBookWindow(after, at => digestFor(calendarDay(clock, at)))
  const interestAt = (at: number) => {
    const choice = book?.opportunity(at, staged)
    if (!choice || choice === 'later') return choice
    const place = choicePlace(choice), destination = world.getPlace(place, 'local')
    if (destination?.source.packId === place && destination.content?.events.some(e => !e.detailIds.length && !e.dayparts.length)) return choice
  }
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
    const route = lab?.walk(state, durationMs)
    if (lab && !route) { item.state = 'skipped'; return true }
    // A day explicitly kept free is an interaction. With no user input the
    // same sparse calendar governs both a running book and a sleeping one.
    const window = nextWindow(clock.parse(today + 'T00:00:00+08:00'))
    const eligible = calendarDay(clock, window) === today
    const free = freeDay(now)
    const candidate = !free && book && eligible ? routeAt(today, window) : undefined
    const opportunity = candidate === 'later' ? undefined : candidate
    // A 14:00 tick must not start the 14:30 encounter early. Its observation
    // time starts the next 72-hour deadline, including across a restart.
    if (opportunity && now < window) return false
    const continuation = free && book?.story()?.pending && world.getPlace(shop) ? shop : undefined
    const possible = free && !continuation && book && eligible && interestAt(now)
    const choice = opportunity?.choice ?? (possible && possible !== 'later' ? possible : undefined)
    const outing = makeOuting(today, now, false, route?.place ?? opportunity?.place ?? continuation ?? (choice && choicePlace(choice)), route?.durationMs ?? durationMs)
    if (!outing || state.outings.some((old) => old.id === outing.id)) return false
    decide(outing, now, false)
    if (!depart(outing, now, undefined, choice, free || !!opportunity)) return false
    state.outings.push(outing); item.state = 'settled'; return true
  }
  // Only consequential windows are reconstructed. Once this lead goes quiet
  // there is no daily loop, even if the clock advanced by years.
  const routeAt = (day: string, at: number): { place: string; durationMs: number; choice?: WorldChoice } | 'later' | undefined => {
    const durationMs = walkDuration(day)
    if (lab) return lab.walk(state, durationMs, at, day)
    if (!book?.calendar) return
    const { road, meeting, pending, active } = book.thread(at, staged)
    if (!pending || (active && at + Math.round(durationMs * 0.6) >= active.atMs + storyWindow)) {
      const choice = interestAt(at)
      if (choice === 'later') return choice
      if (choice) return { place: choicePlace(choice), durationMs, choice }
      if (active) return
    }
    const place = pending ? shop : !road && !meeting && exploresBook(store.scope, book.calendar.opening) ? coast : undefined
    const destination = place && world.getPlace(place, 'local')
    if (destination && storyPlace(destination, pending === 'revisit' ? 'revisit' : pending === 'meet' ? 'meeting' : 'road')) {
      return { place: destination.id, durationMs }
    }
  }
  const advanceBook = (from: number, until: number, offline: boolean) => {
    if (until <= from) return false
    const projection = store.projection()
    if (projection.lightsOut || projection.sleeping || projection.mode !== 'rest' || options.working() ||
      projection.pomodoro.status === 'running' || projection.pomodoro.phase === 'focus') return false
    let changed = false
    // Skip unchosen windows only while a bounded reason to return survives.
    for (let at = nextWindow(from); at <= until; at = nextWindow(at)) {
      const day = calendarDay(clock, at)
      if (!walkDay(day) || state.outings.some(o => calendarDay(clock, o.startsAtMs) === day)) continue
      const route = routeAt(day, at)
      if (route === 'later') continue
      if (!route) break
      const outing = makeOuting(day, at, offline, route.place, route.durationMs)
      if (!outing) break
      decide(outing, at, false)
      if (!depart(outing, at, undefined, route.choice)) break
      state.outings.push(outing)
      changed = true
      if (until < outing.returnsAtMs) { observe(outing, until); break }
      settle(outing, outing.returnsAtMs, false)
      if (!outing.visit?.events.length) break
      staged?.push(outing)
    }
    return changed
  }
  const reconcile = (boundary: 'start' | 'resume' | 'tick' = 'tick') => {
    if (interrupted) throw new Error('LIFE_REOPEN_REQUIRED')
    if (suspended) return
    const startup = boundary !== 'tick'
    const now = clock.nowMs(), from = state.settledUntilMs
    if (now < from) { arrangeSill(); return }
    const restoring = (boundary === 'start' && options.restored) || book?.restoring
    const sourceHash = startup && book ? sources() : undefined
    const anchor = !!book && startup && (!book.calendar || sourceHash !== book.calendar.sources)
    const wasLightsOut = store.projection().lightsOut; let changed = expireProposals(now)
    const overlapping = state.outings.filter((outing) => outing.status === 'away')
    // Never infer the unobserved part of an old or restored trip. An observed
    // departure from a trusted book is resolved before considering new windows.
    if (overlapping.length > 1 || restoring || (anchor && now > from)) {
      for (const outing of overlapping) {
        settle(outing, Math.max(outing.startsAtMs, from), true, 'recorded-only')
        changed = true
      }
      state.locationId = 'room'
    }
    const away = state.outings.findLast((outing) => outing.status === 'away')
    if (away) {
      if (wasLightsOut || working()) { settle(away, startup ? from : now, true); changed = true }
      else if (now >= away.returnsAtMs) { settle(away, away.returnsAtMs, false); changed = true }
      else if (observe(away, now)) changed = true
      if (away.visit?.events.length) staged?.push(away)
    }
    if (startup && book && !anchor && !restoring && (!away || away.status !== 'away')) {
      advanceBook(Math.max(from, away?.settledAtMs ?? from), now, true)
    }
    const chapter = interludes && !restoring && !wasLightsOut && now - from >= DAY
    if (interludes && !restoring && (!away || away.status !== 'away')) {
      if (advanceBook(Math.max(from, away?.settledAtMs ?? from), now, startup || chapter)) changed = true
    }
    const today = calendarDay(clock)
    if (today !== state.dayKey || !state.agenda.length) {
      state.dayKey = today; state.userSchedule = 'auto'; state.agenda = ([['read', '09:00'], ['write', '11:00'], ['walk', WALK_WINDOW.start]] as const).map(([kind, time]) => ({ kind, atMs: clock.parse(today + 'T' + time + ':00+08:00'), state: 'planned' })); changed = true
    }
    if (interludes) {
      for (const item of state.agenda) {
        if (item.state !== 'planned') continue
        if (item.kind === 'walk' && state.outings.some(o => calendarDay(clock, o.startsAtMs) === today && o.visit)) {
          item.state = 'settled'; changed = true
        } else if (now >= item.atMs + (item.kind === 'walk' ? 4 * 3600000 : 0)) {
          item.state = 'skipped'; changed = true
        }
      }
      if (changed || startup || chapter) save(undefined, chapter ? from : undefined)
      else if (now - from >= 60000) { store.append({ type: 'life/checkpoint' }); state.settledUntilMs = now }
      return
    }
    if (book && startup) {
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
      save(undefined, undefined, span, now)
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
    if (changed || startup) save()
    else if (now - state.settledUntilMs >= 60000) {
      if (book) state.settledUntilMs = book.checkpoint()
      else { store.append({ type: 'life/checkpoint' }); state.settledUntilMs = now }
    }
  }
  const crossBoundary = (boundary: 'start' | 'resume') => {
    const before = boundary === 'resume' ? structuredClone(state) : undefined
    if (book) staged = []
    startedAtMs = clock.nowMs()
    try { reconcile(boundary) } catch (error) {
      // Append may already have committed. Do not issue a second write from
      // close() or a later tick with a stale base. Reopen the journal first.
      interrupted = true
      options.scheduler.cancel('life.settle')
      if (before) state = before
      else book?.close()
      throw error
    } finally { staged = undefined }
  }
  crossBoundary('start')
  options.scheduler.schedule('life.settle', clock.nowMs() + 60000, () => reconcile(), { everyMs: 60000 })
  return {
    world,
    endedWhileAway: book?.endedWhileAway,
    story: () => book?.story(),
    recall: book?.lookup,
    // An observed local event only. No renderer/model command or day-based timer.
    recordBookmarkCrease(itemId: string) {
      const atMs = clock.nowMs()
      const item = state.items.find(row => row.id === itemId)
      if (interrupted || suspended || !book || !item || item.crease || !bookmarkPaper(item) || item.place !== shop ||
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
    mentionBook: lab ? () => {
      if (store.projection().lightsOut || state.outings.some(row => row.status === 'away' || row.status === 'proposed')) return false
      lab.mention(calendarDay(clock))
      return true
    } : undefined,
    attachReading: (port: LifeReadingPort) => { readingPort = port },
    facts: () => ({ outings: structuredClone(state.outings), items: structuredClone(state.items) }),
    view: () => {
      const retained = options.retainedSouvenirMedia?.(state.items)
      const interludes = book?.interludes()
      const people = book?.people()
      const choices = book?.choices()
      const view = structuredClone(state)
      const now = clock.nowMs()
      if (book && now < state.settledUntilMs) {
        // The immutable journal still includes later visits. Keep their
        // motives, findings and encounters out of earlier projections.
        const later = new Set<string>()
        for (const trip of view.outings) {
          const visit = trip.visit
          if (!visit || (!visit.choice && !visit.events.some(e => e.contacts))) continue
          if (trip.startsAtMs > now) later.add(trip.id)
          visit.events = visit.events.filter(e => e.atMs <= now)
        }
        view.outings = view.outings.filter(o => !later.has(o.id))
        if (view.decisions) view.decisions = view.decisions.filter(d => d.outcome !== 'accepted' || !later.has(d.plan.outingId))
        view.items = view.items.filter(item => !later.has(item.outingId))
      }
      if (view.decisions && book) {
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
        ...(interludes?.length ? { interludes } : {}),
        ...(people?.length ? { people } : {}),
        ...(choices?.length ? { choices } : {}),
        ...(lab ? { bookLab: lab.view(state) } : {}),
        ...(options.work ? { work: options.work.view() } : {}),
        ...(readingPort ? { readings: readingPort.view() } : {}),
        ...(retained && Object.keys(retained).length > 0 ? { retainedSouvenirMedia: retained } : {}),
      }
    },
    reconcile: () => reconcile(),
    suspend(checkpoint = true) {
      if (suspended || interrupted) return
      suspended = true
      if (checkpoint) save()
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
    foreground: () => {
      if (suspended || interrupted || clock.nowMs() < state.settledUntilMs) return
      const away = state.outings.findLast(outing => outing.status === 'away')
      if (away) { settle(away, clock.nowMs(), true); save() }
    },
    dispatch: (command: AppCommand, caller?: WorldLifeActionContext): PublicErrorCode | undefined => {
      if (interrupted || suspended || clock.nowMs() < state.settledUntilMs) return 'unavailable'
      if (expireProposals(clock.nowMs())) save()
      if (store.projection().lightsOut && command.type !== 'life.propose') return 'unavailable'
      if (command.type === 'life.schedule') { state.userSchedule = command.schedule; if (command.schedule === 'work') { const away = state.outings.findLast((outing) => outing.status === 'away'); if (away) settle(away, clock.nowMs(), true) }; save(); return }
      if (command.type === 'life.propose') {
        if (command.place !== undefined && (typeof command.place !== 'string' || !world.getPlace(command.place))) return 'invalid-command'
        const now = clock.nowMs(), today = calendarDay(clock), place = command.place === undefined ? undefined : world.getPlace(command.place)!.id
        const hour = Number(clock.iso(now + 8 * 3600000).slice(11, 13)), projection = store.projection()
        const reason: WorldDecisionReason = projection.lightsOut ? 'lights-out' : projection.sleeping ? 'sleeping'
          : state.outings.some((outing) => outing.status === 'away') ? 'already-away'
            : state.outings.some((outing) => outing.status === 'proposed') ? 'pending-plan'
              : working(caller) || projection.pomodoro.status === 'running' ? 'working'
                : state.outings.some((outing) => calendarDay(clock, outing.startsAtMs) === today && ['away', 'returned', 'cut_short'].includes(outing.status)) ? 'already-visited'
                  : hour < 8 || hour >= 21 ? 'outside-hours' : 'invitation'
        const outing = makeOuting(today, now, false, place)
        if (!outing) return 'unavailable'
        decide(outing, now, true, place, reason)
        if (reason === 'invitation') state.outings.push(outing)
        save(caller?.turnId); return
      }
      if (command.type === 'life.depart') {
        const outing = state.outings.find((item) => item.id === command.outingId && item.status === 'proposed'); if (!outing || !depart(outing, clock.nowMs(), caller)) return 'unavailable'
        save(); return
      }
      if (command.type === 'life.return') { const away = state.outings.findLast((outing) => outing.status === 'away'); if (!away) return 'unavailable'; settle(away, clock.nowMs(), true); save(); return }
      return 'invalid-command'
    },
    close: () => {
      try { if (!interrupted && !suspended) save() } finally { options.scheduler.cancel('life.settle'); book?.close() }
    },
  }
}
export type LifeService = ReturnType<typeof createLife>
