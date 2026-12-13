// Run from the checkout root with Node 24 and the locked dependencies.
// This counts synthetic UTF-8 JSONL bytes in memory. It never opens a profile.
import assert from 'node:assert/strict'
import { deflateRawSync } from 'node:zlib'
import { createServer } from 'vite'

const server = await createServer({
  configFile: false, appType: 'custom', logLevel: 'error',
  server: { middlewareMode: true, watch: null, hmr: false, ws: false },
  optimizeDeps: { noDiscovery: true, include: [] },
})
try {
  const { createManualClock } = await server.ssrLoadModule('/src/main/clock/index.ts')
  const { createScheduler } = await server.ssrLoadModule('/src/main/scheduler/index.ts')
  const { createLife } = await server.ssrLoadModule('/src/main/life/service.ts')
  const { inputSchema } = await server.ssrLoadModule('/src/main/journal/schema.ts')
  const { MAX_UNPACKED_BYTES } = await server.ssrLoadModule('/src/main/backup/schema.ts')
  const clock = createManualClock(Date.parse('2026-01-01T08:00:00+08:00'))
  const scheduler = createScheduler(clock)
  const scope = { userId: 'world-capacity-fixture', characterId: 'taozi', sessionId: 'synthetic' }
  const totals = { states: 0, stateBytes: 0, checkpoints: 0, checkpointBytes: 0,
    dailyDeflateBytes: 0, deltaBytes: 0, trips: 0 }
  let seq, lines, firstOver, life

  // Sizing experiment only. Compare keyed rows, retaining full changed rows.
  // Eviction means leaving the view. The earlier log is never deleted.
  const tables = ['outings', 'decisions', 'items']
  const previous = Object.fromEntries(tables.map(key => [key, new Map()]))
  function countDelta({ view, ...frame }) {
    const head = { ...view }, changes = {}
    for (const key of tables) {
      delete head[key]
      if (!view[key]) continue
      const before = previous[key]
      const now = new Map(view[key].map(row => [row.id, JSON.stringify(row)]))
      const put = view[key].filter(row => before.get(row.id) !== now.get(row.id))
      const evict = [...before.keys()].filter(id => !now.has(id))
      if (put.length || evict.length) changes[key] = { put, evict }
      for (const id of evict) before.delete(id)
      for (const row of put) before.set(row.id, JSON.stringify(row))
      assert.deepEqual([...before], [...now])
    }
    totals.deltaBytes += Buffer.byteLength(JSON.stringify({ ...frame, type: 'probe/delta', head, changes }) + '\n')
  }

  // The live ledger reads the committed timestamp back after a checkpoint.
  // Keep only the last actual row for this streaming size measurement.
  let lastRow
  const store = {
    scope, records: () => lastRow ? [lastRow] : [],
    projection: () => ({ lightsOut: false, sleeping: false, mode: 'rest', pomodoro: { status: 'idle' } }),
    append(input) {
      const row = { ...inputSchema.parse(input), version: 1, seq: ++seq, atMs: clock.nowMs() }
      lastRow = row
      const line = JSON.stringify(row) + '\n'
      lines.push(line)
      if (row.type === 'life/state' || row.type === 'life/delta') {
        totals.states++
        totals.stateBytes += Buffer.byteLength(line)
        if (row.type === 'life/state') countDelta(row)
        else totals.actualDeltaBytes = (totals.actualDeltaBytes ?? 0) + Buffer.byteLength(line)
      } else {
        assert.equal(row.type, 'life/checkpoint')
        totals.checkpoints++
        totals.checkpointBytes += Buffer.byteLength(line)
      }
    },
  }
  for (let day = 1; day <= 365; day++) {
    seq = 1 // Position of the omitted session header.
    lines = []
    if (!life) {
      life = createLife({ clock, scheduler, store, working: () => false, changed() {}, emit() {} })
      scheduler.cancel('life.settle')
    } else {
      clock.advanceBy((24 * 60 - 479) * 60000)
      life.reconcile()
    }
    for (let minute = 1; minute < 480; minute++) {
      clock.advanceBy(60000)
      life.reconcile()
    }
    const last = life.view().outings.at(-1)
    assert.ok(last?.status === 'returned' && last.startsAtMs >= clock.nowMs() - 479 * 60000)
    totals.trips++
    const bytes = Buffer.from(lines.join(''))
    totals.dailyDeflateBytes += deflateRawSync(bytes, { level: 6 }).length
    if (!firstOver && totals.stateBytes + totals.checkpointBytes > MAX_UNPACKED_BYTES) firstOver = day
    if ([1, 30, 100, 180, 365].includes(day) || day === firstOver)
      console.log(JSON.stringify({ day, ...totals, dayBytes: bytes.length, firstOver }))
  }
  assert.equal(totals.trips, 365)
  if (totals.actualDeltaBytes) assert.ok(totals.stateBytes + totals.checkpointBytes < 20 * 1024 * 1024)
  scheduler.dispose()
} finally {
  await server.close()
}
