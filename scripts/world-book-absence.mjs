// Re-run the batch 07 matrix against the current service and retain the immutable original.
// No application profile, providers, renderer or real wall-clock timers.
import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { owner, fixtureDay, hash, replayServer } from './world-book-replay.mjs'
import { root } from './world-book-fixture.mjs'

const minute = 60_000, hour = 60 * minute, day = 24 * hour
const cases = ['empty', 'road', 'meeting', 'away', 'keepsake']
const spans = [1, 3, 30, 100, 365]
const out = join(root, 'test-results/world-book/13')
const original = JSON.parse(await readFile(join(root, 'docs/research/evidence/world-book-07.json'), 'utf8'))
assert.equal(original.version, '07')
assert.equal(original.comparisons.length, cases.length * spans.length)
const server = await replayServer()
const load = name => server.ssrLoadModule('/src/main/' + name + '.ts')
try {
  const { createManualClock } = await load('clock/index')
  const { createScheduler } = await load('scheduler/index')
  const { createLife, calendarDay } = await load('life/service')
  const { storyWindow, shop } = await load('life/story')
  const { inputSchema } = await load('journal/schema')

  // As in 06, keep actual schema-checked rows, with a separate page per
  // session day. Reopening reconstructs the service and its SQLite index.
  function experiment(seed) {
    const clock = createManualClock(seed.now)
    const scheduler = createScheduler(clock)
    const history = structuredClone(seed.rows ?? [])
    const scope = { ...owner }
    let rows = [], page, life, busy = false, lightsOut = false
    function append(input) {
      const row = { ...inputSchema.parse(input), version: 1, seq: rows.length + 1, atMs: clock.nowMs() }
      rows.push(row)
      history.push(row)
    }
    const store = { scope, append, records: () => rows, history: () => history,
      projection: () => ({ lightsOut, sleeping: false, mode: 'rest', pomodoro: { status: 'idle' } }) }
    function jump(at) {
      clock.advanceBy(at - clock.nowMs())
      const next = calendarDay(clock, at - 4 * hour)
      if (next === page) return
      page = next
      scope.sessionId = '00000000-0000-4000-8000-' + next.replaceAll('-', '').padStart(12, '0')
      const index = history.findLastIndex(r => r.type === 'session/header' && r.sessionId === scope.sessionId)
      rows = index < 0 ? [] : history.slice(index)
      if (!rows.length) append({ type: 'session/header', ...scope })
    }
    function open(at, restored = false) {
      jump(at)
      life = createLife({ store, clock, scheduler, restored, working: () => busy, changed() {}, emit() {} })
      scheduler.cancel('life.settle')
    }
    const tick = at => { jump(at); life.reconcile() }
    const close = () => { life?.close(); life = undefined }
    const stop = () => { close(); scheduler.dispose() }
    function invite() {
      assert.equal(life.dispatch({ type: 'life.propose', place: shop }), undefined)
      const plan = life.view().outings.at(-1)
      assert.equal(plan.status, 'proposed')
      assert.equal(life.dispatch({ type: 'life.depart', outingId: plan.id }), undefined)
    }
    function finish() {
      const last = life.facts().outings.at(-1)
      if (last?.status !== 'away') return
      if (clock.nowMs() < last.acquiredAtMs) tick(last.acquiredAtMs)
      tick(last.returnsAtMs)
    }
    function inspect() {
      const { outings, items } = life.facts()
      const trips = outings.map(o => [o.id, o.place, o.startsAtMs, o.status, o.offline, o.visit?.events.map(e => e.id)])
      const possessions = items.map(item => [item.id, item.outingId, item.instance?.eventId, item.display, item.crease])
      const witnesses = life.recall({ mode: 'recent', observer: 'shopkeeper' }).map(e => [e.kind, e.id, e.causeId, e.atMs])
      const pending = life.story()?.pending ?? null
      assert.equal(new Set(items.map(item => item.id)).size, items.length)
      assert.ok(items.every(item => outings.some(o => o.id === item.outingId && o.settledAtMs != null)))
      const people = (life.view().people ?? []).map(person => ({ ...person, witnessed: life.recall({
        mode: 'recent', observer: 'person', witnessId: person.id,
      }).map(e => [e.id, e.atMs, e.causeId, e.label, e.text]) }))
      const choices = outings.filter(o => o.visit?.choice).map(o => {
        const why = o.visit.choice
        const source = outings.flatMap(t => t.visit?.events ?? []).find(e => e.id === why.causeEventId)
        assert.ok(source && source.atMs < o.startsAtMs)
        assert.ok(source.finding || source.contacts?.some(c => c.exchange === 'invitation'))
        return [o.id, o.startsAtMs, o.place, why.kind, why.causeEventId, o.visit.events[0]?.finding?.kind ?? null]
      })
      assert.ok(choices.length <= 4)
      return { trips, summary: { choices, people: hash(people), peopleCount: people.length,
        visits: trips.length, offline: outings.filter(o => o.offline).length, items: items.length,
        pending, witnesses, state: hash({ trips, possessions, pending, witnesses }) } }
    }
    return { open, tick, close, stop, finish, invite, inspect, jump, history,
      get life() { return life },
      work(flag) { busy = flag }, lights(flag) { lightsOut = flag },
      remark() { append({ type: 'user/message', id: 'hint', requestId: 'hint', commandHash: 'fixture', text: '海边要是有间书店就好了。' }) } }
  }

  // Build all five prefixes through actual decisions, observations and returns.
  function seedFor(start) {
    const first = fixtureDay(12)
    const now = first + (start === 'meeting' ? day : start === 'keepsake' ? 2 * day : 0) + 10 * hour
    const x = experiment({ now: first })
    try {
      if (start === 'empty') x.open(now)
      else if (start === 'away') { x.open(now - 5 * minute); x.invite(); x.tick(now) }
      else {
        x.open(first)
        for (let am = first; am < now; am += day) {
          x.tick(am)
          assert.equal(x.life.dispatch({ type: 'life.schedule', schedule: 'rest' }), undefined)
          x.tick(am + 6 * hour); x.finish()
        }
        assert.equal(x.life.dispatch({ type: 'life.schedule', schedule: 'auto' }), undefined)
        x.tick(now)
      }
      const { summary } = x.inspect()
      if (start === 'empty') assert.equal(summary.visits, 0)
      if (start === 'road') assert.equal(summary.pending, 'meet')
      if (start === 'meeting') assert.equal(summary.pending, 'revisit')
      if (start === 'away') assert.equal(x.life.view().locationId, shop)
      if (start === 'keepsake') {
        assert.equal(summary.witnesses[0][0], 'revisit')
        assert.equal(x.life.recordBookmarkCrease(x.life.facts().items.find(i => i.instance?.appearance.includes('圆孔')).id), true)
      }
      x.close()
      return { now, rows: x.history, start }
    } finally { x.stop() }
  }

  function run(seed, days, mode) {
    const x = experiment(seed)
    const end = seed.now + days * day
    try {
      x.open(seed.now)
      const before = x.inspect().summary
      if (mode === 'absent' || mode === 'split' || mode === 'restored') {
        x.close()
        if (mode === 'split') {
          for (const offset of [6 * hour, 10 * hour, day, 2 * day, 30 * day]) {
            if (seed.now + offset < end) { x.open(seed.now + offset); x.close() }
          }
        }
        x.open(end, mode === 'restored')
      } else {
        x.finish()
        if (mode === 'brief' || mode === 'morning') x.close()
        for (let d = 1; d <= days; d++) {
          const evening = seed.now + d * day
          if (mode === 'brief' || mode === 'morning') {
            const start = evening - (mode === 'brief' ? 3 : 8) * hour
            x.open(start); x.tick(start + minute); x.close()
            continue
          }
          x.work(mode === 'work' && d <= 3)
          x.lights(mode === 'lights' && d <= 3)
          x.tick(evening - 8 * hour)
          if (mode === 'invited' && d === 1) { x.invite(); x.finish() }
          if (mode === 'remark' && d === 1) {
            x.jump(evening - 4 * hour); x.remark()
            assert.equal(x.inspect().summary.visits, before.visits)
          }
          x.tick(evening - 4 * hour)
          if (mode === 'remark' && d === 1) x.tick(evening - 4 * hour + 15 * minute)
          if (mode === 'lateRemark' && d === 1) {
            x.jump(evening - 3.5 * hour); x.remark()
            assert.equal(x.inspect().summary.visits, before.visits)
          }
          x.tick(evening - 3.5 * hour)
          if (mode === 'lateRemark' && d === 1) x.tick(evening - 3.5 * hour + 15 * minute)
          x.finish()
          x.tick(evening)
        }
        if (mode === 'brief' || mode === 'morning') x.open(end)
      }
      const result = x.inspect()
      // Reopening without advancing time must never grant another item.
      x.close(); x.open(end)
      assert.deepEqual(x.inspect().summary, result.summary)
      return result
    } finally { x.stop() }
  }

  const report = { synthetic: true, version: '13', baseline: hash(original), owner,
    hours: { continuous: ['10:00', '14:00', 'observation', 'return', '18:00'], brief: ['15:00', '15:01'] },
    prefixes: {}, comparisons: [], controls: {}, expiry: [] }
  for (const start of cases) {
    const seed = seedFor(start)
    report.prefixes[start] = { at: seed.now, digest: hash(seed.rows) }
    for (const days of spans) {
      const online = run(seed, days, 'continuous')
      const results = { continuous: online.summary }
      for (const mode of ['brief', 'absent', 'invited']) {
        const { summary, trips } = run(seed, days, mode)
        const index = online.trips.findIndex((t, i) => JSON.stringify(t) !== JSON.stringify(trips[i]))
        const diff = index >= 0 ? index : trips.length > online.trips.length ? online.trips.length : -1
        results[mode] = { ...summary, firstDifference: diff < 0 ? null : { index: diff,
          continuous: online.trips[diff] ?? null, actual: trips[diff] ?? null } }
        assert.ok(summary.offline <= 3 + summary.choices.length)
      }
      const old = original.comparisons.find(row => row.start === start && row.days === days).results
      assert.equal(old.brief.offline, 0)
      if (start !== 'away') assert.equal(old.absent.offline, 1)
      // Free walks retain their frequency. Passive story opportunities now
      // match the sparse calendar rather than the old daily automatic chain.
      for (const key of ['continuous', 'invited']) {
        for (const field of ['visits', 'offline']) assert.equal(results[key][field], old[key][field])
      }
      assert.equal(results.continuous.pending, results.absent.pending)
      assert.deepEqual(results.continuous.witnesses.map(r => r[0]), results.absent.witnesses.map(r => r[0]))
      assert.equal(results.continuous.peopleCount, results.absent.peopleCount)
      assert.equal(results.absent.state, results.brief.state)
      assert.equal(results.absent.people, results.brief.people)
      assert.deepEqual(results.absent.choices, results.brief.choices)
      if (start === 'meeting') {
        assert.equal(old.continuous.witnesses[0][0], 'revisit')
        assert.equal(old.absent.witnesses[0][0], 'meeting')
        assert.equal(old.brief.witnesses[0][0], 'meeting')
        assert.equal(old.absent.pending, days < 3 ? 'revisit' : null)
        if (days >= 3) assert.equal(results.absent.pending, null)
      }
      report.comparisons.push({ start, days, results })
    }
    console.log('Verified prefix', start)
  }
  const meeting = seedFor('meeting')
  const x = experiment(meeting)
  try {
    x.open(meeting.now)
    const due = x.life.story().firstMeeting.atMs + storyWindow
    for (const offset of [-1, 0, 1]) {
      x.jump(due + offset)
      const pending = x.life.story().pending
      assert.equal(pending, offset < 0 ? 'revisit' : null)
      report.expiry.push({ offset, pending })
    }
  } finally { x.stop() }
  for (const mode of ['continuous', 'absent', 'brief', 'morning', 'split', 'invited', 'remark', 'lateRemark', 'work', 'lights', 'restored']) {
    const { summary, trips } = run(meeting, 4, mode)
    report.controls[mode] = { ...summary, firstAfter: trips[2] ?? null }
  }
  const c = report.controls
  assert.equal(c.work.witnesses.length, 1)
  assert.equal(c.lights.witnesses.length, 1)
  assert.equal(original.controls.morning.offline, 4)
  assert.equal(c.morning.state, c.absent.state)
  assert.equal(c.restored.visits, 2)
  assert.ok(original.controls.split.offline > original.controls.absent.offline)
  assert.equal(c.split.state, c.absent.state)
  assert.equal(c.split.people, c.absent.people)
  assert.equal(c.morning.people, c.absent.people)
  // A remark at 14:00 has already cleared the idle delay by 14:30.
  // A remark at the actual window must still delay departure by 15 min.
  assert.equal(c.continuous.firstAfter[2], meeting.now + day - 3.5 * hour)
  assert.deepEqual(c.remark.firstAfter, c.continuous.firstAfter)
  assert.equal(c.lateRemark.firstAfter[2] - c.continuous.firstAfter[2], 15 * minute)
  assert.ok(c.invited.firstAfter[2] < c.continuous.firstAfter[2])
  await mkdir(out, { recursive: true })
  await writeFile(join(out, 'compare.json'), JSON.stringify(report, null, 2) + '\n')
  // The previous hash is pinned with the pre-alignment harness in c767f70.
  console.log('Verified', report.comparisons.length, 'matched sets, controls and expiry', hash(report))
} finally { await server.close() }
