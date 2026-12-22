import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { worldOutingRecordSchema, worldVisitDecisionSchema } from '../../src/shared/world-schema'
import { createManualClock } from '../../src/main/clock'
import { createScheduler } from '../../src/main/scheduler'
import { openSessionStore } from '../../src/main/store/session'
import { createLife } from '../../src/main/life/service'
import { checkAttendance, travelRef } from '../../src/main/life/attendance'
import { lifeTools } from '../../src/main/life/tools'
import { lifeKey, replayLife } from '../../src/main/life/ledger'
import { lifeReference, returnNotice } from '../../src/main/life/reference'

const cleanups: (() => void)[] = []
afterEach(() => cleanups.splice(0).reverse().forEach(clean => clean()))
const minute = 60_000, swing = 'lca.place.swing'
function book() {
  const root = mkdtempSync(join(tmpdir(), 'lca-together-')), owner = { userId: 'test', characterId: 'taozi' }
  cleanups.push(() => rmSync(root, { recursive: true, force: true }))
  const clock = createManualClock(0)
  clock.advanceBy(clock.parse('2026-01-05T14:20:00+08:00'))
  const scheduler = createScheduler(clock), store = openSessionStore(root, owner, clock)
  cleanups.push(store.close, scheduler.dispose)
  let busy = false, step = 0
  const notices: string[] = []
  const open = () => {
    const instance = createLife({ clock, scheduler, store, working: () => busy, changed() {}, emit: id => notices.push(id) })
    scheduler.cancel('life.settle')
    return instance
  }
  let life = open(), tools = lifeTools(life)
  cleanups.push(() => life.close())
  function input(text = '一起走吧') {
    const id = 'test-' + ++step
    store.append({ type: 'user/message', id, text, requestId: id, commandHash: 'synthetic' })
    return { store, clock, turnId: 'turn-' + id, userMessageId: id, signal: new AbortController().signal }
  }
  async function tool(args: Record<string, unknown>, context: ReturnType<typeof input> | null = input(), name = 'life.outing') {
    const t = tools.find(t => t.templateId === name)!
    expect(t.validate(args)).toBe(true)
    return (await t.run(args, context ?? { store, clock, turnId: 'auto', signal: new AbortController().signal })).visible as Record<string, unknown>
  }
  const last = () => life.view().outings.at(-1)!
  const ref = () => travelRef(last())
  const proposed = async (party = 'together', place = swing) => {
    const result = await tool({ action: 'propose', place, party }, input(party === 'together' ? '和我出去？' : '你自己去逛逛'))
    expect(result.travelRef).toBe(ref())
    expect(last().status).toBe('proposed')
    expect(last().attendance).toBeUndefined()
  }
  const go = async (party = 'together', place = swing) => {
    await proposed(party, place)
    const before = ref()
    const result = await tool({ action: 'depart', target: before, party })
    expect(result.ok).toBe(true)
    expect(result.togetherNow).toBe(party === 'together')
    expect(ref()).not.toBe(before)
    return last()
  }
  const seen = () => life.recall!({ mode: 'recent', observer: 'together' })
  return { get life() { return life }, store, clock, notices, last, ref, input, tool, proposed, go, seen,
    busy: (b: boolean) => { busy = b },
    advance: (ms: number) => { clock.advanceBy(ms); life.reconcile() },
    restart: (ms = 0) => {
      life.close()
      rmSync(join(root, 'world-index', lifeKey(owner) + '.sqlite'), { force: true })
      clock.advanceBy(ms)
      life = open(); tools = lifeTools(life)
    },
    replay: () => replayLife(store.history!(), owner),
  }
}

