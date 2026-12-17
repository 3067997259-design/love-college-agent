import type { SceneInspector } from '../../src/main/artifacts/scene-gate'
import type { SceneInspection } from '../../src/shared/world-scenes'
import { paperCloseup, readPaperCloseup } from '../../src/main/world/paper'
import { createHash } from 'node:crypto'
import { renameSync, readFileSync, mkdtempSync, existsSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateSync } from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { openArtifactBudget } from '../../src/main/artifacts/budget'
import { openArtifactFacts } from '../../src/main/artifacts/facts'
import { createArtifactHub, type ArtifactHostExecutor } from '../../src/main/artifacts/hub'
import { validatePng } from '../../src/main/artifacts/managed-store'
import { managedArtifactsRuntimePath } from '../../src/main/extensions/history'
import { createManualClock } from '../../src/main/clock'
import type { ImageServiceConfig } from '../../src/main/config/providers'
import { createBuiltinWorldRegistry } from '../../src/main/world/builtin'
import { buildScenePromptFromBrief, createFlareImageExecutor, sanitizePngChunks } from '../../src/main/world/flare-image-provider'
import { worldScenesRuntimePath } from '../../src/main/world/scenes-history'
import { compileVisitSceneBrief, createWorldScenes, worldSceneFactSchema } from '../../src/main/world/scenes'
import { artifactPortRequestSchema, type ArtifactHostReply, type ArtifactHostRequest, type ArtifactOffer, type ArtifactTaskLocator, type ArtifactTaskState } from '../../src/shared/artifact-providers'
import type { ExtensionLease, ExtensionScope } from '../../src/shared/extension-contract'
import { LOCAL_WORLD_ID, type WorldItemRecord, type WorldOutingRecord } from '../../src/shared/world'

import { extensionDigest } from '../../dsh/lca-bridge/v2-files.js'

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = (c & 1) ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function pngChunk(type: string, data: Uint8Array): Buffer {
  const typeBytes = Buffer.from(type, 'ascii')
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length, 0)
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(Buffer.concat([typeBytes, data])), 0)
  return Buffer.concat([len, typeBytes, data, crc])
}

function makeTestPng(rgb: readonly [number, number, number], textCanary?: string): Buffer {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(1, 0)
  ihdr.writeUInt32BE(1, 4)
  ihdr[8] = 8
  ihdr[9] = 2
  const idat = deflateSync(Buffer.from([0, rgb[0], rgb[1], rgb[2]]))
  const chunks = [signature, pngChunk('IHDR', ihdr)]
  if (textCanary) chunks.push(pngChunk('tEXt', Buffer.from(`SecretCanary\0${textCanary}`, 'utf8')))
  chunks.push(pngChunk('IDAT', idat), pngChunk('IEND', Buffer.alloc(0)))
  return Buffer.concat(chunks)
}

const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
const microtasks = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve()
}

const baseScope = (worldId: string | null = null, characterId = 'taozi'): ExtensionScope => ({
  owner: { userId: 'user-1', characterId, profileId: 'profile-1', dataRootId: 'data-1' },
  worldId,
  projectId: null,
})

function makeBookstoreOuting(overrides?: { id?: string; departedAtMs?: number; settledAtMs?: number | null }): {
  outing: WorldOutingRecord
  items: WorldItemRecord[]
} {
  const id = overrides?.id ?? 'outing-bookstore-1'
  const departedAtMs = overrides?.departedAtMs ?? 1_700_000_000_000
  const settledAtMs = overrides?.settledAtMs === undefined ? departedAtMs + 600_000 : overrides.settledAtMs
  const detailId = `${id}-detail-1`
  const eventId = `${id}-event-1`
  const source = { kind: 'pack' as const, packId: 'lca.place.bookstore', packVersion: '1.2.0' }
  const outing: WorldOutingRecord = {
    id,
    place: 'lca.place.bookstore',
    worldId: LOCAL_WORLD_ID,
    authority: 'local-rule',
    source,
    startsAtMs: departedAtMs,
    returnsAtMs: departedAtMs + 600_000,
    acquiredAtMs: departedAtMs + 310_000,
    item: 'lca.place.bookstore.bookmark',
    status: settledAtMs === null ? 'away' : 'returned',
    settledAtMs,
    offline: false,
    visit: {
      schemaVersion: 1,
      decisionId: null,
      departedAtMs,
      selection: {
        ruleVersion: '1.0.0',
        seed: 'b'.repeat(64),
        visitIndex: 1,
        daypart: 'day',
        recent: [],
        detailCooldownFallback: false,
        eventCooldownFallback: false,
      },
      plannedEvent: null,
      details: [{
        id: detailId,
        templateId: 'lca.place.bookstore.detail.1',
        atMs: departedAtMs + 120_000,
        text: '靠窗的书架上排着几本书脊褪色的旧书。',
      }],
      events: [{
        id: eventId,
        templateId: 'lca.place.bookstore.event.3',
        detailFactIds: [detailId],
        atMs: departedAtMs + 300_000,
        text: '从供人自取的小篮子里拿了一张空白纸书签。',
      }],
    },
  }
  const items: WorldItemRecord[] = [{
    id: `${id}-item-1`,
    outingId: id,
    dayKey: '2023-11-15',
    place: 'lca.place.bookstore',
    kind: 'lca.place.bookstore.bookmark',
    worldId: LOCAL_WORLD_ID,
    authority: 'local-rule',
    source,
    acquiredAtMs: departedAtMs + 310_000,
    display: 'desk',
    instance: {
      schemaVersion: 1,
      visitId: id,
      eventId,
      templateId: 'lca.place.bookstore.bookmark',
      name: '旧书店的纸书签',
      appearance: '淡灰纸面很平整，一端留着小小的圆孔。',
      origin: '旧书店',
    },
  }]
  return { outing, items }
}

const imageServiceConfig: ImageServiceConfig = {
  baseUrl: 'https://flare.example.test/v1',
  model: 'gemini-image-flash',
  apiKey: 'secret-test-key',
}

function observation(input: Parameters<SceneInspector>[0], atMs: number): SceneInspection {
  return { schemaVersion: 1, id: 'observed', imageHash: sha(input.png), atMs,
    observer: { kind: 'model', model: 'independent-fixture', requestId: input.requestId },
    visiblePeople: 0, identity: 'not-visible', adultAppearance: 'not-visible', ribbonScreenSide: 'not-visible',
    facing: 'uncertain', bookOrientation: 'not-visible', hands: 'not-visible', perspective: 'coherent',
    light: 'consistent', readableText: 'absent', notes: [], daypart: 'day', continuity: 'consistent', bookmarks: ['grey-punched'] }
}
function setupHarness(initialImageConfig: ImageServiceConfig | null = imageServiceConfig, options: {
  dataDir?: string
  resourceRoot?: string
  characterId?: string | null
  readImageService?: () => Promise<ImageServiceConfig | null>
  inspect?: SceneInspector | null
  request?: (request: ArtifactHostRequest) => Promise<ArtifactHostReply>
} = {}) {
  const dataDir = options.dataDir ?? mkdtempSync(join(tmpdir(), 'lca-world-scenes-data-'))
  const resourceRoot = options.resourceRoot ?? mkdtempSync(join(tmpdir(), 'lca-world-scenes-budget-'))
  const clock = createManualClock(1_700_000_700_000)
  const budget = openArtifactBudget({ root: resourceRoot, clock, atomic: fn => fn() })
  const registry = createBuiltinWorldRegistry()
  const { characterId = 'taozi' } = options
  const scope = (worldId: string | null) => characterId === null ? null : baseScope(worldId, characterId)
  let imageConfig = initialImageConfig
  let outings: WorldOutingRecord[] = []
  let items: WorldItemRecord[] = []
  const hub = createArtifactHub({
    dataDir,
    clock,
    budget,
    historyOwner: () => ({ userId: 'user-1', characterId: characterId ?? 'taozi' }),
    scope: () => scope(null),
    conversation: () => ({ sessionId: 'session-1', revision: 'rev-1', turnId: 'turn-1' }),
    blocked: () => false,
    quiet: () => false,
    safeText: text => text,
    changed: vi.fn(),
    sourceAllowed: () => true,
    fallbackAllowed: assetId => registry.hasAdoptedAsset(assetId),
    worldAllowed: worldId => registry.hasWorld(worldId),
    worldScope: scope,
    request: options.request ?? vi.fn(async () => ({ kind: 'error' as const, error: 'unsupported-capability' as const })),
  })
  const changed = vi.fn()
  const scenes = createWorldScenes({
    dataDir,
    clock,
    atomic: fn => fn(),
    budget,
    hub,
    life: { facts: () => ({ outings, items }) },
    registry,
    worldScope: scope,
    inspectScene: options.inspect === null ? undefined : options.inspect ?? (async input => observation(input, clock.nowMs())),
    readImageService: options.readImageService ?? (async () => imageConfig),
    changed,
  })
  return {
    dataDir,
    resourceRoot,
    clock,
    budget,
    hub,
    registry,
    scenes,
    changed,
    setImageConfig: (cfg: ImageServiceConfig | null) => { imageConfig = cfg },
    setLifeFacts: (nextOutings: WorldOutingRecord[], nextItems: WorldItemRecord[]) => {
      outings = nextOutings
      items = nextItems
    },
  }
}

