import { describe, expect, it } from 'vitest'
import { assessSceneObservation, placeSceneLayoutSchema, sceneAdoptionSchema, sceneArtifactSchema, sceneBriefSchema, sceneCacheKeyForBrief,
  sceneObservationSchema, worldSceneCommandSchema, worldSceneSettingsViewSchema, worldSceneVignetteViewSchema, worldScenesViewSchema, type PlaceSceneLayout, type SceneBrief, type SceneObservation } from '../../src/shared/world-scenes'
import { validateSceneBrief, type SceneFactContext } from '../../src/shared/world-scene-facts'
import type { ArtifactCacheKey } from '../../src/shared/artifact-providers'
import { worldPlaceDefinitionSchema } from '../../src/shared/world-schema'
import book from '../../packs/builtin/lca.place.bookstore/place.json'

const hash = 'a'.repeat(64), otherHash = 'b'.repeat(64)
const source = { kind: 'pack' as const, packId: book.id, packVersion: '1.1.0' }
const place = { ...worldPlaceDefinitionSchema.parse(book), worldId: 'local', authority: 'local-rule' as const, source }
const region = { x: 0, y: 0, width: 1, height: 1 }
const image = { kind: 'artifact' as const, ref: { id: 'candidate', sha256: hash } }
const location = { worldId: 'local', placeId: book.id, packId: book.id, packVersion: '1.1.0', layoutId: 'main', layoutVersion: '1.0.0' }
const layout: PlaceSceneLayout = {
  schemaVersion: 1, location, canvas: { width: 1536, height: 1024 }, camera: { id: 'main', frame: 'medium-wide', angle: 'three-quarter-left', elevation: 'eye-level' },
  anchors: [{ id: 'person', role: 'character', region: { x: .5, y: .1, width: .2, height: .6 } },
    { id: 'shelf', role: 'detail', region: { x: .05, y: .05, width: .3, height: .3 } }, { id: 'table', role: 'object', region: { x: .05, y: .6, width: .3, height: .3 } }],
  protectedRegions: [{ id: 'face', reason: 'face', region: { x: .5, y: .1, width: .2, height: .2 } }],
  layers: [{ id: 'base', order: 0, occludes: [] }, { id: 'objects', order: 1, occludes: ['table'] }],
  views: (['book', 'mini', 'history'] as const).map(id => ({ id, crop: region, width: 640, height: 480, fit: 'contain', safeAnchorIds: ['person', 'shelf'] })),
  backgrounds: (['day', 'evening', 'night'] as const).map(daypart => ({ id: daypart, daypart, asset: image, lighting: daypart === 'night' ? 'baked-night' : 'ambient', depictsCharacter: true })),
  detailSlots: [{ id: 'books', anchorId: 'shelf', region: { x: .1, y: .1, width: .1, height: .1 }, layerId: 'objects',
    variants: [{ id: 'faded', detailTemplateId: book.content.details[0].id, asset: image }] }],
}
function fixture() {
  const event = book.content.events[2], detail = book.content.details[0], souvenir = book.content.souvenirs[0]
  const facts: SceneFactContext = { place, nowMs: 2000, outing: { ...placeProvenance(), id: 'visit:one', place: book.id, startsAtMs: 1000, returnsAtMs: 3000,
    acquiredAtMs: 1500, item: souvenir.id, status: 'away', settledAtMs: null, offline: false,
    visit: { schemaVersion: 1, decisionId: null, departedAtMs: 1000, selection: { ruleVersion: '1.0.0', seed: hash, visitIndex: 1, daypart: 'morning', recent: [], detailCooldownFallback: false, eventCooldownFallback: false },
      plannedEvent: { templateId: book.content.events[0].id, text: '还没发生', atMs: 2500, detailFactIds: [], souvenir: null },
      details: [{ id: 'detail:one', templateId: detail.id, atMs: 1000, text: detail.text.zh }],
      events: [{ id: 'event:one', templateId: event.id, atMs: 1500, text: event.text.zh, detailFactIds: ['detail:one'] }] } },
    items: [{ ...placeProvenance(), id: 'item:one', outingId: 'visit:one', dayKey: '2026-11-10', place: book.id, kind: souvenir.id, acquiredAtMs: 1500, display: 'drawer',
      instance: { schemaVersion: 1, visitId: 'visit:one', eventId: 'event:one', templateId: souvenir.id, name: souvenir.name.zh, appearance: souvenir.appearances[0].zh, origin: '合成夹具' } }] }
  const brief: SceneBrief = { schemaVersion: 1, location, layoutHash: hash, promptVersion: '1.0.0', backgroundId: 'day', daypart: 'day', worldEffect: 'none',
    kind: 'visit-scene', depictsCharacter: false, visitId: 'visit:one', detailFactIds: ['detail:one'], eventFactIds: ['event:one'],
    variants: [{ slotId: 'books', variantId: 'faded', factId: 'detail:one' }], items: [{ instanceId: 'item:one', eventId: 'event:one', anchorId: 'table' }] }
  return { facts, brief }
}
const placeProvenance = () => ({ worldId: 'local', authority: 'local-rule' as const, source })