it('keeps an ordinary conversation, a long DSH job and a user leaving separate from the trip', async () => {
  const f = book()
  const original = await f.go()
  const user = f.input('这里的风很舒服。')
  f.busy(true)
  f.advance(5 * minute)
  expect(f.last()).toEqual(original)
  expect(f.life.view().locationId).toBe(swing)
  expect(f.notices).toHaveLength(0)
  expect(f.seen().map(fact => fact.kind)).toEqual(expect.arrayContaining(['visit', 'join', 'detail']))
  expect(f.life.recall!({ mode: 'first', observer: 'shared' })).toEqual([])
  expect(await f.tool({ schedule: 'work' }, user, 'life.schedule')).toMatchObject({ ok: false })
  expect(f.life.view().userSchedule).toBe('auto')
  const leave = await f.tool({ action: 'leave', target: f.ref() }, f.input('我先回去写稿，你再坐会儿'))
  expect(leave).toMatchObject({ ok: true, togetherNow: false, locationId: swing })
  expect(f.last().returnsAtMs).toBe(original.returnsAtMs)
  f.advance(56 * minute)
  expect(f.last().status).toBe('returned')
  expect(f.last().visit?.events).toHaveLength(1)
  expect(f.seen().some(fact => ['return', 'event'].includes(fact.kind))).toBe(false)
  expect(f.notices).toHaveLength(1)
  const before = f.seen()
  f.busy(false); f.restart()
  expect(f.seen()).toEqual(before)
  expect(f.last().attendance?.[0].end).toBe('leave')
  expect(f.life.recall!({ mode: 'recent', observer: 'shared' })).toEqual([])
})

it('keeps a joint invitation distinct from the user actually joining', async () => {
  const f = book()
  await f.proposed()
  const plan = f.ref()
  expect(await f.tool({ action: 'depart', target: plan })).toMatchObject({ ok: false })
  expect(await f.tool({ action: 'depart', target: plan, party: 'together' }, null)).toMatchObject({ ok: false })
  expect(f.life.view().locationId).toBe('room')
  const previous = f.input()
  f.input('我不去了')
  expect(await f.tool({ action: 'depart', target: plan, party: 'together' }, previous)).toMatchObject({ ok: false })
  expect(await f.tool({ action: 'depart', target: plan, party: 'solo' }, f.input('你去吧'))).toMatchObject({ ok: true, togetherNow: false })
  expect(f.seen()).toEqual([])
})

it('separates an event at the exact join instant from prior observations and refuses delayed actions', async () => {
  const f = book(), trip = await f.go('solo')
  f.clock.advanceBy(trip.acquiredAtMs - f.clock.nowMs())
  const old = f.ref()
  expect(await f.tool({ action: 'join', target: old }, null)).toMatchObject({ ok: false })
  expect(await f.tool({ action: 'join', target: old })).toMatchObject({ ok: true, togetherNow: true })
  expect(f.last().visit?.events).toHaveLength(1)
  expect(f.seen().map(row => row.kind)).toEqual(['join'])
  const first = f.ref()
  expect(await f.tool({ action: 'leave', target: first })).toMatchObject({ ok: true })
  expect(await f.tool({ action: 'join', target: f.ref() })).toMatchObject({ ok: true })
  expect(await f.tool({ action: 'return', target: first })).toMatchObject({ ok: false })
  expect(await f.tool({ action: 'leave', target: first })).toMatchObject({ ok: false })
  expect(await f.tool({ action: 'return', target: f.ref() })).toMatchObject({ ok: true, locationId: 'room' })
  expect(f.last().attendance?.map(r => r.end)).toEqual(['leave', 'return'])
  expect(f.seen().some(r => r.kind === 'event')).toBe(false)
  expect(f.seen().some(r => r.kind === 'return')).toBe(true)
  expect(f.notices).toHaveLength(0)
  f.restart()
  expect(f.seen().filter(r => r.kind === 'join')).toHaveLength(2)
})

it('records what came due before leaving even between scheduler ticks', async () => {
  const f = book(), trip = await f.go()
  f.clock.advanceBy(trip.acquiredAtMs - f.clock.nowMs())
  await f.tool({ action: 'leave', target: f.ref() })
  const event = f.last().visit!.events[0]
  expect(f.seen().some(row => row.id === event.id)).toBe(true)
  expect(f.life.recall!({ mode: 'at', observer: 'together', kind: 'event', atMs: event.atMs - 1 })).toEqual([])
  f.restart(61 * minute)
  expect(f.life.recall!({ mode: 'first', observer: 'together', kind: 'event' })[0].id).toBe(event.id)
})

it.each(['close', 'suspend'])('ends presence on %s without manufacturing a joint offline event', async boundary => {
  const f = book()
  await f.go()
  f.advance(minute)
  if (boundary === 'suspend') {
    f.life.suspend()
    f.clock.advanceBy(64 * minute)
    f.life.resume()
  } else f.restart(64 * minute)
  expect(f.last().attendance?.[0].end).toBe('disconnect')
  expect(f.last().status).toBe('returned')
  expect(f.last().visit?.events).toHaveLength(1)
  expect(f.seen().some(row => row.kind === 'event' || row.kind === 'return')).toBe(false)
  expect(f.notices).toEqual([])
  f.restart()
  expect(f.seen().filter(row => row.kind === 'leave')).toHaveLength(1)
})

