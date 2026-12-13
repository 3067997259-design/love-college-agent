import { afterEach, expect, it } from 'vitest'
import type { CommandBody } from '../../src/renderer/src/book/command'
import { createManualClock } from '../../src/main/clock'
import { projectJournal } from '../../src/main/journal/projection'
import { parseRecord, type JournalRecord } from '../../src/main/journal/schema'
import { lifeReference } from '../../src/main/life/reference'
import { createLife } from '../../src/main/life/service'
import { createScheduler } from '../../src/main/scheduler'
import type { SessionStore } from '../../src/main/store/session'

const cleanup: (() => void)[] = []
afterEach(() => cleanup.splice(0).forEach(fn => fn()))
const shop = 'lca.place.bookstore'
const coast = 'lca.place.coast'
function fixture() {
  const clock = createManualClock(Date.parse('2026-01-05T10:00:00+08:00'))
  const scheduler = createScheduler(clock)
  cleanup.push(scheduler.dispose)
  const scope = { userId: 'test', characterId: 'taozi', sessionId: 'book' }
  const rows: JournalRecord[] = [{ ...scope, version: 1, seq: 1, atMs: clock.nowMs(), type: 'session/header' }]
  let busy = false
  const store: SessionStore = {
    scope, close() {}, records: () => rows, projection: () => projectJournal(rows),
    append: input => { rows.push(parseRecord({ ...structuredClone(input), version: 1, seq: rows.length + 1, atMs: clock.nowMs() })) },
  }
  const open = (bookLab = true) => {
    const life = createLife({ store, clock, scheduler, bookLab, working: () => busy, changed() {}, emit() {} })
    scheduler.cancel('life.settle')
    return life
  }
  let life = open()
  const view = () => life.view()
  const story = () => view().bookLab!
  const advance = (until = story().next.atMs) => {
    clock.advanceBy(until - clock.nowMs())
    life.reconcile()
  }
  const send = (command: CommandBody) => life.dispatch({ ...command, protocolVersion: 1, epoch: 'lab', requestId: 'test' })
  const invite = () => {
    expect(send({ type: 'life.propose', place: shop })).toBeUndefined()
    const proposed = view().outings.at(-1)!
    expect(proposed.status).toBe('proposed')
    expect(send({ type: 'life.depart', outingId: proposed.id })).toBeUndefined()
  }
  return { rows, clock, view, story, advance, send, invite, open,
    busy: (value: boolean) => { busy = value },
    mention: () => life.mentionBook!(),
    restart: () => { life.close(); life = open() } }
}

it('keeps ordinary books on the production delta format and refuses to mix an established book into the lab', () => {
  const f = fixture()
  f.rows.splice(1)
  const ordinary = f.open(false)
  expect(ordinary.view().bookLab).toBeUndefined()
  expect(ordinary.mentionBook).toBeUndefined()
  expect(f.rows.at(-1)?.type).toBe('life/delta')
  expect(() => f.open()).toThrow('BOOK_LAB_REQUIRES_FRESH_PROFILE')
})

it('a remark changes what she notices, creates no place or promise, and expires overnight', () => {
  const f = fixture(), quiet = fixture()
  f.mention(); f.mention(); f.restart()
  expect(f.rows.filter(row => row.type === 'developer/book-mention')).toHaveLength(1)
  expect(f.view().outings).toHaveLength(0)
  expect(f.story().remarkToday).toBe(true)
  for (const book of [f, quiet]) {
    book.advance()
    expect(book.view().locationId).toBe(coast)
    expect(book.story().entries).toHaveLength(0)
    book.advance()
    expect(book.story().pending).toBe('meet')
    book.advance()
    expect(book.story().remarkToday).toBe(false)
  }
  expect(f.story().entries[0].text).toContain('你说的书店')
  expect(quiet.story().entries[0].text).not.toContain('你说的书店')
})