describe('WB09 scene contract and observed facts', () => {
  it('accepts existing world facts without changing the source records or old place schema', () => {
    const { facts, brief } = fixture(), before = JSON.stringify(facts)
    expect(validateSceneBrief(brief, layout, place, hash, facts)).toEqual(brief)
    expect(JSON.stringify(facts)).toBe(before)
    expect(worldPlaceDefinitionSchema.safeParse(book).success).toBe(true)
  })
  it('rejects future events, other visits, unacquired items, fake anchors and invented detail templates', () => {
    for (const change of [
      (f: ReturnType<typeof fixture>) => { f.facts.outing.visit!.events[0].atMs = 2500 },
      (f: ReturnType<typeof fixture>) => { f.facts.outing.visit!.events = [] },
      (f: ReturnType<typeof fixture>) => { f.facts.outing.id = 'another-visit' },
      (f: ReturnType<typeof fixture>) => { delete f.facts.outing.visit },
      (f: ReturnType<typeof fixture>) => { f.facts.items = [] },
      (f: ReturnType<typeof fixture>) => { f.facts.items[0].acquiredAtMs = 3000 },
      (f: ReturnType<typeof fixture>) => { f.facts.items[0].acquiredAtMs = 1200 },
      (f: ReturnType<typeof fixture>) => { f.facts.items[0].source = { ...source, packVersion: '9.0.0' } },
      (f: ReturnType<typeof fixture>) => { f.facts.outing.visit!.details[0].templateId = 'lca.place.bookstore.invented' },
    ]) { const f = fixture(); change(f); expect(() => validateSceneBrief(f.brief, layout, place, hash, f.facts)).toThrow() }
    const { facts, brief } = fixture()
    expect(() => validateSceneBrief({ ...brief, items: [{ instanceId: 'item:one', eventId: 'event:one', anchorId: 'person' }] }, layout, place, hash, facts)).toThrow('SCENE_ITEM_NOT_ACQUIRED')
    expect(() => validateSceneBrief(brief, layout, place, otherHash, facts)).toThrow('SCENE_LAYOUT_HASH_MISMATCH')
    expect(() => validateSceneBrief(brief, layout, { ...place, worldId: 'other' }, hash, facts)).toThrow('SCENE_LOCATION_MISMATCH')
    expect(() => validateSceneBrief({ ...brief, depictsCharacter: true }, layout, place, hash, facts)).toThrow()
    expect(() => validateSceneBrief({ ...brief, chatText: 'PRIVATE' }, layout, place, hash, facts)).toThrow()
  })
  it('bounds layout geometry, references, crop safety, occlusion and immutable character regions', () => {
    expect(placeSceneLayoutSchema.safeParse(layout).success).toBe(true)
    const bad = structuredClone(layout); bad.views[0].crop = { x: 0, y: 0, width: .1, height: .1 }
    expect(placeSceneLayoutSchema.safeParse(bad).success).toBe(false)
    bad.views[0].crop = region; bad.detailSlots[0].region = { x: .51, y: .11, width: .05, height: .05 }
    expect(placeSceneLayoutSchema.safeParse(bad).success).toBe(false)
    expect(placeSceneLayoutSchema.safeParse({ ...layout, backgrounds: layout.backgrounds.map(row => ({ ...row, daypart: 'day' })) }).success).toBe(false)
    expect(placeSceneLayoutSchema.safeParse({ ...layout, layers: [{ id: 'base', order: 0, occludes: ['not-an-anchor'] }] }).success).toBe(false)
    expect(placeSceneLayoutSchema.safeParse({ ...layout, camera: { ...layout.camera, mirror: true } }).success).toBe(false)
  })
  it('keeps board cache separate and keys instance images by world, visit, event, scope and authorized brief', () => {
    const { brief } = fixture()
    const cache: ArtifactCacheKey = { namespace: 'world-scene', scope: { owner: { userId: 'u', characterId: 'taozi', profileId: 'p', dataRootId: 'r' }, worldId: 'local', projectId: null },
      provider: { id: 'provider', version: 1, bindingId: 'binding' }, inputHash: otherHash, parametersHash: hash, visitId: 'visit:one' }
    const key = sceneCacheKeyForBrief(brief, { kind: 'visit-scene', artifact: cache, authorizedBriefHash: hash })
    for (const patch of [{ authorizedBriefHash: otherHash }, { artifact: { ...cache, parametersHash: otherHash } },
      { artifact: { ...cache, scope: { ...cache.scope, owner: { ...cache.scope.owner, userId: 'another-user' } } } }]) {
      expect(sceneCacheKeyForBrief(brief, { kind: 'visit-scene', artifact: cache, authorizedBriefHash: hash, ...patch })).not.toEqual(key)
    }
    expect(() => sceneCacheKeyForBrief(brief, { kind: 'visit-scene', artifact: { ...cache, visitId: 'visit:two' }, authorizedBriefHash: hash })).toThrow()
    expect(() => sceneCacheKeyForBrief(brief, { kind: 'visit-scene', artifact: { ...cache, scope: { ...cache.scope, worldId: 'another-world' } }, authorizedBriefHash: hash })).toThrow()
    const board = sceneBriefSchema.parse({ schemaVersion: 1, kind: 'place-board', location, layoutHash: hash, promptVersion: '1.0.0', backgroundId: 'day', daypart: 'day', worldEffect: 'none', variants: [] })
    expect(validateSceneBrief(board, layout, place, hash)).toEqual(board)
    expect(sceneCacheKeyForBrief(board, { kind: 'place-board', assetsHash: hash, compositionVersion: '1.0.0' }).namespace).toBe('place-board')
    expect(sceneBriefSchema.safeParse({ ...board, visitId: 'visit:one' }).success).toBe(false)
    expect(sceneArtifactSchema.safeParse({ schemaVersion: 1, artifact: { id: 'image', sha256: hash }, briefHash: otherHash, layoutHash: hash, cache: key, mime: 'image/png', width: 100, height: 100, usage: 'illustration', worldEffect: 'none' }).success).toBe(false)
  })
})

