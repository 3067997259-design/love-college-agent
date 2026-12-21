// Seed only a freshly created, closed synthetic book. Appending a legacy
// life/state would reset its calendar and end an open walk before the first turn.
import assert from 'node:assert/strict'
import { appendFile, readFile } from 'node:fs/promises'
import { replayServer } from './world-book-replay.mjs'

export async function seedWorldReference(journal, scenario) {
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
    const now = state.settledUntilMs, start = now - scenario.elapsedMinutes * 60_000
    const outing = { id: 'synthetic-trip-' + scenario.id, place: 'coast', status: scenario.status, startsAtMs: start,
      returnsAtMs: start + 3600_000, acquiredAtMs: start + 2100_000, item: 'shell',
      settledAtMs: ['returned', 'cut_short', 'cancelled'].includes(scenario.status) ? now : null, offline: false }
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
