import { describe, expect, it } from 'vitest'
import { extensionDigest as hash } from '../../dsh/lca-bridge/v2-files.js'
import {
  book, emptyStudy, libraryComposition, libraryEvidence, libraryPlan, libraryWorkflow, look, observe, permit,
  qingxi, qingxiBody, reference, visitor,
} from '../../scripts/fixtures/visual-scenes'
import { adaptScene, type VisualPlan } from '../../src/main/world/atelier/adapt'
import { renderBody } from '../../src/main/world/atelier/protocol'
import type { VisualLimitation } from '../../src/shared/visual-scene'

function ready(plan: VisualPlan) {
  expect(plan.kind).toBe('ready')
  if (plan.kind !== 'ready') throw Error('test expected an encodable scene')
  return plan
}
function blocked(plan: VisualPlan, reason: VisualLimitation) {
  expect(plan).toMatchObject({ kind: 'unsupported', limitations: expect.arrayContaining([reason]) })
  expect(plan).not.toHaveProperty('body')
  expect(plan).not.toHaveProperty('intentHash')
}

describe('V03 exact projections for a negotiated one-person workflow', () => {
  it.each(['2.0.0-local.1', '2.1.0-model.1'] as const)('reconstructs the example from the facts for %s', protocol => {
    const workflow = libraryWorkflow(protocol)
    const forward = ready(libraryPlan(undefined, 'taozi', workflow))
    const reverse = ready(libraryPlan(undefined, qingxi, workflow))
    expect(forward.body).toBe(JSON.stringify(qingxiBody))
    expect(JSON.parse(reverse.body)).toEqual({ request: '以晴汐的视角，看到过道里抱着书的桃子。',
      context: { place: 'library', observer: '晴汐', subject: '桃子', encounter: 2, time: 'afternoon' } })
    expect(forward.intentHash).not.toBe(reverse.intentHash)
    expect(forward.decisionHash).not.toBe(reverse.decisionHash)
    expect(reverse.body).not.toMatch(/迟疑|emotion/)
    for (const row of [forward, reverse]) {
      expect(row.body).not.toMatch(/person:|[a-f0-9]{64}|reference|book|event_id|scene_revision|叶子|visit-|disclosed|用户|书写者/)
      expect(row.compiled.snapshot.observer!.actorId).not.toBe(row.compiled.snapshot.scene.subjects[0].actorId)
    }
  })
  it('requires the correct reference for the other point of view', () => {
    const workflow = libraryWorkflow()
    workflow.references.splice(1, 1)
    ready(libraryPlan(undefined, 'taozi', workflow))
    blocked(libraryPlan(undefined, qingxi, workflow), 'reference')
    const wrong = libraryWorkflow()
    wrong.references[0].appearanceHash = look.taozi
    blocked(libraryPlan(undefined, 'taozi', wrong), 'reference')
    wrong.references[0].referenceHash = reference.taozi
    blocked(libraryPlan(undefined, 'taozi', wrong), 'ambiguous')
  })
  it('passes only aliases matching a reviewed reference, never the stored labels', () => {
    const evidence = libraryEvidence()
    evidence.source.cast[0].label = 'PRIVATE_ONLY_VOICE'
    evidence.source.cast[1].label = 'PRIVATE_ONLY_PERSON'
    const { compiled, workflow, disclosure } = libraryComposition(evidence)
    disclosure.actors[0].alias = '观者甲'
    disclosure.actors[1].alias = '读者乙'
    workflow.references[0].alias = '读者乙'
    disclosure.workflowHash = hash(workflow)
    const projected = ready(adaptScene(compiled, workflow, disclosure))
    expect(projected.body).toContain('以观者甲的视角，看到书架间踮着脚尖够书的读者乙。')
    expect(projected.body).not.toMatch(/PRIVATE_ONLY|桃子|晴汐/)
    for (const invalid of ['[读者乙]', 'person:x', '旧\n私信', '图/2', '甲。发出', '晴汐,叶子']) {
      disclosure.actors[1].alias = invalid
      blocked(adaptScene(compiled, workflow, disclosure), 'permission')
    }
  })
  it('preserves two subjects and does not try to encode a person list as a scalar', () => {
    const evidence = libraryEvidence()
    evidence.source.views[0].visible.push(visitor)
    const plan = libraryPlan(evidence)
    blocked(plan, 'subjects')
    expect(plan.compiled.snapshot.figures.map(r => [r.label, r.revision, r.position, r.action])).toEqual([
      ['晴汐', 1, 'between-shelves', 'reach-for-book'], ['叶子', 1, 'window', 'turn-around'],
    ])
    expect(plan.compiled.snapshot.relations.map(r => r.encounter)).toEqual([2, 1, null])
  })
  it('disambiguates by identity, fails on ambiguous name selection, then preserves the old portrait', () => {
    const before = libraryEvidence(), profile = libraryWorkflow()
    const original = ready(libraryPlan(before))
    before.source.cast[2].label = '晴汐'
    profile.references[2].alias = '晴汐'
    blocked(libraryPlan(before, 'taozi', profile), 'ambiguous')
    before.source.views[0].visible = [visitor]
    before.source.views[0].emotion = null
    const firstVisitor = libraryPlan(before, 'taozi', profile)
    blocked(firstVisitor, 'ambiguous')
    expect(firstVisitor.compiled.snapshot.relations[0].encounter).toBe(1)
    before.source.views[0].visible = [qingxi]
    Object.assign(before.source.cast[1], { label: '晓晴', revision: 2, appearanceHash: look.changed })
    before.source.revision++
    blocked(libraryPlan(before, 'taozi', profile), 'reference')
    Object.assign(profile.references[0], { alias: '晓晴', referenceHash: reference.changed, appearanceHash: look.changed })
    const next = ready(libraryPlan(before, 'taozi', profile))
    expect(next.body).toContain('晓晴')
    expect(next.compiled.snapshot.figures[0]).toMatchObject({ actorId: qingxi, appearanceHash: look.changed })
    expect(original.body).toBe(JSON.stringify(qingxiBody))
    expect(original.compiled.snapshot.figures[0].appearanceHash).toBe(look.qingxi)
  })
  it('blocks private or differently owned feelings, unsupported fields and unjustified reunions', () => {
    const evidence = libraryEvidence()
    const { compiled, workflow } = libraryComposition(evidence)
    blocked(adaptScene(compiled, workflow, permit(compiled, workflow, false)), 'emotion')
    evidence.source.views[0].emotion!.source = 'unspoken'
    blocked(libraryPlan(evidence), 'emotion')
    Object.assign(evidence.source.views[0].emotion!, { source: 'gesture', owner: qingxi })
    blocked(libraryPlan(evidence), 'emotion')
    evidence.source.views[0].emotion!.owner = 'taozi'
    evidence.contacts.shift()
    blocked(libraryPlan(evidence), 'relationship')
    evidence.source.views[0].emotion = null
    evidence.source.environment.time = null
    expect(JSON.parse(ready(libraryPlan(evidence)).body).context).toEqual({ place: 'library', observer: '桃子', subject: '晴汐' })
    for (const field of workflow.fields) {
      const partial = { ...workflow, fields: workflow.fields.filter(k => k !== field) }
      blocked(libraryPlan(undefined, 'taozi', partial), 'context')
    }
  })
  it('rejects impossible actions, another pack, forged snapshot and stale permissions', () => {
    const evidence = libraryEvidence(), { compiled, workflow, disclosure } = libraryComposition(evidence)
    evidence.source.cast[1].position = 'window'
    blocked(libraryPlan(evidence), 'action')
    evidence.source.origin.packId = 'another'
    blocked(libraryPlan(evidence), 'place')
    expect(() => adaptScene(structuredClone(compiled), workflow, disclosure)).toThrow('source')
    for (const change of [{ sceneHash: hash('b') }, { workflowHash: hash('c') }, { book: hash('d') }, { actors: [] }]) {
      blocked(adaptScene(compiled, workflow, { ...disclosure, ...change }), 'permission')
    }
    blocked(adaptScene(compiled, { ...workflow, protocol: '2.0.0-local.1' }, disclosure), 'permission')
    blocked(adaptScene(compiled, { ...workflow, template: 'unsupported' } as unknown as typeof workflow, disclosure), 'capability')
    const otherView = observe(libraryEvidence(), qingxi)!
    blocked(adaptScene(otherView, workflow, disclosure), 'permission')
  })
  it('separates the immutable event hash, sending decision and body identity', () => {
    const initial = ready(libraryPlan())
    const evidence = libraryEvidence()
    evidence.source.revision++
    const updated = ready(libraryPlan(evidence))
    const moved = ready(libraryPlan(evidence, 'taozi', libraryWorkflow('2.0.0-local.1')))
    expect(updated.compiled.sceneHash).not.toBe(initial.compiled.sceneHash)
    expect(updated.compiled.sceneHash).toBe(moved.compiled.sceneHash)
    expect(new Set([initial, updated, moved].map(row => row.decisionHash)).size).toBe(3)
    expect(new Set([initial, updated, moved].map(row => row.intentHash)).size).toBe(1)
    expect(initial.body).not.toContain(book)
  })
  it('preserves a paper bookmark on day 13, a later crease and independent framing', () => {
    const paper = ready(emptyStudy('bookmark-study')), folded = ready(emptyStudy('bookmark-study', 'folded'))
    const mirror = ready(emptyStudy('bookmark-study', 'mirror')), coast = ready(emptyStudy('coast-empty'))
    expect(paper.body).toContain('右侧')
    expect(paper.body).toContain('平整无折痕')
    expect(folded.body).toContain('右下角有一道折痕')
    expect(mirror.body).toBe(paper.body.replace('右侧', '左侧'))
    expect(paper.compiled.snapshot.object!.objectId).toBe(folded.compiled.snapshot.object!.objectId)
    expect(paper.compiled.snapshot.object!.appearanceHash).toBe(mirror.compiled.snapshot.object!.appearanceHash)
    expect(paper.compiled.snapshot.object!.appearanceHash).not.toBe(folded.compiled.snapshot.object!.appearanceHash)
    expect(coast.body).toBe('{"request":"海岸，潮水漫过沙滩。画面中没有人物。","workflow":"lca-scene","context":{"place":"coast"}}')
    for (const row of [paper, folded, mirror, coast]) expect(row.body).not.toMatch(/day|HASH|same-bookmark|study-/)
    const workflow = { ...libraryWorkflow(), template: 'coast-empty' as const }
    blocked(adaptScene(paper.compiled, workflow, permit(paper.compiled, workflow)), 'object')
  })
})

