import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AppCommand, WorldLifeState, WorldOutingRecord } from '../../src/shared'
import type { JournalRecord } from '../../src/main/journal/schema'
import type { SessionStore } from '../../src/main/store/session'
import { createManualClock } from '../../src/main/clock'
import { createScheduler } from '../../src/main/scheduler'
import { projectJournal } from '../../src/main/journal/projection'
import { createLife } from '../../src/main/life/service'
import { createVisit, observeVisit, selectFromPool } from '../../src/main/life/visits'
import { builtinWorldPacks, createBuiltinWorldRegistry } from '../../src/main/world/builtin'
import { createWorldRegistry } from '../../src/main/world/registry'
import { worldLifeStateSchema } from '../../src/shared/world-schema'
import { lifeReference } from '../../src/main/life/reference'
import { lifeTools } from '../../src/main/life/tools'
import { souvenirName, visitFacts } from '../../src/renderer/src/book/life/world'
import { LIFE_PROJECTION_BYTES } from '../../src/main/life/schema'

const cleanups: (() => void)[] = []
afterEach(() => cleanups.splice(0).forEach((fn) => fn()))
const owner = { userId: 'visits-test', characterId: 'taozi', sessionId: 'synthetic' }
function fixture(options: { initial?: WorldLifeState; world?: ReturnType<typeof createWorldRegistry>; at?: string } = {}) {
  const clock = createManualClock(Date.parse(options.at ?? '2026-11-10T10:00:00+08:00')), scheduler = createScheduler(clock)
  cleanups.push(scheduler.dispose)
  const rows: JournalRecord[] = [{ type: 'session/header', version: 1, seq: 1, atMs: clock.nowMs(), ...owner }]
  const store: SessionStore = { scope: owner, records: () => rows, projection: () => projectJournal(rows), close: () => {}, append: (value) => { rows.push({ ...structuredClone(value), seq: rows.length + 1, version: 1, atMs: clock.nowMs() }) } }
  if (options.initial) store.append({ type: 'life/state', view: options.initial })
  let busy = false
  const emit = vi.fn(), config = { store, clock, scheduler, world: options.world, working: () => busy, changed: () => {}, emit }
  const life = createLife(config); scheduler.cancel('life.settle')
  const send = (type: string, extra = {}) => life.dispatch({ type, ...extra } as AppCommand)
  return { life, rows, config, store, clock, scheduler, emit, send, busy: (value: boolean) => { busy = value },
    travel: (place = 'lca.place.coast') => { expect(send('life.propose', { place })).toBeUndefined(); const proposed = life.view().outings.findLast((entry) => entry.status === 'proposed')!; expect(send('life.depart', { outingId: proposed.id })).toBeUndefined(); clock.advanceBy(3600000); life.reconcile(); return life.view().outings.at(-1)! } }
}
const registryWithEvents = (item: boolean) => createWorldRegistry(builtinWorldPacks().map((pack) => {
  const place = JSON.parse(String(pack.files['place.json']))
  place.content.events = place.content.events.filter((event: { souvenirId: string | null }) => Boolean(event.souvenirId) === item).slice(0, 1)
  return { ...pack, files: { ...pack.files, 'place.json': place } }
}))

