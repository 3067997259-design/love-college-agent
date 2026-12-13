import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, expect, it } from 'vitest'
import type { AppCommand } from '../../src/shared'
import { createManualClock } from '../../src/main/clock'
import { journalLocation } from '../../src/main/journal/file'
import { createLifeLedger, digest, lifeKey, replayLife } from '../../src/main/life/ledger'
import { createLife } from '../../src/main/life/service'
import { coast, shop } from '../../src/main/life/story'
import { lifeTools } from '../../src/main/life/tools'
import { createScheduler } from '../../src/main/scheduler'
import { openSessionStore } from '../../src/main/store/session'

const owner = { userId: 'u', characterId: 'c' }
const cleanups: (() => void)[] = []
afterEach(() => cleanups.splice(0).reverse().forEach(fn => fn()))
function fixture(legacy = false) {
  const root = mkdtempSync(join(tmpdir(), 'lca-chronicle-'))
  cleanups.push(() => rmSync(root, { recursive: true, force: true }))
  const clock = createManualClock(0)
  clock.advanceBy(clock.parse('2026-10-17T10:00:00+08:00'))
  const store = openSessionStore(root, owner, clock)
  const scheduler = createScheduler(clock)
  cleanups.push(store.close, scheduler.dispose)
  const now = clock.nowMs()
  const old = { dayKey: '2026-10-17', userSchedule: 'auto' as const, locationId: 'room', settledUntilMs: now, agenda: [],
    outings: [{ id: 'old', place: 'bookstore', startsAtMs: now - 3600000, returnsAtMs: now, acquiredAtMs: now - 1000,
      status: 'returned' as const, item: null, settledAtMs: now, offline: false }], items: [] }
  if (legacy) {
    store.append({ type: 'life/state', view: old })
    store.append({ type: 'life/state', view: old })
  }
  const path = join(journalLocation(root, owner, clock).folder, '2026-10-17.jsonl')
  const before = readFileSync(path)
  const open = () => {
    const life = createLife({ store, clock, scheduler, working: () => false, changed() {}, emit() {} })
    scheduler.cancel('life.settle')
    return life
  }
  let life = open()
  cleanups.push(() => life.close())
  const send = (cmd: object) => life.dispatch(cmd as AppCommand, { turnId: 't' })
  const jump = (ms: number) => { clock.advanceBy(ms - clock.nowMs()); life.reconcile() }
  function visit() {
    expect(send({ type: 'life.propose', place: shop })).toBeUndefined()
    const id = life.view().outings.at(-1)!.id
    expect(send({ type: 'life.depart', outingId: id })).toBeUndefined()
    return life.view().outings.at(-1)!
  }
  function ask() {
    store.append({ type: 'user/message', id: 'ask', text: 'PRIVATE_SYNTHETIC', requestId: 'req', commandHash: 'hash' })
    const fromSeq = store.records().length
    store.append({ type: 'turn/start', turnId: 't', trigger: 'user' })
    return () => store.append({ type: 'conversation/recontinued', operationId: 'withdraw', parentRevision: 'initial',
      targetMessageId: 'ask', fromSeq, throughSeq: store.records().length, sourceRootId: 'a', nextRootId: 'b', cwd: 'synthetic' })
  }
  const cache = join(root, 'world-index', lifeKey(owner) + '.sqlite')
  return { root, cache, before, path, clock, store, send, jump, visit, ask, get life() { return life },
    restart(change?: () => void) { life.close(); change?.(); life = open() } }
}

it('does not invent a keeper, a promise or an appearance for old visits, and verifies a byte-exact pre-delta copy', () => {
  const f = fixture(true)
  expect(f.life.recall!({ mode: 'recent', kind: 'visit' })).toMatchObject([{ entityId: 'old', place: shop }])
  expect(f.life.story()).toBeUndefined()
  expect(f.life.recall!({ mode: 'first', observer: 'shopkeeper' })).toEqual([])
  const parent = join(f.root, 'backups', 'life-v1', lifeKey(owner))
  const names = readdirSync(parent)
  expect(names).toHaveLength(1)
  expect(readFileSync(join(parent, names[0], '2026-10-17.jsonl'))).toEqual(f.before)
  expect(readFileSync(f.path).subarray(0, f.before.length)).toEqual(f.before)
  f.restart()
  expect(readdirSync(parent)).toEqual(names)
  expect(f.store.records().filter(r => r.type === 'life/state')).toHaveLength(2)
})