it('preserves actual observations through closing the book just after an event', async () => {
  const f = book()
  await f.go()
  f.clock.advanceBy(38 * minute)
  f.restart()
  expect(f.last().status).toBe('away')
  expect(f.seen().some(r => r.kind === 'event')).toBe(true)
  expect(f.last().attendance?.[0].end).toBe('disconnect')
})

it('respects a voluntary no, a tentative later, and a hard scheduling conflict without manufacturing a visit', async () => {
  const f = book(), ask = (response: string) => f.tool({ action: 'propose', place: swing, response, party: 'together' })
  await ask('decline')
  await ask('later')
  f.busy(true)
  await ask('accept')
  expect(f.life.view().decisions?.map(d => [d.outcome, d.reason])).toEqual([
    ['declined', 'prefers-staying'], ['rescheduled', 'prefers-later'], ['rescheduled', 'working'],
  ])
  expect(f.life.view().outings).toEqual([])
  expect(f.seen()).toEqual([])
  f.busy(false)
  f.restart()
  expect(f.life.view().outings).toEqual([])
})

it('allows a spontaneous invitation but she cannot accept her own invitation for the user', async () => {
  const f = book()
  const user = f.input('今天有什么打算？')
  const offer = await f.tool({ action: 'propose', place: swing, party: 'together', initiator: 'taozi', purpose: 'explore' }, user)
  expect(JSON.parse(String(offer.decision))).toMatchObject({ origin: 'self', suggestedBy: 'taozi', proposedParty: 'together', purpose: 'explore' })
  const target = f.ref()
  expect(await f.tool({ action: 'depart', party: 'together', target }, user)).toMatchObject({ ok: false })
  expect(await f.tool({ action: 'depart', party: 'solo', target }, null)).toMatchObject({ ok: false })
  expect(f.life.view().locationId).toBe('room')
  f.restart()
  expect(await f.tool({ action: 'depart', party: 'together', target }, f.input('想去，我们出发吧。'))).toMatchObject({ ok: true, togetherNow: true })
  expect(f.last().attendance).toHaveLength(1)
})

it('does not turn a solo suggestion into a joint departure and does not let a cancelled plan target its replacement', async () => {
  const f = book()
  const user = f.input('你可以去散个步。')
  await f.tool({ action: 'propose', place: swing, party: 'solo' }, user)
  const prior = f.ref()
  expect(await f.tool({ action: 'depart', target: prior, party: 'together' }, user)).toMatchObject({ ok: false })
  expect(await f.tool({ action: 'cancel', target: prior })).toMatchObject({ ok: true })
  await f.proposed()
  expect(f.ref()).not.toBe(prior)
  expect(await f.tool({ action: 'depart', party: 'together', target: prior })).toMatchObject({ ok: false })
  expect(f.life.view().outings.map(o => o.status)).toEqual(['cancelled', 'proposed'])
  expect(f.seen()).toEqual([])
  f.advance(7 * 60 * minute)
  expect(f.last().status).toBe('cancelled')
})

it('separates a postcard from a visit and refuses a missing place, a pending trip and future facts', async () => {
  const f = book()
  const show = (args: object) => f.tool({ action: 'show', ...args }, f.input('翻一翻之前那页。'), 'life.scene')
  expect(await show({ place: swing })).toMatchObject({ ok: false, locationChanged: false })
  const trip = await f.go('solo')
  expect(await show({ outingId: trip.id })).toMatchObject({ ok: false })
  const active = lifeReference(f.life.view(), f.clock).worldFacts.currentOutings[0]
  expect(active).toMatchObject({ togetherNow: false, travelRef: f.ref(), events: [] })
  expect(JSON.stringify(active)).not.toContain('plannedEvent')
  expect(await f.tool({ action: 'return', target: f.ref() })).toMatchObject({ ok: true })
  const previous = f.replay()
  expect(await show({ place: 'lca.place.bookstore', outingId: trip.id })).toMatchObject({ ok: false })
  expect(await show({ place: swing })).toMatchObject({ ok: true, shownVisit: trip.id, illustration: true, locationChanged: false })
  expect(f.life.view().preview?.detail).toBe(trip.visit!.details[0].text)
  expect(f.life.view().locationId).toBe('room')
  expect(f.replay()).toEqual(previous)
  expect(f.seen()).toEqual([])
  expect(await f.tool({ action: 'close' }, null, 'life.scene')).toMatchObject({ ok: false })
  expect(await f.tool({ action: 'close' }, f.input(), 'life.scene')).toMatchObject({ ok: true })
  expect(f.life.view().preview).toBeUndefined()
  await show({ place: swing })
  f.restart()
  expect(f.life.view().preview).toBeUndefined()
})