describe('0B rule selection', () => {
  it('rotates eligible entries, falls back to the oldest, and handles an empty pool', () => {
    const entries = [{ id: 'a', weight: 1, cooldownVisits: 2 }, { id: 'b', weight: 2, cooldownVisits: 2 }]
    const recent = [{ visitIndex: 1, detailIds: ['a'], eventIds: [] }, { visitIndex: 2, detailIds: ['b'], eventIds: [] }]
    expect(selectFromPool(entries, recent, 3, 'detailIds', 's')).toEqual({ entry: entries[0], fallback: true })
    expect(selectFromPool(entries, recent, 4, 'detailIds', 's')).toEqual({ entry: entries[0], fallback: false })
    expect(selectFromPool([], recent, 3, 'detailIds', 's')).toEqual({ fallback: false })
    expect(selectFromPool([...entries].reverse(), [], 1, 'detailIds', 's')).toEqual(selectFromPool(entries, [], 1, 'detailIds', 's'))
  })
  it('filters daypart/detail incompatibility before cooldown fallback', () => {
    const destination = createBuiltinWorldRegistry().getPlace('coast')!
    destination.content!.events = [{ ...destination.content!.events[0], dayparts: ['night'] }]
    const outing: WorldOutingRecord = { ...destination, id: 'outing:fixture', place: destination.id, startsAtMs: 100, returnsAtMs: 300, acquiredAtMs: 200, item: null, status: 'away', settledAtMs: null, offline: false }
    const a = createVisit(outing, destination, [], owner, '2026-11-10', 'day', 'decision:a')
    expect(a.plannedEvent).toBeNull()
    expect(a.selection.eventCooldownFallback).toBe(false)
    expect(createVisit(outing, destination, [], owner, '2026-11-10', 'day', 'decision:a')).toEqual(a)
    expect(createVisit(outing, destination, [], { ...owner, characterId: 'elsewhere' }, '2026-11-10', 'day', 'decision:a').selection.seed).not.toBe(a.selection.seed)
  })
  it('uses all six built-in text pools with no immediate repeated detail or event over 12 visits each', () => {
    const registry = createBuiltinWorldRegistry()
    expect(registry.walkPlaces()).toHaveLength(6)
    for (const destination of registry.walkPlaces()) {
      expect(destination.content?.details.length).toBeGreaterThanOrEqual(3)
      expect(destination.content?.events.length).toBeGreaterThanOrEqual(3)
      const f = fixture(); const visits: WorldOutingRecord[] = []
      for (let index = 0; index < 12; index++) {
        const outing = f.travel(destination.id); visits.push(outing)
        expect(outing.visit?.selection.visitIndex).toBe(index + 1)
        expect(outing.visit?.events).toHaveLength(1)
        if (index) {
          expect(outing.visit!.details[0].templateId).not.toBe(visits[index - 1].visit!.details[0].templateId)
          expect(outing.visit!.events[0].templateId).not.toBe(visits[index - 1].visit!.events[0].templateId)
        }
        f.clock.advanceBy(23 * 3600000); f.life.reconcile()
      }
      expect(f.life.view().items.length).toBeGreaterThan(0)
      expect(f.life.view().items.length).toBeLessThan(12)
      expect(new Set(f.life.view().items.map((item) => item.id)).size).toBe(f.life.view().items.length)
    }
  })
  it('keeps the full 500-outing/item/decision projection below the 2 MiB journal row ceiling', () => {
    const f = fixture(), state = f.life.view(), world = registryWithEvents(true)
    f.send('life.propose', { place: 'coast' }); const decision = f.life.view().decisions![0]
    state.decisions = []
    for (let i = 0; i < 500; i++) {
      const destination = world.allPlaces()[i % 6], start = f.clock.nowMs() + i * 86400000
      const dayKey = f.clock.iso(start + 8 * 3600000).slice(0, 10)
      const id = 'outing:' + i.toString(16).padStart(64, '0')
      const outing: WorldOutingRecord = { id, worldId: destination.worldId, authority: destination.authority, source: destination.source, place: destination.id, startsAtMs: start, returnsAtMs: start + 3600000, acquiredAtMs: start + 2160000, item: null, status: 'away', settledAtMs: null, offline: false }
      outing.visit = createVisit(outing, destination, state.outings, owner, dayKey, 'morning', 'decision:' + i)
      observeVisit(outing, outing.returnsAtMs); outing.status = 'returned'; outing.settledAtMs = outing.returnsAtMs
      const selected = outing.visit.plannedEvent!.souvenir!
      outing.item = selected.templateId; state.outings.push(outing)
      state.items.push({ id: 'item:' + id, outingId: id, dayKey, place: destination.id, kind: selected.templateId, worldId: destination.worldId, authority: destination.authority, source: destination.source, acquiredAtMs: outing.acquiredAtMs, display: 'drawer', instance: { ...selected, schemaVersion: 1, visitId: id, eventId: outing.visit.events[0].id, origin: outing.visit.events[0].text } })
      state.decisions.push({ ...decision, id: 'decision:' + i, dayKey, outcome: 'accepted', plan: { outingId: id, placeId: destination.id, notBeforeMs: start, expiresAtMs: start + 3600000 }, suggestedAtMs: null })
    }
    const parsed = worldLifeStateSchema.parse(state)
    const bytes = Buffer.byteLength(JSON.stringify({ version: 1, seq: 500, atMs: f.clock.nowMs(), type: 'life/state', view: parsed }) + '\n')
    expect(bytes).toBeLessThan(2 * 1024 * 1024)
    expect(parsed.outings.at(-1)?.visit?.selection.recent).toHaveLength(2)
    const rich = structuredClone(parsed), long = '界'.repeat(1000)
    for (const outing of rich.outings) {
      for (const event of outing.visit?.events ?? []) event.text = long
      for (const detail of outing.visit?.details ?? []) detail.text = long
      if (outing.visit?.plannedEvent) outing.visit.plannedEvent.text = long
    }
    for (const item of rich.items) if (item.instance) { item.instance.appearance = long; item.instance.origin = long }
    expect(Buffer.byteLength(JSON.stringify(rich))).toBeGreaterThan(2 * 1024 * 1024)
    const bounded = fixture({ initial: rich })
    expect(Buffer.byteLength(JSON.stringify(bounded.life.view()))).toBeLessThanOrEqual(LIFE_PROJECTION_BYTES)
    expect(bounded.rows[1].type === 'life/state' && bounded.rows[1].view.outings.length).toBe(500)
  })
})

