// Pin deterministic outputs separately from process timings. Keep the
// original failing distribution available as a control on the offline path.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'

const results = 'test-results/world-book/13/'
const evidence = 'docs/research/evidence/world-book-13/'
const read = path => readFile(path, 'utf8')
const lines = async path => (await read(path)).trim().split('\n').map(JSON.parse)
const object = async path => JSON.parse(await read(path))
const digest = obj => createHash('sha256').update(JSON.stringify(obj)).digest('hex')

const matrix = await object(results + 'compare.json')
assert.equal(matrix.comparisons.length, 25)
assert.equal(digest(matrix), 'b789e07cc5f0abb8758f760e8cd70d5c825be7a64332e07610219eba3b5ad8ae')
const before = await lines(evidence + 'before.jsonl')
assert.equal(digest(before), (await object(evidence + 'before.json')).sampleHash)
const rare = new Set()
for (const label of ['holdout', 'confirm']) {
  const rows = await lines(results + label + '.jsonl')
  const report = await object(results + label + '.json')
  assert.equal(report.namespace, 'world-book-' + label + '-13')
  assert.equal(rows.length, 1000)
  assert.equal(digest(rows), report.sampleHash)
  assert.equal(report.sampleHash, (await object(evidence + label + '.json')).sampleHash)
  for (const [index, row] of rows.entries()) {
    assert.equal(row.index, index)
    assert.equal(row.start, report.starts[index % 5])
    assert.equal(row.digests[2], row.digests[3], 'split mismatch at ' + index)
    assert.ok(row.sameThread, 'story drift at ' + index)
    if (label === 'holdout') {
      assert.equal(row.now, before[index].now)
      assert.equal(row.digests[2], before[index].digests[2], 'changed offline control at ' + index)
    }
  }
  for (const pair of Object.values(report.comparisons)) {
    for (const [metric, value] of Object.entries(pair)) {
      if (value.rare) rare.add(metric)
      else assert.ok(value.equivalent, metric)
    }
  }
}
assert.deepEqual([...rare], ['friendship'])
const choices = await object('test-results/world-book/11/report.json')
assert.equal(choices.restores, 2)
assert.ok(choices.choices.some(c => c.finding?.includes('速写簿')))
const annual = await object('test-results/world-book/06/report.json')
assert.equal(new Set(annual.runs.map(s => s.stateHash)).size, 1)
assert.equal(annual.annual.identicalClosedPages, 364)
assert.ok(annual.annual.secondRestart && annual.annual.lifeBytes < 20 * 1024 * 1024)
assert.ok(annual.annual.query.p95Ms <= 20 && annual.annual.restoredQuery.p95Ms <= 20)
assert.ok((await object(results + 'delivery.json')).sharedAfterRestart)
console.log('Verified 25 controls and 2000 paired histories. Friendship is reachable, rate equivalence unproven.')