it('a casual detour changes what she saw before the same interruption, without committing her to a visit', () => {
  const direct = fixture(), detour = fixture()
  detour.mention()
  direct.advance(); detour.advance()
  expect(direct.mention()).toBe(false)
  expect(direct.story().remarkToday).toBe(false)
  const walk = direct.view().outings[0]
  expect(detour.view().outings[0].returnsAtMs).toBe(walk.returnsAtMs + 10 * 60000)
  for (const f of [direct, detour]) {
    f.advance(walk.acquiredAtMs)
    f.send({ type: 'life.schedule', schedule: 'work' })
    f.restart()
    expect(f.view().items).toEqual([])
    expect(f.view().outings).toHaveLength(1)
  }
  expect(direct.story().entries[0].kind).toBe('road')
  expect(direct.story().pending).toBe('meet')
  expect(detour.story().entries[0].kind).toBe('interruption')
  expect(detour.story().pending).toBe('explore')
})

it('waits for a free moment and never turns a reschedule into a reservation', () => {
  const f = fixture()
  f.busy(true)
  f.send({ type: 'life.propose', place: shop })
  expect(f.view().decisions?.at(-1)?.outcome).toBe('rescheduled')
  f.advance()
  expect(f.view().outings).toHaveLength(0)
  f.busy(false)
  f.advance(f.clock.nowMs() + 60000)
  expect(f.view().locationId).toBe(coast)
})

it('replays an in-progress visit, withholds future knowledge, and settles only once', () => {
  const f = fixture()
  f.invite()
  const visit = f.view().outings[0]
  f.advance(visit.acquiredAtMs - 1)
  expect(f.story().entries).toHaveLength(0)
  expect(JSON.stringify(lifeReference(f.view(), f.clock))).not.toContain('店主')
  f.restart()
  f.advance(visit.acquiredAtMs)
  expect(f.story().entries.map(e => e.kind)).toEqual(['meeting'])
  expect(f.view().items).toHaveLength(0)
  const meeting = f.story().causeId
  f.restart()
  f.advance(visit.returnsAtMs)
  expect(f.view().items).toHaveLength(1)
  const first = f.view().items[0]
  expect(first.instance?.eventId).toBe(meeting)
  expect(first.instance?.appearance).toContain('圆孔')
  expect(f.story().entries[1].witnesses).toEqual(['taozi'])
  f.restart()
  expect(f.story().causeId).toBe(meeting)
  f.advance(); f.advance(); f.advance()
  expect(f.story().entries.map(e => e.kind)).toEqual(['meeting', 'bookmark', 'revisit'])
  expect(f.story().pending).toBeNull()
  expect(f.view().items).toEqual([first])
  const frames = f.rows.filter(row => row.type === 'developer/book-delta')
  expect(frames.flatMap(row => row.patch.items)).toEqual([first])
  expect(frames.flatMap(row => row.patch.decisions ?? [])).toHaveLength(2)
})

it('can let an unfinished idea go without ever meeting the shopkeeper', () => {
  const f = fixture()
  f.advance(); f.advance()
  expect(f.story().pending).toBe('meet')
  for (let i = 0; i < 4; i++) {
    f.send({ type: 'life.schedule', schedule: 'work' })
    f.advance()
  }
  f.restart()
  f.advance()
  expect(f.story().entries.map(e => e.kind)).toEqual(['road', 'expired'])
  expect(f.story().pending).toBeNull()
  expect(f.view().outings.map(outing => outing.place)).toEqual([coast])
  expect(f.view().items).toHaveLength(0)
})

it('an interrupted walk can still discover the road later', () => {
  const f = fixture()
  f.advance()
  f.send({ type: 'life.schedule', schedule: 'work' })
  f.restart()
  expect(f.story().entries.map(e => e.kind)).toEqual(['interruption'])
  f.advance(); f.advance(); f.advance()
  expect(f.story().entries.map(e => e.kind)).toEqual(['interruption', 'road'])
  expect(f.story().pending).toBe('meet')
})