it('waits for the observed meeting and return, then keeps the first encounter through midnight, page rotation and a second visit', () => {
  const f = fixture(), trip = f.visit()
  expect(f.life.story()).toBeUndefined()
  f.jump(trip.acquiredAtMs)
  const first = f.life.recall!({ kind: 'meeting', mode: 'first', observer: 'shopkeeper' })[0]
  expect(first.text).toContain('店主')
  expect(f.life.recall!({ kind: 'meeting', mode: 'at', atMs: first.atMs - 1 })).toEqual([])
  expect(f.life.recall!({ kind: 'item', mode: 'latest' })).toEqual([])
  f.jump(trip.returnsAtMs)
  const item = f.life.recall!({ kind: 'item', mode: 'first' })[0]
  expect(item).toMatchObject({ causeId: first.id, atMs: trip.returnsAtMs, display: 'desk' })
  expect(item.appearanceVersion).toHaveLength(64)
  expect(f.life.recall!({ mode: 'at', entityId: item.id, atMs: trip.returnsAtMs - 1 })).toEqual([])
  expect(f.life.recall!({ mode: 'current', entityId: item.id })).toEqual([item])
  expect(f.life.recall!({ kind: 'item', mode: 'first', observer: 'shopkeeper' })).toEqual([])
  const count = f.store.records().length
  f.life.reconcile(); f.life.reconcile()
  expect(f.store.records()).toHaveLength(count)
  f.jump(f.clock.parse('2026-10-18T00:01:00+08:00'))
  expect(f.store.rotate!()).toBe(false)
  expect(f.life.view().dayKey).toBe('2026-10-18')
  f.jump(f.clock.parse('2026-10-18T10:00:00+08:00'))
  expect(f.store.rotate!()).toBe(true)
  f.restart()
  expect(f.life.story()?.pending).toBe('revisit')
  f.jump(f.visit().returnsAtMs)
  f.restart()
  expect(f.life.recall!({ kind: 'meeting', mode: 'recent' })).toEqual([first])
  expect(f.life.recall!({ mode: 'latest', observer: 'shopkeeper' })[0]).toMatchObject({ kind: 'revisit', causeId: first.id })
  expect(f.life.story()?.pending).toBeNull()
  expect(f.life.recall!({ mode: 'recent' })).toHaveLength(8)
})

it('drops a withdrawn invitation even across restart, before it can turn into a trip', () => {
  const f = fixture(), withdraw = f.ask()
  f.send({ type: 'life.propose', place: shop })
  const id = f.life.view().outings[0].id
  withdraw()
  expect(f.life.view().decisions).toEqual([])
  f.restart()
  expect(f.send({ type: 'life.depart', outingId: id })).toBe('unavailable')
  expect(f.life.view().outings).toEqual([])
  expect(replayLife(f.store.history!(), owner)?.outings[0].status).toBe('cancelled')
  expect(f.life.recall!({ mode: 'recent' })).toEqual([])
})

it('revokes shared evidence without erasing an independent visit or leaking dialogue through recall', async () => {
  const f = fixture(), withdraw = f.ask()
  f.jump(f.visit().returnsAtMs)
  const shared = { mode: 'first', kind: 'meeting', observer: 'shared' } as const
  const text = f.life.story()!.firstMeeting!.text
  expect(f.life.recall!(shared)).toEqual([])
  f.store.append({ type: 'assistant/message', id: 'hidden', turnId: 't', text, status: 'interrupted' })
  expect(f.life.recall!(shared)).toEqual([])
  f.store.append({ type: 'assistant/message', id: 'sent', turnId: 't', text: text + 'PRIVATE_SYNTHETIC', status: 'complete' })
  expect(f.life.recall!(shared)).toHaveLength(1)
  const tool = lifeTools(f.life).find(t => t.templateId === 'life.recall')!
  expect(tool.validate({ mode: 'at' })).toBe(false)
  expect(tool.validate({ mode: 'first', userId: 'other' })).toBe(false)
  const result = await tool.run(shared, { clock: f.clock, store: f.store, turnId: 'query', signal: new AbortController().signal })
  expect(JSON.stringify(result)).toContain('店主')
  expect(JSON.stringify(result)).not.toMatch(/PRIVATE_SYNTHETIC|sessionId/)
  withdraw()
  expect(f.life.recall!(shared)).toEqual([])
  f.restart()
  expect(f.life.recall!({ mode: 'first', kind: 'meeting' })).toHaveLength(1)
  expect(f.life.recall!(shared)).toEqual([])
  f.store.append({ type: 'conversation/recontinue-undone', operationId: 'withdraw' })
  expect(f.life.recall!(shared)).toHaveLength(1)
  expect(readFileSync(f.cache).includes('PRIVATE_SYNTHETIC')).toBe(false)
})

