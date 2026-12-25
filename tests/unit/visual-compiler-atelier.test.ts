import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateSync } from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RC1_PROTOCOL, RC1_SCHEMA, RC1_WORKFLOW, SNAPSHOT_V2_SCHEMA, rc1SceneRequestSchema, type Rc1Job, type Rc1Target } from '../../src/shared/atelier-rc1'
import { createManualClock } from '../../src/main/clock'
import { createErrorDetailStore } from '../../src/main/errors/detail-store'
import { WorldKernelEngine, type VisualMomentFacts } from '../../src/main/world/engine/entelecheia-bridge'
import { BetterSqliteWorldAdapter } from '../../src/main/world/storage/world-sqlite'
import type { AtelierAdoptDebutRequest, AtelierClient } from '../../src/main/world/atelier/rc1-client'
import { validateRc1RequestRaw, verifyRc1Png } from '../../src/main/world/atelier/rc1-wire'
import { verifyAtelierInstallRoot } from '../../src/main/world/atelier/render-cli'
import { createAtelierService } from '../../src/main/world/atelier/service'
import { INLINE_DATA_URL_MAX_CHARS, base64DataUrlToBlob } from '../../src/renderer/src/book/useSafeAtelierImageUrl'
import {
  buildSlotId,
  buildTier0Paper,
  classifyDeliveryPlacement,
  compileVisualToRc1,
} from '../../src/main/world/visual/compiler'

const cleanups: Array<() => void> = []
afterEach(() => {
  for (const fn of cleanups.splice(0).reverse()) fn()
})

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

