import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { batchStatus, beginRequest, canonical, checkAdoption, digest, finishRequest, haltBatch, initializeBatch, productionManifestSchema, recordDerived, recordHumanReview, runSingle, safePath, type ProductionManifest } from '../../art/tools/place-workflow-core'
import type { SceneObservation } from '../../src/shared/world-scenes'
import { placeBlueprintSchema } from '../../art/tools/place-blueprint'

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg==', 'base64')
const receipt = { reportedModel: null, providerRequestId: null, usage: { inputTokens: null, outputTokens: null, costMicros: null }, evidenceRef: 'local-stub-only' }
const policy = { version: '1.0.0', depictsCharacter: true, expectedRibbonScreenSide: 'right' as const, expectedFacing: 'front' as const, bookRequired: false }
function fixture(patch: Partial<ProductionManifest> = {}, approved = true, icon = false) {
  const parent = mkdtempSync(join(tmpdir(), 'lca-art-ledger-')), input = join(parent, 'inputs'); mkdirSync(input)
  const put = (path: string, data: string | Buffer) => {
    const bytes = Buffer.from(data); writeFileSync(join(input, path), bytes)
    return { path, sha256: digest(bytes), bytes: bytes.length, origin: 'authored-local-fixture', license: 'test-only', permissionRef: 'WB10-offline' }
  }
  const location = { worldId: 'local', placeId: 'lca.place.bookstore', packId: 'lca.place.bookstore', packVersion: '1.1.0', layoutId: 'main', layoutVersion: '1.0.0' }
  const rect = { x: 0, y: 0, width: 1, height: 1 }
  const layout = put('layout.json', canonical({ schemaVersion: 1, location, canvas: { width: 1, height: 1 }, camera: { id: 'wide', frame: 'wide', angle: 'front', elevation: 'eye-level' },
    anchors: [{ id: 'face', role: 'character', region: rect }], protectedRegions: [], layers: [{ id: 'base', order: 0, occludes: [] }], detailSlots: [],
    views: ['book', 'mini', 'history'].map(id => ({ id, crop: rect, width: 1, height: 1, fit: 'contain', safeAnchorIds: ['face'] })),
    backgrounds: ['day', 'evening', 'night'].map(daypart => ({ id: daypart, daypart, asset: { kind: 'builtin', id: 'lca.fixture.board', sha256: digest(png) }, lighting: daypart === 'night' ? 'baked-night' : 'ambient', depictsCharacter: !icon })) }))
  const brief = put('brief.json', canonical({ schemaVersion: 1, kind: 'place-board', location, layoutHash: layout.sha256, promptVersion: '1.0.0', backgroundId: 'day', daypart: 'day', worldEffect: 'none', variants: [] }))
  const reference = put('base.png', png), prompt = put('prompt.txt', 'LOCAL SYNTHETIC FIXTURE. No external service.')
  const manifest: ProductionManifest = { version: 1, id: 'fixture', mode: 'fixture', layout, currency: 'USD', maxCalls: 2, maxCostMicros: 200,
    failureCounts: true, unknownCounts: true, stopOnFailure: true, retry: 'never', requests: ['one', 'two'].map(id => ({ id, kind: 'image', provider: 'local-stub', requestedModel: 'requested-only',
      prompt, brief, reviewPolicy: icon ? { ...policy, depictsCharacter: false, expectedRibbonScreenSide: 'not-visible' } : policy, reserveMicros: 100, inputs: [{ role: 'identity', source: { kind: 'file', file: reference } }], parameters: { width: 1, height: 1, format: 'png', quality: 'default', transparent: icon } })), ...patch }
  const approval = approved ? { manifestHash: digest(canonical(manifest)), reference: 'synthetic-authorization', reviewerAlias: 'fixture', atMs: 1 } : null
  const prepared = initializeBatch(parent, input, manifest, approval)
  return { ...prepared, manifest, input, put }
}
const success = () => Promise.resolve({ state: 'succeeded' as const, output: png, receipt })
function human(imageHash: string): SceneObservation {
  return { schemaVersion: 1, id: 'human-one', imageHash, atMs: 2, observer: { kind: 'human', alias: 'fixture' }, visiblePeople: 1,
    identity: 'consistent', adultAppearance: 'adult', ribbonScreenSide: 'right', facing: 'front', bookOrientation: 'not-visible', hands: 'coherent', perspective: 'coherent', light: 'consistent', readableText: 'absent', notes: ['synthetic fixture only'] }
}

