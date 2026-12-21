// Process-isolated disk measurements plus paired warm-index Electron starts.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, readdir, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { newBook, openBook } from './world-book-fixture.mjs'
import { hash, owner, replayServer, round } from './world-book-replay.mjs'

const start = Date.parse('2026-08-13T10:00:00+08:00'), day = 86400000
const dir = 'test-results/world-book/13'
const elapsed = from => round(performance.now() - from)
const median = xs => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]
async function bytes(path) {
  const info = await stat(path)
  if (info.isFile()) return info.size
  let size = 0
  for (const name of await readdir(path)) size += await bytes(join(path, name))
  return size
}

async function measure(days) {
  const server = await replayServer()
  const book = await newBook()
  const load = name => server.ssrLoadModule('/src/main/' + name + '.ts')
  const prior = globalThis.fetch
  let calls = 0
  try {
    const { createManualClock } = await load('clock/index')
    const { createScheduler } = await load('scheduler/index')
    const { openSessionStore } = await load('store/session')
    const { createLife } = await load('life/service')
    const now = start + days * day
    globalThis.fetch = async () => { calls++; throw new Error('unexpected network') }
    const times = new Set()
    function open(at) {
      const manual = createManualClock(at)
      const clock = { ...manual, iso(ms) { times.add(ms); return manual.iso(ms) } }
      const scheduler = createScheduler(clock)
      const store = openSessionStore(book.profile, owner, clock)
      const begin = performance.now()
      const life = createLife({ store, clock, scheduler, working: () => false, changed() {}, emit() { calls++; assert.fail('unexpected work') } })
      const settlementMs = elapsed(begin)
      scheduler.cancel('life.settle')
      return { store, life, settlementMs, close() { life.close(); scheduler.dispose(); store.close() } }
    }
    const logs = join(book.profile, 'journals'), index = join(book.profile, 'world-index')
    open(start).close()
    const baseLog = await bytes(logs), baseIndex = await bytes(index)
    times.clear()
    const begin = performance.now()
    const x = open(now)
    let result
    try {
      const calendarInstants = times.size
      const readyMs = elapsed(begin)
      const meeting = x.life.recall({ kind: 'meeting', mode: 'first', observer: 'shopkeeper' })[0]
      const answerMs = elapsed(begin)
      assert.ok(meeting?.id)
      const state = x.life.facts()
      const revisit = x.life.recall({ kind: 'revisit', mode: 'latest' })[0]
      assert.equal(revisit.causeId, meeting.id)
      const rows = x.store.history().filter(r => r.type === 'life/delta' && r.calendar?.kind === 'gap')
      assert.equal(rows.length, 1)
      const queries = [
        { mode: 'first', kind: 'meeting', observer: 'shopkeeper' },
        { mode: 'recent', inInterlude: true }, { mode: 'at', factId: meeting.id, atMs: meeting.atMs },
        { mode: 'current', entityId: state.items[0].id }, { mode: 'recent', observer: 'shared' },
      ]
      const ms = []
      for (let i = 0; i < 400; i++) {
        const q = queries[i % queries.length], t = performance.now()
        const rows = x.life.recall(q)
        ms.push(performance.now() - t)
        assert.equal(rows.length > 0, q.observer !== 'shared')
      }
      ms.sort((a, b) => a - b)
      assert.equal(calls, 0)
      result = { days, calendarInstants, settlementMs: x.settlementMs, readyMs, answerMs, calls,
        queries: ms.length, p95Ms: round(ms[379]), maxMs: round(ms.at(-1)), facts: hash(state),
        visits: state.outings.length, gapBytes: Buffer.byteLength(JSON.stringify(rows[0])) + 1 }
    } finally { x.close() }
    return { ...result, logBytes: await bytes(logs), extraLogBytes: await bytes(logs) - baseLog,
      indexBytes: await bytes(index), extraIndexBytes: await bytes(index) - baseIndex,
      nodePeakKiB: process.resourceUsage().maxRSS }
  } finally { globalThis.fetch = prior; await server.close() }
}

async function screen(days) {
  const book = await newBook()
  const clock = offset => writeFile(join(book.profile, 'clock.json'), JSON.stringify({ nowMs: start + day * offset, frozen: true, rate: 1 }))
  await clock(0)
  const initial = await openBook(book)
  await initial.close()
  await clock(days)
  const begin = performance.now()
  const win = await openBook(book)
  const readyMs = elapsed(begin)
  try {
    const { life } = await win.snapshot()
    assert.equal(life.settledUntilMs, start + days * day)
    assert.equal(life.interludes?.length ?? 0, days ? 1 : 0)
    assert.equal(!!life.story?.firstMeeting, !!days)
    return readyMs
  } finally { await win.close() }
}

if (process.argv[2] === '--disk') {
  console.log(JSON.stringify(await measure(Number(process.argv[3]))))
} else {
  await mkdir(dir, { recursive: true })
  const disk = [100, 365, 3650].map(days => JSON.parse(execFileSync(process.execPath,
    [fileURLToPath(import.meta.url), '--disk', String(days)], { encoding: 'utf8' })))
  console.log(disk)
  assert.equal(new Set(disk.map(r => r.facts)).size, 1)
  assert.equal(new Set(disk.map(r => r.calendarInstants)).size, 1)
  const pairs = []
  for (let i = 0; i < 5; i++) {
    const order = i % 2 ? [100, 0] : [0, 100]
    const values = {}
    for (const days of order) values[days] = await screen(days)
    pairs.push({ baselineMs: values[0], hundredMs: values[100], deltaMs: round(values[100] - values[0]) })
    console.log('warm pair', i + 1, pairs.at(-1))
  }
  const long = { yearMs: await screen(365), decadeMs: await screen(3650) }
  const medianExtraMs = median(pairs.map(p => p.deltaMs))
  await writeFile(join(dir, 'cost.json'), JSON.stringify({ disk, pairs, medianExtraMs, long }, null, 2) + '\n')
  assert.ok(disk.every(row => row.p95Ms <= 20))
  assert.ok(medianExtraMs <= 200, 'Extra first-screen time exceeds target: ' + medianExtraMs)
}
