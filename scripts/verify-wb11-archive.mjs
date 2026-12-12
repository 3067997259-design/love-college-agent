// Read-only verification of frozen WB11 production inputs and derived provenance.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'

const repo = resolve(import.meta.dirname, '..'), art = join(repo, 'art', 'retouch', '2026-11-10-bookstore-wb11')
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const canonical = value => JSON.stringify(value, (_, item) => item && typeof item === 'object' && !Array.isArray(item)
  ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) : item)
const read = path => {
  const actual = realpathSync(path), rel = relative(art, actual)
  assert.ok(rel && !rel.startsWith('..' + sep) && rel !== '..' && !resolve(actual).toLowerCase().includes(sep + 'secrets' + sep))
  assert.ok(actual.toLowerCase().startsWith(art.toLowerCase() + sep))
  return readFileSync(actual)
}
const inputPath = 'docs/research/evidence/world-wb11-final-20261110.json'
const sourceBytes = readFileSync(join(repo, inputPath)), source = JSON.parse(sourceBytes)
const approvals = [], compositions = []; let issuedCount = 0, returnedCount = 0, normalizedCount = 0
for (const ledger of source.ledgers) {
  for (const key of ['manifest', 'approval', 'journal']) {
    const ref = ledger[key], bytes = read(join(repo, ref.path))
    assert.equal(bytes.length, ref.bytes); assert.equal(sha(bytes), ref.sha256)
  }
  const root = dirname(join(repo, ledger.journal.path)), approval = JSON.parse(read(join(repo, ledger.approval.path)))
  assert.equal(approval.manifestHash, ledger.manifestHash)
  approvals.push({ batch: ledger.batch, source: ledger.approval, ...approval })
  const inputs = new Map(), images = new Map(); let previous = '0'.repeat(64), sequence = 0
  const blob = hash => { const bytes = read(join(root, 'blobs', hash)); assert.equal(sha(bytes), hash); return bytes }
  for (const line of read(join(repo, ledger.journal.path)).toString('utf8').trimEnd().split('\n')) {
    const row = JSON.parse(line), { sha256, ...body } = row
    assert.equal(body.sequence, ++sequence); assert.equal(body.previous, previous); assert.equal(sha(Buffer.from(canonical(body))), sha256); previous = sha256
    const event = row.data
    if (event.kind === 'issued') { inputs.set(event.requestId, event.inputs); issuedCount++; for (const ref of event.inputs) assert.equal(blob(ref.sha256).length, ref.bytes) }
    if (event.kind === 'result' && event.result.state === 'succeeded') { images.set(event.requestId, event.result.outputHash); returnedCount++; assert.equal(blob(event.result.outputHash).length, event.result.bytes) }
    if (event.kind === 'derived') {
      assert.equal(images.get(event.requestId), event.sourceHash)
      const recipe = JSON.parse(blob(event.recipeHash)), report = JSON.parse(blob(event.reportHash))
      assert.equal(report.recipeHash, event.recipeHash); assert.equal(blob(event.imageHash).length, event.bytes)
      if (recipe.kind === 'compose') {
        const refs = inputs.get(event.requestId)
        assert.equal(recipe.base.sha256, refs.find(ref => ref.role === 'edit-target')?.sha256)
        assert.equal(recipe.mask.sha256, refs.find(ref => ref.role === 'mask')?.sha256)
        assert.equal(recipe.edited.sha256, event.sourceHash)
        assert.equal(report.compositeOutside.changedPixels, 0); assert.equal(report.compositeOutside.maxChannelDifference, 0)
        compositions.push({ batch: ledger.batch, requestId: event.requestId, recipeHash: event.recipeHash, requestInputsMatch: true })
      } else { assert.equal(recipe.kind, 'normalize-icon'); normalizedCount++ }
      images.set(event.requestId, event.imageHash)
    }
  }
}
assert.equal(approvals.length, 7); assert.equal(issuedCount, 16); assert.equal(returnedCount, 15); assert.equal(compositions.length, 10); assert.equal(normalizedCount, 2)
const evidence = { version: 1, source: { path: inputPath, sha256: sha(sourceBytes) }, ledgers: approvals.length, issuedCount, returnedCount,
  unknownCount: issuedCount - returnedCount, normalizedCount, compositions, approvals,
  scope: 'Existing bytes and stored pixel reports only; no generation, retouch, fresh visual judgment or adoption.', externalCalls: 0, runtimeWrites: 0 }
if (process.argv.includes('--write-evidence')) writeFileSync(join(repo, 'docs/research/evidence/world-review-art-20261111.json'), JSON.stringify(evidence, null, 2) + '\n')
console.log(JSON.stringify({ ledgers: approvals.length, issuedCount, returnedCount, compositions: compositions.length, normalizedCount, mismatches: 0, externalCalls: 0 }))