describe('observation is neither a fact nor adoption', () => {
  const observation: SceneObservation = { schemaVersion: 1, id: 'review', imageHash: hash, atMs: 1000, observer: { kind: 'model', model: 'synthetic', requestId: 'request' },
    visiblePeople: 1, identity: 'consistent', adultAppearance: 'adult', ribbonScreenSide: 'right', facing: 'front', bookOrientation: 'toward-reader',
    hands: 'coherent', perspective: 'coherent', light: 'consistent', readableText: 'absent', notes: [] }
  const policy = { version: '1.0.0', depictsCharacter: true, expectedRibbonScreenSide: 'right' as const, expectedFacing: 'front' as const, bookRequired: true }
  it('requires a human character check even if model observations all look suitable', () => {
    expect(assessSceneObservation(observation, policy).state).toBe('needs-human')
    expect(assessSceneObservation({ ...observation, ribbonScreenSide: 'left' }, policy).state).toBe('reject')
    expect(assessSceneObservation({ ...observation, observer: { kind: 'human', alias: 'maintainer' } }, policy).state).toBe('eligible-for-human-adoption')
    expect(assessSceneObservation({ ...observation, bookOrientation: 'uncertain' }, policy).state).toBe('needs-human')
    expect(() => assessSceneObservation(observation, { ...policy, expectedRibbonScreenSide: 'left' })).toThrow('ribbon-canon-mismatch')
  })
  it('rejects model adoption fields and human records missing exact source hashes', () => {
    expect(sceneObservationSchema.safeParse({ ...observation, adopted: true }).success).toBe(false)
    const adopted = { schemaVersion: 1, id: 'adoption', imageHash: hash, briefHash: hash, layoutHash: hash, decision: 'adopt', reviewerAlias: 'maintainer', observationIds: ['review'], atMs: 2000 }
    expect(sceneAdoptionSchema.safeParse(adopted).success).toBe(true)
    expect(sceneAdoptionSchema.safeParse({ ...adopted, imageHash: undefined }).success).toBe(false)
    expect(sceneAdoptionSchema.safeParse({ ...adopted, provider: 'vlm' }).success).toBe(false)
  })
  it('checks a visible book even when optional and enforces the left-facing ribbon canon', () => {
    const human = { ...observation, observer: { kind: 'human' as const, alias: 'maintainer' } }
    const optional = { ...policy, bookRequired: false }
    expect(assessSceneObservation({ ...human, bookOrientation: 'away-from-reader' }, optional).state).toBe('reject')
    expect(assessSceneObservation({ ...human, bookOrientation: 'uncertain' }, optional).state).toBe('needs-human')
    expect(assessSceneObservation({ ...human, bookOrientation: 'not-visible' }, optional).state).toBe('eligible-for-human-adoption')
    expect(assessSceneObservation({ ...human, bookOrientation: 'not-visible' }, policy).state).toBe('reject')
    expect(() => assessSceneObservation(human, { ...policy, expectedFacing: 'left', expectedRibbonScreenSide: 'not-visible' })).toThrow('ribbon-canon-mismatch')
  })
  it('enforces face proportion fidelity vs expression sheets, lived-in posture naturalness and surface perspective gates', () => {
    const human = { ...observation, observer: { kind: 'human' as const, alias: 'maintainer' } }
    const strictPolicy = { ...policy, version: '1.1.0', bookRequired: false, requireCharacterFidelityGates: true }
    // Strict v1.1 policy blocks adoption when face-shape or posture checks were omitted by reviewer
    const omitted = assessSceneObservation({ ...human, bookOrientation: 'not-visible' }, strictPolicy)
    expect(omitted.state).toBe('needs-human')
    expect(omitted.reasons).toEqual(expect.arrayContaining(['face-proportion-uncertain', 'pose-naturalness-uncertain']))
    // Explicit face drift or stiff military A-pose is always rejected
    const driftedFace = assessSceneObservation({
      ...human,
      bookOrientation: 'not-visible',
      faceProportionFidelity: 'narrowed-or-drifted',
      poseNaturalness: 'natural-lived-in',
    }, policy)
    expect(driftedFace.state).toBe('reject')
    expect(driftedFace.reasons).toContain('face-proportion-drift')
    const stiffPose = assessSceneObservation({
      ...human,
      bookOrientation: 'not-visible',
      faceProportionFidelity: 'matches-expression-sheet',
      poseNaturalness: 'stiff-symmetric',
    }, strictPolicy)
    expect(stiffPose.state).toBe('reject')
    expect(stiffPose.reasons).toContain('stiff-military-pose')
    // Flattened tabletop/furniture plane facing viewer in an oblique camera is rejected
    const flattenedTable = assessSceneObservation({
      ...human,
      bookOrientation: 'not-visible',
      faceProportionFidelity: 'matches-expression-sheet',
      poseNaturalness: 'natural-lived-in',
      surfaceRelation: 'flattened-toward-viewer',
    }, strictPolicy)
    expect(flattenedTable.state).toBe('reject')
    expect(flattenedTable.reasons).toContain('surface-perspective-flattened')
    // Complete verified human review passes strict policy
    const verified = assessSceneObservation({
      ...human,
      bookOrientation: 'not-visible',
      faceProportionFidelity: 'matches-expression-sheet',
      poseNaturalness: 'natural-lived-in',
      surfaceRelation: 'coherent-with-camera',
    }, strictPolicy)
    expect(verified).toEqual({ state: 'eligible-for-human-adoption', reasons: [] })
    // Character fidelity gates cannot be enabled on characterless boards
    expect(() => assessSceneObservation(human, {
      version: '1.1.0',
      depictsCharacter: false,
      expectedRibbonScreenSide: 'not-visible',
      expectedFacing: 'front',
      bookRequired: false,
      requireCharacterFidelityGates: true,
    })).toThrow('character-gates-without-character')
  })
})

