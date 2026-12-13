import { copyFileSync, mkdtempSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { AppCommand, WorldLifeState, WorldOutingRecord } from '../../src/shared'
import { worldLifeStateSchema } from '../../src/shared/world-schema'
import { createManualClock } from '../../src/main/clock'
import { createScheduler } from '../../src/main/scheduler'
import { openSessionStore } from '../../src/main/store/session'
import { createLife } from '../../src/main/life/service'
import { createLifeLedger, lifeKey, replayLife } from '../../src/main/life/ledger'
import { advancePeople, peopleKey, personId } from '../../src/main/life/people'
import { lifeTools } from '../../src/main/life/tools'
import { lifeReference } from '../../src/main/life/reference'
import { shop } from '../../src/main/life/story'

const day = 86400000
const jan = (date: number) => Date.parse('2026-01-01T10:00:00+08:00') + (date - 1) * day
const owner = { userId: 'local-user', characterId: 'default-character' }
const cleanup: (() => void)[] = []
afterEach(() => { vi.restoreAllMocks(); cleanup.splice(0).reverse().forEach(fn => fn()) })

function fixture(start = jan(14), initial?: WorldLifeState) {
  const root = mkdtempSync(join(tmpdir(), 'lca-people-'))
  const clock = createManualClock(start), scheduler = createScheduler(clock)
  const store = openSessionStore(root, owner, clock)
  if (initial) store.append(createLifeLedger(owner).prepare(initial)!)
  const emit = vi.fn()
  const open = (restored = false) => {
    const life = createLife({ store, clock, scheduler, emit, working: () => false, changed() {}, restored })
    scheduler.cancel('life.settle')
    return life
  }
  let life = open()
  cleanup.push(() => { life.close(); scheduler.dispose(); store.close(); rmSync(root, { recursive: true, force: true }) })
  function jump(to: number) { clock.advanceBy(to - clock.nowMs()); store.rotate!() }
  function tick(to: number) { jump(to); life.reconcile() }
  function restart(to = clock.nowMs(), rebuild = false, restored = false, beforeOpen?: () => void) {
    life.close()
    if (rebuild) renameSync(join(root, 'world-index'), join(root, 'unused-index'))
    beforeOpen?.()
    jump(to)
    life = open(restored)
  }
  const send = (cmd: object) => expect(life.dispatch(cmd as AppCommand)).toBeUndefined()
  function propose() {
    send({ type: 'life.propose', place: shop })
    return life.facts().outings.at(-1)!
  }
  function depart() {
    const trip = propose()
    send({ type: 'life.depart', outingId: trip.id })
    return trip
  }
  function visit(at = clock.nowMs()) {
    tick(at)
    const trip = depart()
    tick(trip.acquiredAtMs); tick(trip.returnsAtMs)
    return life.facts().outings.at(-1)!
  }
  const people = () => life.view().people ?? []
  const witnessed = (witnessId: string) => life.recall!({ mode: 'recent', observer: 'person', witnessId })
  const state = () => replayLife(store.history!(), owner)!
  return { people, propose, depart, visit, send, tick, restart, state, witnessed, clock, store, emit,
    index: join(root, 'world-index', lifeKey(owner) + '.sqlite'), get life() { return life } }
}

it('waits for a witnessed event, never inferring a person from an invitation, a plan, or an early return', () => {
  const f = fixture()
  expect(f.people()).toEqual([])
  const trip = f.propose()
  expect(f.people()).toEqual([])
  f.send({ type: 'life.depart', outingId: trip.id })
  f.tick(trip.acquiredAtMs - 1)
  expect(f.people()).toEqual([])
  expect(f.life.recall!({ kind: 'contact', mode: 'recent' })).toEqual([])
  expect(JSON.stringify(lifeReference(f.life.view(), f.clock))).not.toMatch(/图鉴|描图纸/)
  f.send({ type: 'life.return' })
  f.restart()
  expect(f.people()).toEqual([])
})

it.each([false, true])('on restore only keeps an encounter actually recorded before closing (observed=%s)', observed => {
  const f = fixture(), trip = f.depart()
  // Closing can advance the watermark before the next scheduled observation.
  if (observed) f.tick(trip.acquiredAtMs)
  else f.clock.advanceBy(trip.acquiredAtMs - f.clock.nowMs())
  const before = f.people()
  expect(before).toHaveLength(observed ? 2 : 0)
  f.restart(jan(15) + 100 * day, false, true)
  expect(f.people()).toEqual(before)
  expect(f.life.recall!({ mode: 'recent', kind: 'contact' })).toHaveLength(before.length)
  expect(f.life.facts().outings[0].status).toBe('cut_short')
})

it('distinguishes two exchanges in one observed event, before return, without giving either participant the other conversation', async () => {
  const f = fixture(), trip = f.depart()
  f.tick(trip.acquiredAtMs)
  expect(f.people().map(p => p.role)).toEqual(['keeper', 'visitor'])
  const [keeper, visitor] = f.people()
  expect(keeper.id).not.toEqual(visitor.id)
  expect(keeper.first.eventId).toEqual(visitor.first.eventId)
  expect(keeper.name).toBeNull()
  expect(visitor.name).toBeNull()
  expect(f.witnessed(keeper.id)).toMatchObject([{ text: expect.stringContaining('旧书'), role: 'keeper', causeId: null }])
  expect(f.witnessed(visitor.id)).toMatchObject([{ text: expect.stringContaining('图鉴'), role: 'visitor', causeId: null }])
  expect(f.life.recall!({ mode: 'recent', observer: 'person', witnessId: visitor.id, entityId: keeper.id })).toEqual([])
  expect(f.life.recall!({ mode: 'recent', observer: 'person', witnessId: visitor.id, kind: 'meeting' })).toEqual([])
  expect(f.life.recall!({ mode: 'recent', observer: 'shared', kind: 'contact' })).toEqual([])
  expect(f.life.recall!({ mode: 'recent', observer: 'shopkeeper', kind: 'contact' })).toEqual(f.witnessed(keeper.id))
  const tool = lifeTools(f.life).find(t => t.templateId === 'life.recall')!
  for (const bad of [{ observer: 'person' }, { witnessId: visitor.id }, { observer: 'person', witnessId: '来客' },
    { observer: 'shared', witnessId: keeper.id }, { observer: 'person', witnessId: keeper.id, userId: 'other' }]) {
    expect(tool.validate({ mode: 'recent', ...bad })).toBe(false)
  }
  const query = { mode: 'recent', observer: 'person', witnessId: visitor.id }
  expect(tool.validate(query)).toBe(true)
  const result = await tool.run(query, { clock: f.clock, store: f.store, turnId: 'q', signal: new AbortController().signal })
  expect(JSON.stringify(result)).toContain('描图纸')
  expect(JSON.stringify(result)).not.toMatch(/店主|那箱|约好|sourceEventId|sessionId|recordedAtMs|local-user/)
  f.tick(trip.returnsAtMs)
  expect(f.life.recall!({ mode: 'recent', observer: 'person', witnessId: keeper.id, kind: 'return' })).toEqual([])
  expect(f.people()).toEqual([keeper, visitor])
})

it('keeps the original label and unknown names across new forms of address, a page change, eviction and index rebuild', () => {
  const f = fixture(), first = f.visit()
  const before = f.people()
  f.restart()
  expect(f.people()).toEqual(before)
  const second = f.visit(jan(15))
  const after = f.people()
  expect(after.map(p => p.id)).toEqual(before.map(p => p.id))
  expect(after.map(p => p.latest.label)).toEqual(['老板', '上次那位来客'])
  for (const [index, person] of after.entries()) {
    expect(person.first).toEqual(before[index].first)
    expect(person.name).toBeNull()
    expect(person.latest.eventId).toBe(second.visit!.events[0].id)
    const [latest, original] = f.witnessed(person.id)
    expect(latest.causeId).toBe(original.id)
    expect(original.sourceEventId).toBe(first.visit!.events[0].id)
    const at = (atMs: number) => f.life.recall!({ entityId: person.id, atMs, mode: 'at' })
    expect(at(first.acquiredAtMs - 1)).toEqual([])
    expect(at(second.acquiredAtMs - 1)).toEqual([original])
    expect(at(second.acquiredAtMs)).toEqual([latest])
    expect(f.life.recall!({ entityId: person.id, mode: 'current' })).toEqual([latest])
  }
  f.restart(jan(17), true)
  expect(f.people()).toEqual(after)
  // Exercise exactly the same eviction delta as a full bounded view.
  const ledger = createLifeLedger(owner)
  for (const row of f.store.history!()) ledger.ingest(row)
  f.restart(undefined, false, false, () => f.store.append(ledger.prepare({ ...ledger.state!, outings: [], decisions: [], items: [] })!))
  expect(f.life.facts().outings).toEqual([])
  expect(f.people()).toEqual(after)
  expect(f.witnessed(after[1].id)).toHaveLength(2)
})

it('keeps a genuine one-off after other visits and writes no per-person daily updates in a ten-year absence', () => {
  const f = fixture(jan(15))
  f.visit()
  const visitor = f.people()[1]
  expect(visitor.role).toBe('visitor')
  for (const date of [16, 17, 18, 19]) f.visit(jan(date))
  expect(f.people()[1]).toEqual(visitor)
  const count = f.store.history!().length
  f.emit.mockClear()
  f.restart(jan(25) + 3650 * day)
  const added = f.store.history!().slice(count).filter(r => r.type === 'life/delta')
  expect(added).toHaveLength(1)
  expect(added[0]).toMatchObject({ patch: { outings: [], items: [] } })
  expect(f.people()[1]).toEqual(visitor)
  expect(f.witnessed(visitor.id)).toHaveLength(1)
  expect(f.emit).not.toHaveBeenCalled()
})

it('can meet only the keeper, with no obligation to populate an empty book', () => {
  const f = fixture(jan(5))
  f.visit()
  expect(f.people().map(p => p.role)).toEqual(['keeper'])
  f.restart(jan(5) + 100 * day)
  expect(f.people().map(p => p.role)).toEqual(['keeper'])
  expect(f.witnessed(f.people()[0].id)).toHaveLength(2)
})

it('keeps identical labels separate and resolves the next real encounter by provenance', () => {
  const source = fixture()
  source.visit()
  const initial = source.state()
  const contacts = initial.outings[0].visit!.events[0].contacts!
  for (const contact of contacts) contact.label = '小林'
  expect(source.state().outings[0].visit!.events[0].contacts![0].label).toBe('店主')
  const f = fixture(initial.settledUntilMs, initial)
  const first = f.people()
  expect(first.map(p => p.latest.label)).toEqual(['小林', '小林'])
  expect(new Set(first.map(p => p.id)).size).toBe(2)
  f.visit(jan(15))
  expect(f.people().map(p => p.id)).toEqual(first.map(p => p.id))
  expect(f.people().map(p => p.first.label)).toEqual(['小林', '小林'])
  expect(f.witnessed(first[1].id).map(row => row.role)).toEqual(['visitor', 'visitor'])
})

it('isolates independent books, owners and characters even with identical places, dates and labels', () => {
  const a = fixture(), b = fixture()
  a.visit(); b.visit()
  const contact = a.life.facts().outings[0].visit!.events[0].contacts![0]
  const id = (scope: typeof owner) => personId(peopleKey(scope, 'same-page'), contact)
  expect(new Set([id(owner), id({ ...owner, userId: 'b' }), id({ ...owner, characterId: 'c' })]).size).toBe(3)
  expect(a.people()[0].id).not.toBe(b.people()[0].id)
  expect(b.witnessed(a.people()[0].id)).toEqual([])
  a.restart(jan(16))
  expect(a.witnessed(b.people()[0].id)).toEqual([])
})

it('never creates people from old visits, conversation, campus-like text, a restored gap or a copied index', () => {
  const old = fixture()
  old.visit()
  const state = old.state()
  delete state.outings[0].visit!.events[0].contacts
  const f = fixture(state.settledUntilMs, state)
  f.store.append({ type: 'user/message', id: 'u', text: '邮件里的小林说认识店主，今天去翻植物图鉴。', requestId: 'u', commandHash: 'u' })
  expect(f.people()).toEqual([])
  expect(f.life.story()?.firstMeeting).toBeDefined()
  f.restart(jan(16) + day * 100, false, true, () => copyFileSync(old.index, f.index))
  expect(f.people()).toEqual([])
  expect(f.life.recall!({ mode: 'recent', kind: 'contact' })).toEqual([])
  expect(readFileSync(f.index).includes('邮件里的小林')).toBe(false)
})

it('records only a directly delivered contact as shared while the other exchange stays private', () => {
  const f = fixture()
  f.visit()
  const [keeper, visitor] = f.people()
  const shared = () => f.life.recall!({ mode: 'recent', kind: 'contact', observer: 'shared' })
  f.store.append({ type: 'assistant/message', id: 'mention', turnId: 't', text: visitor.first.label, status: 'complete' })
  expect(shared()).toEqual([])
  f.store.append({ type: 'assistant/message', id: 'partial', turnId: 't', text: keeper.first.text, status: 'interrupted' })
  f.store.append({ type: 'assistant/message', id: 'sent', turnId: 't', text: visitor.first.text, status: 'complete' })
  expect(shared().map(row => row.entityId)).toEqual([visitor.id])
  expect(f.witnessed(keeper.id)).toHaveLength(1)
  f.restart()
  expect(shared().map(row => row.entityId)).toEqual([visitor.id])
})

it.each([
  ['2026-01-13', '2026-01-14', false],
  ['2026-11-01', '2026-11-02', true],
] as const)('preserves an offline visitor with or without a prior encounter after %s', (start, when, met) => {
  const at = Date.parse(start + 'T10:00:00+08:00'), end = at + 100 * day
  const whole = fixture(at), split = fixture(at)
  for (const f of [whole, split]) {
    f.visit()
    expect(f.people().some(p => p.role === 'visitor')).toBe(met)
  }
  whole.restart(end)
  // The first offline reunion can now lead to other outings in the same gap.
  const visit = whole.life.facts().outings.find(o => o.offline)!
  expect(visit.offline).toBe(true)
  const prior = split.people()
  split.restart(visit.acquiredAtMs - 1)
  expect(split.people()).toEqual(prior)
  split.restart(visit.acquiredAtMs)
  const seen = split.people()
  expect(seen[1].latest.dayKey).toBe(when)
  if (met) expect(seen[1].id).toBe(prior[1].id)
  split.restart(end, true)
  expect(split.people()[1].id).toBe(seen[1].id)
  expect(split.people()[1].latest).toEqual(whole.people()[1].latest)
  const rows = split.witnessed(seen[1].id)
  const atReunion = rows.filter(r => r.atMs <= visit.acquiredAtMs)
  expect(atReunion).toHaveLength(met ? 2 : 1)
  expect(atReunion[0]).toMatchObject({ precision: 'day', causeId: met ? atReunion[1].id : null, sourceEventId: seen[1].latest.eventId })
  expect(rows.map(r => r.text)).toEqual(whole.witnessed(whole.people()[1].id).map(r => r.text))
})

it('links the keeper inside a single offline delta and respects day precision in the tool', async () => {
  const f = fixture(Date.parse('2026-08-13T10:00:00+08:00'))
  f.restart(f.clock.nowMs() + 100 * day)
  const keeper = f.people().find(p => p.role === 'keeper')!
  const [later, first] = f.witnessed(keeper.id)
  expect(later.causeId).toBe(first.id)
  expect(first.precision).toBe('day')
  const tool = lifeTools(f.life).find(t => t.templateId === 'life.recall')!
  const result = await tool.run({ mode: 'first', kind: 'contact', entityId: keeper.id },
    { clock: f.clock, store: f.store, turnId: 'q', signal: new AbortController().signal })
  expect(JSON.stringify(result)).toContain('2026-08-16')
  expect(JSON.stringify(result)).not.toMatch(/atMs|recordedAtMs|sessionId/)
})

it('rejects retrofits, replacement of observations and broken source links before writing', () => {
  const f = fixture()
  f.visit()
  const before = f.state(), changed = structuredClone(before)
  const trip = changed.outings[0], event = trip.visit!.events[0]
  const people = advancePeople(new Map(), undefined, before)
  event.contacts![0].label = '改写初遇'
  expect(() => advancePeople(people, before, changed)).toThrow('LIFE_CONTACT_CHANGED')
  delete event.contacts
  expect(() => advancePeople(new Map(), changed, before)).toThrow('LIFE_CONTACT_BACKFILL')
  f.visit(jan(15))
  const second = f.state().outings[1]
  second.visit!.events[0].contacts![1].previousEventId = 'event:unrelated'
  expect(() => advancePeople(people, before, { ...f.state(), outings: [second] })).toThrow('LIFE_CONTACT_CHAIN')
})

it.each(['other-world', 'different-pack', 'wrong-event', 'before-observation', 'duplicate', 'missing-plan'])(
  'rejects a contact with invalid provenance (%s)', problem => {
    const f = fixture()
    f.visit()
    const state = f.state(), trip: WorldOutingRecord = state.outings[0], event = trip.visit!.events[0]
    if (problem === 'other-world') trip.worldId = 'external.example'
    if (problem === 'different-pack') trip.source.packId = 'another.pack'
    if (problem === 'wrong-event') event.id = event.contacts![0].firstEventId = event.contacts![1].firstEventId = 'event:wrong'
    if (problem === 'before-observation') state.settledUntilMs = event.atMs - 1
    if (problem === 'duplicate') event.contacts!.push(event.contacts![0])
    if (problem === 'missing-plan') trip.visit!.plannedEvent = null
    if (problem === 'duplicate' || problem === 'missing-plan') expect(worldLifeStateSchema.safeParse(state).success).toBe(false)
    else expect(() => createLifeLedger(owner).prepare(state)).toThrow('LIFE_CONTACT_SOURCE')
  },
)