it('preserves a complete joint walk across a timed return and replays exactly once', async () => {
  const f = book()
  await f.go()
  f.advance(61 * minute)
  const final = f.last()
  expect(final.attendance?.[0]).toMatchObject({ arrival: 'departure', end: 'return', leftAtMs: final.returnsAtMs })
  expect(f.notices).toHaveLength(1)
  const notice = returnNotice(final, f.life.view().items, f.clock, f.life.world)
  expect(notice.length).toBeLessThanOrEqual(2000)
  expect(JSON.parse(notice).fictionalOuting).toMatchObject({
    participation: [{ arrival: 'departure', end: 'return' }], events: [{ together: true }],
  })
  const seen = f.seen()
  expect(seen.map(fact => fact.kind)).toEqual(expect.arrayContaining(['visit', 'detail', 'event', 'join', 'leave', 'return']))
  expect(f.replay()?.outings.at(-1)).toEqual(final)
  f.restart(); f.restart()
  expect(f.seen()).toEqual(seen)
  expect(f.notices).toHaveLength(1)
})

it('keeps party boundaries immutable, validates future actor IDs and rejects invented attendees and retroactive witnesses', async () => {
  const f = book()
  await f.go()
  const d = f.life.view().decisions!.at(-1)!
  const person = 'person:' + 'a'.repeat(64)
  const withActor = (actorId: string) => worldVisitDecisionSchema.safeParse({ ...d, intent: { ...d.intent!, actorId, participantIds: ['taozi', actorId] } }).success
  expect(withActor(person)).toBe(true)
  expect(withActor('person:vendor')).toBe(false)
  expect(withActor('somebody')).toBe(false)
  expect(withActor('taozi')).toBe(false)
  const opened = f.replay()!
  const fake = structuredClone(opened)
  fake.outings[0].attendance![0].witnessedIds.push('invented')
  expect(worldOutingRecordSchema.safeParse(fake.outings[0]).success).toBe(false)
  expect(() => checkAttendance(opened, fake, false)).toThrow(/INVALID_WITNESS/)
  const replacement = structuredClone(opened)
  replacement.outings[0].attendance![0].actorId = person as `person:${string}`
  expect(() => checkAttendance(opened, replacement, false)).toThrow(/INVALID_PARTICIPANT/)
  const overlap = structuredClone(opened)
  overlap.outings[0].attendance!.push(structuredClone(opened.outings[0].attendance![0]))
  expect(worldOutingRecordSchema.safeParse(overlap.outings[0]).success).toBe(false)
  await f.tool({ action: 'leave', target: f.ref() })
  const closed = f.replay()!
  const lost = structuredClone(closed)
  delete lost.outings[0].attendance
  expect(() => checkAttendance(closed, lost, false)).toThrow(/INVALID_PARTICIPANTS/)
  const rewrite = structuredClone(closed)
  rewrite.outings[0].attendance![0].end = 'disconnect'
  expect(() => checkAttendance(closed, rewrite, false)).toThrow(/CHANGED_ATTENDANCE/)
})

it('never counts time after the last checkpoint as witnessed after a missing suspend checkpoint', async () => {
  const f = book()
  const trip = await f.go()
  f.life.suspend(false)
  f.clock.advanceBy(64 * minute)
  f.life.resume()
  expect(f.last().attendance![0]).toMatchObject({ leftAtMs: trip.startsAtMs, end: 'disconnect' })
  expect(f.last().status).toBe('returned')
  expect(f.seen().some(row => row.kind === 'event' || row.kind === 'return')).toBe(false)
})