describe('IM03-I1 runtime scene vignette settings, views and commands contract', () => {
  it('enforces D5 completeness: enabling requires target + limit and cost bounds per-image micros', () => {
    expect(worldSceneCommandSchema.safeParse({
      type: 'world.scenes.configure',
      expectedRevision: 0,
      enabled: false,
      target: null,
      limit: null,
    }).success).toBe(true)
    expect(worldSceneCommandSchema.safeParse({
      type: 'world.scenes.configure',
      expectedRevision: 0,
      enabled: true,
      target: null,
      limit: { mode: 'count', dailyCalls: 3 },
    }).success).toBe(false)
    expect(worldSceneCommandSchema.safeParse({
      type: 'world.scenes.configure',
      expectedRevision: 0,
      enabled: true,
      target: { kind: 'service' },
      limit: null,
    }).success).toBe(false)
    expect(worldSceneCommandSchema.safeParse({
      type: 'world.scenes.configure',
      expectedRevision: 1,
      enabled: true,
      target: { kind: 'service' },
      limit: { mode: 'cost', dailyMaximum: { currency: 'USD', micros: 100_000 }, costPerImageMicros: 200_000 },
    }).success).toBe(false)
    expect(worldSceneCommandSchema.safeParse({
      type: 'world.scenes.configure',
      expectedRevision: 1,
      enabled: true,
      target: { kind: 'service' },
      limit: { mode: 'cost', dailyMaximum: { currency: 'USD', micros: 500_000 }, costPerImageMicros: 100_000 },
    }).success).toBe(true)
    expect(worldSceneCommandSchema.safeParse({
      type: 'world.scenes.configure',
      expectedRevision: 1,
      enabled: true,
      target: { kind: 'provider', provider: { id: 'p', version: 1, bindingId: 'b', instance: { pluginId: 'acme.img', instanceId: 'i', generation: 1 } } },
      limit: { mode: 'unlimited' },
    }).success).toBe(true)
    expect(worldSceneCommandSchema.safeParse({
      type: 'world.scenes.regenerate',
      visitId: 'visit:one',
      prompt: 'override prompt',
    }).success).toBe(false)
    expect(worldSceneCommandSchema.safeParse({
      type: 'world.scenes.regenerate',
      visitId: 'visit:one',
    }).success).toBe(true)
  })

  it('keeps book vignette projections bounded and prevents historical items from advertising live regeneration', () => {
    const settings = {
      enabled: false,
      revision: 0,
      target: null,
      limit: null,
      availableTargets: [{ key: 'service', label: '内置图片服务', target: { kind: 'service' as const }, available: false }],
      usageToday: { dayKey: '2026-11-13', reservedCalls: 0, reservedMicros: null },
    }
    expect(worldSceneSettingsViewSchema.safeParse(settings).success).toBe(true)
    const vignette = {
      visitId: 'visit:one',
      worldId: 'local',
      placeId: book.id,
      dayKey: '2026-11-13',
      daypart: 'day' as const,
      status: 'ready' as const,
      generationId: 'gen-1',
      taskId: 'task-1',
      artifact: { id: 'art-1', sha256: hash },
      viewToken: 'view-1',
      hidden: false,
      fallbackAssetKey: 'bookstore-day',
      sourceLabel: '本地图片服务',
      canRegenerate: true,
      error: null,
    }
    expect(worldSceneVignetteViewSchema.safeParse(vignette).success).toBe(true)
    expect(worldScenesViewSchema.safeParse({ settings, items: [vignette] }).success).toBe(true)
    expect(worldSceneVignetteViewSchema.safeParse({ ...vignette, historical: true, canRegenerate: true }).success).toBe(false)
    expect(worldSceneVignetteViewSchema.safeParse({ ...vignette, historical: true, canRegenerate: false }).success).toBe(true)
    expect(worldSceneVignetteViewSchema.safeParse({ ...vignette, filePath: 'C:/tmp/a.png' }).success).toBe(false)
  })
})
