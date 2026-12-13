// Frozen in world-book-07.md. No profile, providers, wall clock or generated stories.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads'
import { fixtureDay, hash, owner, replayServer } from './world-book-replay.mjs'

const hour = 3600000, day = 24 * hour
const starts = ['empty', 'road', 'meeting', 'away', 'keepsake']
const metrics = ['noVisitor', 'once', 'again', 'promiseKept', 'friendship']
const prefix = 'world-book-holdout-13'
const dir = 'test-results/world-book/13'
const confirm = process.argv.includes('--confirm')
const label = confirm ? 'confirm' : 'holdout'
const pilot = process.argv.includes('--pilot')
const single = workerData?.single ?? process.argv.find(v => v.startsWith('--case='))?.split('=')[1]
const ids = single === undefined ? Array.from({ length: pilot ? 5 : 1000 }, (_, i) => i) : [Number(single)]
assert.ok(ids.every(i => Number.isInteger(i) && i >= 0 && i < 1000))

async function sample(indices, namespace) {
  const server = await replayServer()
  const load = name => server.ssrLoadModule('/src/main/' + name + '.ts')
  try {
    const { createManualClock } = await load('clock/index')
    const { createScheduler } = await load('scheduler/index')
    const { createLife, calendarDay } = await load('life/service')
    const { createBuiltinWorldRegistry } = await load('world/builtin')
    const { shop, coast } = await load('life/story')
    const world = createBuiltinWorldRegistry()
    const places = world.walkPlaces()
    for (const index of indices) {
      const start = starts[index % starts.length]
      const userId = createHash('sha256').update(namespace + index).digest('hex')
      const clock = createManualClock(fixtureDay(1))
      // Set the controlled prefix only. Never inspect a contact, follow-up
      // or future draw to select a date. Every identity stays in the sample.
      let first = fixtureDay(12)
      if (['road', 'meeting', 'keepsake'].includes(start)) {
        while (places[parseInt(hash([userId, owner.characterId, calendarDay(clock, first)]).slice(0, 2), 16) % places.length].id !== coast) {
          first += day
          assert.ok(first < fixtureDay(1000))
        }
      }
      const now = first + 10 * hour + (start === 'meeting' ? day : start === 'keepsake' ? 2 * day : 0)
      const end = now + 100 * day
      function experiment(at, initial = []) {
        const clock = createManualClock(at), scheduler = createScheduler(clock)
        const scope = { ...owner, userId }
        const rows = initial.slice()
        const append = input => rows.push({ ...input, seq: rows.length + 1, version: 1, atMs: clock.nowMs() })
        scope.sessionId = '00000000-0000-4000-8000-000000000013'
        if (!rows.length) append({ type: 'session/header', ...scope })
        const store = { scope, records: () => rows, append, projection: () => ({ mode: 'rest', pomodoro: { status: 'idle' } }) }
        const life = createLife({ clock, world, store, scheduler, working: () => false, emit() {}, changed() {} })
        scheduler.cancel('life.settle')
        const jump = at => clock.advanceBy(at - clock.nowMs())
        function tick(at) { jump(at); life.reconcile() }
        function gap(at) { life.suspend(false); jump(at); life.resume() }
        function finish() {
          const trip = life.facts().outings.at(-1)
          if (trip?.status === 'away') tick(trip.returnsAtMs)
        }
        return { rows, tick, gap, life, finish, close() { life.close(); scheduler.dispose() } }
      }
      function seed() {
        const x = experiment(start === 'empty' ? now : start === 'away' ? now - 300000 : first)
        try {
          if (start === 'away') {
            assert.equal(x.life.dispatch({ type: 'life.propose', place: shop }), undefined)
            assert.equal(x.life.dispatch({ type: 'life.depart', outingId: x.life.facts().outings.at(-1).id }), undefined)
            x.tick(now)
            assert.equal(x.life.view().locationId, shop)
          } else if (start !== 'empty') {
            for (let at = first + 6 * hour; at < now; at += day) {
              x.tick(at - 5 * hour)
              assert.equal(x.life.dispatch({ type: 'life.schedule', schedule: 'rest' }), undefined)
              x.tick(at); x.finish()
            }
            assert.equal(x.life.dispatch({ type: 'life.schedule', schedule: 'auto' }), undefined)
            x.tick(now)
            if (start === 'road') assert.equal(x.life.story().pending, 'meet')
            if (start === 'meeting') assert.equal(x.life.story().pending, 'revisit')
            if (start === 'keepsake') {
              assert.ok(x.life.recall({ mode: 'first', kind: 'revisit' }).length)
              assert.ok(x.life.recordBookmarkCrease(x.life.facts().items.find(i => i.instance?.appearance.includes('圆孔')).id))
            }
          }
          return x.rows
        } finally { x.close() }
      }
      const rows = seed()
      function run(mode) {
        const x = experiment(now, rows)
        try {
          if (mode === 'absent' || mode === 'split') {
            if (mode === 'split') for (const elapsed of [6 * hour, 10 * hour, day, 2 * day, 30 * day]) x.gap(now + elapsed)
            x.gap(end)
          } else {
            x.finish()
            for (let d = 1; d <= 100; d++) {
              const evening = now + d * day
              if (mode === 'brief') { x.gap(evening - 3 * hour); x.tick(evening - 3 * hour + 60000) }
              else {
                x.tick(evening - 4 * hour)
                if (!x.rows.at(-1).patch?.outings.some(o => o.status === 'away')) x.tick(evening - 3.5 * hour)
                x.tick(evening)
              }
            }
            if (mode === 'brief') x.gap(end)
          }
          const { outings, items } = x.life.facts()
          const contacts = outings.flatMap(o => o.visit?.events.flatMap(e => e.contacts ?? []) ?? [])
          const visitor = contacts.filter(c => c.role === 'visitor')
          const flags = [visitor.length === 0, visitor.length === 1, visitor.length >= 2,
            !!x.life.recall({ kind: 'revisit', mode: 'first' }).length, visitor.some(c => c.exchange === 'friendship')]
          const facts = { outings, items, people: x.life.view().people, choices: x.life.view().choices,
            story: x.life.story(), witnesses: x.life.recall({ mode: 'recent', observer: 'shopkeeper' }).map(f => [f.id, f.causeId, f.atMs]) }
          const keyEvents = outings.filter(o => o.visit?.story || o.visit?.choice || o.visit?.events.some(e => e.contacts))
            .map(o => [o.id, o.place, o.startsAtMs, o.visit.story, o.visit.choice, o.visit.events.map(e => [e.id, e.atMs, e.contacts, e.finding])])
          const thread = hash([keyEvents, facts.people, facts.choices, facts.witnesses])
          return { bits: flags.map(Number).join(''), digest: hash(facts), thread, facts }
        } finally { x.close() }
      }
      const results = ['continuous', 'brief', 'absent', 'split'].map(run)
      const [online, brief, absent, split] = results
      const exact = absent.digest === split.digest
      const sameThread = results.every(r => r.thread === absent.thread)
      if (!exact || !sameThread || single !== undefined) {
        await writeFile(join(dir, namespace + '-' + index + '.json'), JSON.stringify({ index, start, now, rows, absent, split, ...(!sameThread || single !== undefined ? { online, brief } : {}) }))
      }
      parentPort.postMessage({ index, start, now, outcomes: results.map(r => r.bits), exact, sameThread, digests: results.map(r => r.digest) })
    }
  } finally { await server.close() }
}

