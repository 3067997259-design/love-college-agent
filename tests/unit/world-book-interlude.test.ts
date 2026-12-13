import { afterEach, expect, it, vi } from 'vitest'
import { createManualClock } from '../../src/main/clock'
import { projectJournal } from '../../src/main/journal/projection'
import { parseRecord, type JournalRecord } from '../../src/main/journal/schema'
import { nextBookWindow } from '../../src/main/life/interlude'
import { createLife, type LifeReadingPort } from '../../src/main/life/service'
import { shop, storyWindow } from '../../src/main/life/story'
import { createScheduler } from '../../src/main/scheduler'
import type { SessionStore } from '../../src/main/store/session'
import type { AppCommand } from '../../src/shared'

const day = 86_400_000, minute = 60_000, start = Date.parse('2026-01-05T10:00:00+08:00')
const cleanup: (() => void)[] = []
afterEach(() => cleanup.splice(0).forEach(fn => fn()))

function fixture(at = start, userId = 'local-user') {
  const clock = createManualClock(at), scheduler = createScheduler(clock)
  const scope = { userId, characterId: 'default-character', sessionId: 'lab' }
  const rows: JournalRecord[] = [{ type: 'session/header', version: 1, seq: 1, atMs: at, ...scope }]
  const store: SessionStore = { scope, close() {}, records: () => rows, projection: () => projectJournal(rows),
    append: input => { rows.push(parseRecord({ ...structuredClone(input), version: 1, seq: rows.length + 1, atMs: clock.nowMs() })) } }
  const emit = vi.fn(), ensureDailyRead = vi.fn()
  const reading: LifeReadingPort = { view: () => [], completedToday: () => false, hasReadyUnread: () => true, ensureDailyRead }
  let busy = false
  function open(restored = false) {
    const life = createLife({ store, clock, scheduler, reading, emit, restored, bookLab: 'interludes', working: () => busy, changed() {} })
    scheduler.cancel('life.settle')
    return life
  }
  let life = open()
  cleanup.push(() => { life.close(); scheduler.dispose() })
  const view = () => life.view()
  const story = () => view().bookLab!
  const send = (cmd: object) => expect(life.dispatch(cmd as AppCommand)).toBeUndefined()
  function advance(to: number) { clock.advanceBy(to - clock.nowMs()); life.reconcile() }
  function restart(to = clock.nowMs(), restored = false) {
    life.close()
    clock.advanceBy(to - clock.nowMs())
    life = open(restored)
  }
  function depart() {
    send({ type: 'life.propose', place: shop })
    const trip = view().outings.at(-1)!
    send({ type: 'life.depart', outingId: trip.id })
    return trip
  }
  function meet() { advance(depart().returnsAtMs); expect(story().pending).toBe('revisit') }
  const facts = () => ({
    entries: story().entries, pending: story().pending, cause: story().causeId,
    visits: view().outings.map(({ id, place, visit, status, settledAtMs }) => ({ id, place, visit, status, settledAtMs })),
    items: view().items, decisions: view().decisions,
  })
  return { story, rows, clock, send, emit, ensureDailyRead, advance, restart, view, meet, depart, facts,
    markBusy(flag: boolean) { busy = flag }, last: () => story().interlude!.last, get life() { return life } }
}

it('visits before expiry in one hundred-day jump, with one delta, no work, no broadcasts and a stable restart', () => {
  const f = fixture()
  f.meet()
  const before = f.story().entries, first = before[0], item = f.view().items[0], now = f.clock.nowMs()
  expect(f.last()).toBeUndefined()
  const count = f.rows.length
  f.advance(now + 100 * day)
  const last = f.last()!
  expect(last).toMatchObject({ fromMs: now, untilMs: now + 100 * day, outcome: 'revisit' })
  expect(last.entries.map(e => e.kind)).toEqual(['revisit'])
  expect(last.entries[0].atMs).toBeLessThan(first.atMs + storyWindow)
  expect(last.entries[0].witnesses).toEqual(['taozi', 'shopkeeper'])
  expect(f.view().items).toEqual([item])
  expect(f.rows.slice(count)).toMatchObject([{ type: 'developer/book-delta', interludeFromMs: now }])
  expect(f.emit).not.toHaveBeenCalled()
  expect(f.ensureDailyRead).not.toHaveBeenCalled()
  const settled = f.facts()
  f.restart(); f.life.reconcile(); f.restart()
  expect(f.facts()).toEqual(settled)
  expect(f.last()).toEqual(last)
  expect(f.rows).toHaveLength(count + 1)
})

it('can miss the appointment, then leave a whole interval blank without inventing a second meeting', () => {
  const f = fixture(start + 2 * day)
  f.meet()
  const due = f.story().entries[0].atMs + storyWindow
  f.advance(due - 1)
  expect(f.story().pending).toBe('revisit')
  f.advance(due)
  expect(f.story().pending).toBeNull()
  f.advance(due + 1)
  expect(f.story().entries.at(-1)).toMatchObject({ atMs: due, kind: 'expired', witnesses: ['taozi'] })
  const g = fixture(start + 2 * day)
  g.meet(); g.restart(start + 102 * day)
  expect(g.last()).toMatchObject({ outcome: 'expired', entries: [{ atMs: due, kind: 'expired' }] })
  g.advance(g.clock.nowMs() + 100 * day)
  expect(g.last()).toMatchObject({ outcome: 'quiet', entries: [] })
  expect(g.view().outings).toHaveLength(1)
})