function observeImageExecutor(h: ReturnType<typeof setupHarness>) {
  const register = h.hub.registerHostProvider
  const execute = vi.fn<ArtifactHostExecutor>()
  vi.spyOn(h.hub, 'registerHostProvider').mockImplementation((declaration, executor) =>
    register(declaration, execute.mockImplementation(executor)))
  return execute
}

const enableImageService = {
  type: 'world.scenes.configure',
  expectedRevision: 0,
  enabled: true,
  target: { kind: 'service' },
  limit: { mode: 'count', dailyCalls: 5 },
}

describe('world scenes service (IM03)', () => {
  it('adopts ownerless vignettes once and isolates named owners during shared-ledger migration', () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'lca-mixed-scenes-'))
    const legacy = join(dataDir, 'world-scenes'), ledger = openArtifactFacts(legacy, 'facts', worldSceneFactSchema)
    const first = { userId: 'user-1', characterId: 'taozi' }, second = { ...first, characterId: 'sibling' }
    for (const [visitId, owner] of [['legacy', undefined], ['first', first], ['second', second]] as const) {
      ledger.append({ kind: 'vignette', ...(owner ? { owner } : {}), visitId, placeId: 'lca.place.bookstore', worldId: LOCAL_WORLD_ID,
        dayKey: '2026-11-19', daypart: 'day', status: 'failed', generationId: null, taskId: null, artifact: null,
        fallbackAssetKey: null, sourceLabel: 'fixture', error: 'unavailable', atMs: 1000 })
    }
    const original = readFileSync(join(legacy, 'facts.jsonl'))
    for (const [owner, expected] of [[first, ['legacy', 'first']], [second, ['second']]] as const) {
      const h = setupHarness(null, { dataDir, characterId: owner.characterId })
      expect(h.scenes.exportHistoricalRecords().map(row => row.visitId)).toEqual(expected)
      expect(readFileSync(join(legacy, 'facts.jsonl'))).toEqual(original)
      h.hub.close()
      if (owner === first) renameSync(join(dataDir, worldScenesRuntimePath(first)), join(dataDir, 'retired-scenes'))
    }
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('defaults D5 OFF with zero HTTP requests and projects static fallback', async () => {
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)
    const h = setupHarness()
    await h.scenes.syncImageProvider()
    const facts = makeBookstoreOuting()
    const layouts = vi.spyOn(h.registry, 'sceneLayoutForPlace')
    h.setLifeFacts([facts.outing], facts.items)

    h.scenes.reconcile()
    await h.scenes.idle()
    await microtasks()

    expect(fetchSpy).not.toHaveBeenCalled()
    const view = h.scenes.view('book:1')
    expect(view.settings.enabled).toBe(false)
    expect(view.settings.limit).toBeNull()
    expect(view.items).toHaveLength(1)
    expect(view.items[0].status).toBe('static-fallback')
    expect(view.items[0].fallbackAssetKey).toBe('bookstore-window-day')
    expect(layouts).not.toHaveBeenCalled()
    expect(view.items[0].artifact).toBeNull()
    h.scenes.close()
  })

  it('never spends a generation call to illustrate an offline interval automatically', async () => {
    const h = setupHarness(imageServiceConfig)
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)
    const { outing, items } = makeBookstoreOuting()
    h.setLifeFacts([{ ...outing, offline: true }], items)
    await h.scenes.syncImageProvider()
    expect(h.scenes.command(enableImageService, 'book:1')).toBeUndefined()
    h.scenes.reconcile()
    await h.scenes.idle()
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(h.scenes.view().settings.usageToday.reservedCalls).toBe(0)
    h.scenes.close()
  })

  it('replays generation settings only for the configured character and shares the root usage and ceiling', async () => {
    const first = setupHarness()
    const fetchSpy = vi.fn(async () => new Response('rate limit', { status: 429 }))
    vi.stubGlobal('fetch', fetchSpy)
    const a = makeBookstoreOuting({ id: 'outing-character-a' })
    first.setLifeFacts([a.outing], a.items)
    await first.scenes.syncImageProvider()
    expect(first.scenes.command(enableImageService, 'book:1')).toBeUndefined()
    await first.scenes.idle()
    const firstSettings = first.scenes.view().settings
    expect(firstSettings).toMatchObject({ enabled: true, revision: 1, usageToday: { reservedCalls: 1 } })
    first.scenes.close()

    const { dataDir, resourceRoot } = first
    const second = setupHarness(imageServiceConfig, { dataDir, resourceRoot, characterId: 'character-b' })
    const b = makeBookstoreOuting({ id: 'outing-character-b' })
    second.setLifeFacts([b.outing], b.items)
    await second.scenes.syncImageProvider()
    second.scenes.reconcile()
    await second.scenes.idle()
    const secondView = second.scenes.view()
    expect(secondView.settings).toMatchObject({
      enabled: false, revision: 0, target: null, limit: firstSettings.limit, usageToday: firstSettings.usageToday,
    })
    expect(second.budget.policy()).toEqual({ dailyCalls: 5, dailyMaximum: null })
    expect(secondView.items).toEqual([expect.objectContaining({ visitId: b.outing.id, taskId: null, canRegenerate: false })])
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    second.scenes.close()

    const reopened = setupHarness(imageServiceConfig, { dataDir, resourceRoot })
    expect(reopened.scenes.view().settings).toMatchObject({ enabled: true, revision: 1, target: { kind: 'service' } })
    reopened.scenes.close()
  })

  it.each([
    { source: 'a legacy ownerless record', scope: {} },
    { source: 'another world', scope: { owner: { userId: 'user-1', characterId: 'taozi' }, worldId: 'other' } },
  ])('replays the limit from $source without enabling local generation', async ({ scope }) => {
    const dataDir = mkdtempSync(join(tmpdir(), 'lca-world-scenes-legacy-'))
    const settingsRoot = join(dataDir, 'runtime-resources', 'world-scenes-settings')
    openArtifactFacts(settingsRoot, 'settings', worldSceneFactSchema).append({
      kind: 'settings', revision: 7, enabled: true, target: { kind: 'service' },
      limit: { mode: 'count', dailyCalls: 4 }, atMs: 1_700_000_000_000,
      ...scope,
    })
    const h = setupHarness(imageServiceConfig, { dataDir })
    const fetchSpy = vi.fn(async () => new Response('rate limit', { status: 429 }))
    vi.stubGlobal('fetch', fetchSpy)
    const { outing, items } = makeBookstoreOuting()
    h.setLifeFacts([outing], items)
    await h.scenes.syncImageProvider()
    h.scenes.reconcile()
    await h.scenes.idle()
    expect(h.scenes.view().settings).toMatchObject({
      enabled: false, revision: 0, target: null, limit: { mode: 'count', dailyCalls: 4 },
    })
    expect(fetchSpy).not.toHaveBeenCalled()
    h.scenes.close()
  })

  it('rejects configuring scene generation without an active owner', async () => {
    const h = setupHarness(imageServiceConfig, { characterId: null })
    await h.scenes.syncImageProvider()
    expect(h.scenes.command(enableImageService, 'book:1')).toBe('inactive')
    h.scenes.close()
  })

  it('skips a visit to a removed place until the place is available again', async () => {
    const h = setupHarness()
    const fetchSpy = vi.fn(async () => new Response('upstream error', { status: 500 }))
    vi.stubGlobal('fetch', fetchSpy)
    try {
      await h.scenes.syncImageProvider()
      const { outing, items } = makeBookstoreOuting()
      h.setLifeFacts([outing], items)
      expect(h.scenes.view('book:1').items[0].status).toBe('static-fallback')

      const removedPlace = vi.spyOn(h.registry, 'getPlace').mockReturnValue(undefined)
      expect(h.scenes.command({
        type: 'world.scenes.configure',
        expectedRevision: 0,
        enabled: true,
        target: { kind: 'service' },
        limit: { mode: 'count', dailyCalls: 5 },
      }, 'book:1')).toBeUndefined()
      // Check before awaiting idle so the regression cannot spin forever.
      expect(h.scenes.busy()).toBe(false)
      expect(h.scenes.view('book:1').items).toEqual([])
      expect(fetchSpy).not.toHaveBeenCalled()

      removedPlace.mockRestore()
      h.scenes.reconcile()
      await h.scenes.idle()
      expect(fetchSpy).toHaveBeenCalledTimes(1)
      expect(h.scenes.view('book:1').items[0]).toMatchObject({
        visitId: outing.id,
        status: 'static-fallback',
        error: 'unavailable',
      })
    } finally {
      h.scenes.close()
    }
  })

  it.each([
    { packId: 'lca.place.bookstore', packVersion: '1.1.0' },
    { packId: 'ext.place.previous-bookstore', packVersion: '1.2.0' },
  ])('projects a fallback for a visit from $packId@$packVersion when the layout source differs', (source) => {
    const h = setupHarness()
    try {
      const { outing, items } = makeBookstoreOuting()
      outing.source = { ...outing.source, ...source }
      expect(h.registry.sceneLayoutForPlace(outing.place, outing.worldId)?.layout.location).toMatchObject({
        packId: 'lca.place.bookstore',
        packVersion: '1.2.0',
      })
      h.setLifeFacts([outing], items)

      expect(compileVisitSceneBrief({ outing, items, registry: h.registry, clock: h.clock, nowMs: h.clock.nowMs() })?.brief.location)
        .toMatchObject({ ...source, layoutId: 'lca.place.bookstore.fallback' })
      expect(h.scenes.view('book:1').items[0]).toMatchObject({
        visitId: outing.id,
        status: 'static-fallback',
        fallbackAssetKey: 'bookstore-window-day',
      })
    } finally {
      h.scenes.close()
    }
  })

  it('enforces zero leakage, depictsCharacter=false, and observation safety gate in executor', async () => {
    const h = setupHarness()
    const { outing, items } = makeBookstoreOuting()
    const compiled = compileVisitSceneBrief({
      outing,
      items,
      registry: h.registry,
      clock: h.clock,
      nowMs: h.clock.nowMs(),
    })
    expect(compiled).not.toBeNull()
    if (compiled!.brief.kind !== 'visit-scene') throw new Error('expected visit-scene brief')
    expect(compiled!.brief.depictsCharacter).toBe(false)
    expect(compiled!.brief.worldEffect).toBe('none')

    const seenBodies: Array<Record<string, unknown>> = []
    const badPng = makeTestPng([20, 40, 60])
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      seenBodies.push(JSON.parse(String(init?.body ?? '{}')))
      return new Response(JSON.stringify({
        data: [{
          b64_json: badPng.toString('base64'),
          observation: {
            schemaVersion: 1,
            id: 'obs-1',
            imageHash: sha(badPng),
            atMs: h.clock.nowMs(),
            observer: { kind: 'model', model: 'vlm-gate', requestId: 'req-1' },
            visiblePeople: 1,
            identity: 'not-visible',
            adultAppearance: 'not-visible',
            ribbonScreenSide: 'not-visible',
            facing: 'front',
            bookOrientation: 'not-visible',
            hands: 'not-visible',
            perspective: 'coherent',
            light: 'consistent',
            readableText: 'absent',
            notes: [],
          },
        }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }))

    const executor = createFlareImageExecutor({
      clock: h.clock,
      readConfig: async () => ({
        baseUrl: 'https://flare.example.test/v1',
        model: 'gemini-image-flash',
        apiKey: 'secret-test-key',
      }),
    })

    const result = await executor({
      taskId: 'task-gate-1',
      request: {
        id: 'task-gate-1',
        generationId: 'gen-gate-1',
        operationId: 'op-gate-1',
        requestHash: sha(Buffer.from('gate')),
        scope: baseScope(LOCAL_WORLD_ID),
        conversation: null,
        selection: {
          kind: 'image',
          provider: {
            id: 'lca.image.service',
            version: 1,
            bindingId: 'lca-host',
            instance: { pluginId: 'lca.host.image', instanceId: 'host-1', generation: 1 },
          },
          revision: 0,
        },
        inputHash: sha(Buffer.from('input')),
        sources: [],
        usage: 'illustration',
        worldEffect: 'none',
        output: { mime: 'image/png', maximumBytes: 16 * 1024 * 1024 },
        reservation: {
          id: 'res-gate-1',
          ledgerId: h.budget.id,
          taskId: 'task-gate-1',
          dayKey: '2023-11-15',
          calls: 1,
          maximum: null,
          state: 'reserved',
          atMs: h.clock.nowMs(),
        },
        cache: {
          namespace: 'world-scene',
          scope: baseScope(LOCAL_WORLD_ID),
          provider: { id: 'lca.image.service', version: 1, bindingId: 'lca-host' },
          inputHash: sha(Buffer.from('input')),
          parametersHash: sha(Buffer.from('params')),
          visitId: outing.id,
        },
        fallback: { kind: 'none' },
        createdAtMs: h.clock.nowMs(),
        deadlineAtMs: h.clock.nowMs() + 10_000,
      },
      input: {
        kind: 'text',
        text: JSON.stringify({
          brief: compiled!.brief,
          placeName: compiled!.placeName,
          detailLabels: compiled!.detailLabels,
          itemLabels: compiled!.itemLabels,
        }),
        references: [],
        inputGrantId: 'grant-1',
      },
      deadlineAtMs: h.clock.nowMs() + 10_000,
    })

    expect(seenBodies).toHaveLength(1)
    const prompt = String(seenBodies[0].prompt ?? '')
    expect(prompt).toContain('depictsCharacter is strictly false')
    expect(prompt).not.toContain('CHAT_CANARY')
    expect(prompt).not.toContain('DIARY_CANARY')
    expect(result).toEqual({ kind: 'failed', error: 'invalid', effect: 'none' })
    h.scenes.close()
  })

  it('sanitizes tEXt metadata chunks while passing validatePng and ManagedArtifactStore', async () => {
    const dirty = makeTestPng([11, 22, 33], 'PROMPT_LEAK_CANARY')
    expect(dirty.includes(Buffer.from('PROMPT_LEAK_CANARY'))).toBe(true)
    const clean = sanitizePngChunks(dirty)
    expect(clean.includes(Buffer.from('PROMPT_LEAK_CANARY'))).toBe(false)
    expect(() => validatePng(clean)).not.toThrow()

    const h = setupHarness()
    await h.scenes.syncImageProvider()
    const facts = makeBookstoreOuting()
    h.setLifeFacts([facts.outing], facts.items)
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      data: [{ b64_json: dirty.toString('base64') }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })))

    const err = h.scenes.command({
      type: 'world.scenes.configure',
      expectedRevision: 0,
      enabled: true,
      target: { kind: 'service' },
      limit: { mode: 'count', dailyCalls: 5 },
    }, 'book:1')
    expect(err).toBeUndefined()

    await h.scenes.idle()
    await microtasks()

    const item = h.scenes.view('book:1').items[0]
    expect(item.status).toBe('ready')
    expect(item.artifact).not.toBeNull()
    expect(item.viewToken).not.toBeNull()
    const readRes = h.hub.readUser({ viewToken: item.viewToken!, offset: 0 }, 'book:1')
    expect(readRes.ok).toBe(true)
    if (readRes.ok) {
      const storedBytes = Buffer.from(readRes.base64, 'base64')
      expect(storedBytes.includes(Buffer.from('PROMPT_LEAK_CANARY'))).toBe(false)
      expect(() => validatePng(storedBytes)).not.toThrow()
    }
    h.scenes.close()
  })

  it('hits exact cache on repeat trigger, isolates distinct visits, bypasses cache on regenerate, and degrades on deleted blob', async () => {
    const h = setupHarness()
    await h.scenes.syncImageProvider()
    const facts1 = makeBookstoreOuting({ id: 'outing-bookstore-1', departedAtMs: 1_700_000_000_000 })
    h.setLifeFacts([facts1.outing], facts1.items)

    const png1 = makeTestPng([10, 20, 30])
    const png2 = makeTestPng([200, 120, 40])
    const png3 = makeTestPng([90, 180, 60])
    let callCount = 0
    vi.stubGlobal('fetch', vi.fn(async () => {
      callCount += 1
      const img = callCount === 1 ? png1 : callCount === 2 ? png2 : png3
      return new Response(JSON.stringify({
        data: [{ b64_json: img.toString('base64') }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }))

    expect(h.scenes.command({
      type: 'world.scenes.configure',
      expectedRevision: 0,
      enabled: true,
      target: { kind: 'service' },
      limit: { mode: 'count', dailyCalls: 5 },
    }, 'book:1')).toBeUndefined()
    await h.scenes.idle()
    await microtasks()

    expect(callCount).toBe(1)
    const first = h.scenes.view('book:1').items[0]
    expect(first.status).toBe('ready')
    const firstToken = first.viewToken!
    const firstGenId = first.generationId
    const firstSha = first.artifact!.sha256
    const firstBlobPath = join(h.dataDir, managedArtifactsRuntimePath(baseScope().owner), 'blobs', `${firstSha}.blob`)
    expect(existsSync(firstBlobPath)).toBe(true)

    // Repeat without regenerate -> exact cache hit
    await h.scenes.triggerVisitNow(facts1.outing.id, false)
    await h.scenes.idle()
    expect(callCount).toBe(1)

    // Distinct visitId with identical place/daypart/details -> must not reuse outing-bookstore-1 cache
    const facts2 = makeBookstoreOuting({ id: 'outing-bookstore-2', departedAtMs: 1_700_000_001_000 })
    h.setLifeFacts([facts1.outing, facts2.outing], [...facts1.items, ...facts2.items])
    h.scenes.reconcile()
    await h.scenes.idle()
    await microtasks()
    expect(callCount).toBe(2)

    // Explicit regenerate -> bypassCache, new generationId, prior blob kept
    expect(h.scenes.command({
      type: 'world.scenes.regenerate',
      visitId: facts1.outing.id,
    }, 'book:1')).toBeUndefined()
    await h.scenes.idle()
    await microtasks()

    expect(callCount).toBe(3)
    const regen = h.scenes.view('book:1').items.find(i => i.visitId === facts1.outing.id)!
    expect(regen.status).toBe('ready')
    expect(regen.generationId).not.toBe(firstGenId)
    expect(regen.artifact!.sha256).not.toBe(firstSha)
    expect(h.scenes.view('book:1').settings.usageToday.reservedCalls).toBe(3)
    expect(existsSync(firstBlobPath)).toBe(true)
    expect(h.hub.readUser({ viewToken: firstToken, offset: 0 }, 'book:1').ok).toBe(true)

    // Deleting active blob on disk degrades calmly to static fallback and revokes viewToken
    const regenBlobPath = join(h.dataDir, managedArtifactsRuntimePath(baseScope().owner), 'blobs', `${regen.artifact!.sha256}.blob`)
    unlinkSync(regenBlobPath)
    const degraded = h.scenes.view('book:1').items.find(i => i.visitId === facts1.outing.id)!
    expect(degraded.status).toBe('static-fallback')
    expect(degraded.viewToken).toBeNull()
    expect(degraded.fallbackAssetKey).toBe('bookstore-window-day')
    h.scenes.close()
  })

  it('enforces count, cost, and unlimited daily caps accurately', async () => {
    const h = setupHarness()
    await h.scenes.syncImageProvider()
    const v1 = makeBookstoreOuting({ id: 'outing-cap-1', departedAtMs: 1_700_000_000_000 })
    const v2 = makeBookstoreOuting({ id: 'outing-cap-2', departedAtMs: 1_700_000_001_000 })
    h.setLifeFacts([v1.outing, v2.outing], [...v1.items, ...v2.items])

    let seq = 0
    vi.stubGlobal('fetch', vi.fn(async () => {
      seq += 1
      return new Response(JSON.stringify({
        data: [{ b64_json: makeTestPng([seq * 30, 50, 70]).toString('base64') }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }))

    // Count cap = 1
    expect(h.scenes.command({
      type: 'world.scenes.configure',
      expectedRevision: 0,
      enabled: true,
      target: { kind: 'service' },
      limit: { mode: 'count', dailyCalls: 1 },
    }, 'book:1')).toBeUndefined()
    await h.scenes.idle()
    await microtasks()

    const afterCountCap = h.scenes.view('book:1').items
    const readyCount = afterCountCap.filter(i => i.status === 'ready').length
    const fallbackCount = afterCountCap.filter(i => i.status === 'static-fallback' && i.error === 'quota-exhausted').length
    expect(seq).toBe(1)
    expect(readyCount).toBe(1)
    expect(fallbackCount).toBe(1)

    // Switch to cost cap on a new budget day ($0.005 daily maximum, $0.002 per image) and trigger regenerate on v2
    h.clock.advanceBy(24 * 3600_000)
    expect(h.scenes.command({
      type: 'world.scenes.configure',
      expectedRevision: 1,
      enabled: true,
      target: { kind: 'service' },
      limit: { mode: 'cost', dailyMaximum: { currency: 'USD', micros: 5000 }, costPerImageMicros: 2000 },
    }, 'book:1')).toBeUndefined()
    expect(h.scenes.command({ type: 'world.scenes.regenerate', visitId: v2.outing.id }, 'book:1')).toBeUndefined()
    await h.scenes.idle()
    await microtasks()
    expect(seq).toBe(2)
    expect(h.scenes.view('book:1').settings.usageToday.reservedMicros).toEqual({ currency: 'USD', micros: 2000 })

    h.budget.reserve('manual-cost-exhaust', { currency: 'USD', micros: 3000 })
    expect(() => h.budget.reserve('manual-cost-over', { currency: 'USD', micros: 1000 })).toThrow()

    // Unlimited exemption allows subsequent regeneration even with cost/call caps exhausted
    expect(h.scenes.command({
      type: 'world.scenes.configure',
      expectedRevision: 2,
      enabled: true,
      target: { kind: 'service' },
      limit: { mode: 'unlimited' },
    }, 'book:1')).toBeUndefined()
    expect(h.scenes.command({ type: 'world.scenes.regenerate', visitId: v1.outing.id }, 'book:1')).toBeUndefined()
    await h.scenes.idle()
    await microtasks()
    expect(seq).toBe(3)
    h.scenes.close()
  })

  it('falls back to static assets on HTTP 500 and 429 without mutating life facts', async () => {
    const h = setupHarness()
    await h.scenes.syncImageProvider()
    const v500 = makeBookstoreOuting({ id: 'outing-err-500', departedAtMs: 1_700_000_000_000 })
    const snapshotBefore = JSON.stringify({ outings: [v500.outing], items: v500.items })
    h.setLifeFacts([v500.outing], v500.items)

    vi.stubGlobal('fetch', vi.fn(async () => new Response('upstream error', { status: 500 })))
    expect(h.scenes.command({
      type: 'world.scenes.configure',
      expectedRevision: 0,
      enabled: true,
      target: { kind: 'service' },
      limit: { mode: 'count', dailyCalls: 5 },
    }, 'book:1')).toBeUndefined()
    await h.scenes.idle()
    await microtasks()

    const firstItem = h.scenes.view('book:1').items[0]
    expect(firstItem.status).toBe('static-fallback')
    expect(firstItem.error).toBe('unavailable')
    expect(JSON.stringify({ outings: [v500.outing], items: v500.items })).toBe(snapshotBefore)

    vi.stubGlobal('fetch', vi.fn(async () => new Response('rate limit', { status: 429 })))
    expect(h.scenes.command({ type: 'world.scenes.regenerate', visitId: v500.outing.id }, 'book:1')).toBeUndefined()
    await h.scenes.idle()
    await microtasks()

    const secondItem = h.scenes.view('book:1').items[0]
    expect(secondItem.status).toBe('static-fallback')
    expect(secondItem.error).toBe('quota-exhausted')
    expect(JSON.stringify({ outings: [v500.outing], items: v500.items })).toBe(snapshotBefore)
    h.scenes.close()
  })

  it.each([502, 504])('records an unknown outcome for HTTP %i without retrying', async (status) => {
    const h = setupHarness()
    const execute = observeImageExecutor(h)
    const fetchSpy = vi.fn(async () => new Response('gateway error', { status }))
    vi.stubGlobal('fetch', fetchSpy)
    const { outing, items } = makeBookstoreOuting()
    h.setLifeFacts([outing], items)
    await h.scenes.syncImageProvider()
    expect(h.scenes.command(enableImageService, 'book:1')).toBeUndefined()
    await h.scenes.idle()

    expect(execute).toHaveBeenCalledTimes(1)
    await expect(execute.mock.results[0].value).resolves.toEqual({ kind: 'failed', error: 'unavailable', effect: 'possible' })
    expect(h.scenes.view().items[0]).toMatchObject({ status: 'outcome_unknown', error: 'outcome-unknown' })
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    h.scenes.close()
  })

  it('keeps the effect uncertain when a successful response loses its body stream', async () => {
    const h = setupHarness()
    const execute = observeImageExecutor(h)
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new ReadableStream({
      start(controller) {
        controller.error(new TypeError('connection closed during body read'))
      },
    }), { status: 200 })))
    const { outing, items } = makeBookstoreOuting()
    h.setLifeFacts([outing], items)
    await h.scenes.syncImageProvider()
    expect(h.scenes.command(enableImageService, 'book:1')).toBeUndefined()
    await h.scenes.idle()

    expect(execute).toHaveBeenCalledTimes(1)
    await expect(execute.mock.results[0].value).resolves.toEqual({ kind: 'failed', error: 'unavailable', effect: 'possible' })
    expect(h.scenes.view().items[0]).toMatchObject({ status: 'outcome_unknown', error: 'outcome-unknown' })
    h.scenes.close()
  })

  it('cancels an oversized streamed image response without reading the rest of the body', async () => {
    const h = setupHarness()
    const execute = observeImageExecutor(h)
    const cancel = vi.fn()
    const bytes = new Uint8Array(8 * 1024 * 1024)
    let chunks = 0
    const response = new Response(new ReadableStream({
      pull(controller) {
        chunks++
        if (chunks <= 4) controller.enqueue(bytes)
        else controller.close()
      },
      cancel,
    }, { highWaterMark: 0 }))
    const json = vi.spyOn(response, 'json')
    vi.stubGlobal('fetch', vi.fn(async () => response))
    const { outing, items } = makeBookstoreOuting()
    h.setLifeFacts([outing], items)
    await h.scenes.syncImageProvider()
    expect(h.scenes.command(enableImageService, 'book:1')).toBeUndefined()
    await h.scenes.idle()

    expect(chunks).toBe(4)
    expect(cancel).toHaveBeenCalledTimes(1)
    expect(json).not.toHaveBeenCalled()
    await expect(execute.mock.results[0].value).resolves.toEqual({ kind: 'failed', error: 'invalid', effect: 'none' })
    expect(h.scenes.view().items[0]).toMatchObject({ status: 'static-fallback', error: 'invalid' })
    h.scenes.close()
  })

  it.each(['base64', 'items', 'bodyless'] as const)('rejects an oversized %s image response before decoding PNG bytes', async limit => {
    const h = setupHarness()
    const execute = observeImageExecutor(h)
    const data = limit === 'base64' ? [{ b64_json: 'A'.repeat(23_000_001) }]
      : Array.from({ length: 5 }, () => ({ b64_json: makeTestPng([10, 20, 30]).toString('base64') }))
    const text = vi.fn(async () => JSON.stringify({ data: data.slice(0, 1), padding: 'é'.repeat(13 * 1024 * 1024) }))
    const response = limit === 'bodyless'
      ? Object.assign(new Response(null), { text })
      : new Response(JSON.stringify({ data }))
    vi.stubGlobal('fetch', vi.fn(async () => response))
    const { outing, items } = makeBookstoreOuting()
    h.setLifeFacts([outing], items)
    await h.scenes.syncImageProvider()
    expect(h.scenes.command(enableImageService, 'book:1')).toBeUndefined()
    await h.scenes.idle()

    await expect(execute.mock.results[0].value).resolves.toEqual({ kind: 'failed', error: 'invalid', effect: 'none' })
    if (limit === 'bodyless') expect(text).toHaveBeenCalledTimes(1)
    expect(h.scenes.view().items[0].artifact).toBeNull()
    h.scenes.close()
  })

  const sceneOutcomes = [
    { status: 'ready', scene: 'ready', error: null, useReconcile: false },
    { status: 'failed', scene: 'static-fallback', error: 'invalid', useReconcile: true },
    { status: 'cancelled', scene: 'static-fallback', error: 'cancelled', useReconcile: false },
    { status: 'outcome_unknown', scene: 'outcome_unknown', error: 'outcome-unknown', useReconcile: true },
  ] as const

  it.each(sceneOutcomes)('keeps a pending visit generating until the task becomes $status', async ({ status, scene, error, useReconcile }) => {
    const h = setupHarness()
    const { outing, items } = makeBookstoreOuting()
    h.setLifeFacts([outing], items)
    const fetchSpy = vi.fn(async () => new Response(JSON.stringify({
      data: [{ b64_json: makeTestPng([15, 20, 25]).toString('base64') }],
    })))
    vi.stubGlobal('fetch', fetchSpy)
    const start = h.hub.start
    const hubView = h.hub.view
    let projection: ArtifactTaskState | undefined
    let taskId: string | null = null
    const startSpy = vi.spyOn(h.hub, 'start').mockImplementation(async (permit, settings) => {
      const result = await start(permit, settings)
      taskId = result.taskId
      projection = { ...hubView().tasks.find(task => task.id === taskId)!, status: 'pending', output: null }
      return { ...result, artifact: null }
    })
    vi.spyOn(h.hub, 'view').mockImplementation(client => {
      const snapshot = hubView(client)
      return { ...snapshot, tasks: snapshot.tasks.map(task => task.id === taskId && projection ? projection : task) }
    })
    await h.scenes.syncImageProvider()
    expect(h.scenes.command(enableImageService, 'book:1')).toBeUndefined()
    await h.scenes.idle()

    const realTask = hubView().tasks[0]
    expect(h.scenes.view('book:1').items[0]).toMatchObject({
      status: 'generating', taskId, generationId: realTask.generationId, artifact: null, error: null, canRegenerate: false,
    })
    const facts = openArtifactFacts(join(h.dataDir, worldScenesRuntimePath(baseScope().owner)), 'facts', worldSceneFactSchema)
    expect(facts.records().at(-1)).toMatchObject({ status: 'generating', taskId, generationId: realTask.generationId, error: null })
    expect(h.scenes.command({ type: 'world.scenes.regenerate', visitId: outing.id }, 'book:1')).toBe('busy')

    projection = { ...realTask, status, output: status === 'ready' ? realTask.output : null, error }
    if (useReconcile) {
      h.scenes.reconcile()
      expect(facts.records().at(-1)).toMatchObject({ status: scene, taskId, error })
    }
    expect(h.scenes.view('book:1').items[0]).toMatchObject({
      status: scene, taskId, generationId: realTask.generationId, error, artifact: projection.output,
    })
    expect(facts.records().at(-1)).toMatchObject({ status: scene, taskId, error })
    expect(startSpy).toHaveBeenCalledTimes(1)
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    h.scenes.close()
    h.hub.close()
  })

  it.each([
    { status: 'ready', recordedId: true },
    { status: 'ready', recordedId: false },
    { status: 'outcome_unknown', recordedId: true },
    { status: 'static-fallback', recordedId: true },
    { status: 'static-fallback', recordedId: false },
  ] as const)('reconciles an interrupted vignette to $status at startup (recorded task ID: $recordedId)', async ({ status, recordedId }) => {
    const h = setupHarness()
    const { outing, items } = makeBookstoreOuting()
    h.setLifeFacts([outing], items)
    const fetchSpy = vi.fn(async () => status === 'ready'
      ? new Response(JSON.stringify({ data: [{ b64_json: makeTestPng([15, 20, 25]).toString('base64') }] }))
      : new Response('provider unavailable', { status: status === 'outcome_unknown' ? 504 : 500 }))
    vi.stubGlobal('fetch', fetchSpy)
    let settleTask!: () => void
    const taskSettled = new Promise<void>(resolve => { settleTask = resolve })
    let releaseStart!: () => void
    const waitToReturn = new Promise<void>(resolve => { releaseStart = resolve })
    const start = h.hub.start
    const startSpy = vi.spyOn(h.hub, 'start').mockImplementation(async (permit, settings) => {
      const result = await start(permit, settings)
      settleTask()
      await waitToReturn
      return result
    })
    await h.scenes.syncImageProvider()
    expect(h.scenes.command(enableImageService, 'book:1')).toBeUndefined()
    await taskSettled

    const task = h.hub.view().tasks[0]
    const ledger = openArtifactFacts(join(h.dataDir, worldScenesRuntimePath(baseScope().owner)), 'facts', worldSceneFactSchema)
    const latest = ledger.records().at(-1)
    if (latest?.kind !== 'vignette') throw new Error('Missing vignette fixture')
    h.scenes.close()
    h.hub.close()
    releaseStart()
    await startSpy.mock.results[0].value
    // Move the attempt past any known task for the missing-task case.
    const missing = status === 'static-fallback' && !recordedId
    ledger.append({
      ...latest, status: 'generating', artifact: null, error: null,
      taskId: recordedId ? task.id : null, generationId: recordedId ? task.generationId : null,
      atMs: task.createdAtMs + (missing ? 1 : 0),
    })
    const reopened = setupHarness(imageServiceConfig, { dataDir: h.dataDir, resourceRoot: h.resourceRoot })
    expect(ledger.records().at(-1)).toMatchObject({
      status, taskId: missing ? null : task.id, generationId: missing ? null : task.generationId,
      artifact: task.output, error: missing ? 'unavailable' : task.error,
    })
    reopened.setLifeFacts([outing], items)
    await reopened.scenes.syncImageProvider()
    reopened.scenes.reconcile()
    await reopened.scenes.idle()
    expect(reopened.scenes.view('book:1').items[0].status).toBe(status)
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    reopened.scenes.close()
    reopened.hub.close()
  })

  it('recovers the latest task for a legacy generating row that copied the previous task ID', async () => {
    const h = setupHarness()
    const { outing, items } = makeBookstoreOuting()
    h.setLifeFacts([outing], items)
    const fetchSpy = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: [{ b64_json: makeTestPng([15, 20, 25]).toString('base64') }] })))
      .mockResolvedValueOnce(new Response('gateway timeout', { status: 504 }))
    vi.stubGlobal('fetch', fetchSpy)
    await h.scenes.syncImageProvider()
    expect(h.scenes.command(enableImageService, 'book:1')).toBeUndefined()
    await h.scenes.idle()
    const ledger = openArtifactFacts(join(h.dataDir, worldScenesRuntimePath(baseScope().owner)), 'facts', worldSceneFactSchema)
    const prior = ledger.records().at(-1)
    if (prior?.kind !== 'vignette' || prior.status !== 'ready') throw new Error('Missing prior vignette fixture')
    h.clock.advanceBy(1)
    expect(h.scenes.command({ type: 'world.scenes.regenerate', visitId: outing.id }, 'book:1')).toBeUndefined()
    await h.scenes.idle()
    const task = h.hub.view().tasks[0]
    expect(task).toMatchObject({ status: 'outcome_unknown' })
    h.scenes.close()
    h.hub.close()
    ledger.append(prior)
    ledger.append({ ...prior, status: 'generating', atMs: task.createdAtMs })

    const reopened = setupHarness(imageServiceConfig, { dataDir: h.dataDir, resourceRoot: h.resourceRoot })
    expect(ledger.records().at(-1)).toMatchObject({
      taskId: task.id, generationId: task.generationId, artifact: prior.artifact, error: 'outcome-unknown',
    })
    expect(fetchSpy).toHaveBeenCalledTimes(2)
    reopened.scenes.close()
    reopened.hub.close()
  })

  it.each(['timeout', 'restart', 'stale-brief', 'changed-during-review'] as const)(
    'queries the original scene order but only adopts a still-current audited PNG (%s)', async mode => {
      const { outing, items } = makeBookstoreOuting()
      const png = makeTestPng([15, 20, 25])
      let locator: ArtifactTaskLocator | undefined
      let originalDeadline = 0
      let finishReview: (() => void) | undefined
      let reviewStarted: (() => void) | undefined
      const enteredReview = new Promise<void>(resolve => { reviewStarted = resolve })
      const deferReview = new Promise<void>(resolve => { finishReview = resolve })
      let active!: ReturnType<typeof setupHarness>
      const inspect = vi.fn<SceneInspector>(async input => {
        expect(input.deadlineAtMs).toBeGreaterThan(originalDeadline)
        if (mode === 'changed-during-review') {
          reviewStarted?.()
          await deferReview
        }
        return observation(input, active.clock.nowMs())
      })
      const transport = vi.fn(async (input: ArtifactHostRequest): Promise<ArtifactHostReply> => {
        if (input.method === 'provider.start') {
          const r = input.payload.request
          originalDeadline = r.deadlineAtMs
          locator = { taskId: r.id, generationId: r.generationId, operationId: r.operationId, requestHash: r.requestHash, upstreamTaskId: 'fixture-order' }
          return { kind: 'provider', result: { kind: 'pending', task: locator } }
        }
        if (input.method === 'provider.status') {
          expect(input.payload).toEqual(locator)
          const now = active.clock.nowMs()
          const offer: ArtifactOffer = {
            id: 'fixture-scene', version: 1, title: 'Fixture PNG', mime: 'image/png',
            bytes: png.length, sha256: sha(png), sources: [], usage: 'illustration',
            worldEffect: 'none', createdAtMs: now, expiresAtMs: now + 60_000,
          }
          return { kind: 'provider', result: { kind: 'output', task: input.payload, offer } }
        }
        if (input.method === 'artifacts.read') {
          const { grant, offset, maximumBytes } = input.payload
          const chunk = png.subarray(offset, offset + maximumBytes)
          return { kind: 'chunk', chunk: { grantId: grant.id, offerId: grant.offer.id, offset,
            bytes: chunk.length, totalBytes: png.length, sha256: sha(chunk), base64: chunk.toString('base64') } }
        }
        throw new Error('unexpected transport method')
      })
      const register = async (h: ReturnType<typeof setupHarness>, generation: number) => {
        const lease: ExtensionLease = {
          id: 'fixture-lease-' + generation, bindingId: 'fixture-binding', phase: 'active',
          scope: baseScope(), capabilities: ['artifacts.publish', 'providers.register'], authorities: [],
          instance: { pluginId: 'fixture.scenes', instanceId: 'fixture-instance', generation },
          issuedAtMs: h.clock.nowMs(), expiresAtMs: h.clock.nowMs() + 100_000,
        }
        const payload = {
          id: 'fixture-scenes', version: 1, name: 'Fixture', kinds: ['image'], outputMimeTypes: ['image/png'],
          maxOutputBytes: 16 * 1024 * 1024, supportsStatus: true, supportsCancel: false, idempotency: 'operation-id',
        }
        const method = 'providers.register', conversation = null, protocolVersion = 1
        const requestHash = extensionDigest({ protocolVersion, pluginId: lease.instance.pluginId, bindingId: lease.bindingId, method, conversation, payload })
        const raw = artifactPortRequestSchema.parse({ protocolVersion, method, conversation, payload, requestHash,
          instance: lease.instance, bindingId: lease.bindingId, capabilityLease: lease.id, operationId: 'register-' + generation })
        expect(await h.hub.publish(raw, { lease, current: () => true })).toMatchObject({ ok: true })
        return h.hub.view().providers[0].binding
      }

      active = setupHarness(null, { request: transport, inspect })
      const binding = await register(active, 1)
      active.setLifeFacts([outing], items)
      expect(active.scenes.command({ ...enableImageService, target: { kind: 'provider', provider: binding } }, 'book:1')).toBeUndefined()
      await active.scenes.idle()
      expect(active.hub.view().tasks[0].status).toBe('pending')
      if (mode === 'restart' || mode === 'stale-brief') {
        const { dataDir, resourceRoot } = active
        active.scenes.close()
        active.hub.close()
        active = setupHarness(null, { dataDir, resourceRoot, request: transport, inspect })
        await register(active, 2)
        active.setLifeFacts([outing], items)
      }
      active.clock.advanceBy(30_001)
      const pending = active.hub.view().tasks[0]
      expect(pending.status).toBe('outcome_unknown')
      expect(active.scenes.view().items[0].status).toBe('outcome_unknown')

      const change = () => { items[0].instance!.appearance = '米白纸面有细细的纤维，顶端剪成圆角。' }
      if (mode === 'stale-brief') change()
      expect(active.hub.command({ type: 'provider.task.reconcile', taskId: pending.id, expectedRevision: pending.revision }, 'book:1')).toBeUndefined()
      if (mode === 'changed-during-review') {
        await enteredReview
        change()
        finishReview?.()
      }
      for (let i = 0; i < 50; i++) await Promise.resolve()
      const accepts = mode === 'timeout' || mode === 'restart'
      const settled = active.hub.view().tasks[0]
      expect(settled.status).toBe(accepts ? 'ready' : 'outcome_unknown')
      expect(settled.reservation.id).toBe(pending.reservation.id)
      expect(active.budget.todaySummary().reservedCalls).toBe(1)
      expect(active.scenes.view('book:1').items[0]).toMatchObject({ status: accepts ? 'ready' : 'outcome_unknown', taskId: pending.id })
      expect(active.hub.view().artifacts).toHaveLength(accepts ? 1 : 0)
      if (accepts) {
        const origin = active.hub.view().artifacts[0].descriptor.origin
        expect(origin).toMatchObject({ kind: 'provider', requestHash: locator?.requestHash, sceneReceipt: { requestHash: locator?.requestHash, visitId: outing.id } })
      }
      expect(transport.mock.calls.filter(([call]) => call.method === 'provider.start')).toHaveLength(1)
      expect(transport.mock.calls.filter(([call]) => call.method === 'provider.status')).toHaveLength(1)
      if (mode === 'stale-brief') expect(inspect).not.toHaveBeenCalled()
      active.scenes.close()
      active.hub.close()
    },
  )

  it('does not dispatch when the image configuration arrives after the deadline', async () => {
    let resolveConfig!: (value: ImageServiceConfig) => void
    const lateConfig = new Promise<ImageServiceConfig>(resolve => { resolveConfig = resolve })
    const readImageService = vi.fn()
      .mockResolvedValueOnce(imageServiceConfig)
      .mockReturnValueOnce(lateConfig)
    const h = setupHarness(imageServiceConfig, { readImageService })
    const execute = observeImageExecutor(h)
    const fetchSpy = vi.fn(async () => new Response('unexpected dispatch', { status: 500 }))
    vi.stubGlobal('fetch', fetchSpy)
    const { outing, items } = makeBookstoreOuting()
    h.setLifeFacts([outing], items)
    await h.scenes.syncImageProvider()
    expect(h.scenes.command(enableImageService, 'book:1')).toBeUndefined()
    expect(execute).toHaveBeenCalledTimes(1)
    h.clock.advanceBy(execute.mock.calls[0][0].deadlineAtMs - h.clock.nowMs() + 1)
    resolveConfig(imageServiceConfig)

    await expect(execute.mock.results[0].value).resolves.toEqual({ kind: 'failed', error: 'timeout', effect: 'none' })
    await h.scenes.idle()
    expect(fetchSpy).not.toHaveBeenCalled()
    h.scenes.close()
  })

  it('validates command permissions/revisions and supports artifact.hide/show', async () => {
    const h = setupHarness(null)
    await h.scenes.syncImageProvider()
    const facts = makeBookstoreOuting()
    h.setLifeFacts([facts.outing], facts.items)

    // Non-book client denied
    expect(h.scenes.command({
      type: 'world.scenes.configure',
      expectedRevision: 0,
      enabled: false,
      target: null,
      limit: null,
    }, 'ext:other')).toBe('permission-denied')

    // Enabling without configured target fails
    expect(h.scenes.command({
      type: 'world.scenes.configure',
      expectedRevision: 0,
      enabled: true,
      target: { kind: 'service' },
      limit: { mode: 'count', dailyCalls: 3 },
    }, 'book:1')).toBe('inactive')

    // Revision mismatch rejected
    expect(h.scenes.command({
      type: 'world.scenes.configure',
      expectedRevision: 99,
      enabled: false,
      target: null,
      limit: null,
    }, 'book:1')).toBe('stale-version')

    // Configure image service -> enable -> generate -> hide/show
    h.setImageConfig({
      baseUrl: 'https://flare.example.test/v1',
      model: 'gemini-image-flash',
      apiKey: 'secret-test-key',
    })
    await h.scenes.syncImageProvider()
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      data: [{ b64_json: makeTestPng([45, 90, 135]).toString('base64') }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })))

    expect(h.scenes.command({
      type: 'world.scenes.configure',
      expectedRevision: 0,
      enabled: true,
      target: { kind: 'service' },
      limit: { mode: 'count', dailyCalls: 3 },
    }, 'book:1')).toBeUndefined()
    await h.scenes.idle()
    await microtasks()

    const created = h.scenes.view('book:1').items[0]
    expect(created.status).toBe('ready')
    expect(created.hidden).toBe(false)
    expect(created.viewToken).not.toBeNull()

    expect(h.hub.command({ type: 'artifact.hide', viewToken: created.viewToken! }, 'book:1')).toBeUndefined()
    const hiddenView = h.scenes.view('book:1').items[0]
    expect(hiddenView.hidden).toBe(true)
    expect(hiddenView.viewToken).not.toBeNull()
    expect(h.hub.readUser({ viewToken: hiddenView.viewToken!, offset: 0 }, 'book:1')).toEqual({ ok: false, error: 'permission-denied' })

    expect(h.hub.command({ type: 'artifact.show', viewToken: hiddenView.viewToken! }, 'book:1')).toBeUndefined()
    const shownView = h.scenes.view('book:1').items[0]
    expect(shownView.hidden).toBe(false)
    expect(shownView.viewToken).not.toBeNull()
    expect(h.hub.readUser({ viewToken: shownView.viewToken!, offset: 0 }, 'book:1').ok).toBe(true)
    h.scenes.close()
  })
})