// Paired differences in percentage points. Add a conservative 1/n
// continuity allowance on each side, including when there are no discordances.
function compare(rows, a, b) {
  return Object.fromEntries(metrics.map((key, i) => {
    const n = rows.length
    const left = rows.map(r => Number(r.outcomes[a][i])), right = rows.map(r => Number(r.outcomes[b][i]))
    const sum = values => values.reduce((a, b) => a + b, 0)
    const delta = left.map((v, j) => v - right[j]), mean = sum(delta) / n
    const error = 1.96 * Math.sqrt(sum(delta.map(v => (v - mean) ** 2)) / (n * (n - 1))) + 1 / n
    const rare = Math.min(sum(left), sum(right)) < 20
    const pct = v => Math.round(v * 100000) / 1000
    return [key, { left: sum(left), right: sum(right), pp: pct(mean), ci95: [pct(mean - error), pct(mean + error)],
      rare, equivalent: !rare && Math.abs(mean) + error <= 0.03 }]
  }))
}

if (!isMainThread) await sample(workerData.indices, workerData.namespace)
else {
  await mkdir(dir, { recursive: true })
  const count = Math.min(ids.length, 5)
  const namespace = pilot ? 'world-book-pilot-only-' : confirm ? 'world-book-confirm-13' : prefix
  const rows = [], started = performance.now()
  await Promise.all(Array.from({ length: count }, (_, offset) => new Promise((resolve, reject) => {
    const worker = new Worker(new URL(import.meta.url), { workerData: { single, namespace, indices: ids.filter((_, i) => i % count === offset) } })
    worker.on('message', row => {
      rows.push(row)
      if (rows.length % 50 === 0) console.log(rows.length, 'pairs', Math.round((performance.now() - started) / 1000), 's')
    })
    worker.on('error', reject)
    worker.on('exit', code => code ? reject(new Error('worker ' + code)) : resolve())
  })))
  rows.sort((a, b) => a.index - b.index)
  assert.deepEqual(rows.map(r => r.index), ids)
  const mismatches = rows.filter(r => !r.exact).map(r => r.index)
  const comparisons = rows.length === 1000 ? { briefVsContinuous: compare(rows, 1, 0), absentVsContinuous: compare(rows, 2, 0), absentVsBrief: compare(rows, 2, 1) } : {}
  const differences = rows.filter(r => new Set(r.outcomes).size > 1).map(r => r.index)
  const threadDifferences = rows.filter(r => !r.sameThread).map(r => r.index)
  const summary = { namespace, size: rows.length, starts, metrics, modes: ['continuous', 'brief', 'absent', 'split'],
    mismatches, threadDifferences, differentOutcomes: differences.length, comparisons, sampleHash: hash(rows) }
  console.log(JSON.stringify(summary, null, 2))
  if (!pilot && single === undefined) {
    await writeFile(join(dir, label + '.json'), JSON.stringify(summary, null, 2) + '\n')
    await writeFile(join(dir, label + '.jsonl'), rows.map(r => JSON.stringify(r)).join('\n') + '\n')
  }
  assert.equal(mismatches.length, 0, 'Different facts after segmentation. Reproduce with --case=N')
  assert.equal(threadDifferences.length, 0, 'Different narrative evidence. Reproduce with --case=N')
  if (Object.values(comparisons).some(group => Object.values(group).some(metric => !metric.equivalent))) {
    console.warn('Distribution includes rare or non-equivalent outcomes. See', label + '.json')
    if (process.argv.includes('--require-equivalence') || Object.values(comparisons).some(group =>
      Object.values(group).some(metric => Math.abs(metric.ci95[0]) > 3 || Math.abs(metric.ci95[1]) > 3))) process.exitCode = 1
  }
}
