import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateSync } from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createManualClock } from '../../src/main/clock'
import { createErrorDetailStore } from '../../src/main/errors/detail-store'
import { createWorldRuntimeService } from '../../src/main/world/runtime-service'
import { BetterSqliteWorldAdapter } from '../../src/main/world/storage/world-sqlite'
import { buildTier0Paper, compileVisualToRc1 } from '../../src/main/world/visual/compiler'
import { createAtelierService } from '../../src/main/world/atelier/service'
import type { AtelierClient } from '../../src/main/world/atelier/rc1-client'
import {
  RC1_PROTOCOL,
  RC1_SCHEMA,
  RC1_WORKFLOW,
  type Rc1Job,
  type Rc1Target,
} from '../../src/shared/atelier-rc1'

const cleanups: Array<() => void> = []
afterEach(() => {
  while (cleanups.length) {
    try {
      cleanups.pop()!()
    } catch {
      /* ignore */
    }
  }
})

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  cleanups.push(() => {
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch {
      /* ignore */
    }
  })
  return dir
}

function crc32(bytes: Buffer): number {
  let c = 0xffffffff
  for (let i = 0; i < bytes.length; i++) {
    c ^= bytes[i]
    for (let j = 0; j < 8; j++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1))
  }
  return (c ^ 0xffffffff) >>> 0
}

function pngChunk(type: string, data: Buffer): Buffer {
  const typeBytes = Buffer.from(type, 'ascii')
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length, 0)
  const crcBuf = Buffer.alloc(4)
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBytes, data])), 0)
  return Buffer.concat([len, typeBytes, data, crcBuf])
}

function makeValidPng(rgb: [number, number, number]): Buffer {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(2, 0)
  ihdr.writeUInt32BE(2, 4)
  ihdr[8] = 8
  ihdr[9] = 2
  const raw = Buffer.from([
    0, rgb[0], rgb[1], rgb[2], rgb[0], rgb[1], rgb[2],
    0, rgb[0], rgb[1], rgb[2], rgb[0], rgb[1], rgb[2],
  ])
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ])
}

const LOCAL_TARGET: Rc1Target = {
  workspace_id: 'a1b2c3d4e5f60718293a4b5c6d7e8f90',
  release: 'V1',
  epoch: 1,
  mode: 'local',
}

function makeMockAtelierClient(pngBytes: Buffer, deliveredImmediately: boolean) {
  let delivered = deliveredImmediately
  const sha256 = createHash('sha256').update(pngBytes).digest('hex')
  const runId = 'a1b2c3d4e5f60718293a4b5c6d7e8f90'
  const submittedBodies: string[] = []

  const submit = vi.fn(async (_key: string, body: string) => {
    submittedBodies.push(body)
    const job: Rc1Job = {
      schema: RC1_SCHEMA,
      target: LOCAL_TARGET,
      id: runId,
      release: LOCAL_TARGET.release,
      state: delivered ? 'delivered' : 'running',
      status_url: `/v1/renders/${runId}`,
      image_url: `/v1/renders/${runId}/image`,
      pending: !delivered,
      ready: delivered,
      can_retry: false,
      created: '2026-10-13T10:00:00Z',
      updated: '2026-10-13T10:00:01Z',
      ...(delivered ? { width: 2, height: 2, bytes: pngBytes.length, sha256 } : {}),
    }
    return { ok: true as const, http: 202 as const, exitCode: 0, value: { http: 202 as const, job } }
  })

  const client: AtelierClient = {
    kind: 'memory-mock',
    identity: 'hanaikada-mock-atelier',
    capabilities: async () => ({
      ok: true,
      http: 200,
      exitCode: 0,
      value: {
        protocol: RC1_PROTOCOL,
        workflow: RC1_WORKFLOW,
        schemas: [RC1_SCHEMA],
        target: LOCAL_TARGET,
      },
    }),
    submit,
    lookup: async () => ({ ok: false, category: 'offline_or_auth', definiteNotSent: true }),
    status: async () => ({
      ok: true,
      http: 200,
      exitCode: 0,
      value: {
        http: 200,
        job: {
          schema: RC1_SCHEMA,
          target: LOCAL_TARGET,
          id: runId,
          release: LOCAL_TARGET.release,
          state: delivered ? 'delivered' : 'running',
          status_url: `/v1/renders/${runId}`,
          image_url: `/v1/renders/${runId}/image`,
          pending: !delivered,
          ready: delivered,
          can_retry: false,
          created: '2026-10-13T10:00:00Z',
          updated: '2026-10-13T10:05:00Z',
          ...(delivered ? { width: 2, height: 2, bytes: pngBytes.length, sha256 } : {}),
        },
      },
    }),
    image: async (_id, _expectedJob, outPath) => {
      writeFileSync(outPath, pngBytes)
      return {
        ok: true,
        http: 200,
        exitCode: 0,
        value: { path: outPath, width: 2, height: 2, bytes: pngBytes.length, sha256 },
      }
    },
  }

  return {
    client,
    submit,
    submittedBodies,
    markDelivered: () => { delivered = true },
  }
}