describe('maintainer place production ledger', () => {
  it('binds composition to this issued request even when other bases and masks are in the archive', async () => {
    const source = fixture(), manifest = structuredClone(source.manifest)
    manifest.id = 'request-bound-composition'
    const own = source.put('mask.fixture', 'own-mask'), foreign = source.put('foreign.fixture', 'other-allowed-input')
    manifest.requests[0].inputs = [{ ...manifest.requests[0].inputs[0], role: 'edit-target' }, { role: 'mask', source: { kind: 'file', file: own } }]
    manifest.requests[1].inputs = [{ role: 'edit-target', source: { kind: 'file', file: foreign } }, { role: 'mask', source: { kind: 'file', file: foreign } }]
    const { root } = initializeBatch(join(source.root, '..'), source.input, manifest, { manifestHash: digest(canonical(manifest)), reference: 'synthetic-scope', reviewerAlias: 'fixture', atMs: 1 })
    await runSingle(root, 'one', success)
    const derive = (base: string, mask: string) => {
      const recipe = Buffer.from(canonical({ kind: 'compose', layout: { sha256: manifest.layout.sha256 }, base: { sha256: base }, edited: { sha256: digest(png) }, mask: { sha256: mask } }))
      const report = Buffer.from(canonical({ version: 1, kind: 'compose', candidateOnly: true, recipeHash: digest(recipe), layoutHash: manifest.layout.sha256,
        outputs: [{ path: 'composite.png', sha256: digest(png), bytes: png.length }], compositeOutside: { changedPixels: 0, maxChannelDifference: 0 } }))
      return recordDerived(root, 'one', recipe, report, png)
    }
    expect(() => derive(foreign.sha256, own.sha256)).toThrow('DERIVATION_HASH')
    expect(() => derive(digest(png), foreign.sha256)).toThrow('DERIVATION_HASH')
    expect(() => derive(digest(png), own.sha256)).not.toThrow()
  })
  it('preserves declared icon size deviations but rejects board deviations and adoption before normalization', async () => {
    for (const icon of [false, true]) {
      const source = fixture({}, true, icon), manifest = structuredClone(source.manifest); manifest.id = 'size-deviation'
      manifest.requests[0].parameters.width = 2
      const { root } = initializeBatch(join(source.root, '..'), source.input, manifest,
        { manifestHash: digest(canonical(manifest)), reference: 'local-size-fixture', reviewerAlias: 'fixture', atMs: 1 })
      const issued = beginRequest(root, 'one')
      expect(() => finishRequest(root, 'one', issued.ticket, { state: 'succeeded', output: png, receipt })).toThrow('IMAGE_HEADER')
      if (!icon) {
        expect(() => finishRequest(root, 'one', issued.ticket, { state: 'succeeded', output: png, receipt, canvasNormalization: 'contain-transparent-icon' })).toThrow('IMAGE_HEADER')
        continue
      }
      finishRequest(root, 'one', issued.ticket, { state: 'succeeded', output: png, receipt, canvasNormalization: 'contain-transparent-icon' })
      const row = JSON.parse(readFileSync(join(root, 'journal.jsonl'), 'utf8').trim().split('\n').at(-1)!)
      expect(row.data.result).toMatchObject({ outputHash: digest(png), canvasDeviation: { width: 1, height: 1, normalization: 'contain-transparent-icon' } })
      expect(readFileSync(join(root, 'blobs', digest(png)))).toEqual(png)
      recordHumanReview(root, 'one', human(digest(png)), 'synthetic-size-review')
      expect(() => checkAdoption(root, 'one', { schemaVersion: 1, id: 'decision', imageHash: digest(png), briefHash: manifest.requests[0].brief.sha256,
        layoutHash: manifest.layout.sha256, decision: 'adopt', reviewerAlias: 'fixture', observationIds: ['human-one'], atMs: 3 }, manifest.requests[0].reviewPolicy)).toThrow('ADOPTION_CANVAS')
    }
  })
  it('durably halts after a successful response fails visual review, including untouched dependent batches', async () => {
    const { root } = fixture(); await runSingle(root, 'one', success)
    expect(haltBatch(root, 'visual-review', 'layout mismatch')).toMatchObject({ calls: 1, halted: true })
    expect(batchStatus(root).requests[0].state).toBe('succeeded')
    await expect(runSingle(root, 'two', success)).rejects.toThrow('HALTED')
    const dependent = fixture(); haltBatch(dependent.root, 'operator-stop', 'same D3 group stopped')
    await expect(runSingle(dependent.root, 'one', success)).rejects.toThrow('HALTED')
    expect(batchStatus(dependent.root).calls).toBe(0)
  })
  it('sends zero calls without exact approval or sufficient call/money allowance', async () => {
    let sent = 0; const send = () => { sent++; return success() }
    for (const data of [fixture({}, false), fixture({ maxCalls: 0 }), fixture({ maxCostMicros: 99 })]) await expect(runSingle(data.root, 'one', send)).rejects.toThrow()
    const { root } = fixture(); const approval = JSON.parse(readFileSync(join(root, 'approval.json'), 'utf8')); approval.manifestHash = '0'.repeat(64); writeFileSync(join(root, 'approval.json'), JSON.stringify(approval))
    await expect(runSingle(root, 'one', send)).rejects.toThrow('APPROVAL_HASH'); expect(sent).toBe(0)
  })
  it('archives immutable inputs and refuses archive mutation before sending', async () => {
    const { root, manifest, input } = fixture(); writeFileSync(join(input, 'prompt.txt'), 'original input later edited')
    expect(beginRequest(root, 'one').prompt).toContain('LOCAL SYNTHETIC FIXTURE')
    const other = fixture(); writeFileSync(join(other.root, 'blobs', manifest.requests[0].prompt.sha256), 'tampered')
    let sent = 0; await expect(runSingle(other.root, 'one', () => { sent++; return success() })).rejects.toThrow('ARCHIVE_HASH'); expect(sent).toBe(0)
  })
  it('serializes simultaneous attempts and never replays an already issued request', async () => {
    const { root } = fixture({ maxCalls: 1 }); let sent = 0
    const result = await Promise.allSettled(['one', 'two'].map(id => runSingle(root, id, () => { sent++; return success() })))
    expect(result.filter(row => row.status === 'fulfilled')).toHaveLength(1); expect(sent).toBe(1)
    await expect(runSingle(root, 'one', success)).rejects.toThrow('REPLAY')
    expect(batchStatus(root).committedMicros).toBe(100)
  })
  it('retains reservations and stops after failure, unknown or process death before receipt', async () => {
    for (const kind of ['failure', 'throw', 'crash']) {
      const { root } = fixture()
      if (kind === 'crash') beginRequest(root, 'one')
      else await runSingle(root, 'one', kind === 'throw' ? async () => { throw new Error('never archive provider error bodies') } : async () => ({ state: 'failed', reason: 'provider-failed', receipt: null }))
      expect(batchStatus(root)).toMatchObject({ calls: 1, committedMicros: 100, halted: true })
      await expect(runSingle(root, 'two', success)).rejects.toThrow('HALTED')
      await expect(runSingle(root, 'one', success)).rejects.toThrow('REPLAY')
    }
  })
  it('reconciles only the exact unresolved ticket, preserves unreported model/usage and fails closed on a torn journal', () => {
    const { root } = fixture(), prepared = beginRequest(root, 'one')
    expect(() => finishRequest(root, 'one', 'bad-ticket', { state: 'succeeded', output: png, receipt })).toThrow()
    finishRequest(root, 'one', prepared.ticket, { state: 'succeeded', output: png, receipt })
    expect(readFileSync(join(root, 'journal.jsonl'), 'utf8')).toContain('"reportedModel":null')
    expect(() => finishRequest(root, 'one', prepared.ticket, { state: 'succeeded', output: png, receipt })).toThrow('RESULT_IDENTITY')
    const journal = readFileSync(join(root, 'journal.jsonl'), 'utf8'); writeFileSync(join(root, 'journal.jsonl'), journal.slice(0, -1))
    expect(() => batchStatus(root)).toThrow('TORN_JOURNAL')
  })
  it('requires provenance, exact human review and fixed policy; uncertainty never adopts', async () => {
    const { root, manifest } = fixture(); await runSingle(root, 'one', success)
    const row = human(digest(png)), decision = { schemaVersion: 1, id: 'decision', imageHash: row.imageHash, briefHash: manifest.requests[0].brief.sha256,
      layoutHash: manifest.layout.sha256, decision: 'adopt', reviewerAlias: 'fixture', observationIds: [row.id], atMs: 3 }
    expect(() => checkAdoption(root, 'one', decision, policy)).toThrow('ADOPTION_REVIEW')
    expect(() => recordHumanReview(root, 'one', { ...row, observer: { kind: 'model', model: 'fake', requestId: 'fake' } }, 'fake')).toThrow('HUMAN_REVIEW')
    recordHumanReview(root, 'one', row, 'local-labeled-fixture')
    expect(checkAdoption(root, 'one', decision, policy)).toMatchObject({ candidateOnly: true, mode: 'fixture' })
    expect(() => checkAdoption(root, 'one', { ...decision, imageHash: '0'.repeat(64) }, policy)).toThrow('ADOPTION_HASH')
    expect(() => checkAdoption(root, 'one', decision, { ...policy, depictsCharacter: false, expectedRibbonScreenSide: 'not-visible' })).toThrow('REVIEW_POLICY_CHANGED')
    recordHumanReview(root, 'one', { ...row, id: 'uncertain', ribbonScreenSide: 'uncertain' }, 'manual-uncertainty')
    expect(() => checkAdoption(root, 'one', { ...decision, observationIds: ['uncertain'] }, policy)).toThrow('ADOPTION_UNCERTAIN')
    const bad = structuredClone(manifest); delete (bad.requests[0].prompt as Partial<typeof bad.requests[0]['prompt']>).license
    expect(productionManifestSchema.safeParse(bad).success).toBe(false)
    writeFileSync(join(root, 'blobs', manifest.requests[0].prompt.sha256), 'tampered')
    expect(() => checkAdoption(root, 'one', decision, policy)).toThrow('ARCHIVE_HASH')
  })
  it('rejects paths, stale lock takeover, unexpected metadata, wrong output shape and unapproved forward dependencies', async () => {
    const { root, manifest } = fixture()
    for (const name of ['../other', '/absolute', 'C:/secret', 'image.png:secret', 'a/../b', 'a\\b']) expect(() => safePath(root, name)).toThrow()
    writeFileSync(join(root, 'writer.lock'), 'preserve'); expect(() => beginRequest(root, 'one')).toThrow()
    const bad = structuredClone(manifest); bad.requests[0].inputs = [{ role: 'edit-target', source: { kind: 'result', requestId: 'two' } }]
    expect(productionManifestSchema.safeParse(bad).success).toBe(false)
    const other = fixture(); await expect(runSingle(other.root, 'one', async () => ({ state: 'succeeded', output: Buffer.from('not an image'), receipt }))).rejects.toThrow('IMAGE_HEADER')
    expect(batchStatus(other.root).halted).toBe(true)
    const third = fixture(); await expect(runSingle(third.root, 'one', async () => ({ state: 'succeeded', output: png, receipt: { ...receipt, secret: 'not logged' } }))).rejects.toThrow()
    expect(readFileSync(join(third.root, 'journal.jsonl'), 'utf8')).not.toContain('not logged')
  })
  it('resolves only declared prior image results and bills unexpected higher reported usage conservatively', async () => {
    const first = fixture(), manifest = structuredClone(first.manifest); manifest.id = 'dependencies'
    manifest.requests[1].inputs = [{ role: 'edit-target', source: { kind: 'result', requestId: 'one' } }]
    const { root } = initializeBatch(join(first.root, '..'), first.input, manifest, { manifestHash: digest(canonical(manifest)), reference: 'fixture', reviewerAlias: 'fixture', atMs: 1 })
    expect(() => beginRequest(root, 'two')).toThrow('DEPENDENCY')
    await runSingle(root, 'one', async () => ({ state: 'succeeded', output: png, receipt: { ...receipt, usage: { ...receipt.usage, costMicros: 150 } } }))
    expect(batchStatus(root).committedMicros).toBe(150)
    expect(() => beginRequest(root, 'two')).toThrow('BUDGET')
  })
  it('binds model observations to exact target, returned model and provider request; models cannot self-report as humans', async () => {
    const original = fixture()
    for (const fakeHuman of [false, true]) {
      const manifest = structuredClone(original.manifest); manifest.id = fakeHuman ? 'fake-human' : 'observation'
      manifest.requests = [{ ...manifest.requests[0], kind: 'observation', parameters: { ...manifest.requests[0].parameters, format: 'json' },
        inputs: [{ ...manifest.requests[0].inputs[0], role: 'edit-target' }] }]
      const batch = initializeBatch(join(original.root, '..'), original.input, manifest,
        { manifestHash: digest(canonical(manifest)), reference: 'fixture-only', reviewerAlias: 'fixture', atMs: 1 })
      const observation = { ...human(digest(png)), observer: fakeHuman ? { kind: 'human', alias: 'fixture' } : { kind: 'model', model: 'returned-model', requestId: 'provider-one' } }
      const attempt = runSingle(batch.root, 'one', async () => ({ state: 'succeeded', output: Buffer.from(canonical(observation)),
        receipt: { ...receipt, reportedModel: 'returned-model', providerRequestId: 'provider-one' } }))
      if (fakeHuman) { await expect(attempt).rejects.toThrow('OBSERVATION_IDENTITY'); expect(batchStatus(batch.root).halted).toBe(true) }
      else { await attempt; expect(batchStatus(batch.root).requests[0].state).toBe('succeeded') }
      expect(() => recordHumanReview(batch.root, 'one', human(digest(png)), 'never')).toThrow('NO_CANDIDATE')
    }
  })
  it('accepts asset-free blueprints with the same crop protection and never reports unavailable tool cost as zero', async () => {
    const original = fixture(), layout = JSON.parse(readFileSync(join(original.input, 'layout.json'), 'utf8'))
    layout.stage = 'blueprint'
    for (const background of layout.backgrounds) delete background.asset
    expect(placeBlueprintSchema.parse(layout).backgrounds[0]).not.toHaveProperty('asset')
    const bad = structuredClone(layout); bad.views[0].crop.width = .5
    expect(placeBlueprintSchema.safeParse(bad).success).toBe(false)
    const bytes = Buffer.from(canonical(layout)); writeFileSync(join(original.input, 'blueprint.json'), bytes)
    const manifest = structuredClone(original.manifest); manifest.id = 'quota'; manifest.currency = 'tool-quota'; manifest.maxCostMicros = null; manifest.maxCalls = 1
    manifest.layout = { ...manifest.layout, path: 'blueprint.json', bytes: bytes.length, sha256: digest(bytes) }
    const brief = JSON.parse(readFileSync(join(original.input, 'brief.json'), 'utf8')); brief.layoutHash = digest(bytes)
    const briefBytes = Buffer.from(canonical(brief)); writeFileSync(join(original.input, 'quota-brief.json'), briefBytes)
    manifest.requests = manifest.requests.map(row => ({ ...row, provider: 'builtin-image-gen', requestedModel: null, reserveMicros: null,
      brief: { ...row.brief, path: 'quota-brief.json', bytes: briefBytes.length, sha256: digest(briefBytes) } }))
    const batch = initializeBatch(join(original.root, '..'), original.input, manifest,
      { manifestHash: digest(canonical(manifest)), reference: 'quota-fixture', reviewerAlias: 'fixture', atMs: 1 })
    await runSingle(batch.root, 'one', success)
    expect(batchStatus(batch.root)).toMatchObject({ calls: 1, currency: 'tool-quota', committedMicros: null, maxCostMicros: null })
    await expect(runSingle(batch.root, 'two', success)).rejects.toThrow('BUDGET')
    const unsafe = structuredClone(manifest); unsafe.requests[0].provider = 'paid-api'
    expect(productionManifestSchema.safeParse(unsafe).success).toBe(false)
    unsafe.requests[0].provider = 'builtin-image-gen'; unsafe.maxCostMicros = 0
    expect(productionManifestSchema.safeParse(unsafe).success).toBe(false)
  })
})