it('hides future events, later departures and future participation on a clock rollback', async () => {
  const f = book(), trip = await f.go('solo')
  f.advance(3 * minute)
  await f.tool({ action: 'join', target: f.ref() })
  f.advance(53 * minute)
  await f.tool({ action: 'return', target: f.ref() })
  const current = f.replay()
  const now = vi.spyOn(f.clock, 'nowMs').mockReturnValue(trip.startsAtMs + minute)
  try {
    expect(f.last().attendance).toBeUndefined()
    expect(f.last().visit?.events).toEqual([])
    expect(f.last().status).toBe('away')
    expect(f.seen()).toEqual([])
    expect(f.life.view().items).toEqual([])
    now.mockReturnValue(trip.startsAtMs + 4 * minute)
    expect(f.last().attendance?.[0]).toMatchObject({ leftAtMs: null, end: null, witnessedIds: [] })
    expect(f.seen().map(s => s.kind)).toEqual(['join'])
    now.mockReturnValue(trip.startsAtMs - 1)
    expect(f.life.view().outings).toEqual([])
    expect(f.life.view().locationId).toBe('room')
  } finally { now.mockRestore() }
  expect(f.replay()).toEqual(current)
})

it('lets independent plans and conversations run without making the user a participant', async () => {
  const f = book()
  const own = await f.tool({ action: 'propose', initiator: 'taozi', party: 'solo', place: swing }, null)
  expect(own).toMatchObject({ ok: true, togetherNow: false })
  await f.tool({ action: 'depart', target: f.ref(), party: 'solo' }, null)
  f.input('从那里能看见海吗？')
  f.busy(true)
  f.advance(40 * minute)
  expect(f.last().status).toBe('away')
  expect(f.last().visit!.events).toHaveLength(1)
  expect(f.notices).toEqual([])
  expect(f.seen()).toEqual([])
  f.advance(20 * minute)
  expect(f.notices).toHaveLength(1)
  expect(f.seen()).toEqual([])
})

it('preserves a jointly witnessed visit event without granting personal discoveries, identities or a delivered retelling', async () => {
  const f = book()
  await f.go('together', 'lca.place.bookstore')
  f.advance(61 * minute)
  const witnessed = f.life.recall!({ mode: 'first', observer: 'together', kind: 'event' })
  expect(witnessed).toHaveLength(1)
  expect(witnessed[0].id).toBe(f.last().visit!.events[0].id)
  expect(f.life.recall!({ mode: 'recent', observer: 'together', kind: 'contact' })).toEqual([])
  expect(f.life.recall!({ mode: 'recent', observer: 'shared' })).toEqual([])
  expect(f.life.recall!({ mode: 'recent', observer: 'together', kind: 'finding' })).toEqual([])
  f.restart(100 * 24 * 60 * minute)
  expect(f.life.recall!({ mode: 'first', observer: 'together', kind: 'event' })).toEqual(witnessed)
  expect(f.life.recall!({ mode: 'recent', observer: 'together', inInterlude: true })).toEqual([])
})

it('leaves an old illustration on the page only until the next real change of location', async () => {
  const f = book()
  await f.go()
  f.advance(61 * minute)
  f.restart(23 * 60 * minute)
  expect(await f.tool({ action: 'show', place: swing }, f.input(), 'life.scene')).toMatchObject({ ok: true })
  expect(f.life.view().preview).toBeDefined()
  await f.go('solo', 'lca.place.bookstore')
  expect(f.life.view().preview).toBeUndefined()
  expect(await f.tool({ action: 'show', place: swing }, f.input(), 'life.scene')).toMatchObject({ ok: true })
  expect(f.life.view().locationId).toBe('lca.place.bookstore')
  expect(f.life.view().preview?.place).toBe(swing)
  expect(f.last().attendance).toBeUndefined()
  await f.tool({ action: 'join', target: f.ref() })
  expect(f.life.view().preview).toBeUndefined()
})

it('restores a pure solo outing to away with hidden future events and souvenir on a clock rollback (#100)', async () => {
  const f = book()
  const trip = await f.go('solo')
  f.advance(61 * minute)
  expect(f.last().attendance).toBeUndefined()
  expect(f.last().status).toBe('returned')
  expect(f.last().settledAtMs).not.toBeNull()
  expect(f.life.view().locationId).toBe('room')

  const saved = f.replay()
  const now = vi.spyOn(f.clock, 'nowMs').mockReturnValue(trip.startsAtMs + minute)
  try {
    const midView = f.life.view()
    const midTrip = midView.outings.at(-1)!
    expect(midTrip.status).toBe('away')
    expect(midTrip.settledAtMs).toBeNull()
    expect(midTrip.visit?.events).toEqual([])
    expect(midView.locationId).toBe(trip.place)
    expect(midView.items).toEqual([])
  } finally {
    now.mockRestore()
  }
  expect(f.replay()).toEqual(saved)
})