/**
 * Seeds the canonical Hanaikada 3-milestone timeline (Day 13 -> Day 68 -> Day 102)
 * on top of real BetterSqliteWorldAdapter + WorldRuntimeService:
 * - Day 13: Oak leaf tracing rev 1 (half-penciled), resident:linwan not yet introduced by name,
 *           and a private_container envelope inside a closed bag ("写给晴汐的未拆信封").
 * - Day 68: First acquaintance with resident:linwan ("晴汐"), oak leaf advances to rev 2.
 * - Day 102: Finished laminated bookmark rev 3 ("塑封好的高山栎叶脉书签").
 */
function seedHanaikadaTimeline(root: string, clock: ReturnType<typeof createManualClock>) {
  const sqlite = BetterSqliteWorldAdapter.open(join(root, 'world.sqlite'), {
    worldId: 'local',
    initialWallMs: clock.nowMs(),
  })
  const runtime = createWorldRuntimeService({ sqlite, clock, scenarioCartridge: 'hanaikada', changed: () => {} })
  cleanups.push(() => runtime.close())

  // Day 13
  clock.advanceBy(12 * 86_400_000)
  const day13Tick = runtime.engine.getCurrentTick()
  runtime.engine.recordSpecimenRevision({
    entityId: 'spec:oak-leaf',
    label: '半描的高山栎叶脉纸',
    placeId: 'bookstore',
    variant: 'oak-leaf-half-penciled',
    note: '上缘锯齿还未描完的半透明硫酸纸',
    visibility: 'public',
    witnessedBy: ['taozi'],
    atTick: day13Tick,
    dayOfBook: 13,
    dayKey: '2026-10-13',
  })
  // H08 private_container secret inside bag — must NEVER leak into Day 13 visual prompt or negative!
  runtime.engine.recordSpecimenRevision({
    entityId: 'spec:private-bag-letter',
    label: '写给晴汐的未拆信封',
    placeId: 'bookstore',
    variant: 'sealed-bag-letter',
    note: '锁在牛皮纸袋夹层里、写着晴汐名字的未拆信封',
    visibility: 'private_container',
    containerLabel: '扣紧的帆布包夹层',
    witnessedBy: ['resident:linwan'],
    atTick: day13Tick,
    dayOfBook: 13,
    dayKey: '2026-10-13',
  })
  runtime.engine.recordEvent({
    id: 'ev:hanaikada-d13',
    atTick: day13Tick,
    dayOfBook: 13,
    dayKey: '2026-10-13',
    kind: 'encounter',
    placeId: 'bookstore',
    summary: '在旧书店靠窗长桌边，看见有人留下半张描到一半的叶脉硫酸纸。',
    witnessIds: ['taozi'],
    actorId: 'resident:linwan',
    visibility: 'public',
  })

  // Capture Day 13 facts snapshot BEFORE Day 68/102 occur
  const day13Facts = runtime.engine.exportVisualFacts({ dayOfBook: 13 })

  // Day 68: formal introduction -> "晴汐"
  clock.advanceBy(55 * 86_400_000)
  const day68Tick = runtime.engine.getCurrentTick()
  runtime.engine.setAppellation({
    observerId: 'taozi',
    actorId: 'resident:linwan',
    label: '晴汐',
    atTick: day68Tick,
    dayOfBook: 68,
    dayKey: '2026-12-07',
  })
  runtime.engine.recordSpecimenRevision({
    entityId: 'spec:oak-leaf',
    label: '补齐叶脉线稿的高山栎标本',
    placeId: 'bookstore',
    variant: 'oak-leaf-inked',
    note: '和晴汐一起补完了缺口的锯齿叶缘',
    visibility: 'public',
    witnessedBy: ['taozi', 'resident:linwan'],
    atTick: day68Tick,
    dayOfBook: 68,
    dayKey: '2026-12-07',
  })
  runtime.engine.recordEvent({
    id: 'ev:hanaikada-d68',
    atTick: day68Tick,
    dayOfBook: 68,
    dayKey: '2026-12-07',
    kind: 'encounter',
    placeId: 'bookstore',
    summary: '旧书店窗边重逢，原来那位女生叫晴汐。',
    witnessIds: ['taozi', 'resident:linwan'],
    actorId: 'resident:linwan',
    visibility: 'public',
  })

  // Day 102: final laminated bookmark
  clock.advanceBy(34 * 86_400_000)
  const day102Tick = runtime.engine.getCurrentTick()
  runtime.engine.recordSpecimenRevision({
    entityId: 'spec:oak-leaf',
    label: '塑封好的高山栎叶脉书签',
    placeId: 'bookstore',
    variant: 'oak-leaf-laminated-bookmark',
    note: '压平并穿好麻绳的成品叶脉书签',
    visibility: 'public',
    witnessedBy: ['taozi', 'resident:linwan'],
    atTick: day102Tick,
    dayOfBook: 102,
    dayKey: '2027-01-10',
  })
  runtime.engine.recordEvent({
    id: 'ev:hanaikada-d102',
    atTick: day102Tick,
    dayOfBook: 102,
    dayKey: '2027-01-10',
    kind: 'artifact',
    placeId: 'bookstore',
    summary: '晴汐把塑封好的高山栎叶脉书签夹回了那本植物图鉴里。',
    witnessIds: ['taozi', 'resident:linwan'],
    actorId: 'resident:linwan',
    visibility: 'public',
  })

  return { sqlite, runtime, day13Facts }
}

