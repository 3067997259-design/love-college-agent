import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { AppCommand, WorldLifeState } from '../../src/shared'
import { createManualClock } from '../../src/main/clock'
import { journalLocation } from '../../src/main/journal/file'
import type { JournalRecord } from '../../src/main/journal/schema'
import { createLifeLedger, digest, lifeKey, replayLife } from '../../src/main/life/ledger'
import { lifeReference, returnNotice } from '../../src/main/life/reference'
import { createLife } from '../../src/main/life/service'
import { shop } from '../../src/main/life/story'
import { lifeTools } from '../../src/main/life/tools'
import { createScheduler } from '../../src/main/scheduler'
import { openSessionStore, type SessionStore } from '../../src/main/store/session'
import { createBuiltinWorldRegistry } from '../../src/main/world/builtin'
import { createWorldRegistry } from '../../src/main/world/registry'

const day = 86400000, start = Date.parse('2026-01-05T10:00:00+08:00'), end = start + 100 * day
const chain = Date.parse('2026-08-13T10:00:00+08:00')
const owner = { userId: 'local-user', characterId: 'default-character' }
const gaps = (rows: readonly JournalRecord[]) => rows.filter((r): r is Extract<JournalRecord, {type: 'life/delta'}> =>
  r.type === 'life/delta' && r.calendar?.kind === 'gap')
const cleanup: (() => void)[] = []
afterEach(() => { vi.restoreAllMocks(); cleanup.splice(0).reverse().forEach(fn => fn()) })

function fixture(at = start, init?: (store: SessionStore) => void) {
  const root = mkdtempSync(join(tmpdir(), 'lca-calendar-'))
  const clock = createManualClock(at), scheduler = createScheduler(clock)
  const store = openSessionStore(root, owner, clock)
  const emit = vi.fn(), ensureDailyRead = vi.fn()
  init?.(store)
  let busy = false
  const open = (restored = false, world = createBuiltinWorldRegistry()) => {
    const life = createLife({ clock, store, scheduler, working: () => busy, emit, changed() {}, restored, world,
      reading: { ensureDailyRead, view: () => [], completedToday: () => false, hasReadyUnread: () => true } })
    scheduler.cancel('life.settle')
    return life
  }
  let life: ReturnType<typeof open> | undefined = open()
  const close = () => { life?.close(); life = undefined }
  cleanup.push(() => { close(); scheduler.dispose(); store.close(); rmSync(root, { recursive: true, force: true }) })
  const jump = (to: number) => clock.advanceBy(to - clock.nowMs())
  const send = (cmd: object) => expect(life!.dispatch(cmd as AppCommand)).toBeUndefined()
  function restart(to = clock.nowMs(), restored = false, world?: ReturnType<typeof createBuiltinWorldRegistry>) {
    close()
    jump(to)
    store.rotate!()
    life = open(restored, world)
  }
  function invite(finish = true) {
    send({ type: 'life.propose', place: shop })
    const trip = life!.view().outings.at(-1)!
    send({ type: 'life.depart', outingId: trip.id })
    if (finish) { jump(trip.returnsAtMs); life!.reconcile() }
    emit.mockClear(); ensureDailyRead.mockClear()
    return trip
  }
  return { root, get life() { return life! }, store, clock, emit, ensureDailyRead, close, jump, restart, invite, send,
    busy(value: boolean) { busy = value }, rows: () => store.history!() }
}

it.each([true, false])('keeps a resolved appointment outside the three-trip window without implying disclosure (kept=%s)', kept => {
  const f = fixture(kept ? start : start + 9 * day)
  const reference = () => lifeReference({ ...f.life.view(), outings: [], story: f.life.story(),
    closedAppointment: f.life.closedAppointment() }, f.clock)
  expect(reference().worldFacts).not.toHaveProperty('closedAppointment')
  f.invite()
  expect(reference().worldFacts.story?.pending).toBe('revisit')
  expect(reference().worldFacts).not.toHaveProperty('closedAppointment')
  f.restart(end)
  if (!kept) f.invite()
  const before = reference()
  expect(before.worldFacts.story).toBeUndefined()
  const appointment = before.worldFacts.closedAppointment!
  expect(appointment.agreement).toContain('那箱旧书')
  if (kept) expect(appointment).toMatchObject({ outcome: '已赴约', day: '2026-01-07', observation: expect.stringContaining('窗边') })
  else {
    expect(appointment.outcome).toContain('已过期')
    expect(appointment).not.toHaveProperty('observation')
  }
  expect(JSON.stringify(appointment)).not.toMatch(/atMs|sharedDay|sessionId|\d\d:\d\d/)
  expect(f.life.recall!({ mode: 'latest', observer: 'shared' })).toEqual([])
  expect(before.worldFactsNote).toContain('不重复已交付的结果')
  expect(before.worldFactsNote).toContain('不能添写动作')
  expect(before.worldFactsNote).toContain('observer=shared')
  f.restart()
  expect(reference().worldFacts.closedAppointment).toEqual(appointment)
})

