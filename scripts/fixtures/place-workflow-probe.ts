import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { batchStatus, canonical, checkAdoption, digest, exportCandidate, initializeBatch, recordDerived, recordHumanReview, runSingle, type ProductionManifest } from '../../art/tools/place-workflow-core'

const root = process.argv[2], inputRoot = join(root, 'inputs')
const file = (path: string) => { const bytes = readFileSync(join(inputRoot, path)); return { path, sha256: digest(bytes), bytes: bytes.length, origin: 'programmatic-geometric-fixture', license: 'test-only', permissionRef: 'WB10-local-fixtures' } }
const policy = { version: '1.0.0', depictsCharacter: true, expectedRibbonScreenSide: 'right' as const, expectedFacing: 'front' as const, bookRequired: false }
const manifest: ProductionManifest = { version: 1, id: 'fixture', mode: 'fixture', layout: file('layout.json'), currency: 'USD', maxCalls: 1, maxCostMicros: 0,
  failureCounts: true, unknownCounts: true, stopOnFailure: true, retry: 'never', requests: [{ id: 'one', kind: 'image', provider: 'local-stub', requestedModel: null,
    prompt: file('prompt.txt'), brief: file('brief.json'), reviewPolicy: policy, reserveMicros: 0,
    inputs: [{ role: 'edit-target', source: { kind: 'file', file: file('day.png') } }, { role: 'mask', source: { kind: 'file', file: file('mask.png') } }],
    parameters: { width: 320, height: 180, format: 'png', quality: 'default', transparent: true } }] }
const batch = initializeBatch(root, inputRoot, manifest, { manifestHash: digest(canonical(manifest)), reference: 'synthetic-authorization-only', reviewerAlias: 'fixture', atMs: 1 })
let calls = 0
await runSingle(batch.root, 'one', async () => { calls++; return { state: 'succeeded', output: readFileSync(join(inputRoot, 'edited.png')),
  receipt: { reportedModel: null, providerRequestId: null, usage: { inputTokens: null, outputTokens: null, costMicros: null }, evidenceRef: 'local-fixture-only' } } })
assert.equal(calls, 1)
const recipe = readFileSync(join(inputRoot, 'compose.json')), report = readFileSync(join(root, 'composite/report.json')), output = readFileSync(join(root, 'composite/composite.png'))
recordDerived(batch.root, 'one', recipe, report, output)
const imageHash = digest(output)
recordHumanReview(batch.root, 'one', { schemaVersion: 1, id: 'labeled-fixture', imageHash, atMs: 2, observer: { kind: 'human', alias: 'fixture' }, visiblePeople: 1,
  identity: 'consistent', adultAppearance: 'adult', ribbonScreenSide: 'right', facing: 'front', bookOrientation: 'not-visible', hands: 'coherent', perspective: 'coherent',
  light: 'consistent', readableText: 'absent', notes: ['Synthetic labeled record only. Does not test recognition or represent a human adoption.'] }, 'fixture-not-a-real-review')
const check = checkAdoption(batch.root, 'one', { schemaVersion: 1, id: 'fixture-decision', imageHash, briefHash: manifest.requests[0].brief.sha256,
  layoutHash: manifest.layout.sha256, decision: 'adopt', reviewerAlias: 'fixture', observationIds: ['labeled-fixture'], atMs: 3 }, policy)
assert.equal(check.mode, 'fixture'); assert.equal(check.candidateOnly, true)
assert.throws(() => checkAdoption(batch.root, 'one', { ...check.decision, imageHash: digest(readFileSync(join(inputRoot, 'edited.png'))) }, policy), /ADOPTION_HASH/)
exportCandidate(batch.root, 'one', join(root, 'exported-candidate.png'))
assert.equal(digest(readFileSync(join(root, 'exported-candidate.png'))), imageHash)
await assert.rejects(() => runSingle(batch.root, 'one', async () => { throw new Error('must never call') }), /REPLAY/)
writeFileSync(join(root, 'ledger-checks.json'), JSON.stringify({ status: batchStatus(batch.root), generatedFixtureCalls: calls, externalCalls: 0,
  derivedHash: imageHash, originalHash: file('edited.png').sha256, actualHumanAdoptions: 0, runtimeWrites: 0 }, null, 2))
console.log('Archive, derived image provenance, hash-bound review and replay checks passed (local fixtures only).')
const raceManifest = { ...manifest, id: 'race', requests: [manifest.requests[0], { ...manifest.requests[0], id: 'two' }] }
initializeBatch(root, inputRoot, raceManifest, { manifestHash: digest(canonical(raceManifest)), reference: 'concurrent-fixture-only', reviewerAlias: 'fixture', atMs: 1 })