describe('Phase 5 L3 — Hanaikada 3-Mode Matrix (on-time / out-of-order / atelier-off) & H08 Firewall', () => {
  it('verifies H01/H02/H05/H07/H08/H10 across Day 13 -> Day 68 -> Day 102 and all 3 Atelier delivery modes', async () => {
    const root = makeTempDir('lca-l3-hanaikada-')
    const clock = createManualClock(Date.parse('2026-10-01T09:00:00+08:00'))
    const { runtime, day13Facts } = seedHanaikadaTimeline(root, clock)

    // 1. Non-spoiling cross-time historical reading (Day 13 read AFTER Day 102!)
    const page13AfterDay102 = runtime.readBookPage({ dayOfBook: 13 })
    const page102 = runtime.readBookPage({ dayOfBook: 102 })

    const oakOn13 = page13AfterDay102.artifacts.find((a) => a.entityId === 'spec.oak-leaf')
    const oakOn102 = page102.artifacts.find((a) => a.entityId === 'spec.oak-leaf')
    expect(oakOn13?.stateRevision).toBe(1)
    expect(oakOn13?.labelAtPage).toBe('半描的高山栎叶脉纸')
    expect(oakOn13?.artifactVariant).toBe('oak-leaf-half-penciled')
    expect(oakOn102?.stateRevision).toBe(3)
    expect(oakOn102?.labelAtPage).toBe('塑封好的高山栎叶脉书签')

    // H08: private_container bag letter is NEVER exposed on Day 13's Taozi-witnessed page
    expect(page13AfterDay102.artifacts.some((a) => a.entityId === 'spec.private-bag-letter')).toBe(false)
    // Non-spoiling appellation: Day 13 actor card never calls her "晴汐" as appellationAtPage
    const linwanOn13 = page13AfterDay102.actors.find((a) => a.actorId === 'linwan')
    expect(linwanOn13?.appellationAtPage).not.toContain('晴汐')
    expect(linwanOn13?.todayMarginalia?.recognizedLabel).toBe('晴汐')

    // H08 VisualCompiler Four-Gate Firewall on Day 13
    const compiledDay13 = compileVisualToRc1(day13Facts, LOCAL_TARGET)
    expect(compiledDay13.ok).toBe(true)
    const serializedRc1 = compiledDay13.ok ? compiledDay13.canonicalBody : ''
    expect(serializedRc1).not.toContain('写给晴汐的未拆信封')
    expect(serializedRc1).not.toContain('晴汐')
    expect(serializedRc1).not.toContain('帆布包夹层')
    const tier0Day13 = buildTier0Paper(day13Facts)
    expect(tier0Day13.artifacts.map((a) => a.label)).toContain('半描的高山栎叶脉纸')
    expect(tier0Day13.artifacts.map((a) => a.label)).not.toContain('写给晴汐的未拆信封')

    // 2. Mode A — atelier-off (pure Tier 0 offline paper across all days, zero outbound calls)
    const pngOnTime = makeValidPng([46, 102, 134])
    const mockOff = makeMockAtelierClient(pngOnTime, true)
    const atelierOff = createAtelierService({
      root: makeTempDir('lca-l3-off-'),
      clock,
      readLiveFacts: () => runtime.engine.exportVisualFacts({}),
      readFactsForQuery: (q) => runtime.engine.exportVisualFacts(q),
      errorDetails: createErrorDetailStore({ clock }),
      createClient: () => ({ ok: true, client: mockOff.client, label: 'MockAtelier' }),
      changed: () => {},
    })
    cleanups.push(() => atelierOff.close())
    const offSlot13 = atelierOff.buildVisualSlot(day13Facts)
    expect(offSlot13.tier1Atelier.status).toBe('off')
    expect(offSlot13.tier0Paper.artifacts[0]?.label).toBe('半描的高山栎叶脉纸')
    expect(mockOff.submit).not.toHaveBeenCalled()

    // 3. Mode B — on-time synchronous delivery on Day 13
    const mockOnTime = makeMockAtelierClient(pngOnTime, true)
    const atelierOnTime = createAtelierService({
      root: makeTempDir('lca-l3-ontime-'),
      clock,
      readLiveFacts: () => day13Facts,
      readFactsForQuery: () => day13Facts,
      errorDetails: createErrorDetailStore({ clock }),
      createClient: () => ({ ok: true, client: mockOnTime.client, label: 'MockAtelier' }),
      changed: () => {},
    })
    cleanups.push(() => atelierOnTime.close())
    expect((await atelierOnTime.connectWorkspace('D:\\MockAtelier')).ok).toBe(true)
    expect(atelierOnTime.dispatch({ type: 'atelier.mode.set', mode: 'manual_stamp', dailyCap: 3 })).toBeUndefined()
    const onTimeRes = await atelierOnTime.requestRenderForFacts(day13Facts)
    expect(onTimeRes.ok).toBe(true)
    // Verify RC1 payload sent to Atelier NEVER leaked H08 private bag content
    expect(mockOnTime.submittedBodies[0]).not.toContain('写给晴汐的未拆信封')
    expect(mockOnTime.submittedBodies[0]).not.toContain('晴汐')
    const onTimeSlot = atelierOnTime.buildVisualSlot(day13Facts)
    expect(onTimeSlot.tier1Atelier.status).toBe('ready_candidate')
    expect(onTimeSlot.tier1Atelier.pendingCandidates[0]?.placement).toBe('current-candidate')

    // 4. Mode C — out-of-order late delivery: Day 13 starts running while live page moves to Day 102!
    const pngLate = makeValidPng([160, 92, 68])
    const mockLate = makeMockAtelierClient(pngLate, false)
    const day102Facts = runtime.engine.exportVisualFacts({ dayOfBook: 102 })
    let currentLiveFacts = day13Facts
    const atelierLate = createAtelierService({
      root: makeTempDir('lca-l3-late-'),
      clock,
      readLiveFacts: () => currentLiveFacts,
      readFactsForQuery: (q) => (q.dayOfBook === 13 ? day13Facts : day102Facts),
      errorDetails: createErrorDetailStore({ clock }),
      createClient: () => ({ ok: true, client: mockLate.client, label: 'MockAtelier' }),
      pollIntervalMs: 1_000,
      changed: () => {},
    })
    cleanups.push(() => atelierLate.close())
    expect((await atelierLate.connectWorkspace('D:\\MockAtelier')).ok).toBe(true)
    expect(atelierLate.dispatch({ type: 'atelier.mode.set', mode: 'manual_stamp', dailyCap: 3 })).toBeUndefined()

    const startedLate = await atelierLate.requestRenderForFacts(day13Facts)
    expect(startedLate.ok).toBe(true)
    expect(atelierLate.buildVisualSlot(day13Facts).tier1Atelier.status).toBe('rendering')

    // Live book moves forward to Day 102 while Day 13 render is still in flight
    currentLiveFacts = day102Facts
    mockLate.markDelivered()
    clock.advanceBy(1_000)
    await new Promise((resolve) => setTimeout(resolve, 25))

    // Late Day 13 image lands strictly on Day 13 as 'historical-late', NEVER hijacking Day 102 live slot!
    const lateSlot13 = atelierLate.buildVisualSlot(day13Facts)
    const liveSlot102 = atelierLate.buildVisualSlot(day102Facts)
    expect(lateSlot13.tier1Atelier.status).toBe('ready_candidate')
    expect(lateSlot13.tier1Atelier.pendingCandidates[0]?.placement).toBe('historical-late')
    expect(liveSlot102.tier1Atelier.pendingCandidates).toHaveLength(0)
    expect(liveSlot102.tier1Atelier.adoptedCandidate).toBeNull()
  })
})

