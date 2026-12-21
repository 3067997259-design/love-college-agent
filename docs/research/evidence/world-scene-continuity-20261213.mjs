// Baseline at 89636cd, with optional world-book 05 regression checks. Uses the actual scene compiler and executor with
// a local PNG as a stub response. This measures data flow, never visual quality.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createServer } from 'vite'

const server = await createServer({
  configFile: false, appType: 'custom', logLevel: 'error',
  server: { middlewareMode: true, watch: null, hmr: false, ws: false },
  optimizeDeps: { noDiscovery: true, include: [] },
})
const previousFetch = globalThis.fetch
try {
  const { createManualClock } = await server.ssrLoadModule('/src/main/clock/index.ts')
  const { createBuiltinWorldRegistry } = await server.ssrLoadModule('/src/main/world/builtin.ts')
  const { createVisit, observeVisit } = await server.ssrLoadModule('/src/main/life/visits.ts')
  const { compileVisitSceneBrief } = await server.ssrLoadModule('/src/main/world/scenes.ts')
  const { createFlareImageExecutor, buildScenePromptFromBrief } =
    await server.ssrLoadModule('/src/main/world/flare-image-provider.ts')
  const { worldItemRecordSchema } = await server.ssrLoadModule('/src/shared/world-schema.ts')
  const { sceneObservationSchema } = await server.ssrLoadModule('/src/shared/world-scenes.ts')
  const registry = createBuiltinWorldRegistry()
  const place = registry.getPlace('lca.place.bookstore')
  const owner = { userId: 'scene-fixture', characterId: 'taozi' }
  const start = Date.parse('2026-01-01T14:00:00+08:00')
  const clock = createManualClock(start + 3600000)
  const scope = { place: place.id, worldId: place.worldId, authority: place.authority, source: place.source }
  const variants = new Map()
  // Independent visits with identical light, place, detail and item kind.
  for (let i = 0; i < 1000 && variants.size < 3; i++) {
    const outing = { ...scope, id: 'outing:probe-' + i, startsAtMs: start, returnsAtMs: clock.nowMs(),
      acquiredAtMs: start + 2160000, status: 'away', offline: false, settledAtMs: null, item: null }
    const visit = createVisit(outing, place, [], owner, '2026-01-01', 'day', 'decision:probe-' + i)
    const souvenir = visit.plannedEvent?.souvenir
    if (souvenir?.templateId !== place.id + '.bookmark' || visit.details[0]?.templateId !== place.id + '.detail.1') continue
    outing.visit = visit
    outing.item = souvenir.templateId
    assert.ok(observeVisit(outing, clock.nowMs()))
    outing.status = 'returned'
    outing.settledAtMs = clock.nowMs()
    const event = visit.events[0]
    const item = worldItemRecordSchema.parse({ ...scope, id: 'item:probe-' + i, outingId: outing.id,
      dayKey: '2026-01-01', kind: souvenir.templateId, acquiredAtMs: outing.acquiredAtMs, display: 'desk',
      instance: { ...souvenir, schemaVersion: 1, visitId: outing.id, eventId: event.id, origin: event.text } })
    const { brief, placeName, detailLabels, itemLabels } = compileVisitSceneBrief({
      outing, items: [item], registry, clock, nowMs: clock.nowMs(),
    })
    const payload = { brief, placeName, detailLabels, itemLabels }
    assert.equal(itemLabels.length, 1)
    variants.set(item.instance.appearance, { payload, prompt: buildScenePromptFromBrief(payload) })
  }
  assert.equal(variants.size, 3)
  const rows = [...variants.values()]
  console.log(JSON.stringify({ appearances: variants.size, uniquePrompts: new Set(rows.map(row => row.prompt)).size,
    instanceRefs: rows.map(row => row.payload.brief.items.length) }))

  const png = readFileSync('src/renderer/src/assets/character/taozi/souvenirs/lca.place.bookstore.bookmark.png')
  const observation = {
    schemaVersion: 1, id: 'obs-probe', imageHash: createHash('sha256').update(png).digest('hex'),
    atMs: clock.nowMs(), observer: { kind: 'model', model: 'fixture', requestId: 'probe' },
    visiblePeople: 0, identity: 'not-visible', adultAppearance: 'not-visible', ribbonScreenSide: 'not-visible',
    facing: 'uncertain', bookOrientation: 'not-visible', hands: 'not-visible', perspective: 'coherent',
    light: 'consistent', readableText: 'absent', notes: [],
  }
  const executor = createFlareImageExecutor({ clock, readConfig: async () =>
    ({ baseUrl: 'https://fixture.invalid/v1', model: 'fixture', apiKey: 'unused' }) })
  const scenarios = {
    missing: undefined, uncertain: { ...observation, visiblePeople: null },
    wrongHash: { ...observation, imageHash: '0'.repeat(64) },
    forbiddenPerson: { ...observation, visiblePeople: 1 }, matched: observation,
  }
  const outcomes = {}
  for (const [name, value] of Object.entries(scenarios)) {
    if (value) sceneObservationSchema.parse(value)
    globalThis.fetch = async () => new Response(JSON.stringify({
      data: [{ b64_json: png.toString('base64'), observation: value }],
    }))
    const result = await executor({ input: { kind: 'text', text: JSON.stringify(rows[0].payload) },
      deadlineAtMs: clock.nowMs() + 10000 })
    outcomes[name] = result.kind
  }
  console.log(JSON.stringify(outcomes))
  if (process.argv.includes('--check-05')) {
    assert.equal(new Set(rows.map(row => row.prompt)).size, 3)
    assert.deepEqual(rows.map(row => row.payload.brief.items.length), [1, 1, 1])
    assert.deepEqual(outcomes, {
      missing: 'candidate', uncertain: 'candidate', wrongHash: 'candidate',
      forbiddenPerson: 'failed', matched: 'candidate',
    })
  }
} finally {
  globalThis.fetch = previousFetch
  await server.close()
}