it.each(['empty', 'sign', 'meeting', 'away', 'keepsake'])('has the same causal history for daily, segmented and one-shot time from %s', kind => {
  function initial() {
    const f = fixture()
    if (kind === 'away') f.depart()
    if (kind === 'meeting' || kind === 'keepsake') f.meet()
    if (kind === 'sign' || kind === 'keepsake') f.advance(start + 2 * day + 6 * 3600000)
    if (kind === 'sign') expect(f.story().pending).toBe('meet')
    if (kind === 'keepsake') expect(f.story().entries.at(-1)?.kind).toBe('revisit')
    return f
  }
  const continuous = initial(), brief = initial(), split = initial(), absent = initial()
  const from = continuous.clock.nowMs(), end = from + 100 * day
  for (let d = 0; d < 100; d++) {
    const afternoon = start + d * day + 270 * minute
    if (afternoon <= from) continue
    continuous.advance(afternoon)
    continuous.advance(afternoon + 60 * minute)
    brief.restart(afternoon + 30 * minute)
    brief.advance(afternoon + 31 * minute)
  }
  for (const offset of [14 * 3600000, 18 * 3600000, day, day * 3, day * 37]) split.restart(from + offset)
  continuous.advance(end); brief.restart(end); split.restart(end); absent.restart(end)
  for (const f of [brief, split, absent]) expect(f.facts()).toEqual(continuous.facts())
  expect(absent.view().items.length).toBeLessThanOrEqual(1)
})

it('keeps a partially observed trip private until its real observation and return thresholds', () => {
  const f = fixture()
  const trip = f.depart()
  f.restart(trip.acquiredAtMs - 1)
  expect(f.story().entries).toEqual([])
  f.restart(trip.acquiredAtMs)
  expect(f.story().entries.map(e => e.kind)).toEqual(['meeting'])
  expect(f.view().items).toEqual([])
  f.restart(trip.returnsAtMs)
  expect(f.view().items).toHaveLength(1)
  f.restart(start + 100 * day)
  expect(f.view().items).toHaveLength(1)
})

it('keeps a genuinely occupied window, lights-out and restore distinct from an ordinary absence', () => {
  for (const kind of ['work', 'busy', 'lights', 'restore']) {
    const f = fixture()
    f.meet()
    if (kind === 'work') {
      f.advance(start + 2 * day)
      f.send({ type: 'life.schedule', schedule: 'work' })
    }
    if (kind === 'busy') f.markBusy(true)
    if (kind === 'lights') f.rows.push(parseRecord({ type: 'companion/lights', lightsOut: true, requestId: 'off', commandHash: 'x',
      version: 1, seq: f.rows.length + 1, atMs: f.clock.nowMs() }))
    f.restart(start + 100 * day, kind === 'restore')
    expect(f.view().outings).toHaveLength(1)
    if (kind === 'lights' || kind === 'restore') expect(f.last()).toBeUndefined()
    else expect(f.last()?.outcome).toBe('expired')
  }
})

it('skips years after a resolved thread and never schedules days of work', () => {
  const f = fixture()
  f.meet()
  const parse = vi.spyOn(f.clock, 'parse')
  f.advance(start + 3650 * day)
  expect(parse.mock.calls.length).toBeLessThan(30)
  expect(f.last()?.outcome).toBe('revisit')
  expect(f.ensureDailyRead).not.toHaveBeenCalled()
  const next = nextBookWindow(start, () => '0000')
  expect(nextBookWindow(next - 1, () => '0000')).toBe(next)
  expect(nextBookWindow(next, () => '0000')).toBe(next + 4 * day)
})

it('can progress through multiple causes in one interval or leave an empty book quiet', () => {
  const quiet = fixture(start, 'reader-2')
  quiet.restart(start + 100 * day)
  expect(quiet.last()).toMatchObject({ outcome: 'quiet', entries: [] })
  expect(quiet.view().outings).toEqual([])
  quiet.meet()
  expect(quiet.story().pending).toBe('revisit')

  const all = fixture(start, 'reader-1'), split = fixture(start, 'reader-1')
  const count = all.rows.length
  all.restart(start + 100 * day)
  const entries = all.last()!.entries
  expect(entries.map(e => e.kind)).toEqual(['road', 'meeting', 'bookmark', 'revisit'])
  expect(entries[3].atMs).toBeLessThan(entries[1].atMs + storyWindow)
  expect(all.view().items[0].instance?.eventId).toBe(entries[1].id)
  expect(all.rows.slice(count)).toHaveLength(1)
  for (const e of entries) {
    split.restart(e.atMs - 1)
    expect(split.story().entries.some(row => row.id === e.id)).toBe(false)
    split.restart(e.atMs)
    expect(split.story().entries.at(-1)?.id).toBe(e.id)
  }
  split.restart(start + 100 * day)
  expect(split.facts()).toEqual(all.facts())
})

it('does not turn a sign that she passed into a promise with a shopkeeper', () => {
  const f = fixture()
  f.restart(start + 100 * day)
  expect(f.last()?.entries.map(e => e.kind)).toEqual(['road', 'expired'])
  expect(f.last()?.after).not.toMatch(/约定|店主/)
  expect(f.view().items).toHaveLength(0)
  expect(f.story().entries.every(e => !e.witnesses.includes('shopkeeper'))).toBe(true)
})