describe('Atelier local.1 and model.1 wire contracts', () => {
  const model = '2.1.0-model.1'
  it('uses explicit version limits without silently switching, truncating or trimming', () => {
    const body = { request: '🍑'.repeat(8192), context: { a: true, b: false, c: null, d: 1e12, e: '榛'.repeat(160) } }
    expect(renderBody(body, model)).toBe(JSON.stringify(body))
    expect(() => renderBody(body)).toThrow('unsupported')
    const multiline = { request: '\n'.repeat(127) + '画' }
    expect(renderBody(multiline, model)).toBe(JSON.stringify(multiline))
    for (const request of [body.request + 'x', multiline.request + '\n', 'a\u0000', 'a\tb', 'a\ud800', 'a\u202d']) {
      expect(() => renderBody({ request }, model)).toThrow('unsupported')
    }
    expect(() => renderBody({ request: 'a' }, 'unknown' as typeof model)).toThrow('unsupported')
  })
  it('checks plain UTF-8 scalar fields before serialization, including hidden and reserved keys', () => {
    const data = { request: '  晴天  ' }
    const source = JSON.parse('{"__proto__":"hidden"}')
    const hidden = Object.defineProperty({ ...data }, 'toJSON', { value: () => ({ request: 'other' }) })
    let read = false
    const accessor = { get request() { read = true; return 'other' } }
    const inherited = Object.create({ request: 'x' })
    for (const body of [hidden, accessor, inherited, { ...data, context: undefined },
      ...[source, { then: true }, { time: 'x\ny' }, { a: undefined }, { p: NaN }, { s: '🍑'.repeat(161) }, { people: [] },
        { [Symbol('weak')]: 'x' }, { valueOf: 'x' }, { a: { nested: true } }].map(context => ({ ...data, context }))]) {
      expect(() => renderBody(body, model)).toThrow('unsupported')
    }
    expect(read).toBe(false)
    expect(renderBody(data, model)).toBe(JSON.stringify(data))
  })
})