function makeValidPng(rgb: readonly [number, number, number] = [48, 92, 148]): Buffer {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(2, 0)
  ihdr.writeUInt32BE(2, 4)
  ihdr[8] = 8
  ihdr[9] = 2
  const rows = Buffer.from([
    0, rgb[0], rgb[1], rgb[2], rgb[0], rgb[1], rgb[2],
    0, rgb[0], rgb[1], rgb[2], rgb[0], rgb[1], rgb[2],
  ])
  const idat = deflateSync(rows)
  return Buffer.concat([signature, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', Buffer.alloc(0))])
}

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  cleanups.push(() => {
    try { rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ }
  })
  return dir
}

const LOCAL_TARGET: Rc1Target = {
  workspace_id: 'a1b2c3d4e5f60718293a4b5c6d7e8f90',
  release: 'V1',
  epoch: 1,
  mode: 'local',
}

const EXTERNAL_TARGET: Rc1Target = {
  workspace_id: 'a1b2c3d4e5f60718293a4b5c6d7e8f90',
  release: 'V2',
  epoch: 2,
  mode: 'external',
}

function makeFacts(overrides?: Partial<VisualMomentFacts>): VisualMomentFacts {
  return {
    worldId: 'local',
    branchId: 'main',
    epoch: 1,
    dayOfBook: 13,
    dayKey: '2026-10-13',
    atTick: 18_720,
    eventId: 'ev:hanaikada:d13',
    sceneId: 'scene:coast:d13:ev:hanaikada:d13',
    sceneRevision: 2,
    observerId: 'taozi',
    perspective: 'first_person',
    placeId: 'coast',
    placeLabel: '海堤',
    daypart: 'evening',
    weather: 'clear',
    actors: [
      {
        actorId: 'taozi',
        appellationAtPage: '桃子',
        placeId: 'coast',
        visibleToObserver: false,
        activitySummary: '靠在防波堤边看海面',
      },
      {
        actorId: 'resident:linwan',
        appellationAtPage: '翻图鉴的来客',
        placeId: 'coast',
        visibleToObserver: true,
        activitySummary: '低头整理画夹和速写本',
      },
    ],
    entities: [
      {
        entityId: 'spec:oak-leaf',
        labelAtPage: '半描的高山栎叶脉纸',
        stateRevision: 1,
        artifactVariant: 'oak-leaf-half-penciled',
        descriptionAtPage: '只描了一半叶脉的米白纸片',
        visibility: 'public',
        witnessedBy: ['taozi', 'resident:linwan'],
        establishedAtTick: 18_000,
      },
      {
        entityId: 'spec:secret-petal',
        labelAtPage: '晴汐纸袋里的干花瓣',
        stateRevision: 1,
        artifactVariant: 'hanaikada-petal-hidden',
        descriptionAtPage: '藏在牛皮纸袋夹层里的花筏干花瓣',
        visibility: 'private_container',
        containerLabel: '牛皮纸袋夹层',
        witnessedBy: ['resident:linwan'],
        establishedAtTick: 18_100,
      },
      {
        entityId: 'spec:future-colored',
        labelAtPage: '第102天上色成稿',
        stateRevision: 3,
        artifactVariant: 'oak-leaf-colored',
        descriptionAtPage: '未来才完成的上色版',
        visibility: 'public',
        witnessedBy: ['taozi'],
        establishedAtTick: 99_999,
      },
    ],
    entries: [
      {
        id: 'ev:hanaikada:d13',
        atTick: 18_720,
        dayOfBook: 13,
        dayKey: '2026-10-13',
        kind: 'encounter',
        placeId: 'coast',
        placeLabel: '海堤',
        summary: '傍晚在海堤遇见翻图鉴的来客，聊起半描的叶脉纸。',
        witnessIds: ['taozi', 'resident:linwan'],
        visibility: 'public',
      },
    ],
    worldDraft: {
      draftId: 'draft:footpath',
      placeId: 'coast',
      label: '海岸铅笔小径',
      stage: 'pencil_draft',
      surfaceTraces: ['rain_puddle'],
      updatedAtTick: 18_600,
    },
    ...overrides,
  }
}

describe('Phase 3 VisualCompiler & lca.scene/1 four-gate invariants', () => {
  it('compiles strict lca.scene/1 JSON while stripping H08 private_container and future facts completely', () => {
    const facts = makeFacts()
    const tier0 = buildTier0Paper(facts)

    // Tier 0 includes public established entity with contrastOutline=true, excludes H08 private bag & future tick
    expect(tier0.artifacts).toHaveLength(1)
    expect(tier0.artifacts[0]).toMatchObject({
      entityId: 'spec:oak-leaf',
      variant: 'oak-leaf-half-penciled',
      contrastOutline: true,
    })
    expect(tier0.worldDraftStage).toBe('pencil_draft')
    expect(tier0.surfaceTraces).toEqual(['rain_puddle'])

    const compiled = compileVisualToRc1(facts, LOCAL_TARGET)
    expect(compiled.ok).toBe(true)
    if (!compiled.ok) return

    // Valid against both strict wire validator & Zod schema
    const wireCheck = validateRc1RequestRaw(compiled.canonicalBody, LOCAL_TARGET)
    expect(wireCheck.ok).toBe(true)
    expect(() => rc1SceneRequestSchema.parse(compiled.request)).not.toThrow()

    // First-person camera invariant: observer exists in characters with visible === false
    expect(compiled.request.camera).toEqual({ perspective: 'first_person', observer: 'taozi' })
    expect(compiled.request.characters.find(c => c.id === 'taozi')).toEqual({ id: 'taozi', visible: false })
    expect(compiled.request.characters.find(c => c.id === 'resident:linwan')?.visible).toBe(true)

    // H08 hard invariant: ZERO leakage of private_container petal or future Day 102 label anywhere in payload
    expect(compiled.canonicalBody).not.toContain('晴汐')
    expect(compiled.canonicalBody).not.toContain('纸袋')
    expect(compiled.canonicalBody).not.toContain('花瓣')
    expect(compiled.canonicalBody).not.toContain('第102天')
    expect(compiled.canonicalBody).not.toContain('oak-leaf-colored')
    expect(compiled.canonicalBody).toContain('翻图鉴的来客')
    expect(compiled.canonicalBody).toContain('半描的高山栎叶脉纸')
  })

  it('refuses external mode when unauthorized and refuses unsupported hard constraints without silent downgrade', () => {
    const facts = makeFacts()

    const refusedExt = compileVisualToRc1(facts, EXTERNAL_TARGET, { externalAuthorized: false })
    expect(refusedExt.ok).toBe(false)
    if (!refusedExt.ok) {
      expect(refusedExt.status).toBe('refused_local_only')
      expect(refusedExt.code).toBe('external_not_authorized')
    }

    const refusedConstraint = compileVisualToRc1(facts, LOCAL_TARGET, {
      requiresUnsupportedHardConstraint: 'exact_crease_angle_37deg',
    })
    expect(refusedConstraint.ok).toBe(false)
    if (!refusedConstraint.ok) {
      expect(refusedConstraint.status).toBe('refused_local_only')
      expect(refusedConstraint.code).toBe('unsupported_hard_constraint')
    }

    const authorizedExt = compileVisualToRc1(facts, EXTERNAL_TARGET, { externalAuthorized: true })
    expect(authorizedExt.ok).toBe(true)
  })

  it('classifies current, historical-late, and cross-branch/epoch deliveries accurately', () => {
    const live = {
      worldId: 'local',
      branchId: 'main',
      epoch: 3,
      eventId: 'ev:2',
      sceneId: 'scene:2',
      sceneRevision: 5,
      intentGen: 2,
    }

    expect(classifyDeliveryPlacement({ ...live }, live)).toEqual({ outcome: 'current-candidate' })
    expect(classifyDeliveryPlacement({ ...live, eventId: 'ev:1', sceneId: 'scene:1' }, live)).toEqual({
      outcome: 'historical-late',
      lateReason: 'event-advanced',
    })
    expect(classifyDeliveryPlacement({ ...live, sceneRevision: 4 }, live)).toEqual({
      outcome: 'historical-late',
      lateReason: 'revision-superseded',
    })
    expect(classifyDeliveryPlacement({ ...live, intentGen: 1 }, live)).toEqual({
      outcome: 'historical-late',
      lateReason: 'intent-replaced',
    })
    expect(classifyDeliveryPlacement({ ...live, branchId: 'fork-1' }, live)).toMatchObject({ outcome: 'rejected-scope' })
    expect(classifyDeliveryPlacement({ ...live, epoch: 2 }, live)).toMatchObject({ outcome: 'rejected-scope' })
  })
})

describe('Phase 3 Product AtelierService (off / manual_stamp / external escalation / late delivery)', () => {
  function makeMockClient(initialTarget: Rc1Target, pngBytes: Buffer) {
    let target = initialTarget
    let deliveredNow = true
    const sha256 = createHash('sha256').update(pngBytes).digest('hex')
    const runId = '0123456789abcdef0123456789abcdef'
    const submitSpy = vi.fn(async () => {
      const job: Rc1Job = {
        schema: RC1_SCHEMA,
        target,
        id: runId,
        release: target.release,
        state: deliveredNow ? 'delivered' : 'running',
        status_url: `/v1/renders/${runId}`,
        image_url: `/v1/renders/${runId}/image`,
        pending: !deliveredNow,
        ready: deliveredNow,
        can_retry: false,
        created: '2026-10-13T10:00:00Z',
        updated: '2026-10-13T10:00:01Z',
        ...(deliveredNow ? { width: 2, height: 2, bytes: pngBytes.length, sha256 } : {}),
      }
      return { ok: true as const, http: 202 as const, exitCode: 0, value: { http: 202 as const, job } }
    })

    const client: AtelierClient = {
      kind: 'memory-mock',
      identity: 'mock-atelier:1',
      capabilities: async () => ({
        ok: true,
        http: 200,
        exitCode: 0,
        value: {
          protocol: RC1_PROTOCOL,
          workflow: RC1_WORKFLOW,
          schemas: [RC1_SCHEMA],
          target,
        },
      }),
      submit: submitSpy,
      lookup: async () => ({ ok: false, category: 'offline_or_auth', definiteNotSent: true }),
      status: async () => ({
        ok: true,
        http: 200,
        exitCode: 0,
        value: {
          http: 200,
          job: {
            schema: RC1_SCHEMA,
            target,
            id: runId,
            release: target.release,
            state: 'delivered',
            status_url: `/v1/renders/${runId}`,
            image_url: `/v1/renders/${runId}/image`,
            pending: false,
            ready: true,
            can_retry: false,
            created: '2026-10-13T10:00:00Z',
            updated: '2026-10-13T10:00:02Z',
            width: 2,
            height: 2,
            bytes: pngBytes.length,
            sha256,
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
      submitSpy,
      setTarget: (next: Rc1Target) => { target = next },
      setDeliveredNow: (v: boolean) => { deliveredNow = v },
    }
  }

  it('serves Tier 0 cleanly when mode is off, then supports connect -> render -> verify -> adopt -> readAsset', async () => {
    const root = makeTempDir('lca-atelier-svc-')
    const clock = createManualClock(Date.parse('2026-10-13T10:00:00+08:00'))
    const png = makeValidPng([34, 88, 132])
    const mock = makeMockClient(LOCAL_TARGET, png)
    const facts = makeFacts()
    const errorDetails = createErrorDetailStore({ clock })

    const svc = createAtelierService({
      root,
      clock,
      readLiveFacts: () => facts,
      readFactsForQuery: () => facts,
      errorDetails,
      createClient: () => ({ ok: true, client: mock.client, label: 'MockAtelier' }),
      changed: () => {},
    })
    cleanups.push(() => svc.close())

    // Default mode is off -> zero submits, full Tier 0 paper slot
    expect(svc.view().mode).toBe('off')
    const offSlot = svc.buildVisualSlot(facts)
    expect(offSlot.tier0Paper.artifacts).toHaveLength(1)
    expect(offSlot.tier1Atelier.status).toBe('off')
    expect(offSlot.canRequestRender).toBe(false)

    // Connect & enable manual_stamp
    const connected = await svc.connectWorkspace('D:\\MockAtelier')
    expect(connected.ok).toBe(true)
    expect(svc.view().status).toBe('ready_local')
    expect(svc.dispatch({ type: 'atelier.mode.set', mode: 'manual_stamp', dailyCap: 2 })).toBeUndefined()

    // Request render -> verified PNG stored under opaque viewToken
    const renderRes = await svc.requestRenderForFacts(facts)
    expect(renderRes.ok).toBe(true)
    expect(mock.submitSpy).toHaveBeenCalledTimes(1)

    const readySlot = svc.buildVisualSlot(facts)
    expect(readySlot.tier1Atelier.status).toBe('ready_candidate')
    expect(readySlot.tier1Atelier.pendingCandidates).toHaveLength(1)
    const cand = readySlot.tier1Atelier.pendingCandidates[0]
    expect(cand.placement).toBe('current-candidate')

    const asset = svc.readAsset(cand.viewToken)
    expect(asset).not.toBeNull()
    expect(asset?.mime).toBe('image/png')
    expect(asset?.dataUrl.startsWith('data:image/png;base64,')).toBe(true)

    // Adopt candidate
    expect(svc.dispatch({
      type: 'atelier.candidate.decide',
      slotId: readySlot.slotId,
      candidateId: cand.candidateId,
      decision: 'adopt',
    })).toBeUndefined()

    const adoptedSlot = svc.buildVisualSlot(facts)
    expect(adoptedSlot.tier1Atelier.status).toBe('adopted')
    expect(adoptedSlot.tier1Atelier.adoptedCandidate?.candidateId).toBe(cand.candidateId)
  })

  it('pauses on local -> external escalation until user explicitly confirms', async () => {
    const root = makeTempDir('lca-atelier-ext-')
    const clock = createManualClock(Date.parse('2026-10-13T10:00:00+08:00'))
    const png = makeValidPng([120, 64, 48])
    const mock = makeMockClient(LOCAL_TARGET, png)
    const facts = makeFacts()

    const svc = createAtelierService({
      root,
      clock,
      readLiveFacts: () => facts,
      readFactsForQuery: () => facts,
      createClient: () => ({ ok: true, client: mock.client, label: 'MockAtelier' }),
      changed: () => {},
    })
    cleanups.push(() => svc.close())

    await svc.connectWorkspace('D:\\MockAtelier')
    svc.dispatch({ type: 'atelier.mode.set', mode: 'manual_stamp' })

    // Escalate Atelier target from local -> external
    mock.setTarget(EXTERNAL_TARGET)
    const blocked = await svc.requestRenderForFacts(facts)
    expect(blocked.ok).toBe(false)
    expect(blocked.status).toBe('refused_local_only')
    expect(svc.view().status).toBe('paused_external_escalation')
    expect(mock.submitSpy).toHaveBeenCalledTimes(0)

    // Confirm external escalation -> now allowed
    expect(svc.dispatch({ type: 'atelier.external.confirm', confirm: true })).toBeUndefined()
    expect(svc.view().status).toBe('ready_external')

    const allowed = await svc.requestRenderForFacts(facts)
    expect(allowed.ok).toBe(true)
    expect(mock.submitSpy).toHaveBeenCalledTimes(1)
  })

  it('routes late out-of-order delivery to historical-late without hijacking the live page', async () => {
    const root = makeTempDir('lca-atelier-late-')
    const clock = createManualClock(Date.parse('2026-10-13T10:00:00+08:00'))
    const png = makeValidPng([24, 140, 90])
    const mock = makeMockClient(LOCAL_TARGET, png)
    mock.setDeliveredNow(false)

    const day13Facts = makeFacts({ dayOfBook: 13, eventId: 'ev:d13', sceneId: 'scene:d13', sceneRevision: 2 })
    let liveFacts = day13Facts

    const svc = createAtelierService({
      root,
      clock,
      readLiveFacts: () => liveFacts,
      readFactsForQuery: () => day13Facts,
      createClient: () => ({ ok: true, client: mock.client, label: 'MockAtelier' }),
      pollIntervalMs: 1_000,
      changed: () => {},
    })
    cleanups.push(() => svc.close())

    await svc.connectWorkspace('D:\\MockAtelier')
    svc.dispatch({ type: 'atelier.mode.set', mode: 'manual_stamp' })

    const started = await svc.requestRenderForFacts(day13Facts)
    expect(started.ok).toBe(true)
    expect(started.status).toBe('rendering')

    // Advance live world to Day 14 before the Day 13 render finishes
    liveFacts = makeFacts({ dayOfBook: 14, eventId: 'ev:d14', sceneId: 'scene:d14', sceneRevision: 5 })
    clock.advanceBy(1_000)
    await new Promise(resolve => setTimeout(resolve, 25))

    // Live Day 14 page stays clean (NOT hijacked by Day 13's late delivery)
    const day14Slot = svc.buildVisualSlot(liveFacts)
    expect(day14Slot.tier1Atelier.adoptedCandidate).toBeNull()
    expect(day14Slot.tier1Atelier.pendingCandidates).toHaveLength(0)

    // Historical Day 13 page carries the late candidate tagged as historical-late
    const day13Slot = svc.buildVisualSlot(day13Facts)
    expect(day13Slot.slotId).toBe(buildSlotId(day13Facts))
    expect(day13Slot.tier1Atelier.historicalLateCount).toBe(1)
    expect(day13Slot.tier1Atelier.pendingCandidates[0]?.placement).toBe('historical-late')
    expect(day13Slot.tier1Atelier.pendingCandidates[0]?.lateReason).toBe('event-advanced')
  })

  it('verifies PNG integrity and rejects invalid Atelier install roots safely', () => {
    const valid = makeValidPng()
    const sha = createHash('sha256').update(valid).digest('hex')
    expect(verifyRc1Png(valid, { width: 2, height: 2, bytes: valid.length, sha256: sha }).ok).toBe(true)
    expect(verifyRc1Png(Buffer.from('not-a-png'), { width: 2, height: 2, bytes: 9, sha256: createHash('sha256').update('not-a-png').digest('hex') }).ok).toBe(false)

    expect(verifyAtelierInstallRoot('relative/path').ok).toBe(false)
    expect(verifyAtelierInstallRoot('\\\\server\\share\\atelier').ok).toBe(false)

    const emptyRoot = makeTempDir('lca-empty-atelier-')
    expect(verifyAtelierInstallRoot(emptyRoot).ok).toBe(false)

    // Valid directory layout passes root check
    const fakeRoot = makeTempDir('lca-valid-atelier-')
    mkdirSync(join(fakeRoot, '.local', 'atelier-v2', 'runtime', 'python'), { recursive: true })
    mkdirSync(join(fakeRoot, 'v2'), { recursive: true })
    writeFileSync(join(fakeRoot, '.local', 'atelier-v2', 'runtime', 'python', 'python.exe'), 'stub-python')
    writeFileSync(join(fakeRoot, 'v2', 'render.py'), '# stub render cli')
    const okRoot = verifyAtelierInstallRoot(fakeRoot)
    expect(okRoot.ok).toBe(true)
  })

  it('aborts fail-closed when pre-send order WAL write fails before submit (#104)', async () => {
    const root = makeTempDir('lca-atelier-wal-fail-')
    const clock = createManualClock(Date.parse('2026-10-13T10:00:00+08:00'))
    const png = makeValidPng([40, 80, 120])
    const mock = makeMockClient(LOCAL_TARGET, png)
    const facts = makeFacts()

    const svc = createAtelierService({
      root,
      clock,
      readLiveFacts: () => facts,
      readFactsForQuery: () => facts,
      writeOrderRecord: () => { throw new Error('ENOSPC') },
      createClient: () => ({ ok: true, client: mock.client, label: 'MockAtelier' }),
      changed: () => {},
    })
    cleanups.push(() => svc.close())

    await svc.connectWorkspace('D:\\MockAtelier')
    svc.dispatch({ type: 'atelier.mode.set', mode: 'manual_stamp' })

    const res = await svc.requestRenderForFacts(facts)
    expect(res.ok).toBe(false)
    expect(res.status).toBe('failed')
    expect(mock.submitSpy).toHaveBeenCalledTimes(0)
    expect(svc.view().usedToday).toBe(0)
  })

  it.each(['timeout', 'legacy-delivered', 'index-write', 'final-journal', 'wrong-run', 'corrupt-image'] as const)(
    'reconciles the original delivered order without a second submit (%s, #104)',
    async scenario => {
      const root = makeTempDir('lca-atelier-delivery-restart-')
      const clock = createManualClock(Date.parse('2026-10-13T10:00:00+08:00'))
      const facts = makeFacts()
      const mock = makeMockClient(LOCAL_TARGET, makeValidPng())
      const submit = vi.fn<AtelierClient['submit']>(async (...args) => {
        if (scenario !== 'timeout') return mock.client.submit(...args)
        return { ok: false, category: 'timeout', definiteNotSent: false }
      })
      let delivered: Rc1Job | undefined
      const image = vi.fn<AtelierClient['image']>(async (id, job, path, signal) => {
        delivered = job
        if (image.mock.calls.length === 1 && ['timeout', 'legacy-delivered', 'wrong-run'].includes(scenario)) {
          return { ok: false, category: 'timeout', definiteNotSent: true }
        }
        const result = await mock.client.image(id, job, path, signal)
        if (scenario === 'corrupt-image') writeFileSync(path, 'corrupt PNG')
        return result
      })
      const lookup = vi.fn<AtelierClient['lookup']>(async () => {
        if (scenario === 'timeout' && lookup.mock.calls.length === 1) {
          return mock.client.status('0123456789abcdef0123456789abcdef', LOCAL_TARGET, new AbortController().signal)
        }
        if (scenario === 'timeout' && lookup.mock.calls.length === 2) {
          return { ok: false, category: 'timeout', definiteNotSent: true }
        }
        if (!delivered) throw new Error('missing original delivery')
        const job = scenario === 'wrong-run' ? { ...delivered, id: 'abcdeabcdeabcdeabcdeabcdeabcdeabc' } : delivered
        return { ok: true, exitCode: 0, value: { http: 200, job } }
      })
      const create = (first: boolean) => createAtelierService({
        root, clock, readLiveFacts: () => facts, readFactsForQuery: () => facts,
        createClient: () => ({ ok: true, client: { ...mock.client, submit, image, lookup }, label: 'MockAtelier' }),
        ...(first && scenario === 'index-write' ? { writeCandidateIndex: () => { throw new Error('index unavailable') } } : {}),
        ...(first && scenario === 'final-journal' ? { writeOrderRecord: (path: string, record: unknown) => {
          if ((record as { state: string }).state === 'delivered') throw new Error('interrupted after index commit')
          writeFileSync(path, JSON.stringify(record))
        } } : {}),
        changed: () => {},
      })

      const first = create(true)
      cleanups.push(() => first.close())
      await first.connectWorkspace('MockAtelier')
      first.dispatch({ type: 'atelier.mode.set', mode: 'manual_stamp' })
      const result = await first.requestRenderForFacts(facts)
      expect(result.ok).toBe(scenario === 'final-journal')
      const candidatesBefore = first.buildVisualSlot(facts).tier1Atelier.pendingCandidates
      expect(candidatesBefore).toHaveLength(scenario === 'final-journal' ? 1 : 0)
      if (scenario !== 'final-journal') {
        expect(first.view().unreconciledOrderCount).toBe(scenario === 'corrupt-image' ? 0 : 1)
        if (scenario !== 'corrupt-image') expect((await first.requestRenderForFacts(facts)).ok).toBe(false)
      }
      first.close()

      if (scenario === 'legacy-delivered') {
        const orderDir = join(root, 'orders')
        const path = join(orderDir, readdirSync(orderDir)[0]!)
        const record = JSON.parse(readFileSync(path, 'utf8')) as { state: string }
        writeFileSync(path, JSON.stringify({ ...record, state: 'delivered' }))
      }

      const second = create(false)
      cleanups.push(() => second.close())
      await second.resumePendingOrders()
      if (scenario === 'timeout') {
        expect(second.view().unreconciledOrderCount).toBe(1)
        await second.resumePendingOrders()
      }
      const candidatesAfter = second.buildVisualSlot(facts).tier1Atelier.pendingCandidates
      expect(candidatesAfter).toHaveLength(['wrong-run', 'corrupt-image'].includes(scenario) ? 0 : 1)
      if (scenario === 'final-journal') expect(candidatesAfter).toEqual(candidatesBefore)
      expect(submit).toHaveBeenCalledTimes(1)
      expect(lookup).toHaveBeenCalledTimes(['final-journal', 'corrupt-image'].includes(scenario) ? 0 : scenario === 'timeout' ? 3 : 1)
      for (const call of lookup.mock.calls) expect(call.slice(0, 2)).toEqual(submit.mock.calls[0]!.slice(0, 2))
      expect(image).toHaveBeenCalledTimes(['final-journal', 'wrong-run', 'corrupt-image'].includes(scenario) ? 1 : 2)
      expect(second.view().unreconciledOrderCount).toBe(0)
      expect(second.view().usedToday).toBe(1)

      second.close()
      const third = create(false)
      cleanups.push(() => third.close())
      await third.resumePendingOrders()
      expect(third.buildVisualSlot(facts).tier1Atelier.pendingCandidates).toEqual(candidatesAfter)
      expect(submit).toHaveBeenCalledTimes(1)
      expect(image).toHaveBeenCalledTimes(['final-journal', 'wrong-run', 'corrupt-image'].includes(scenario) ? 1 : 2)
    },
  )

  it('recovers same-process lost submit receipt via read-only lookup, settles 404 without resubmitting, and reconciles transient lookup on restart (#104)', async () => {
    const png = makeValidPng([60, 120, 90])
    const sha256 = createHash('sha256').update(png).digest('hex')
    const runId = 'fedcba9876543210fedcba9876543210'
    const deliveredJob: Rc1Job = {
      schema: RC1_SCHEMA,
      target: LOCAL_TARGET,
      id: runId,
      release: LOCAL_TARGET.release,
      state: 'delivered',
      status_url: `/v1/renders/${runId}`,
      image_url: `/v1/renders/${runId}/image`,
      pending: false,
      ready: true,
      can_retry: false,
      created: '2026-10-13T10:00:00Z',
      updated: '2026-10-13T10:00:01Z',
      width: 2,
      height: 2,
      bytes: png.length,
      sha256,
    }
    const facts = makeFacts()

    // Case A: submit receipt lost (definiteNotSent=false) -> same-process lookup finds delivered job
    {
      const root = makeTempDir('lca-atelier-recover-same-')
      const clock = createManualClock(Date.parse('2026-10-13T10:00:00+08:00'))
      const submitSpy = vi.fn(async () => ({ ok: false as const, category: 'timeout' as const, cause: 'receipt_lost', definiteNotSent: false }))
      const lookupSpy = vi.fn(async () => ({ ok: true as const, http: 200 as const, exitCode: 0, value: { http: 200 as const, job: deliveredJob } }))
      const mock = makeMockClient(LOCAL_TARGET, png)
      const client: AtelierClient = { ...mock.client, submit: submitSpy, lookup: lookupSpy }
      const svc = createAtelierService({
        root,
        clock,
        readLiveFacts: () => facts,
        readFactsForQuery: () => facts,
        createClient: () => ({ ok: true, client, label: 'MockAtelier' }),
        changed: () => {},
      })
      cleanups.push(() => svc.close())
      await svc.connectWorkspace('D:\\MockAtelier')
      svc.dispatch({ type: 'atelier.mode.set', mode: 'manual_stamp' })

      const res = await svc.requestRenderForFacts(facts)
      expect(res.ok).toBe(true)
      expect(submitSpy).toHaveBeenCalledTimes(1)
      expect(lookupSpy).toHaveBeenCalledTimes(1)
      expect(svc.view().recoveredOrderCount).toBe(1)
      expect(svc.buildVisualSlot(facts).tier1Atelier.pendingCandidates).toHaveLength(1)
    }

    // Case B: submit receipt lost -> lookup 404 (definiteNotSent=true) settles failed without resubmitting
    {
      const root = makeTempDir('lca-atelier-recover-404-')
      const clock = createManualClock(Date.parse('2026-10-13T10:00:00+08:00'))
      const submitSpy = vi.fn(async () => ({ ok: false as const, category: 'timeout' as const, cause: 'receipt_lost', definiteNotSent: false }))
      const lookupSpy = vi.fn(async () => ({ ok: false as const, category: 'http_rejected' as const, http: 404, cause: 'order_not_found', definiteNotSent: true }))
      const mock = makeMockClient(LOCAL_TARGET, png)
      const client: AtelierClient = { ...mock.client, submit: submitSpy, lookup: lookupSpy }
      const svc = createAtelierService({
        root,
        clock,
        readLiveFacts: () => facts,
        readFactsForQuery: () => facts,
        createClient: () => ({ ok: true, client, label: 'MockAtelier' }),
        changed: () => {},
      })
      cleanups.push(() => svc.close())
      await svc.connectWorkspace('D:\\MockAtelier')
      svc.dispatch({ type: 'atelier.mode.set', mode: 'manual_stamp' })

      const res = await svc.requestRenderForFacts(facts)
      expect(res.ok).toBe(false)
      expect(submitSpy).toHaveBeenCalledTimes(1)
      expect(lookupSpy).toHaveBeenCalledTimes(1)
      expect(svc.view().usedToday).toBe(0)
      expect(svc.view().unreconciledOrderCount).toBe(0)
    }

    // Case C: both submit and lookup fail transiently -> stays tracked and recovers cleanly across restart
    {
      const root = makeTempDir('lca-atelier-recover-restart-')
      const clock = createManualClock(Date.parse('2026-10-13T10:00:00+08:00'))
      const mock = makeMockClient(LOCAL_TARGET, png)
      const clientDown: AtelierClient = {
        ...mock.client,
        submit: vi.fn(async () => ({ ok: false as const, category: 'timeout' as const, cause: 'receipt_lost', definiteNotSent: false })),
        lookup: vi.fn(async () => ({ ok: false as const, category: 'offline_or_auth' as const, cause: 'offline', definiteNotSent: false })),
      }
      const svc1 = createAtelierService({
        root,
        clock,
        readLiveFacts: () => facts,
        readFactsForQuery: () => facts,
        createClient: () => ({ ok: true, client: clientDown, label: 'MockAtelier' }),
        changed: () => {},
      })
      await svc1.connectWorkspace('D:\\MockAtelier')
      svc1.dispatch({ type: 'atelier.mode.set', mode: 'manual_stamp' })
      const failed = await svc1.requestRenderForFacts(facts)
      expect(failed.ok).toBe(false)
      expect(svc1.view().unreconciledOrderCount).toBe(1)
      svc1.close()

      const lookupUp = vi.fn(async () => ({ ok: true as const, http: 200 as const, exitCode: 0, value: { http: 200 as const, job: deliveredJob } }))
      const clientUp: AtelierClient = { ...mock.client, lookup: lookupUp }
      const svc2 = createAtelierService({
        root,
        clock,
        readLiveFacts: () => facts,
        readFactsForQuery: () => facts,
        createClient: () => ({ ok: true, client: clientUp, label: 'MockAtelier' }),
        changed: () => {},
      })
      cleanups.push(() => svc2.close())
      expect(svc2.view().unreconciledOrderCount).toBe(1)
      await svc2.connectWorkspace('D:\\MockAtelier')
      expect(lookupUp).toHaveBeenCalledTimes(1)
      expect(svc2.view().recoveredOrderCount).toBe(1)
      expect(svc2.view().unreconciledOrderCount).toBe(0)
      expect(svc2.buildVisualSlot(facts).tier1Atelier.pendingCandidates).toHaveLength(1)
    }
    // An accepted order whose local polling window ends is still the same order after restart.
    {
      const root = makeTempDir('lca-atelier-poll-timeout-')
      const clock = createManualClock(Date.parse('2026-10-13T10:00:00+08:00'))
      const mock = makeMockClient(LOCAL_TARGET, png)
      const runningJob: Rc1Job = { ...deliveredJob, state: 'running', pending: true, ready: false }
      const submit = vi.fn<AtelierClient['submit']>(async () => ({
        ok: true, http: 202, exitCode: 0, value: { http: 202, job: runningJob },
      }))
      const lookup = vi.fn<AtelierClient['lookup']>(async () => ({
        ok: true, http: 200, exitCode: 0, value: { http: 200, job: deliveredJob },
      }))
      const create = () => createAtelierService({
        root, clock, readLiveFacts: () => facts, readFactsForQuery: () => facts,
        createClient: () => ({ ok: true, client: { ...mock.client, submit, lookup }, label: 'MockAtelier' }),
        pollIntervalMs: 1_000, maxPollAttempts: 0, changed: () => {},
      })
      const first = create()
      await first.connectWorkspace('MockAtelier')
      first.dispatch({ type: 'atelier.mode.set', mode: 'manual_stamp' })
      expect((await first.requestRenderForFacts(facts)).ok).toBe(true)
      clock.advanceBy(1_000)
      expect(first.view().unreconciledOrderCount).toBe(1)
      expect((await first.requestRenderForFacts(facts)).ok).toBe(false)
      expect(submit).toHaveBeenCalledTimes(1)
      first.close()
      const second = create()
      cleanups.push(() => second.close())
      expect(second.view().unreconciledOrderCount).toBe(1)
      await second.connectWorkspace('MockAtelier')
      expect(lookup).toHaveBeenCalledTimes(1)
      expect(lookup.mock.calls[0]![0]).toBe(submit.mock.calls[0]![0])
      expect(submit).toHaveBeenCalledTimes(1)
      expect(second.buildVisualSlot(facts).tier1Atelier.pendingCandidates).toHaveLength(1)
    }
  })

  it('negotiates visual-snapshot/2 with visualIdentityAnchor, calls adoptDebut only on adopt, and reports unconfirmed identity adoption (#107, #19)', async () => {
    const worldDir = makeTempDir('lca-v2-world-')
    const atelierRoot = makeTempDir('lca-v2-atelier-')
    const clock = createManualClock(Date.parse('2026-10-17T08:00:00+08:00'))
    const sqlite = BetterSqliteWorldAdapter.open(join(worldDir, 'world.sqlite'), {
      worldId: 'local',
      initialWallMs: clock.nowMs(),
    })
    cleanups.push(() => sqlite.close())

    const engine = new WorldKernelEngine({ sqlite, clock, scenarioCartridge: 'minimal' })
    clock.advanceBy(6 * 3_600_000)
    const eco = await engine.advanceEcologyIfDue({
      nowTick: engine.getCurrentTick(),
      dayOfBook: engine.getCurrentDayOfBook(),
      dayKey: '2026-10-17',
    })
    expect(eco.syncedActors.length).toBeGreaterThanOrEqual(1)
    const residentId = eco.syncedActors[0]!
    const resident = engine.getResident(residentId)!
    engine.updateTaoziState(
      { placeId: resident.placeId, activitySummary: '在岸边遇上了新出现的本地居民' },
      { atTick: engine.getCurrentTick(), dayOfBook: 1, dayKey: '2026-10-17', reason: 'meet_emerged', recordEvent: true },
    )

    const liveFacts = engine.exportVisualFacts({})
    const png = makeValidPng([44, 110, 145])
    const sha256 = createHash('sha256').update(png).digest('hex')
    const runId = '00112233445566778899aabbccddeeff'
    const submittedBodies: string[] = []
    const adoptedPayloads: AtelierAdoptDebutRequest[] = []
    let advertiseV2 = true

    const client: AtelierClient = {
      kind: 'memory-mock',
      identity: 'mock-atelier-v2:1',
      capabilities: async () => ({
        ok: true,
        http: 200,
        exitCode: 0,
        value: {
          protocol: RC1_PROTOCOL,
          workflow: RC1_WORKFLOW,
          schemas: advertiseV2 ? [RC1_SCHEMA, SNAPSHOT_V2_SCHEMA] : [RC1_SCHEMA],
          target: LOCAL_TARGET,
        },
      }),
      submit: async (_key, body) => {
        submittedBodies.push(body)
        const parsed = JSON.parse(body) as { schema: Rc1Job['schema'] }
        return {
          ok: true,
          http: 202,
          exitCode: 0,
          value: {
            http: 202,
            job: {
              schema: parsed.schema,
              target: LOCAL_TARGET,
              id: runId,
              release: LOCAL_TARGET.release,
              state: 'delivered',
              status_url: `/v1/renders/${runId}`,
              image_url: `/v1/renders/${runId}/image`,
              pending: false,
              ready: true,
              can_retry: false,
              created: '2026-10-17T14:00:00Z',
              updated: '2026-10-17T14:00:01Z',
              width: 2,
              height: 2,
              bytes: png.length,
              sha256,
            },
          },
        }
      },
      lookup: async () => ({ ok: false, category: 'offline_or_auth', definiteNotSent: true }),
      status: async () => ({ ok: false, category: 'offline_or_auth', definiteNotSent: true }),
      image: async (_id, _job, outPath) => {
        writeFileSync(outPath, png)
        return { ok: true, http: 200, exitCode: 0, value: { path: outPath, width: 2, height: 2, bytes: png.length, sha256 } }
      },
      adoptDebut: async (_rid, payload) => {
        adoptedPayloads.push(payload)
        return { ok: false, category: 'offline_or_auth', definiteNotSent: true }
      },
    }

    const svc = createAtelierService({
      root: atelierRoot,
      clock,
      readLiveFacts: () => liveFacts,
      readFactsForQuery: () => liveFacts,
      readSnapshotV2ForFacts: (facts) => engine.exportVisualSnapshotV2({
        branchId: facts.branchId,
        dayOfBook: facts.dayOfBook,
        atTick: facts.atTick,
        ...(facts.eventId ? { eventId: facts.eventId } : {}),
        observerId: facts.observerId,
      }),
      createClient: () => ({ ok: true, client, label: 'MockAtelierV2' }),
      changed: () => {},
    })
    cleanups.push(() => svc.close())

    await svc.connectWorkspace('D:\\MockAtelierV2')
    svc.dispatch({ type: 'atelier.mode.set', mode: 'manual_stamp', dailyCap: 4 })

    const resV2 = await svc.requestRenderForFacts(liveFacts)
    expect(resV2.ok).toBe(true)
    expect(submittedBodies).toHaveLength(1)
    const sentEnvelope = JSON.parse(submittedBodies[0]!) as {
      schema: string
      snapshot: {
        entities: Array<{ id: string; role: string; visualIdentityAnchor?: { facialBoneAndFeatures?: { jawDescription?: string } } }>
        shot: { must_constraints?: string[] }
      }
    }
    expect(sentEnvelope.schema).toBe(SNAPSHOT_V2_SCHEMA)
    const sentResident = sentEnvelope.snapshot.entities.find(e => e.id === residentId)
    expect(sentResident?.visualIdentityAnchor?.facialBoneAndFeatures?.jawDescription).toBeTruthy()
    expect(sentEnvelope.snapshot.shot.must_constraints?.length).toBeGreaterThan(0)

    const slot = svc.buildVisualSlot(liveFacts)
    const cand = slot.tier1Atelier.pendingCandidates[0]!
    // Stash does NOT trigger adoptDebut
    expect(svc.dispatch({ type: 'atelier.candidate.decide', slotId: slot.slotId, candidateId: cand.candidateId, decision: 'stash' })).toBeUndefined()
    expect(adoptedPayloads).toHaveLength(0)

    // Adopt triggers adoptDebut with exact candidate sha256 & visualIdentityAnchor
    expect(svc.dispatch({ type: 'atelier.candidate.decide', slotId: slot.slotId, candidateId: cand.candidateId, decision: 'adopt' })).toBeUndefined()
    expect(adoptedPayloads).toHaveLength(1)
    expect(adoptedPayloads[0]).toMatchObject({
      adopted: true,
      candidate_id: cand.candidateId,
      candidate_sha256: sha256,
      world_id: liveFacts.worldId,
      branch_id: liveFacts.branchId,
      external_id: residentId,
    })
    expect(adoptedPayloads[0]!.visualIdentityAnchor).toBeDefined()

    await vi.waitFor(() => expect(svc.view().lastError?.code).toBe('unavailable'))

    // Fallback check: when Atelier does not advertise visual-snapshot/2, LCA falls back cleanly to lca.scene/1
    advertiseV2 = false
    const resFallback = await svc.requestRenderForFacts(liveFacts)
    expect(resFallback.ok).toBe(true)
    expect(submittedBodies).toHaveLength(2)
    expect((JSON.parse(submittedBodies[1]!) as { schema: string }).schema).toBe(RC1_SCHEMA)
  })

  it('forwards observerId/eventId on atelier.slot.render, reconstructs historical visual-snapshot/2, aggregates day activity, and reconnects on restart', async () => {
    const worldDir = makeTempDir('lca-s3-world-')
    const atelierRoot = makeTempDir('lca-s3-atelier-')
    const startMs = Date.parse('2026-10-01T09:00:00+08:00')
    const clock = createManualClock(startMs)
    const sqlite = BetterSqliteWorldAdapter.open(join(worldDir, 'world.sqlite'), {
      worldId: 'local',
      initialWallMs: startMs,
    })
    cleanups.push(() => sqlite.close())

    const engine = new WorldKernelEngine({ sqlite, clock, scenarioCartridge: 'hanaikada' })
    // Day 2 historical moment: qingxi at west-bank while taozi is in room
    clock.advanceBy(86_400_000)
    const day2Tick = engine.getCurrentTick()
    engine.recordEvent({
      id: 'ev_qingxi_d2',
      atTick: day2Tick,
      dayOfBook: 2,
      dayKey: '2026-10-02',
      kind: 'scene',
      placeId: 'west-bank',
      summary: '在河湾西岸写生水光。',
      witnessIds: ['qingxi'],
      actorId: 'qingxi',
      visibility: 'public',
    })

    // Advance to Day 3 live head and move qingxi away to shop so head != Day 2 state
    clock.advanceBy(86_400_000)
    const day3Tick = engine.getCurrentTick()
    engine.coreWorld.mutate('move-qingxi-d3', (d) => {
      d.unlink('at', 'qingxi', null)
      d.link('at', 'qingxi', 'shop')
    })
    engine.recordEvent({
      id: 'ev_taozi_d3',
      atTick: day3Tick,
      dayOfBook: 3,
      dayKey: '2026-10-03',
      kind: 'scene',
      placeId: 'room',
      summary: '在房间整理书页。',
      witnessIds: ['taozi'],
      actorId: 'taozi',
      visibility: 'public',
    })

    const png = makeValidPng([72, 130, 168])
    const sha256 = createHash('sha256').update(png).digest('hex')
    const submittedBodies: string[] = []
    const makeClient = (): AtelierClient => ({
      kind: 'memory-mock',
      identity: 'mock-stage3:1',
      capabilities: async () => ({
        ok: true,
        http: 200,
        exitCode: 0,
        value: {
          protocol: RC1_PROTOCOL,
          workflow: RC1_WORKFLOW,
          schemas: [RC1_SCHEMA, SNAPSHOT_V2_SCHEMA],
          target: LOCAL_TARGET,
        },
      }),
      submit: async (_key, body) => {
        submittedBodies.push(body)
        return {
          ok: true,
          http: 202,
          exitCode: 0,
          value: {
            http: 202,
            job: {
              schema: SNAPSHOT_V2_SCHEMA,
              target: LOCAL_TARGET,
              id: '11223344556677889900aabbccddeeff',
              release: LOCAL_TARGET.release,
              state: 'delivered',
              status_url: '/v1/renders/11223344556677889900aabbccddeeff',
              image_url: '/v1/renders/11223344556677889900aabbccddeeff/image',
              pending: false,
              ready: true,
              can_retry: false,
              created: '2026-10-03T09:00:00Z',
              updated: '2026-10-03T09:00:01Z',
              width: 2,
              height: 2,
              bytes: png.length,
              sha256,
            },
          },
        }
      },
      lookup: async () => ({ ok: false, category: 'offline_or_auth', definiteNotSent: true }),
      status: async () => ({ ok: false, category: 'offline_or_auth', definiteNotSent: true }),
      image: async (_id, _job, outPath) => {
        writeFileSync(outPath, png)
        return { ok: true, http: 200, exitCode: 0, value: { path: outPath, width: 2, height: 2, bytes: png.length, sha256 } }
      },
    })

    const createSvc = () =>
      createAtelierService({
        root: atelierRoot,
        clock,
        readLiveFacts: () => engine.exportVisualFacts({}),
        readFactsForQuery: (q) => engine.exportVisualFacts(q),
        readSnapshotV2ForFacts: (f) =>
          engine.exportVisualSnapshotV2({
            branchId: f.branchId,
            dayOfBook: f.dayOfBook,
            atTick: f.atTick,
            ...(f.eventId ? { eventId: f.eventId } : {}),
            observerId: f.observerId,
          }),
        createClient: () => ({ ok: true, client: makeClient(), label: 'Stage3Mock' }),
        changed: () => {},
      })

    const svc = createSvc()
    cleanups.push(() => svc.close())
    await svc.connectWorkspace('D:\\MockStage3Atelier')
    svc.dispatch({ type: 'atelier.mode.set', mode: 'manual_stamp', dailyCap: 6 })

    const qingxiDay2Facts = engine.exportVisualFacts({
      dayOfBook: 2,
      atTick: day2Tick,
      eventId: 'ev_qingxi_d2',
      observerId: 'qingxi',
    })
    expect(qingxiDay2Facts.placeId).toBe('west-bank')
    expect(qingxiDay2Facts.observerId).toBe('qingxi')
    expect(qingxiDay2Facts.sceneId).toContain('.obs_qingxi')

    const qingxiSlot = svc.buildVisualSlot(qingxiDay2Facts)
    expect(
      svc.dispatch({
        type: 'atelier.slot.render',
        slotId: qingxiSlot.slotId,
        branchId: qingxiDay2Facts.branchId,
        dayOfBook: 2,
        atTick: day2Tick,
        eventId: 'ev_qingxi_d2',
        observerId: 'qingxi',
      }),
    ).toBeUndefined()

    await vi.waitFor(() => expect(submittedBodies).toHaveLength(1))
    const parsedOrder = JSON.parse(submittedBodies[0]!) as {
      schema: string
      snapshot: { placeId?: string; view: { observer?: string }; scene: { id: string } }
    }
    expect(parsedOrder.schema).toBe(SNAPSHOT_V2_SCHEMA)
    expect(parsedOrder.snapshot.view.observer).toBe('qingxi')
    expect(parsedOrder.snapshot.scene.id).toBe(qingxiDay2Facts.sceneId)

    // Delivered while live head is Day 3 -> classified as historical-late and surfaced in listAvailableBookDays via summarizeDayActivity!
    await vi.waitFor(() => expect(svc.buildVisualSlot(qingxiDay2Facts).tier1Atelier.pendingCandidates).toHaveLength(1))
    const pending = svc.buildVisualSlot(qingxiDay2Facts).tier1Atelier.pendingCandidates[0]!
    expect(pending.placement).toBe('historical-late')

    const daysWithLate = engine.listAvailableBookDays(
      undefined,
      (f) => svc.buildVisualSlot(f),
      (w, b, d) => svc.summarizeDayActivity(w, b, d),
    )
    expect(daysWithLate.find((d) => d.dayOfBook === 2)?.hasLateCandidate).toBe(true)

    // Adopt candidate -> Day 2 shows hasVisual: true and hasLateCandidate cleared
    expect(
      svc.dispatch({
        type: 'atelier.candidate.decide',
        slotId: qingxiSlot.slotId,
        candidateId: pending.candidateId,
        decision: 'adopt',
      }),
    ).toBeUndefined()
    const daysAfterAdopt = engine.listAvailableBookDays(
      undefined,
      (f) => svc.buildVisualSlot(f),
      (w, b, d) => svc.summarizeDayActivity(w, b, d),
    )
    expect(daysAfterAdopt.find((d) => d.dayOfBook === 2)?.hasVisual).toBe(true)
    expect(daysAfterAdopt.find((d) => d.dayOfBook === 2)?.hasLateCandidate).toBeUndefined()

    // Restart service with 0 pending orders -> resumePendingOrders restores ready_local connection automatically
    svc.close()
    const restarted = createSvc()
    cleanups.push(() => restarted.close())
    expect(restarted.view().connected).toBe(false)
    await restarted.resumePendingOrders()
    expect(restarted.view().connected).toBe(true)
    expect(restarted.view().status).toBe('ready_local')
  })

  it('converts oversized >2 MiB PNG data URLs to exact Blobs and settles terminal_no_image + debut-once across scenes and restarts', async () => {
    // 1. Oversized data URL (>1.5M chars / >2 MiB Mojo GURL limit) round-trips bytes losslessly into a Blob
    const bigPayload = Buffer.alloc(1_200_000, 0x5a)
    const bigDataUrl = `data:image/png;base64,${bigPayload.toString('base64')}`
    expect(bigDataUrl.length).toBeGreaterThan(INLINE_DATA_URL_MAX_CHARS)
    const blob = base64DataUrlToBlob(bigDataUrl)
    expect(blob).not.toBeNull()
    expect(blob!.type).toBe('image/png')
    expect(blob!.size).toBe(bigPayload.length)
    expect(Buffer.from(await blob!.arrayBuffer()).equals(bigPayload)).toBe(true)
    expect(base64DataUrlToBlob('https://example.invalid/not-data.png')).toBeNull()

    // 2. terminal_no_image settles cleanly as rejected (0 unreconciled orders) in both pollOrder and reconcileOrders,
    //    and adoptDebut solidifies an emerged resident once per (workspace, world, branch, externalId) across scenes/restarts.
    const worldDir = makeTempDir('lca-s3b-world-')
    const atelierRoot = makeTempDir('lca-s3b-atelier-')
    const clock = createManualClock(Date.parse('2026-10-18T08:00:00+08:00'))
    const sqlite = BetterSqliteWorldAdapter.open(join(worldDir, 'world.sqlite'), {
      worldId: 'local',
      initialWallMs: clock.nowMs(),
    })
    cleanups.push(() => sqlite.close())

    const engine = new WorldKernelEngine({ sqlite, clock, scenarioCartridge: 'minimal' })
    clock.advanceBy(6 * 3_600_000)
    const eco = await engine.advanceEcologyIfDue({
      nowTick: engine.getCurrentTick(),
      dayOfBook: engine.getCurrentDayOfBook(),
      dayKey: '2026-10-18',
    })
    const residentId = eco.syncedActors[0]!
    const resident = engine.getResident(residentId)!
    engine.updateTaoziState(
      { placeId: resident.placeId, activitySummary: '初遇新涌现居民' },
      { atTick: engine.getCurrentTick(), dayOfBook: 1, dayKey: '2026-10-18', reason: 'debut_meet', recordEvent: true },
    )
    const debutFacts = engine.exportVisualFacts({})

    const png = makeValidPng([58, 122, 160])
    const sha256 = createHash('sha256').update(png).digest('hex')
    let modeBehavior: 'poll_terminal_no_image' | 'deliver_debut' | 'deliver_reunion' = 'poll_terminal_no_image'
    const adoptedRuns: string[] = []

    const makeClient = (): AtelierClient => ({
      kind: 'memory-mock',
      identity: 'mock-stage3b:1',
      capabilities: async () => ({
        ok: true,
        http: 200,
        exitCode: 0,
        value: {
          protocol: RC1_PROTOCOL,
          workflow: RC1_WORKFLOW,
          schemas: [RC1_SCHEMA, SNAPSHOT_V2_SCHEMA],
          target: LOCAL_TARGET,
        },
      }),
      submit: async () => {
        const rid =
          modeBehavior === 'poll_terminal_no_image'
            ? 'aaaa0000111122223333444455556666'
            : modeBehavior === 'deliver_debut'
              ? 'bbbb0000111122223333444455556666'
              : 'cccc0000111122223333444455556666'
        const pending = modeBehavior === 'poll_terminal_no_image'
        return {
          ok: true,
          http: 202,
          exitCode: 0,
          value: {
            http: 202,
            job: {
              schema: SNAPSHOT_V2_SCHEMA,
              target: LOCAL_TARGET,
              id: rid,
              release: LOCAL_TARGET.release,
              state: pending ? 'running' : 'delivered',
              status_url: `/v1/renders/${rid}`,
              image_url: `/v1/renders/${rid}/image`,
              pending,
              ready: !pending,
              can_retry: false,
              created: '2026-10-18T14:00:00Z',
              updated: '2026-10-18T14:00:01Z',
              ...(pending ? {} : { width: 2, height: 2, bytes: png.length, sha256 }),
            },
          },
        }
      },
      lookup: async () => ({ ok: false, http: 200, exitCode: 5, category: 'terminal_no_image', cause: 'rejected', definiteNotSent: false }),
      status: async () => ({ ok: false, http: 200, exitCode: 5, category: 'terminal_no_image', cause: 'rejected', definiteNotSent: false }),
      image: async (_id, _job, outPath) => {
        writeFileSync(outPath, png)
        return { ok: true, http: 200, exitCode: 0, value: { path: outPath, width: 2, height: 2, bytes: png.length, sha256 } }
      },
      adoptDebut: async (rid) => {
        adoptedRuns.push(rid)
        return {
          ok: true,
          http: 200,
          exitCode: 0,
          value: {
            http: 200 as const,
            ok: true as const,
            run: rid,
            candidateId: 'cand_1',
            worldId: 'local',
            branchId: 'main',
            externalId: residentId,
            entityId: `char_${residentId}`,
            bindingId: 'bind_1',
            materialId: `debut_${rid.slice(0, 8)}`,
            materialVersion: 1,
            sha256,
            scopeMode: 'world_branch',
          },
        }
      },
    })

    let activeFacts = debutFacts
    const createSvc = () =>
      createAtelierService({
        root: atelierRoot,
        clock,
        pollIntervalMs: 50,
        readLiveFacts: () => activeFacts,
        readFactsForQuery: () => activeFacts,
        readSnapshotV2ForFacts: (f) =>
          engine.exportVisualSnapshotV2({
            branchId: f.branchId,
            dayOfBook: f.dayOfBook,
            atTick: f.atTick,
            ...(f.eventId ? { eventId: f.eventId } : {}),
            observerId: f.observerId,
          }),
        createClient: () => ({ ok: true, client: makeClient(), label: 'Stage3BMock' }),
        changed: () => {},
      })

    const svc = createSvc()
    cleanups.push(() => svc.close())
    await svc.connectWorkspace('/mock/stage3b-atelier')
    svc.dispatch({ type: 'atelier.mode.set', mode: 'manual_stamp', dailyCap: 8 })

    // 2a. pollOrder sees terminal_no_image -> settles directly as rejected without incrementing unreconciledOrderCount
    const failSubmit = await svc.requestRenderForFacts(debutFacts)
    expect(failSubmit.ok).toBe(true)
    clock.advanceBy(60)
    await vi.waitFor(() => expect(svc.buildVisualSlot(debutFacts).tier1Atelier.status).toBe('failed'))
    expect(svc.view().unreconciledOrderCount).toBe(0)

    // 2b. Deliver & adopt Debut -> adoptDebut called once
    modeBehavior = 'deliver_debut'
    const debutSubmit = await svc.requestRenderForFacts(debutFacts)
    expect(debutSubmit.ok).toBe(true)
    const debutSlot = svc.buildVisualSlot(debutFacts)
    const debutCand = debutSlot.tier1Atelier.pendingCandidates[0]!
    expect(svc.dispatch({ type: 'atelier.candidate.decide', slotId: debutSlot.slotId, candidateId: debutCand.candidateId, decision: 'adopt' })).toBeUndefined()
    await vi.waitFor(() => {
      expect(adoptedRuns).toEqual(['bbbb0000111122223333444455556666'])
      expect(readFileSync(join(atelierRoot, 'atelier-config.json'), 'utf8')).toContain(residentId)
    })

    // 2c. Restart service, move resident + Taozi to another scene (Reunion), deliver & adopt Reunion -> adoptDebut NOT re-fired!
    svc.close()
    const reunionPlace = resident.placeId === 'coast' ? 'swing' : 'coast'
    clock.advanceBy(3_600_000)
    engine.coreWorld.mutate('move-resident-reunion', (d) => {
      d.unlink('at', residentId, null)
      d.link('at', residentId, reunionPlace)
    })
    engine.updateTaoziState(
      { placeId: reunionPlace, activitySummary: '在另一处地点重逢该居民' },
      { atTick: engine.getCurrentTick(), dayOfBook: 1, dayKey: '2026-10-18', reason: 'reunion_meet', recordEvent: true },
    )
    activeFacts = engine.exportVisualFacts({})
    modeBehavior = 'deliver_reunion'

    const svc2 = createSvc()
    cleanups.push(() => svc2.close())
    await svc2.resumePendingOrders()
    expect(svc2.view().connected).toBe(true)
    const reunionSubmit = await svc2.requestRenderForFacts(activeFacts)
    expect(reunionSubmit.ok).toBe(true)
    const reunionSlot = svc2.buildVisualSlot(activeFacts)
    const reunionCand = reunionSlot.tier1Atelier.pendingCandidates[0]!
    expect(svc2.dispatch({ type: 'atelier.candidate.decide', slotId: reunionSlot.slotId, candidateId: reunionCand.candidateId, decision: 'adopt' })).toBeUndefined()
    await new Promise((r) => setTimeout(r, 50))
    expect(adoptedRuns).toEqual(['bbbb0000111122223333444455556666'])
  })
})