describe('Phase 5 L3 — Coastal Footpath 3-Record Lifecycle & Unobserved Resident Footprints', () => {
  it('completes sketch -> erase -> sketch -> commit + rain_puddle + unobserved resident footprints', () => {
    const root = makeTempDir('lca-l3-footpath-')
    const clock = createManualClock(Date.parse('2026-10-15T15:00:00+08:00'))
    const sqlite = BetterSqliteWorldAdapter.open(join(root, 'world.sqlite'), {
      worldId: 'local',
      initialWallMs: clock.nowMs(),
    })
    const runtime = createWorldRuntimeService({ sqlite, clock, scenarioCartridge: 'hanaikada', changed: () => {} })
    cleanups.push(() => runtime.close())

    // Record 1: sketch -> erase returns cleanly to blank without committing footpath
    expect(runtime.dispatch(
      { type: 'world.draft.sketch', placeId: 'coast', label: '海岸铅笔小径', note: '先试画一笔' },
      { requestId: 'fp-1', commandHash: 'h-fp-1' },
    )).toBeUndefined()
    const firstId = runtime.view().activeDraft!.draftId
    expect(runtime.view().activeDraft?.stage).toBe('pencil_draft')

    expect(runtime.dispatch(
      { type: 'world.draft.erase', draftId: firstId },
      { requestId: 'fp-2', commandHash: 'h-fp-2' },
    )).toBeUndefined()
    expect(runtime.view().activeDraft).toBeNull()

    // Record 2: sketch -> commit + weather rain adds rain_puddle trace
    expect(runtime.dispatch(
      { type: 'world.draft.sketch', placeId: 'coast', label: '海岸铅笔小径', note: '沿着石阶连到防波堤' },
      { requestId: 'fp-3', commandHash: 'h-fp-3' },
    )).toBeUndefined()
    const secondId = runtime.view().activeDraft!.draftId
    expect(runtime.dispatch(
      { type: 'world.draft.commit', draftId: secondId },
      { requestId: 'fp-4', commandHash: 'h-fp-4' },
    )).toBeUndefined()
    expect(runtime.view().activeDraft?.stage).toBe('committed')

    runtime.recordDraftTrace({
      draftId: secondId,
      trace: 'rain_puddle',
      witnessedByTaozi: true,
      summary: '午后一阵阵雨在新路上留下一小洼积水。',
    })
    expect(runtime.view().activeDraft?.surfaceTraces).toContain('rain_puddle')

    // Record 3: resident walks the committed footpath while Taozi stays inside (unobserved!)
    expect(runtime.view().taozi.inRoom).toBe(true)
    runtime.recordDraftTrace({
      draftId: secondId,
      trace: 'footprints',
      witnessedByTaozi: false,
      summary: '雨后的新石阶旁多了一串浅浅鞋印。',
    })
    expect(runtime.view().activeDraft?.surfaceTraces).toContain('footprints')

    // Verify Taozi did not witness who left the footprints on the event stream
    const livePage = runtime.readBookPage({})
    expect(livePage.worldDraft?.stage).toBe('committed')
    expect(livePage.worldDraft?.surfaceTraces).toEqual(expect.arrayContaining(['rain_puddle', 'footprints']))
    const traceEvents = livePage.entries.filter((e) => e.summary.includes('鞋印'))
    expect(traceEvents.every((e) => !e.witnessIds.includes('taozi'))).toBe(true)
  })
})