it('delivers a rich bookstore return through the real inbox without truncating its journal history', () => {
  const f = fixture()
  f.emit.mockImplementation((id: string, text: string) => f.store.append({ type: 'inbox/event', id, source: 'autonomous', text }))
  const trip = f.invite()
  const messages = () => f.rows().filter(row => row.type === 'inbox/event')
  expect(messages()).toHaveLength(1)
  const notice = JSON.parse(messages()[0].text)
  const original = f.life.facts()
  const event = original.outings[0].visit!.events[0]
  expect(notice).toMatchObject({ fictionalOuting: { id: trip.id, status: 'returned', place: shop },
    broughtItem: original.items[0].kind, actualWorkWhileOffline: false })
  expect(notice.fictionalOuting.events[0].text).toBe(event.text)
  f.restart()
  expect(f.life.facts()).toEqual(original)
  expect(f.life.recall!({ mode: 'first', kind: 'meeting' })[0].id).toBe(event.id)
  expect(messages()).toHaveLength(1)
})

it('keeps a parseable receipt even if quoted visit details overflow the summary', () => {
  const f = fixture()
  f.invite()
  const { outings, items } = f.life.facts(), trip = outings[0]
  const text = '"\\'.repeat(1200)
  trip.visit!.events[0].text = text
  const packed = returnNotice(trip, items, f.clock, createBuiltinWorldRegistry())
  expect(() => f.store.append({ type: 'inbox/event', id: trip.id + ':return', source: 'autonomous', text: packed })).not.toThrow()
  const notice = JSON.parse(packed)
  expect(notice.fictionalOuting).toMatchObject({ id: trip.id, status: 'returned', broughtItems: [{ kind: items[0].kind }] })
  expect(notice.fictionalOuting).not.toHaveProperty('events')
  expect(trip.visit!.events[0].text).toBe(text)
})

it('commits a whole cause chain once and reconstructs the same observations and ownership at each historical boundary', async () => {
  const f = fixture(chain)
  f.restart(chain + 365 * day)
  const { outings, items } = f.life.facts()
  expect(outings.map(o => o.visit?.story?.kind)).toEqual(['road', 'meeting', 'revisit'])
  expect(outings.every(o => o.offline && o.status === 'returned')).toBe(true)
  const [road, meeting, revisit] = outings.map(o => o.visit!.events[0])
  expect(outings.map(o => o.visit!.story?.causeId)).toEqual([null, road.id, meeting.id])
  expect(items).toHaveLength(1)
  expect(items[0].instance?.eventId).toBe(meeting.id)
  expect(gaps(f.rows())).toHaveLength(1)
  expect(gaps(f.rows())[0].patch.outings).toEqual(outings)
  expect(f.emit).not.toHaveBeenCalled()
  expect(f.ensureDailyRead).not.toHaveBeenCalled()
  const keeper = () => f.life.recall!({ mode: 'recent', observer: 'shopkeeper' })
  const seen = keeper()
  expect(seen.map(e => e.id)).toEqual([revisit.id, meeting.id])
  expect(f.life.recall!({ mode: 'recent', observer: 'shared' })).toEqual([])
  for (const { kind, atMs, id } of seen) {
    expect(f.life.recall!({ mode: 'at', kind, atMs: atMs - 1 })).toEqual([])
    expect(f.life.recall!({ mode: 'at', kind, atMs })[0]).toMatchObject({ id, precision: 'day', recordedAtMs: f.clock.nowMs() })
  }
  const back = outings[1].returnsAtMs
  expect(f.life.recall!({ mode: 'at', kind: 'item', atMs: back - 1 })).toEqual([])
  expect(f.life.recall!({ mode: 'at', kind: 'item', atMs: back })[0]).toMatchObject({ id: items[0].id, causeId: meeting.id })
  const tool = lifeTools(f.life).find(t => t.templateId === 'life.recall')!
  const result = await tool.run({ mode: 'first', kind: 'meeting' }, { clock: f.clock, store: f.store, turnId: 'q', signal: new AbortController().signal })
  expect(JSON.stringify(result)).toContain('2026-08-16')
  expect(JSON.stringify(result)).not.toMatch(/atMs|recordedAtMs|sessionId/)
  expect(JSON.stringify(lifeReference(f.life.view(), f.clock))).not.toMatch(/2026-08-16T|acquiredAtMs|decidedAtMs/)
  f.close()
  renameSync(join(f.root, 'world-index'), join(f.root, 'first-index'))
  f.restart()
  expect(keeper()).toEqual(seen)
  expect(f.life.facts()).toEqual({ outings, items })
  expect(gaps(f.rows())).toHaveLength(1)
})

