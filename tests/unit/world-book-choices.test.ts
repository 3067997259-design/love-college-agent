import { mkdtempSync, renameSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { AppCommand, WorldLifeState } from '../../src/shared'
import { worldLifeStateSchema } from '../../src/shared/world-schema'
import { createManualClock } from '../../src/main/clock'
import { createScheduler } from '../../src/main/scheduler'
import { openSessionStore } from '../../src/main/store/session'
import { createLifeLedger, replayLife } from '../../src/main/life/ledger'
import { createLife } from '../../src/main/life/service'
import { lifeReference } from '../../src/main/life/reference'
import { lifeTools } from '../../src/main/life/tools'
import { shop } from '../../src/main/life/story'
import { swing } from '../../src/main/life/choices'
import { createWorldRegistry } from '../../src/main/world/registry'

const owner = { userId: 'local-user', characterId: 'default-character' }
const day = 86_400_000, start = Date.parse('2026-01-14T10:00:00+08:00'), end = start + 100 * day
const at = (offset: number) => start + offset * day
const cleanup: (() => void)[] = []
afterEach(() => { vi.restoreAllMocks(); cleanup.splice(0).reverse().forEach(fn => fn()) })

function fixture(initial?: WorldLifeState) {
  const root = mkdtempSync(join(tmpdir(), 'lca-choices-'))
  const clock = createManualClock(initial?.settledUntilMs ?? start), scheduler = createScheduler(clock)
  const store = openSessionStore(root, owner, clock), emit = vi.fn()
  if (initial) store.append(createLifeLedger(owner).prepare(initial)!)
  let busy = false
  function open(restored = false, missing = false) {
    const service = createLife({ store, clock, scheduler, working: () => busy, emit, changed() {}, restored,
      ...(missing ? { world: createWorldRegistry([]) } : {}) })
    scheduler.cancel('life.settle')
    return service
  }
  let life = open()
  cleanup.push(() => { life.close(); scheduler.dispose(); store.close(); rmSync(root, { recursive: true, force: true }) })
  function jump(to: number) { clock.advanceBy(to - clock.nowMs()); store.rotate!() }
  function tick(to: number) { jump(to); life.reconcile() }
  function restart(to: number, mode?: 'restore' | 'rebuild' | 'missing') {
    life.close()
    if (mode === 'rebuild') renameSync(join(root, 'world-index'), join(root, 'old-index'))
    jump(to)
    life = open(mode === 'restore', mode === 'missing')
  }
  const send = (cmd: object) => expect(life.dispatch(cmd as AppCommand)).toBeUndefined()
  function visit(offset: number, place = shop) {
    restart(at(offset))
    send({ type: 'life.propose', place })
    const trip = life.facts().outings.at(-1)!
    send({ type: 'life.depart', outingId: trip.id })
    tick(trip.returnsAtMs)
    emit.mockClear()
  }
  const trips = () => life.facts().outings.filter(o => o.visit?.choice)
  const choices = () => life.view().choices ?? []
  const state = () => replayLife(store.history!(), owner)!
  return { get life() { return life }, clock, store, emit, send, jump, tick, restart, visit, trips, choices, state,
    busy(value: boolean) { busy = value } }
}

function invited() {
  const f = fixture()
  f.visit(0); f.visit(35)
  const contact = f.life.facts().outings[1].visit!.events[0].contacts![0]
  expect(contact.exchange).toBe('invitation')
  return f
}

it('lets the same first encounter stay a one-off, become familiar, or lead to a trusted friend', () => {
  const once = fixture(), known = fixture(), close = invited()
  once.visit(0); known.visit(0); known.visit(9)
  for (const f of [once, known, close]) {
    f.restart(end)
    expect(f.life.facts().outings[0]).toEqual(once.life.facts().outings[0])
    expect(f.life.view().people![1].name).toBeNull()
    expect(f.emit).not.toHaveBeenCalled()
  }
  const label = (f: ReturnType<typeof fixture>) => f.life.view().people![1].latest.label
  expect([label(once), label(known), label(close)]).toEqual(['翻图鉴的来客', '上次那位来客', '一起画叶子的朋友'])
  expect(once.choices()).toEqual([])
  expect(known.choices()).toEqual([])
  expect(close.trips().map(o => o.place)).toEqual([shop, swing, shop, swing])
  expect(close.choices().map(c => c.dayKey)).toEqual(['2026-02-20', '2026-02-25', '2026-03-03', '2026-03-22'])
  expect(close.choices()[2].causeDayKey).toBe('2026-02-25')
  expect(close.trips().every(t => t.offline)).toBe(true)
  const gap = close.store.history!().filter(r => r.type === 'life/delta' && r.calendar?.kind === 'gap').at(-1)
  expect(gap).toMatchObject({ patch: { outings: close.trips() } })
})

it.each([
  [1, []], // no eligible afternoon was chosen during the exhibition
  [4, ['solo', 'curious', 'buds']],
  [8, ['guided', 'curious', 'apart', 'buds']],
  [42, ['solo', 'rest']],
] as const)('allows a missed invitation, separate interests, or losing interest after day %i', (offset, results) => {
  const f = fixture()
  f.visit(0); f.visit(offset)
  expect(f.life.facts().outings[1].visit!.events[0].contacts?.some(c => c.exchange === 'invitation')).toBe(true)
  f.restart(end)
  expect(f.trips().map(o => o.visit!.events[0].finding!.kind)).toEqual(results)
  expect(f.life.view().people![1].latest.label).not.toBe('一起画叶子的朋友')
  const before = f.state(), count = f.store.history!().length
  f.restart(end + 3650 * day)
  expect(f.state().outings).toEqual(before.outings)
  const changes = f.store.history!().slice(count).filter(r => r.type === 'life/delta')
  expect(changes).toHaveLength(1)
  expect(changes[0]).toMatchObject({ patch: { outings: [], items: [] } })
})

it('removes only the consequences of the missing cause, preserving prior witnesses, belongings and unrelated plans', () => {
  const f = invited(), original = f.state(), without = structuredClone(original)
  const exchange = without.outings[1].visit!.events[0].contacts![0]
  // Independent synthetic book. Matching text alone cannot authorize an outing.
  delete exchange.exchange
  const baseline = fixture(without)
  const before = f.life.recall!({ mode: 'recent', observer: 'shopkeeper' })
  f.restart(end); baseline.restart(end)
  expect(f.trips()).toHaveLength(4)
  expect(baseline.trips()).toEqual([])
  expect(baseline.state().outings).toEqual(without.outings)
  expect(baseline.state().items).toEqual(original.items)
  expect(baseline.state().decisions).toEqual(original.decisions)
  expect(f.state().outings.slice(0, 2)).toEqual(original.outings)
  expect(f.life.recall!({ mode: 'recent', observer: 'shopkeeper' })).toEqual(before)
  expect(baseline.life.recall!({ mode: 'recent', observer: 'shopkeeper' }).map(r => r.id)).toEqual(before.map(r => r.id))
  expect(f.life.recall!({ mode: 'recent', observer: 'shared' })).toEqual([])
})

it('redirects a real autonomous afternoon walk and keeps the same causal choice as a closed book', () => {
  const f = invited(), without = f.state()
  delete without.outings[1].visit!.events[0].contacts![0].exchange
  const control = fixture(without), offline = invited()
  offline.restart(end)
  for (const sim of [f, control]) {
    sim.tick(at(37))
    sim.tick(at(37) + 4 * 3600000)
    sim.tick(at(37) + 4.5 * 3600000)
  }
  const trip = f.trips()[0]
  expect(trip).toMatchObject({ status: 'away', offline: false, place: shop, visit: { choice: offline.trips()[0].visit!.choice } })
  expect(control.life.facts().outings.at(-1)!.place).not.toBe(trip.place)
  expect(f.life.view().decisions!.at(-1)).toMatchObject({ invitation: null, explanation: trip.visit!.choice!.reason })
  f.tick(trip.acquiredAtMs - 1)
  expect(f.choices()[0].finding).toBeUndefined()
  expect(f.life.recall!({ kind: 'finding', mode: 'recent' })).toEqual([])
  expect(JSON.stringify(lifeReference(f.life.view(), f.clock))).not.toContain('展柜')
  f.tick(trip.acquiredAtMs)
  expect(f.choices()[0].finding).toBe(offline.choices()[0].finding)
  expect(JSON.stringify(lifeReference(f.life.view(), f.clock))).toContain('展柜')
})

it('follows the causal chain to the first exchange without leaking a solo walk or an invented time', async () => {
  const f = invited()
  f.restart(end)
  const tool = lifeTools(f.life).find(t => t.templateId === 'life.recall')!
  const context = { clock: f.clock, store: f.store, turnId: 'q', signal: new AbortController().signal }
  const latest = f.life.recall!({ mode: 'latest', kind: 'finding' })[0]
  const kinds: string[] = []
  let id: string | null = latest.id
  while (id) {
    const row: typeof latest = f.life.recall!({ mode: 'first', factId: id })[0]
    expect(row.id).toBe(id)
    kinds.push(row.kind)
    if (row.kind !== 'contact') {
      const result = await tool.run({ mode: 'first', factId: id }, context)
      expect(JSON.stringify(result)).toContain('dayKey')
      expect(JSON.stringify(result)).not.toMatch(/atMs|recordedAtMs|seq|sessionId/)
    }
    id = row.causeId
    expect(kinds.length).toBeLessThan(12)
  }
  expect(kinds).toEqual([...Array(4).fill(['finding', 'choice']).flat(), 'contact', 'contact'])
  for (const person of f.life.view().people!) {
    const observer = { observer: 'person' as const, witnessId: person.id }
    expect(f.life.recall!({ ...observer, mode: 'first', factId: latest.id })).toEqual([])
    expect(f.life.recall!({ ...observer, mode: 'recent', kind: 'choice' })).toEqual([])
    expect(f.life.recall!({ ...observer, mode: 'recent' })).toHaveLength(person.role === 'keeper' ? 1 : 4)
  }
  expect(f.life.recall!({ mode: 'at', atMs: latest.atMs - 1, factId: latest.id })).toEqual([])
  expect(f.life.recall!({ mode: 'at', atMs: latest.atMs, factId: latest.id })).toEqual([latest])
})

it('on rewind uses the last exchange actually witnessed by then, and keeps future labels out of context', () => {
  const f = invited()
  f.restart(end)
  const then = vi.spyOn(f.clock, 'nowMs').mockReturnValue(at(40))
  const view = f.life.view()
  expect(view.people![1].latest.label).toBe('一起看展的来客')
  expect(view.choices).toHaveLength(1)
  expect(JSON.stringify(lifeReference(view, f.clock))).not.toMatch(/速写簿|一起画叶子的朋友|花芽/)
  then.mockRestore()
  expect(f.life.view().people![1].latest.label).toBe('一起画叶子的朋友')
  expect(f.choices()[3].reason).toContain('朋友的速写簿')
})

it('does not reroll when split before, during and after every observation or after removing the hot projection', () => {
  const whole = invited(), split = invited()
  whole.restart(end)
  for (const trip of whole.trips()) {
    split.restart(trip.startsAtMs)
    expect(split.choices().at(-1)?.finding).toBeUndefined()
    split.restart(trip.acquiredAtMs - 1)
    expect(split.choices().at(-1)?.finding).toBeUndefined()
    split.restart(trip.acquiredAtMs)
    expect(split.choices().at(-1)?.finding).toBeTruthy()
    split.restart(trip.returnsAtMs)
  }
  split.restart(end, 'rebuild')
  expect(split.life.facts()).toEqual(whole.life.facts())
  expect(split.choices()).toEqual(whole.choices())
  const history = split.store.history!(), ledger = createLifeLedger(owner)
  for (const row of history) ledger.ingest(row)
  split.store.append(ledger.prepare({ ...split.state(), outings: [], items: [], decisions: [] })!)
  split.restart(end)
  expect(split.life.facts().outings).toEqual([])
  expect(split.choices()).toEqual(whole.choices())
  expect(split.life.recall!({ mode: 'recent', kind: 'choice' })).toHaveLength(4)
})

it('respects an explicit invitation on an eligible afternoon and never attributes it to a private interest', () => {
  const f = invited()
  f.visit(37, 'lca.place.cafe')
  expect(f.life.facts().outings.at(-1)).toMatchObject({ place: 'lca.place.cafe' })
  expect(f.choices()).toEqual([])
  f.restart(end)
  expect(f.choices().every(step => step.dayKey !== '2026-02-20')).toBe(true)
})

it('lets the same offer pause during work, then follow a different path without another user message', () => {
  const free = invited(), delayed = invited()
  expect(delayed.life.facts()).toEqual(free.life.facts())
  free.restart(end)
  delayed.busy(true)
  delayed.restart(at(38))
  expect(delayed.choices()).toEqual([])
  delayed.busy(false)
  delayed.restart(end)
  expect(delayed.choices()[0].dayKey).not.toBe(free.choices()[0].dayKey)
  expect(delayed.trips().map(o => o.visit!.events[0].finding!.kind)).toEqual(['guided', 'curious', 'apart'])
  expect(delayed.life.view().people![1].latest.label).toBe('一起看展的来客')
  expect(free.life.view().people![1].latest.label).toBe('一起画叶子的朋友')
  expect(delayed.life.facts().outings.slice(0, 2)).toEqual(free.life.facts().outings.slice(0, 2))
  expect(delayed.emit).not.toHaveBeenCalled()
})

it.each(['busy', 'restore', 'missing'] as const)('skips untrusted or unavailable time and does not revive an expired invitation (%s)', mode => {
  const f = invited()
  f.busy(mode === 'busy')
  f.restart(end, mode === 'busy' ? undefined : mode)
  f.busy(false)
  f.restart(end + 100 * day)
  expect(f.trips()).toEqual([])
  expect(f.life.view().people![1].latest.label).toBe('上次那位来客')
})

it('an interrupted choice never establishes its planned encounter or seeds the next one', () => {
  const f = invited()
  f.restart(at(37) + 4.5 * 3600000)
  expect(f.trips()[0].status).toBe('away')
  const trip = f.trips()[0]
  f.jump(trip.startsAtMs + 60_000)
  f.send({ type: 'life.return' })
  expect(f.trips()[0].status).toBe('cut_short')
  expect(f.trips()[0].attendance).toBeUndefined()
  const now = vi.spyOn(f.clock, 'nowMs').mockReturnValue(trip.startsAtMs)
  try {
    expect(f.life.view().outings.find(outing => outing.id === trip.id)).toMatchObject({ status: 'away', settledAtMs: null })
    expect(f.life.view().locationId).toBe(trip.place)
    expect(f.choices()[0]?.interrupted).toBe(false)
  } finally { now.mockRestore() }
  f.restart(end)
  expect(f.choices()).toEqual([expect.objectContaining({ interrupted: true })])
  expect(f.life.recall!({ mode: 'recent', kind: 'finding' })).toEqual([])
  expect(f.life.view().people![1].latest.label).toBe('上次那位来客')
})

it.each(['no-source', 'wrong-source', 'wrong-place', 'user', 'future', 'result', 'witness'] as const)(
  'refuses a forged or detached choice on import (%s)', issue => {
    const f = invited()
    f.restart(end)
    const altered = f.state()
    const chosen = altered.outings.filter(o => o.visit?.choice)
    const visit = chosen[0].visit!, event = visit.events[0]
    if (issue === 'no-source') delete altered.outings[1].visit!.events[0].contacts![0].exchange
    if (issue === 'wrong-source') visit.choice!.causeEventId = 'event:unrelated'
    if (issue === 'wrong-place') chosen[0].place = swing
    if (issue === 'user') altered.decisions!.find(d => d.id === visit.decisionId)!.invitation = altered.decisions![0].invitation
    if (issue === 'future') altered.settledUntilMs = event.atMs - 1
    if (issue === 'result') event.finding!.kind = 'friends'
    if (issue === 'witness') delete event.contacts
    expect(() => createLifeLedger(owner).prepare(worldLifeStateSchema.parse(altered))).toThrow()
  })