describe('Step 3C Atelier Restart Durability — epoch+1 retention & lookup() recovery', () => {
  it('keeps adopted candidate across epoch+1 restart and recovers in-flight order via lookup() without resubmitting', async () => {
    const root = makeTempDir('lca-atelier-restart-')
    const clock = createManualClock(Date.parse('2026-10-01T09:00:00+08:00'))
    const sqlite1 = BetterSqliteWorldAdapter.open(join(root, 'world.sqlite'), {
      worldId: 'local',
      initialWallMs: clock.nowMs(),
    })
    const runtime1 = createWorldRuntimeService({ sqlite: sqlite1, clock, changed: () => {} })
    const day13Facts = runtime1.engine.exportVisualFacts({ dayOfBook: 13 })

    const png1 = makeValidPng([34, 88, 120])
    const sha1 = createHash('sha256').update(png1).digest('hex')
    const runId1 = '11111111111111111111111111111111'
    const png2 = makeValidPng([90, 120, 60])
    const sha2 = createHash('sha256').update(png2).digest('hex')
    const runId2 = '22222222222222222222222222222222'

    let submitCalls = 0
    let lookupCalls = 0
    const mockDir = join(root, 'atelier')
    const mkClient = (deliverSecondOnLookup: boolean): AtelierClient => ({
      kind: 'memory-mock',
      identity: 'restart-mock',
      capabilities: async () => ({
        ok: true, http: 200, exitCode: 0,
        value: { protocol: RC1_PROTOCOL, workflow: RC1_WORKFLOW, schemas: [RC1_SCHEMA], target: LOCAL_TARGET },
      }),
      submit: async () => {
        submitCalls += 1
        const isFirst = submitCalls === 1
        const id = isFirst ? runId1 : runId2
        const bytes = isFirst ? png1 : png2
        const sha = isFirst ? sha1 : sha2
        return {
          ok: true as const, http: 202 as const, exitCode: 0,
          value: {
            http: 202 as const,
            job: {
              schema: RC1_SCHEMA, target: LOCAL_TARGET, id, release: LOCAL_TARGET.release,
              state: isFirst ? 'delivered' : 'running',
              status_url: `/v1/renders/${id}`, image_url: `/v1/renders/${id}/image`,
              pending: !isFirst, ready: isFirst, can_retry: false,
              created: '2026-10-13T10:00:00Z', updated: '2026-10-13T10:00:01Z',
              ...(isFirst ? { width: 2, height: 2, bytes: bytes.length, sha256: sha } : {}),
            },
          },
        }
      },
      lookup: async () => {
        lookupCalls += 1
        if (!deliverSecondOnLookup) return { ok: false, category: 'offline_or_auth', definiteNotSent: true }
        return {
          ok: true, http: 200, exitCode: 0,
          value: {
            http: 200,
            job: {
              schema: RC1_SCHEMA, target: LOCAL_TARGET, id: runId2, release: LOCAL_TARGET.release,
              state: 'delivered',
              status_url: `/v1/renders/${runId2}`, image_url: `/v1/renders/${runId2}/image`,
              pending: false, ready: true, can_retry: false,
              created: '2026-10-13T10:00:00Z', updated: '2026-10-13T10:05:00Z',
              width: 2, height: 2, bytes: png2.length, sha256: sha2,
            },
          },
        }
      },
      status: async (id) => ({
        ok: true, http: 200, exitCode: 0,
        value: {
          http: 200,
          job: {
            schema: RC1_SCHEMA, target: LOCAL_TARGET, id, release: LOCAL_TARGET.release,
            state: 'running', status_url: `/v1/renders/${id}`, image_url: `/v1/renders/${id}/image`,
            pending: true, ready: false, can_retry: false,
            created: '2026-10-13T10:00:00Z', updated: '2026-10-13T10:00:02Z',
          },
        },
      }),
      image: async (id, _job, outPath) => {
        const bytes = id === runId1 ? png1 : png2
        const sha = id === runId1 ? sha1 : sha2
        writeFileSync(outPath, bytes)
        return { ok: true, http: 200, exitCode: 0, value: { path: outPath, width: 2, height: 2, bytes: bytes.length, sha256: sha } }
      },
    })

    const svc1 = createAtelierService({
      root: mockDir, clock,
      readLiveFacts: () => runtime1.engine.exportVisualFacts({}),
      readFactsForQuery: (q) => runtime1.engine.exportVisualFacts(q),
      createClient: () => ({ ok: true, client: mkClient(false), label: 'mock' }),
      changed: () => {},
    })
    await svc1.connectWorkspace(mockDir)
    svc1.dispatch({ type: 'atelier.mode.set', mode: 'manual_stamp', dailyCap: 10 })
    const r1 = await svc1.requestRenderForFacts(day13Facts)
    expect(r1.ok).toBe(true)
    const slotBefore = svc1.buildVisualSlot(day13Facts)
    const cand1 = slotBefore.tier1Atelier.pendingCandidates[0]
    expect(cand1).toBeTruthy()
    expect(svc1.dispatch({
      type: 'atelier.candidate.decide',
      slotId: slotBefore.slotId,
      candidateId: cand1.candidateId,
      decision: 'adopt',
    })).toBeUndefined()

    // Leave a second order in-flight on a different day
    clock.advanceBy(86_400_000)
    const day14Facts = runtime1.engine.exportVisualFacts({ dayOfBook: 2 })
    const r2 = await svc1.requestRenderForFacts(day14Facts)
    expect(r2.ok).toBe(true)
    expect(r2.status).toBe('rendering')
    expect(submitCalls).toBe(2)

    // Simulate crash/restart: close svc1 & sqlite1, reopen (bumps epoch from 1 -> 2!)
    svc1.close()
    runtime1.close()
    const sqlite2 = BetterSqliteWorldAdapter.open(join(root, 'world.sqlite'), {
      worldId: 'local',
      initialWallMs: clock.nowMs(),
    })
    expect(sqlite2.epoch).toBe(sqlite1.epoch + 1)
    const runtime2 = createWorldRuntimeService({ sqlite: sqlite2, clock, changed: () => {} })
    cleanups.push(() => runtime2.close())
    const svc2 = createAtelierService({
      root: mockDir, clock,
      readLiveFacts: () => runtime2.engine.exportVisualFacts({}),
      readFactsForQuery: (q) => runtime2.engine.exportVisualFacts(q),
      createClient: () => ({ ok: true, client: mkClient(true), label: 'mock' }),
      changed: () => {},
    })
    cleanups.push(() => svc2.close())

    // Adopted candidate survives epoch+1 restart!
    const afterSlot13 = svc2.buildVisualSlot(runtime2.engine.exportVisualFacts({ dayOfBook: 13 }))
    expect(afterSlot13.tier1Atelier.status).toBe('adopted')
    expect(afterSlot13.tier1Atelier.adoptedCandidate?.candidateId).toBe(cand1.candidateId)

    // Connecting triggers lookup() recovery with ZERO resubmissions and lands the recovered PNG despite epoch+1
    await svc2.connectWorkspace(mockDir)
    expect(lookupCalls).toBe(1)
    expect(submitCalls).toBe(2)
    expect(svc2.view().recoveredOrderCount).toBe(1)
    const recoveredSlot14 = svc2.buildVisualSlot(runtime2.engine.exportVisualFacts({ dayOfBook: 2 }))
    expect(recoveredSlot14.tier1Atelier.pendingCandidates.length).toBe(1)
    expect(recoveredSlot14.tier1Atelier.pendingCandidates[0]?.runId).toBe(runId2)

    // Backup-restore guard: pre-restore pending orders are marked rejected_scope and never looked up
    clock.advanceBy(86_400_000)
    const day15Facts = runtime2.engine.exportVisualFacts({ dayOfBook: 3 })
    const r3 = await svc2.requestRenderForFacts(day15Facts)
    expect(r3.ok).toBe(true)
    expect(r3.status).toBe('rendering')
    svc2.close()

    const lookupBeforeRestore = lookupCalls
    const svcRestored = createAtelierService({
      root: mockDir, clock,
      restoredFromBackup: true,
      readLiveFacts: () => runtime2.engine.exportVisualFacts({}),
      readFactsForQuery: (q) => runtime2.engine.exportVisualFacts(q),
      createClient: () => ({ ok: true, client: mkClient(true), label: 'mock' }),
      changed: () => {},
    })
    cleanups.push(() => svcRestored.close())
    expect(svcRestored.view().unreconciledOrderCount).toBe(0)
    await svcRestored.connectWorkspace(mockDir)
    expect(lookupCalls).toBe(lookupBeforeRestore)
  })
})