describe('0B visit lifecycle', () => {
  it('projects only observed content and acquired instance text to the model and UI, even without the original pack', () => {
    const f = fixture({ world: registryWithEvents(true) }); f.send('life.propose', { place: 'coast' })
    let facts = lifeReference(f.life.view(), f.clock, f.life.world).worldFacts
    expect(facts.plannedOutings[0].details).toEqual([])
    expect(facts.decisions[0]).toMatchObject({ outcome: 'accepted', planStatus: 'proposed', isExperience: false })
    f.send('life.depart', { outingId: f.life.view().outings[0].id })
    const plannedText = f.life.view().outings[0].visit!.plannedEvent!.text
    facts = lifeReference(f.life.view(), f.clock, f.life.world).worldFacts
    expect(facts.currentOutings[0].details).toHaveLength(1)
    expect(facts.currentOutings[0].events).toEqual([])
    expect(facts.currentOutings[0]).not.toHaveProperty('possibleSouvenir')
    expect(JSON.stringify(facts)).not.toContain(plannedText)
    f.clock.advanceBy(3600000); f.life.reconcile()
    const item = f.life.view().items[0], outing = f.life.view().outings[0]
    facts = lifeReference(f.life.view(), f.clock, createWorldRegistry([])).worldFacts
    expect(facts.items[0]).toMatchObject({ name: item.instance!.name, appearance: item.instance!.appearance, origin: item.instance!.origin, eventId: outing.visit!.events[0].id })
    expect(facts.completedOutings[0].events[0].text).toBe(plannedText)
    expect(souvenirName(undefined, item)).toBe(item.instance!.name)
    expect(visitFacts(outing)).toHaveLength(2)
    expect(JSON.stringify(facts)).not.toMatch(/plannedEvent|seed|recent|packVersion|sha256/)
  })
  it('returns a structured postponement through the same tool used by DSH', async () => {
    const f = fixture(); f.busy(true)
    const tool = lifeTools(f.life)[0]
    const result = await tool.run({ action: 'propose', place: 'cafe' }, { clock: f.clock, store: f.store, turnId: 'synthetic', signal: new AbortController().signal })
    expect(result.ok).toBe(true)
    const visible = result.visible as { ok: boolean; decision: string; outing: string | null }
    expect(visible.ok).toBe(true)
    expect(JSON.parse(visible.decision)).toMatchObject({ outcome: 'rescheduled', reason: 'working', planStatus: null, requiresFreshInvitation: true, isExperience: false })
    expect(visible.outing).toBeNull()
    expect(f.life.view().outings).toEqual([])
  })
  it('does not attach a prior outing to a new postponed invitation', async () => {
    const f = fixture(); f.travel(); f.clock.advanceBy(23 * 3600000); f.busy(true); f.life.reconcile()
    const result = await lifeTools(f.life)[0].run({ action: 'propose', place: 'cafe' }, { clock: f.clock, store: f.store, turnId: 'new-invitation', signal: new AbortController().signal })
    expect(result.visible).toMatchObject({ ok: true, outing: null })
  })
  it('keeps drawn souvenirs on the sill when later text-only souvenirs arrive', () => {
    const f = fixture({ world: registryWithEvents(true) }); f.travel('lca.place.coast')
    const first = f.life.view().items[0].id
    for (let i = 0; i < 3; i++) { f.clock.advanceBy(23 * 3600000); f.life.reconcile(); f.travel('lca.place.rooftop') }
    expect(f.life.view().items.filter(item => item.display === 'desk').map(item => item.id)).toEqual([first])
    expect(f.life.view().items.slice(1).every(item => item.display === 'drawer')).toBe(true)
  })
  it('places adopted bookstore souvenirs (bookmark and book) on the sill', () => {
    const f = fixture()
    for (let i = 0; i < 12; i++) {
      f.travel('lca.place.bookstore')
      f.clock.advanceBy(23 * 3600000); f.life.reconcile()
    }
    const items = f.life.view().items
    const kinds = new Set(items.map(item => item.kind))
    expect(kinds.has('lca.place.bookstore.bookmark')).toBe(true)
    expect(kinds.has('lca.place.bookstore.book')).toBe(true)
    expect(items.filter(item => item.display === 'desk').length).toBeGreaterThan(0)
    expect(items.filter(item => item.display === 'desk').length).toBeLessThanOrEqual(3)
  })
  it('places adopted cafe souvenirs (coaster and sleeve) on the sill', () => {
    const f = fixture()
    for (let i = 0; i < 12; i++) {
      f.travel('lca.place.cafe')
      f.clock.advanceBy(23 * 3600000); f.life.reconcile()
    }
    const items = f.life.view().items
    const kinds = new Set(items.map(item => item.kind))
    expect(kinds.has('lca.place.cafe.coaster')).toBe(true)
    expect(kinds.has('lca.place.cafe.sleeve')).toBe(true)
    expect(items.filter(item => item.display === 'desk').length).toBeGreaterThan(0)
    expect(items.filter(item => item.display === 'desk').length).toBeLessThanOrEqual(3)
  })
  it('allows a fresh plan after an unstarted cancelled plan with a new visit identity', () => {
    const f = fixture(); f.send('life.propose', { place: 'coast' })
    const old = f.life.view(), id = old.outings[0].id
    old.outings[0].status = 'cancelled'; old.outings[0].settledAtMs = f.clock.nowMs()
    const next = fixture({ initial: old }); next.send('life.propose', { place: 'cafe' })
    expect(next.life.view().decisions?.at(-1)?.outcome).toBe('accepted')
    expect(next.life.view().outings.at(-1)?.id).not.toBe(id)
  })
  it('persists eight idle hours as small watermarks and does not invent an offline trip after a crash', () => {
    const f = fixture(); f.busy(true)
    const count = f.rows.filter(row => row.type === 'life/delta' || row.type === 'life/state').length, from = f.rows.length
    for (let i = 0; i < 480; i++) { f.clock.advanceBy(60000); f.life.reconcile() }
    expect(f.rows.filter(row => row.type === 'life/delta' || row.type === 'life/state')).toHaveLength(count)
    expect(f.rows.filter(row => row.type === 'life/checkpoint')).toHaveLength(480)
    expect(Buffer.byteLength(JSON.stringify(f.rows.slice(from)))).toBeLessThan(100000)
    f.busy(false)
    expect(createLife(f.config).view().outings).toEqual([])
  })
  it('never acts on a cancelled tool signal or exposes caller identity as an argument', async () => {
    const f = fixture(), tool = lifeTools(f.life)[0]
    expect(tool.validate({ action: 'propose', place: 'coast', turnId: 'forged' })).toBe(false)
    const abort = new AbortController(); abort.abort()
    await expect(tool.run({ action: 'propose', place: 'coast' }, { clock: f.clock, store: f.store, turnId: 'cancelled', signal: abort.signal })).rejects.toThrow()
    expect(f.life.view().outings).toEqual([])
    expect(f.life.view().decisions).toBeUndefined()
  })
  it('records accepted invitations before departure, observes at the threshold and acquires exactly once on return', () => {
    const f = fixture({ world: registryWithEvents(true) })
    f.send('life.propose', { place: 'shore' })
    expect(f.life.view().decisions?.[0]).toMatchObject({ outcome: 'accepted', reason: 'invitation', invitation: { requestedPlaceId: 'lca.place.coast' } })
    expect(f.life.view().outings[0]).toMatchObject({ status: 'proposed', item: null })
    expect(f.life.view().outings[0].visit).toBeUndefined()
    f.send('life.depart', { outingId: f.life.view().outings[0].id })
    expect(f.life.view().outings[0].visit?.events).toEqual([])
    f.clock.advanceBy(36 * 60000); f.life.reconcile()
    expect(f.life.view().outings[0].visit?.events).toHaveLength(1)
    expect(f.life.view().items).toHaveLength(0)
    f.life.returnEarly(); f.life.reconcile()
    const state = f.life.view(), item = state.items[0], outing = state.outings[0]
    expect(state.items).toHaveLength(1)
    expect(item.instance).toMatchObject({ visitId: outing.id, eventId: outing.visit!.events[0].id, templateId: item.kind })
    expect(item.source).toEqual(outing.source)
    expect(item.id).not.toBe(item.kind)
    expect(f.emit).toHaveBeenCalledOnce()
    worldLifeStateSchema.parse(state)
    expect(createLife(f.config).view()).toEqual(state)
  })
  it.each([true, false])('does not invent acquisition on early return or a no-souvenir event (item pool=%s)', (withItem) => {
    const f = fixture({ world: registryWithEvents(withItem) })
    f.send('life.propose', { place: 'bookstore' }); f.send('life.depart', { outingId: f.life.view().outings[0].id })
    f.clock.advanceBy((withItem ? 10 : 60) * 60000); f.life.returnEarly()
    expect(f.life.view().items).toEqual([])
    expect(f.life.view().outings[0].visit?.events).toHaveLength(withItem ? 0 : 1)
  })
  it('records a reason for a busy postponement without scheduling, then requires a fresh invitation', () => {
    const f = fixture(); f.busy(true); expect(f.send('life.propose', { place: 'cafe' })).toBeUndefined()
    const decision = f.life.view().decisions![0]
    expect(decision).toMatchObject({ outcome: 'rescheduled', reason: 'working', plan: null })
    expect(decision.explanation.length).toBeGreaterThan(0)
    expect(f.life.view().outings).toEqual([])
    f.busy(false); f.clock.advanceBy(3600000); f.life.reconcile()
    expect(f.life.view().outings).toEqual([])
    expect(f.travel('lca.place.cafe').status).toBe('returned')
  })
  it('declines a conflicting invitation and keeps the existing plan unchanged', () => {
    const f = fixture(); f.send('life.propose', { place: 'coast' }); const planned = f.life.view().outings
    f.send('life.propose', { place: 'cafe' })
    expect(f.life.view().decisions?.at(-1)).toMatchObject({ outcome: 'declined', reason: 'pending-plan', plan: null })
    expect(f.life.view().outings).toEqual(planned)
    f.send('life.depart', { outingId: planned[0].id }); f.send('life.propose', { place: 'cafe' })
    expect(f.life.view().decisions?.at(-1)).toMatchObject({ outcome: 'declined', reason: 'already-away' })
    expect(f.life.view().outings).toHaveLength(1)
  })
  it('expires a late proposal without a visit and never claims an experience for it', () => {
    const f = fixture({ at: '2026-11-10T20:50:00+08:00' }); f.send('life.propose', { place: 'coast' })
    f.clock.advanceBy(20 * 60000)
    expect(f.send('life.depart', { outingId: f.life.view().outings[0].id })).toBe('unavailable')
    expect(f.life.view().outings[0]).toMatchObject({ status: 'cancelled' })
    expect(f.life.view().outings[0].visit).toBeUndefined()
    expect(f.emit).not.toHaveBeenCalled()
  })
  it('keeps rich snapshots after pack removal, restart and a restored gap without real work', () => {
    const f = fixture({ world: registryWithEvents(true) }); f.travel()
    const state = f.life.view()
    expect(state.items[0].tombstone).toMatchObject({ name: '潮线边的贝壳', placeLabel: '海岸', sketchFallback: 'shell' })
    f.clock.advanceBy(90 * 86400000)
    const restored = createLife({ ...f.config, restored: true, world: createWorldRegistry([]) })
    expect(restored.view().items).toEqual(state.items.map(item => ({ ...item, display: 'desk' })))
    expect(restored.view().outings).toEqual(state.outings)
    expect(restored.view().locationId).toBe('room')
    const legacyState = structuredClone(state)
    for (const item of legacyState.items) delete item.tombstone
    const legacyRestored = fixture({ initial: legacyState, world: createWorldRegistry([]) })
    expect(legacyRestored.life.view().items).toEqual(legacyState.items.map(item => ({ ...item, display: 'drawer' })))
    const emission = JSON.parse(f.emit.mock.calls[0][1])
    expect(emission.actualWorkWhileOffline).toBe(false)
    expect(f.emit).toHaveBeenCalledOnce()
  })
  it('preserves a pending decision when bounded decision history rotates', () => {
    const f = fixture(); f.send('life.propose', { place: 'coast' })
    const state = f.life.view(), base = state.decisions![0]
    state.decisions = [base, ...Array.from({ length: 499 }, (_, i) => ({ ...base, id: 'declined:' + i, outcome: 'declined' as const, plan: null, suggestedAtMs: null }))]
    const next = fixture({ initial: state })
    for (let i = 0; i < 3; i++) { next.clock.advanceBy(1); next.send('life.propose', { place: 'cafe' }) }
    expect(next.life.view().decisions).toHaveLength(500)
    expect(next.life.view().decisions?.some((decision) => decision.id === base.id)).toBe(true)
    next.send('life.depart', { outingId: state.outings[0].id })
    expect(next.life.view().outings[0].visit?.decisionId).toBe(base.id)
  })
  it('restores a delayed departure at its saved watermark without future events', () => {
    const f = fixture({ world: registryWithEvents(true) }); f.send('life.propose', { place: 'coast' })
    f.clock.advanceBy(20 * 60000); f.send('life.depart', { outingId: f.life.view().outings[0].id })
    expect(f.life.view().settledUntilMs).toBe(f.clock.nowMs())
    f.clock.advanceBy(7 * 86400000)
    const restored = createLife({ ...f.config, restored: true })
    expect(restored.view().outings[0]).toMatchObject({ status: 'cut_short', settledAtMs: Date.parse('2026-11-10T10:20:00+08:00') })
    expect(restored.view().outings[0].visit?.events).toEqual([])
    expect(restored.view().items).toEqual([])
  })
})