it('splitting a gap at departure, observation, return or a minute checkpoint never rerolls it', () => {
  const whole = fixture(chain), split = fixture(chain)
  whole.restart(chain + 100 * day)
  for (const outing of whole.life.facts().outings) {
    split.restart(outing.startsAtMs)
    expect(split.life.facts().outings.at(-1)?.status).toBe('away')
    expect(split.life.facts().outings.at(-1)?.visit?.events).toEqual([])
    split.jump(outing.startsAtMs + 60000); split.life.reconcile()
    split.restart(outing.acquiredAtMs)
    expect(split.life.facts().outings.at(-1)?.visit?.events).toEqual(outing.visit!.events)
    split.restart(outing.returnsAtMs)
  }
  split.restart(chain + 100 * day)
  expect(split.life.facts()).toEqual(whole.life.facts())
  expect(split.life.story()).toEqual(whole.life.story())
  expect(split.emit).not.toHaveBeenCalled()
  expect(replayLife(split.rows(), owner)).toMatchObject(whole.life.facts())
})

it.each(['before', 'after'])('recovers a process interruption %s durable append without a duplicate item or lost progress', phase => {
  const f = fixture(chain)
  f.close()
  const path = journalLocation(f.root, owner, f.clock)
  const journal = join(path.folder, path.dayKey + '.jsonl')
  const prior = readFileSync(journal)
  const append = f.store.append
  const fault = vi.spyOn(f.store, 'append').mockImplementation(row => {
    if (row.type !== 'life/delta' || row.calendar?.kind !== 'gap') return append(row)
    if (phase === 'after') append(row)
    throw new Error('interrupted')
  })
  expect(() => f.restart(chain + 100 * day)).toThrow('interrupted')
  fault.mockRestore()
  expect(gaps(f.rows())).toHaveLength(phase === 'before' ? 0 : 1)
  expect(readFileSync(journal)).toEqual(prior)
  f.restart()
  expect(f.life.facts().items).toHaveLength(1)
  expect(f.life.story()?.latest?.text).toContain('那箱书')
  expect(gaps(f.rows())).toHaveLength(1)
  expect(replayLife(f.rows(), owner)).toMatchObject(f.life.facts())
  const span = gaps(f.rows())[0]
  const tampered = { ...span, calendar: { ...span.calendar!, fromMs: span.calendar!.fromMs + 1 } }
  expect(() => replayLife(f.rows().map(r => r.type === 'life/delta' && r.id === span.id ? tampered : r), owner)).toThrow('LIFE_DELTA_HASH')
  expect(replayLife([...f.rows(), span], owner)).toEqual(replayLife(f.rows(), owner))
})

it.each(['snapshot', 'v1'])('upgrades a pre-calendar %s at the current instant without inferring any previous outing', format => {
  const f = fixture(start, store => {
    const state: WorldLifeState = { agenda: [], items: [], outings: [], dayKey: '2025-09-27', locationId: 'room',
      userSchedule: 'auto', settledUntilMs: start - 100 * day }
    if (format === 'snapshot') store.append({ type: 'life/state', view: state })
    else {
      const row = createLifeLedger(owner).prepare(state)!
      expect(row.id).toBe(digest(JSON.stringify([lifeKey(owner), 1, null, undefined, row.patch, row.removed])))
      store.append(row)
    }
  })
  expect(f.life.facts().outings).toEqual([])
  expect(gaps(f.rows())).toHaveLength(0)
  expect(f.rows().at(-1)).toMatchObject({ calendar: { kind: 'anchor', fromMs: start } })
  f.restart(end)
  expect(f.life.facts().outings).toHaveLength(1)
  expect(gaps(f.rows())[0].calendar?.fromMs).toBe(start)
})

it('refuses to write an unanchored, overlapping or cross-pack interval even when preparing a new valid hash', () => {
  const f = fixture()
  f.restart(end)
  const gap = gaps(f.rows())[0], span = gap.calendar!
  const ledger = createLifeLedger(owner)
  const after = replayLife(f.rows(), owner)!
  expect(() => ledger.prepare(after, undefined, span)).toThrow('LIFE_INVALID_INTERVAL')
  for (const row of f.rows()) {
    if (row === gap) break
    ledger.ingest(row)
  }
  expect(() => ledger.prepare(after, undefined, { ...span, sources: digest('replacement') })).toThrow('LIFE_INVALID_INTERVAL')
  expect(() => ledger.prepare(after, undefined, { ...span, fromMs: span.fromMs - 1 })).toThrow('LIFE_INVALID_INTERVAL')
  expect(ledger.prepare(after, undefined, span)?.id).toBe(gap.id)
})

