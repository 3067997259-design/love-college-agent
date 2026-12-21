import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateSync } from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RC1_PROTOCOL, RC1_SCHEMA, RC1_WORKFLOW, rc1SceneRequestSchema, type Rc1Job, type Rc1Target } from '../../src/shared/atelier-rc1'
import { createManualClock } from '../../src/main/clock'
import { createErrorDetailStore } from '../../src/main/errors/detail-store'
import type { VisualMomentFacts } from '../../src/main/world/engine/entelecheia-bridge'
import type { AtelierClient } from '../../src/main/world/atelier/rc1-client'
import { validateRc1RequestRaw, verifyRc1Png } from '../../src/main/world/atelier/rc1-wire'
import { verifyAtelierInstallRoot } from '../../src/main/world/atelier/render-cli'
import { createAtelierService } from '../../src/main/world/atelier/service'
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
    const submitSpy = vi.fn(async (_key: string, _body: string) => {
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
})
