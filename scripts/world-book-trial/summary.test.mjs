import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, link, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { summarize } from './summary.mjs'

async function fixture(t) {
  const book = await mkdtemp(join(tmpdir(), 'lca-trial-test-'))
  t.after(() => rm(book, { recursive: true, force: true }))
  const owner = join(book, 'journals', 'a'.repeat(64))
  const usage = join(book, 'runtime-resources', 'usage.jsonl')
  await mkdir(owner, { recursive: true })
  await mkdir(join(book, 'runtime-resources'))
  const atMs = Date.parse('2026-12-14T04:00:00+08:00')
  const rows = events => events.map((e, i) => JSON.stringify({ version: 1, seq: i + 1, atMs, ...e })).join('\n') + '\n'
  await writeFile(usage, rows([{ kind: 'header' }]))
  return { book, owner, usage, atMs, rows }
}

test('summarizes only counts, preserves 04:00 boundary and separates completed and aborted turns', async t => {
  const { book, owner, usage, atMs, rows } = await fixture(t)
  const secret = 'synthetic-private-fragment'
  await writeFile(join(owner, '2026-12-13.jsonl'), rows([
    { type: 'turn/start', atMs: atMs - 2000, trigger: 'user', turnId: secret },
    { type: 'user/message', text: secret, atMs: atMs - 1000 },
  ]))
  await writeFile(join(owner, '2026-12-14.jsonl'), rows([
    { type: 'turn/end', reason: 'completed', turnId: secret },
    { type: 'turn/start', trigger: 'user', turnId: 'B' },
    { type: 'turn/end', reason: 'aborted', turnId: 'B' },
    { type: 'turn/start', trigger: 'autonomous', turnId: 'C' },
    { type: 'turn/end', reason: 'completed', turnId: 'C' },
    { type: 'life/delta', calendar: { kind: 'gap' } },
    { type: 'life/delta', calendar: { kind: 'restore' } },
    { type: 'memory/operation', status: 'failed' },
    { type: 'model/attempt', status: 'retry' },
  ]))
  await writeFile(usage, rows([
    { kind: 'model', atMs: atMs - 1, bucket: 'work', units: 123 },
    { kind: 'model', bucket: 'autonomous', units: 456 },
  ]))
  await writeFile(join(owner, 'ignored.jsonl'), 'invalid')
  const days = await summarize(book)
  assert.ok(!JSON.stringify(days).includes(secret))
  assert.equal(days.length, 2)
  const [first, second] = days
  assert.equal(first.workUnits, 123)
  assert.equal(first.medianCompletedMs, 2000)
  assert.equal(second.autonomousUnits, 456)
  assert.equal(second.userTurns, 1)
  assert.equal(second.completedTurns, 0)
  assert.equal(second.abortedTurns, 1)
  assert.equal(second.medianCompletedMs, null)
  assert.equal(second.gapSettlements, 1)
  assert.equal(second.retries, 1)
  assert.equal(second.memoryFailures, 1)
})

test('does not invent an empty result for incomplete input or follow a linked log', async t => {
  const { book, usage, owner } = await fixture(t)
  assert.deepEqual(await summarize(book), [])
  const page = join(owner, '2026-12-14.jsonl')
  await link(usage, page)
  await assert.rejects(summarize(book))
  await rm(page)
  await writeFile(page, '{"type":')
  await assert.rejects(summarize(book))
})

test('counts each joint segment and observation only once across repeated deltas and calendar pages', async t => {
  const { book, owner, rows } = await fixture(t)
  const delta = (...attendance) => ({ type: 'life/delta', patch: { outings: [{ id: 'private-trip', attendance }] } })
  const first = { actorId: 'user', arrival: 'departure', end: null, witnessedIds: ['private-detail'] }
  const left = { ...first, end: 'leave' }
  const second = { actorId: 'user', arrival: 'join', end: null, witnessedIds: [] }
  await writeFile(join(owner, '2026-12-13.jsonl'), rows([delta(first), delta(first), delta(left)]))
  const returned = { ...second, end: 'return', witnessedIds: ['private-event'] }
  await writeFile(join(owner, '2026-12-14.jsonl'), rows([
    delta(left, second), delta(left, returned), delta(left, returned),
    delta(left, returned, { ...second, actorId: 'person:other', end: 'return' }),
  ]))
  const days = await summarize(book)
  assert.doesNotMatch(JSON.stringify(days), /private-|other-person/)
  assert.deepEqual(days.map(d => [d.jointStarts, d.joins, d.leaves, d.jointReturns, d.jointObservations]), [
    [1, 0, 1, 0, 1], [0, 1, 0, 1, 1],
  ])
})