it('resumes a partial index, rejects edited facts and rebuilds a broken or missing cache without a second meeting', () => {
  const f = fixture(), trip = f.visit()
  const partial = readFileSync(f.cache)
  f.jump(trip.returnsAtMs)
  const expected = f.life.recall!({ mode: 'recent' })
  for (const change of [
    () => writeFileSync(f.cache, partial),
    () => { const db = new Database(f.cache); try { db.exec("DELETE FROM facts WHERE json_extract(value,'$.kind')='meeting'") } finally { db.close() } },
    () => writeFileSync(f.cache, 'not a database'),
    () => rmSync(f.cache),
  ]) {
    f.restart(change)
    expect(f.life.recall!({ mode: 'recent' })).toEqual(expected)
    expect(f.life.story()?.pending).toBe('revisit')
  }
  f.jump(f.clock.nowMs() + 4 * 86400000)
  expect(f.life.story()?.pending).toBeNull()
  expect(f.life.story()?.firstMeeting).toBeDefined()
})

it('rejects gaps, mismatched owners and changed data and ignores exact duplicates', () => {
  const f = fixture()
  f.jump(f.visit().returnsAtMs)
  const rows = f.store.records().filter(r => r.type === 'life/delta')
  expect(replayLife([...rows, ...rows], owner)).toEqual(replayLife(rows, owner))
  expect(() => replayLife(rows.slice(1), owner)).toThrow('LIFE_DELTA_GAP')
  expect(() => replayLife(rows, { ...owner, characterId: 'other' })).toThrow('LIFE_DELTA_HASH')
  expect(() => replayLife(rows, { ...owner, userId: 'other' })).toThrow('LIFE_DELTA_HASH')
  expect(() => createLifeLedger(owner).ingest({ ...rows[0], turnId: 'changed' })).toThrow('LIFE_DELTA_HASH')
  expect(fixture().life.recall!({ mode: 'recent' })).toEqual([])
})

it('lets a free afternoon on the coast lead to a bookmark and a single reunion without an invitation', () => {
  const f = fixture()
  const destinations = f.life.world.walkPlaces()
  const day = Array.from({ length: 15 }, (_, index) => '2026-10-' + (17 + index)).find(date => {
    const hash = digest(JSON.stringify([owner.userId, owner.characterId, date]))
    return destinations[parseInt(hash.slice(0, 2), 16) % destinations.length].id === coast
  })
  expect(day).toBeDefined()
  const start = f.clock.parse(day + 'T15:00:00+08:00')
  const afternoon = (index: number) => {
    f.jump(start + index * 86400000)
    const trip = f.life.view().outings.at(-1)!
    expect(trip.status).toBe('away')
    f.jump(trip.returnsAtMs)
  }
  afternoon(0)
  const road = f.life.story()!.latest!
  expect(f.life.story()!.pending).toBe('meet')
  expect(f.life.recall!({ mode: 'first', observer: 'shopkeeper' })).toEqual([])
  afternoon(1)
  expect(f.life.recall!({ mode: 'first', kind: 'meeting' })[0].causeId).toBe(road.id)
  expect(f.life.view().items[0].instance?.appearance).toContain('圆孔')
  afternoon(2)
  expect(f.life.story()!.pending).toBeNull()
  expect(f.life.recall!({ mode: 'recent', kind: 'revisit' })).toHaveLength(1)
  expect(f.life.view().decisions?.every(d => !d.invitation)).toBe(true)
})

it('preserves item history after moving to a drawer and leaving the bounded projection', () => {
  const f = fixture()
  f.jump(f.visit().returnsAtMs)
  const first = f.life.recall!({ mode: 'first', kind: 'item' })[0]
  f.restart(() => {
    const ledger = createLifeLedger(owner)
    for (const row of f.store.history!()) ledger.ingest(row)
    const state = structuredClone(ledger.state!)
    f.clock.advanceBy(60000)
    state.items[0].display = 'drawer'
    f.store.append(ledger.prepare(state)!)
    ledger.ingest(f.store.records().at(-1)!)
    state.items = []; state.outings = []; state.decisions = []
    f.store.append(ledger.prepare(state)!)
  })
  expect(f.life.view().items).toEqual([])
  expect(f.life.recall!({ mode: 'current', entityId: first.id })[0]).toMatchObject({
    kind: 'display', display: 'drawer', appearanceVersion: first.appearanceVersion,
  })
  expect(f.life.recall!({ mode: 'at', atMs: first.atMs, entityId: first.id })).toEqual([first])
  expect(f.life.story()?.firstMeeting).toBeDefined()
})