describe('world book 05 — verified close-ups', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })
  const generate = () => {
    const png = makeTestPng([224, 191, 120])
    const fetch = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () =>
      new Response(JSON.stringify({ data: [{ b64_json: png.toString('base64') }] })))
    vi.stubGlobal('fetch', fetch)
    return fetch
  }
  const prepare = async (inspect: SceneInspector | null, dailyCalls = 5) => {
    const h = setupHarness(imageServiceConfig, { inspect })
    const facts = makeBookstoreOuting()
    const original = structuredClone(facts)
    h.setLifeFacts([facts.outing], facts.items)
    const fetch = generate()
    await h.scenes.syncImageProvider()
    expect(h.scenes.command({ ...enableImageService, limit: { mode: 'count', dailyCalls } }, 'book:1')).toBeUndefined()
    return { ...h, facts, original, fetch }
  }

  it('distinguishes the three adopted appearances, times of day and protected pixels from an untrusted texture', () => {
    const h = setupHarness()
    const { outing, items } = makeBookstoreOuting()
    const versions = new Set(), prompts = new Set()
    const choices = ['米白纸面有细细的纤维，顶端剪成圆角。', '浅褐色的窄纸条，边沿略有压痕。', '淡灰纸面很平整，一端留着小小的圆孔。']
    for (const appearance of choices) {
      items[0].instance!.appearance = appearance
      const compiled = compileVisitSceneBrief({ outing, items, registry: h.registry, clock: h.clock, nowMs: h.clock.nowMs() })!
      const { brief, placeName, detailLabels, itemLabels } = compiled
      if (brief.kind !== 'visit-scene') throw new Error('missing scene')
      expect(brief.items).toMatchObject([{ instanceId: items[0].id, eventId: outing.visit!.events[0].id, anchorId: 'paper-inset' }])
      const { paper, version } = brief.items[0].bookmark!
      versions.add(version)
      const prompt = buildScenePromptFromBrief({ brief, placeName, detailLabels, itemLabels })
      expect(prompt).not.toContain(items[0].id)
      prompts.add(prompt)
      for (const daypart of ['day', 'evening', 'night'] as const) {
        const trusted = paperCloseup(paper, daypart)
        const result = paperCloseup(paper, daypart, makeTestPng([0, 0, 0]))
        expect(readPaperCloseup(result.bytes)).toEqual({ paper, daypart })
        expect(readPaperCloseup(paperCloseup(paper, daypart, makeTestPng([232, 228, 220]), true).bytes)).toEqual({ paper, daypart })
        let protectedDifferences = 0, changed = 0
        for (let i = 0; i < result.mask.length; i++) {
          if (trusted.pixels.readUInt32BE(i * 4) === result.pixels.readUInt32BE(i * 4)) continue
          if (!result.mask[i]) protectedDifferences++
          changed++
        }
        expect(protectedDifferences).toBe(0)
        expect(changed).toBeGreaterThan(0)
      }
    }
    expect(versions.size).toBe(3)
    expect(prompts.size).toBe(3)
    expect(readPaperCloseup(makeTestPng([240, 203, 91]))).toBeUndefined()
    const closeup = paperCloseup('grey-punched', 'day')
    const changed = validatePng(closeup.bytes)
    changed.decoded[1 + changed.stride * 116 + 200 * 4] ^= 1
    const forged = Buffer.concat([closeup.bytes.subarray(0, 33), pngChunk('IDAT', deflateSync(changed.decoded)), pngChunk('IEND', Buffer.alloc(0))])
    expect(readPaperCloseup(forged)).toBeUndefined()
    h.scenes.close()
  })

  it('publishes the verified composite only, binding final bytes to the visit and provider request', async () => {
    const h = await prepare(null)
    await h.scenes.idle()
    const item = h.scenes.view('book:1').items[0]
    expect(item).toMatchObject({ status: 'ready', bookmark: { paper: 'grey-punched' } })
    const descriptor = h.hub.artifactInfo(item.artifact!.id)!.descriptor
    expect(descriptor.origin).toMatchObject({ kind: 'provider', sceneReceipt: {
      visitId: item.visitId, imageHash: descriptor.ref.sha256, observer: 'local.paper-pixels.v1',
    } })
    expect(h.hub.archiveWorldArtifacts()).toHaveLength(1)
    expect(h.facts).toEqual(h.original)
    h.scenes.close()
  })

  it.each(['missing', 'hash', 'request', 'uncertain', 'wrong-paper', 'extra-paper', 'person', 'text', 'night'] as const)(
    'rejects persistent %s without tokens, artifacts, diary candidates or unbounded requests', async defect => {
      const inspect = vi.fn<SceneInspector>(async input => {
        const row = observation(input, 1_700_000_700_000)
        if (defect === 'missing') return
        if (defect === 'hash') row.imageHash = '0'.repeat(64)
        if (defect === 'request') row.observer.requestId = 'stale'
        if (defect === 'uncertain') row.visiblePeople = null
        if (defect === 'wrong-paper') row.bookmarks = ['brown-pressed']
        if (defect === 'extra-paper') row.bookmarks!.push('ivory-rounded')
        if (defect === 'person') row.visiblePeople = 1
        if (defect === 'text') row.readableText = 'visible'
        if (defect === 'night') row.daypart = 'night'
        return row
      })
      const h = await prepare(inspect)
      await h.scenes.idle()
      const redraw = ['person', 'text', 'night'].includes(defect)
      expect(h.fetch).toHaveBeenCalledTimes(redraw ? 2 : 1)
      expect(inspect).toHaveBeenCalledTimes(2)
      expect(h.scenes.view('book:1').items[0]).toMatchObject({ status: 'static-fallback', artifact: null, viewToken: null })
      expect(h.hub.view('book:1').artifacts).toEqual([])
      expect(h.hub.archiveWorldArtifacts()).toEqual([])
      expect(h.scenes.exportHistoricalRecords().every(row => !row.artifact)).toBe(true)
      expect(h.facts).toEqual(h.original)
      h.scenes.close()
    })

  it('replays the protected paper from source once and rechecks fresh bytes with a new inspection ID', async () => {
    const seen: string[] = [], requests: string[] = []
    const h = await prepare(async input => {
      expect(Object.keys(input).sort()).toEqual(['deadlineAtMs', 'png', 'requestId'])
      seen.push(sha(input.png)); requests.push(input.requestId)
      const row = observation(input, 1_700_000_700_000)
      if (seen.length === 1) row.bookmarks = ['ivory-rounded']
      return row
    })
    await h.scenes.idle()
    expect(new Set(seen).size).toBe(2)
    expect(new Set(requests).size).toBe(2)
    expect(h.fetch).toHaveBeenCalledTimes(1)
    expect(h.scenes.view().items[0].artifact?.sha256).toBe(seen[1])
    h.scenes.close()
  })

  it.each([1, 2])('gates a corrective redraw on the actual daily allowance of %i', async limit => {
    let count = 0
    const h = await prepare(async input => {
      const row = observation(input, 1_700_000_700_000)
      if (!count++) row.daypart = 'night'
      return row
    }, limit)
    await h.scenes.idle()
    expect(h.fetch).toHaveBeenCalledTimes(limit)
    expect(h.scenes.view().items[0].status).toBe(limit === 1 ? 'static-fallback' : 'ready')
    if (limit === 2) expect(String(h.fetch.mock.calls[1][1]?.body)).toContain('Correct the illumination')
    expect(h.hub.view().tasks).toHaveLength(limit)
    h.scenes.close()
  })

  it('never resubmits an ambiguous request, including manual regenerate and after restart', async () => {
    const h = setupHarness()
    const f = makeBookstoreOuting()
    h.setLifeFacts([f.outing], f.items)
    const fetch = vi.fn(async () => new Response('', { status: 504 }))
    vi.stubGlobal('fetch', fetch)
    await h.scenes.syncImageProvider()
    h.scenes.command(enableImageService, 'book:1')
    await h.scenes.idle()
    h.scenes.close()
    h.hub.close()
    const next = setupHarness(imageServiceConfig, { dataDir: h.dataDir, resourceRoot: h.resourceRoot })
    next.setLifeFacts([f.outing], f.items)
    await next.scenes.syncImageProvider()
    next.scenes.reconcile()
    expect(next.scenes.command({ type: 'world.scenes.regenerate', visitId: f.outing.id }, 'book:1')).toBe('outcome-unknown')
    expect(await next.scenes.triggerVisitNow(f.outing.id, true)).toBe('outcome-unknown')
    expect(fetch).toHaveBeenCalledTimes(1)
    next.scenes.close()
  })

  it('rejects a late successful observation for a changed appearance before any blob is admitted', async () => {
    let release!: () => void
    const paused = new Promise<void>(resolve => { release = resolve })
    let started!: () => void
    const entered = new Promise<void>(resolve => { started = resolve })
    const h = await prepare(async input => {
      started()
      await paused
      return observation(input, 1_700_000_700_000)
    })
    await entered
    expect(h.hub.view('book:1').artifacts).toEqual([])
    h.facts.items[0].instance!.appearance = '米白纸面有细细的纤维，顶端剪成圆角。'
    release()
    await h.scenes.idle()
    expect(h.scenes.view('book:1').items[0].viewToken).toBeNull()
    expect(h.hub.archiveWorldArtifacts()).toEqual([])
    h.scenes.close()
  })

  it('never spends on a missing or unrecognised paper without an independent reader', async () => {
    const h = setupHarness(imageServiceConfig, { inspect: null })
    const { outing, items } = makeBookstoreOuting()
    items[0].instance!.appearance = 'unknown legacy appearance'
    h.setLifeFacts([outing], items)
    const fetch = generate()
    await h.scenes.syncImageProvider()
    h.scenes.command(enableImageService, 'book:1')
    await h.scenes.idle()
    expect(h.scenes.view('book:1').items[0]).toMatchObject({ status: 'static-fallback', canRegenerate: false })
    expect(h.scenes.view().items[0].bookmark).toBeUndefined()
    expect(fetch).not.toHaveBeenCalled()
    h.scenes.close()
  })
})