it('keeps uncommitted wake observations private and recovers on reopen after an append failure', () => {
  const f = fixture(chain)
  f.life.suspend()
  f.jump(chain + 100 * day)
  const fault = vi.spyOn(f.store, 'append').mockImplementationOnce(() => { throw new Error('write failed') })
  expect(() => f.life.resume()).toThrow('write failed')
  fault.mockRestore()
  expect(f.life.facts()).toEqual({ items: [], outings: [] })
  expect(f.life.story()).toBeUndefined()
  f.close()
  expect(gaps(f.rows())).toEqual([])
  f.restart()
  expect(f.life.facts().outings).toHaveLength(3)
  expect(gaps(f.rows())).toHaveLength(1)
})

it('does not invent a visit after a restore marker even when the process died before the first life write', () => {
  const f = fixture()
  f.invite(false)
  f.close(); f.jump(end)
  f.store.append({ type: 'save/restored', archiveId: randomUUID(), restoreId: randomUUID(), exportedAtMs: start, restoredAtMs: end })
  f.restart(); f.restart()
  expect(f.life.story()).toBeUndefined()
  expect(f.life.facts().items).toEqual([])
  expect(f.life.facts().outings).toMatchObject([{ status: 'cut_short', settledAtMs: start }])
  expect(gaps(f.rows())).toHaveLength(0)
  expect(f.rows().at(-1)).toMatchObject({ calendar: { kind: 'restore', fromMs: end } })
})

it('resolves a trusted in-flight visit before wake, suppresses background work and preserves the byte prefix', () => {
  const f = fixture()
  const trip = f.invite(false)
  f.life.suspend()
  const { folder, dayKey } = journalLocation(f.root, owner, f.clock)
  const path = join(folder, dayKey + '.jsonl'), prior = readFileSync(path)
  f.jump(end); f.life.reconcile()
  expect(f.life.story()).toBeUndefined()
  f.life.resume(); f.life.resume()
  expect(readFileSync(path).subarray(0, prior.length)).toEqual(prior)
  expect(f.life.story()?.firstMeeting?.atMs).toBe(trip.acquiredAtMs)
  expect(f.life.endedWhileAway!(trip.id)).toBe(true)
  expect(f.life.facts().outings.map(o => o.visit?.story?.kind)).toEqual(['meeting', 'revisit'])
  expect(gaps(f.rows())).toHaveLength(1)
  expect(f.ensureDailyRead).not.toHaveBeenCalled()
  expect(f.emit).not.toHaveBeenCalled()
  f.restart()
  expect(f.life.endedWhileAway!(trip.id)).toBe(true)
})

it.each(['busy', 'lights', 'restore', 'expired', 'changed-pack', 'quiet'])('never forces a new encounter for %s', mode => {
  const f = fixture(start + (mode === 'expired' ? 2 : mode === 'quiet' ? 1 : 0) * day)
  if (mode !== 'quiet') f.invite()
  if (mode === 'busy') f.busy(true)
  if (mode === 'lights') f.store.append({ type: 'companion/lights', lightsOut: true, requestId: 'off', commandHash: 'x' })
  const previous = f.life.facts()
  f.restart(end, mode === 'restore', mode === 'changed-pack' ? createWorldRegistry([]) : undefined)
  f.restart()
  expect(f.life.facts()).toEqual(previous)
  expect(f.life.story()?.pending ?? null).toBeNull()
  expect(f.emit).not.toHaveBeenCalled()
})

it('does not confirm a user proposal or generate a trip on their marked work day', () => {
  for (const work of [false, true]) {
    const f = fixture(start + 2 * day)
    f.send(work ? { type: 'life.schedule', schedule: 'work' } : { type: 'life.propose', place: shop })
    f.restart(start + 2 * day + 6 * 3600000)
    expect(f.life.facts().outings.some(o => o.visit)).toBe(false)
    expect(f.life.facts().items).toEqual([])
  }
})

