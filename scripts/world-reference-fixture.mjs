// Seed only a freshly created, closed synthetic book. Appending a legacy
// life/state would reset its calendar and end an open walk before the first turn.
import assert from 'node:assert/strict'
import { appendFile, readFile } from 'node:fs/promises'
import { replayServer } from './world-book-replay.mjs'

export async function seedWorldReference(journal, scenario, { sameDayPlan = false } = {}) {
  const rows = (await readFile(journal, 'utf8')).trim().split('\n').map(JSON.parse)
  assert.equal(rows[0]?.type, 'session/header')
  const server = await replayServer()
  try {
    const { createLifeLedger } = await server.ssrLoadModule('/src/main/life/ledger.ts')
    const { normalizeLifeState } = await server.ssrLoadModule('/src/main/life/schema.ts')
    const ledger = createLifeLedger(rows[0])
    for (const row of rows) ledger.ingest(row)
    assert.ok(ledger.calendar && !ledger.restoring && !ledger.legacy, 'FRESH_CALENDAR_REQUIRED')
    const state = ledger.state
    assert.ok(!state.outings.length && !state.items.length, 'FRESH_BOOK_REQUIRED')
    const now = state.settledUntilMs
    // The normal-product replay runs on the wall clock. A plan from yesterday
    // expires on restart. Keep the same-day case on this calendar date even
    // just after midnight, preserving the order of departure, return and now.
    const midnight = Date.parse(state.dayKey + 'T00:00:00+08:00')
    const elapsed = scenario.elapsedMinutes * 60_000
    const unit = sameDayPlan && scenario.status === 'proposed' && now - elapsed < midnight
      ? Math.floor((now - midnight) / scenario.elapsedMinutes) : 60_000
    assert.ok(unit > 0, 'CLOCK_TOO_CLOSE_TO_MIDNIGHT')
    const start = now - scenario.elapsedMinutes * unit
    const outing = { id: 'synthetic-trip-' + scenario.id, place: 'coast', status: scenario.status, startsAtMs: start,
      returnsAtMs: start + 60 * unit, acquiredAtMs: start + 35 * unit, item: 'shell',
      settledAtMs: ['returned', 'cut_short', 'cancelled'].includes(scenario.status) ? now : null, offline: false }
    if (sameDayPlan && scenario.status === 'proposed') {
      assert.ok(start >= midnight)
      assert.equal(outing.returnsAtMs < now, scenario.elapsedMinutes > 60)
    }
    const away = scenario.status === 'away'
    const view = normalizeLifeState({ ...state, userSchedule: away ? 'auto' : 'work', locationId: away ? 'coast' : 'room',
      outings: [outing], items: scenario.hasItem ? [{ id: 'synthetic-shell', outingId: outing.id, dayKey: state.dayKey,
        place: 'coast', kind: 'shell', acquiredAtMs: outing.acquiredAtMs, display: 'desk' }] : [] })
    const delta = ledger.prepare(view)
    assert.ok(delta)
    const row = { ...delta, version: 1, seq: rows.at(-1).seq + 1, atMs: now }
    ledger.ingest(row)
    await appendFile(journal, JSON.stringify(row) + '\n')
    return outing
  } finally { await server.close() }
}

export function assertWorldTrip(state, outing) {
  assert.equal(state.life.outings.find(o => o.id === outing.id)?.status, outing.status, 'UNEXPECTED_OUTING_STATUS')
  if (outing.status === 'away') assert.equal(state.companion.locationId, 'lca.place.coast')
}