it('keeps the latest page and watermark across a backward clock seek on restart', () => {
  const f = fixture()
  f.invite(); f.restart(end); f.close()
  const earlier = createManualClock(start), scheduler = createScheduler(earlier)
  const store = openSessionStore(f.root, owner, earlier)
  try {
    const life = createLife({ store, scheduler, clock: earlier, working: () => false, changed() {}, emit() {} })
    expect(life.view().settledUntilMs).toBe(end)
    expect(life.story()).toBeUndefined()
    expect(life.dispatch({ type: 'life.propose' } as AppCommand)).toBe('unavailable')
    life.close()
    expect(gaps(store.history!())).toHaveLength(1)
  } finally { scheduler.dispose(); store.close() }
})

it('shows only observed interlude entries and keeps their dates across a cold index and a restore', async () => {
  const f = fixture(chain)
  f.restart(chain + 365 * day)
  const pages = f.life.view().interludes!
  expect(pages).toHaveLength(1)
  expect(pages[0].entries.map(e => e.visitId)).toEqual(f.life.facts().outings.map(o => o.id))
  expect(f.life.story()!.firstMeeting?.dayOnly).toBe(true)
  expect(JSON.stringify(pages)).not.toMatch(/plannedEvent|atMs|sourceEventId|sessionId/)
  const tool = lifeTools(f.life).find(t => t.templateId === 'life.recall')!
  const result = await tool.run({ mode: 'first', kind: 'meeting', inInterlude: true },
    { clock: f.clock, store: f.store, turnId: 'ask', signal: new AbortController().signal })
  expect(result.lifeFactIds).toEqual([f.life.story()!.firstMeeting!.id])
  expect(JSON.stringify(result.visible)).not.toMatch(/atMs|recordedAtMs|sessionId/)
  expect(f.life.recall!({ mode: 'first', inInterlude: false, kind: 'meeting' })).toHaveLength(0)
  f.close()
  renameSync(join(f.root, 'world-index'), join(f.root, 'old-index'))
  f.restart(chain + 366 * day, true)
  expect(f.life.view().interludes).toEqual(pages)
  for (let i = 1; i <= 14; i++) f.restart(chain + (366 + i) * day)
  expect(f.life.view().interludes).toHaveLength(12)
  expect(f.life.recall!({ mode: 'first', inInterlude: true, kind: 'meeting' })).toHaveLength(1)
  expect(f.life.recall!({ mode: 'recent', observer: 'shared' })).toEqual([])
})

it('records a meeting during an existing trip once, never from a departure alone', () => {
  const f = fixture()
  const trip = f.invite(false)
  f.restart(trip.startsAtMs + 1000)
  expect(f.life.view().interludes).toBeUndefined()
  f.restart(trip.acquiredAtMs)
  const pages = f.life.view().interludes!
  expect(pages[0].entries.map(e => e.visitId)).toEqual([trip.id])
  expect(f.life.recall!({ mode: 'first', kind: 'meeting', inInterlude: true })).toHaveLength(1)
  f.restart(trip.returnsAtMs)
  expect(f.life.view().interludes).toEqual(pages)
  expect(f.life.recall!({ mode: 'recent', observer: 'shared' })).toEqual([])
})

it('keeps ordinary walks while aligning the passive story clock, observation deadlines and witnesses', () => {
  const offline = fixture(chain), online = fixture(chain)
  const until = chain + 20 * day
  offline.restart(until)
  const reference = offline.life.facts().outings
  expect(reference.map(o => o.visit?.story?.kind)).toEqual(['road', 'meeting', 'revisit'])
  for (let d = 0; d < 20; d++) {
    const tick = (hours: number) => { online.jump(chain + d * day + hours * 3600000); online.life.reconcile() }
    tick(4)
    const slot = chain + d * day + 4.5 * 3600000
    if (reference.some(o => o.startsAtMs === slot)) expect(online.life.view().locationId).toBe('room')
    tick(4.5)
    tick(8)
  }
  const regular = online.life.facts().outings
  expect(regular).toHaveLength(20)
  const story = (trips: typeof regular) => trips.filter(t => t.visit?.story).map(t =>
    [t.id, t.startsAtMs, t.acquiredAtMs, t.visit?.story, t.visit?.events[0]?.contacts])
  expect(story(regular)).toEqual(story(reference))
  // Each fixture has an independent random first page. Per-book identities
  // must stay disjoint even though the observations are identical.
  const witnesses = (f: ReturnType<typeof fixture>) => f.life.view().people!.map(p => [p.role, p.name, p.first, p.latest])
  expect(witnesses(online)).toEqual(witnesses(offline))
  expect(online.life.view().people!.map(p => p.id)).not.toEqual(offline.life.view().people!.map(p => p.id))
  // Windows CI needs extra wall time for this deterministic 20-day comparison (60 explicit reconcile ticks).
}, 15_000)
