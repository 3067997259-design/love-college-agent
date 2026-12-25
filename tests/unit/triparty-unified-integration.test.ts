import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateSync } from 'node:zlib'
import { afterEach, describe, expect, it } from 'vitest'
import { RC1_PROTOCOL, RC1_SCHEMA, RC1_WORKFLOW, SNAPSHOT_V2_SCHEMA, type Rc1Target } from '../../src/shared/atelier-rc1'
import type { ManagedAtelierDaemon } from '../../src/main/world/atelier/managed-daemon'
import { computeDefaultSolidifyDebut, createAtelierService } from '../../src/main/world/atelier/service'
import { WorldKernelEngine } from '../../src/main/world/engine/entelecheia-bridge'
import {
  exportWorldSqliteSnapshot,
  inspectWorldSqliteArchive,
  worldAtelierCandidatesIndexPath,
  worldOwnerKey,
} from '../../src/main/world/storage/world-backup'
import { BetterSqliteWorldAdapter } from '../../src/main/world/storage/world-sqlite'

function makeTestClock(startMs = Date.parse('2026-12-26T09:00:00+08:00')) {
  let now = startMs
  return {
    nowMs: () => now,
    advance: (ms: number) => { now += ms },
    iso: (ms = now) => new Date(ms).toISOString(),
    parse: (text: string) => Date.parse(text),
    after: (ms: number, fn: () => void) => {
      const t = setTimeout(fn, Math.min(ms, 20))
      return () => clearTimeout(t)
    },
  }
}

function makeTinyPng(): { bytes: Buffer; sha256: string } {
  const crc32 = (buf: Buffer) => {
    let c = 0xffffffff
    for (let i = 0; i < buf.length; i++) {
      c ^= buf[i]
      for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1))
    }
    return (c ^ 0xffffffff) >>> 0
  }
  const chunk = (type: string, data: Buffer) => {
    const tb = Buffer.from(type, 'ascii')
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0)
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([tb, data])), 0)
    return Buffer.concat([len, tb, data, crc])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(2, 0)
  ihdr.writeUInt32BE(2, 4)
  ihdr[8] = 8
  ihdr[9] = 2
  const raw = Buffer.from([0, 220, 210, 200, 180, 170, 160, 0, 100, 110, 120, 90, 80, 70])
  const bytes = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ])
  return { bytes, sha256: createHash('sha256').update(bytes).digest('hex') }
}

const tempDirs: string[] = []
function freshTmp(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(d)
  return d
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    try { rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ }
  }
})

describe('3-in-1 Unified Tri-Party Seamless Integration', () => {
  it('keeps Qingxi absent on Day 1 minimal genesis, spawns her at R0 once old-lane expands, and preserves R0->R2 marginalia', async () => {
    const dir = freshTmp('lca-tri-qingxi-')
    const clock = makeTestClock()
    const sqlite = BetterSqliteWorldAdapter.open(join(dir, 'world.sqlite'), {
      worldId: 'local',
      initialWallMs: clock.nowMs(),
    })
    try {
      const engine = new WorldKernelEngine({ sqlite, clock })
      expect(engine.coreTables.getRecord('meta:ecologyMode')).toBe('living_v2')
      expect(engine.isBuiltinResidentSeedsEnabled()).toBe(true)
      expect(engine.coreTables.getRecord('e:qingxi')).toBeNull()

      // Toggle off built-in resident seeds -> expanding old-lane must NOT spawn Qingxi
      engine.setBuiltinResidentSeedsEnabled(false)
      expect(engine.isBuiltinResidentSeedsEnabled()).toBe(false)
      engine.coreWorld.mutate('expand-old-lane-footfall', (d) => {
        d.alter('frontier_old_lane', { discoveryFootfall: 3 })
      })
      await engine.stepAutonomousEcology({ allowLlmCompile: false })
      expect(engine.coreTables.getRecord('e:qingxi')).toBeNull()

      // Toggle back on -> Qingxi naturally enters the discovered old-lane venue at R0!
      engine.setBuiltinResidentSeedsEnabled(true)
      expect(engine.coreTables.getRecord('e:qingxi')).toBeDefined()
      const spawnTick = engine.getCurrentTick()
      const r0 = engine.resolveAppellationAt('taozi', 'qingxi', spawnTick)
      expect(r0.appellationAtPage).toContain('女生')
      expect(r0.todayMarginalia).toBeUndefined()

      // Advance 3 days and recognize her name as 晴汐 (R2)
      clock.advance(3 * 86_400_000)
      const day4Tick = engine.getCurrentTick()
      engine.setAppellation({
        observerId: 'taozi',
        actorId: 'qingxi',
        label: '晴汐',
        atTick: day4Tick,
        dayOfBook: 4,
        dayKey: '2026-12-29',
      })

      const lookback = engine.resolveAppellationAt('taozi', 'qingxi', spawnTick)
      expect(lookback.appellationAtPage).toBe(r0.appellationAtPage)
      expect(lookback.todayMarginalia).toEqual({
        recognizedLabel: '晴汐',
        recognizedDay: 4,
      })
    } finally {
      sqlite.close()
    }
  })

  it('manages lazy built-in Atelier daemon wake/reap and respects debut solidification framing guard', async () => {
    const dir = freshTmp('lca-tri-daemon-')
    const clock = makeTestClock()
    const sqlite = BetterSqliteWorldAdapter.open(join(dir, 'world.sqlite'), {
      worldId: 'local',
      initialWallMs: clock.nowMs(),
    })

    let daemonRunning = false
    let wakeCalls = 0
    let studioCalls = 0
    const reapReasons: string[] = []

    const fakeDaemon: ManagedAtelierDaemon = {
      isAvailable: () => true,
      isRunning: () => daemonRunning,
      bundleRoot: () => 'D:\\mock-bundled-atelier',
      homePath: () => join(dir, 'atelier-home'),
      touchActivity: () => {},
      ensureAwake: async () => {
        wakeCalls += 1
        daemonRunning = true
        return {
          ok: true,
          bundleRoot: 'D:\\mock-bundled-atelier',
          homePath: join(dir, 'atelier-home'),
          url: 'http://127.0.0.1:19250',
        }
      },
      openStudio: async () => {
        studioCalls += 1
        daemonRunning = true
        return { ok: true, url: 'http://127.0.0.1:19250' }
      },
      reap: async (reason) => {
        reapReasons.push(reason)
        daemonRunning = false
      },
    }

    const { bytes: pngBytes, sha256 } = makeTinyPng()
    const target: Rc1Target = {
      workspace_id: '11112222333344445555666677778888',
      release: 'V2',
      epoch: 2,
      mode: 'local',
    }
    const adoptedDebutIds: string[] = []

    try {
      const engine = new WorldKernelEngine({ sqlite, clock })
      // Expand frontier & spawn an emerged resident so debut solidification is exercised
      engine.coreWorld.mutate('expand-old-lane', (d) => {
        d.alter('frontier_old_lane', { discoveryFootfall: 3 })
      })
      await engine.stepAutonomousEcology({ allowLlmCompile: false })
      // Move Taozi to the same place as Qingxi so Qingxi is visible in Taozi's first-person snapshot
      const qingxiActor = engine.getResident('qingxi')!
      engine.updateTaoziState(
        { placeId: qingxiActor.placeId, activitySummary: '在街角旧书店看书' },
        { atTick: engine.getCurrentTick(), dayOfBook: 1, dayKey: '2026-12-26', reason: 'visit_lane', recordEvent: true },
      )

      const service = createAtelierService({
        root: join(dir, 'atelier-service'),
        clock,
        managedDaemon: fakeDaemon,
        readLiveFacts: () => engine.exportVisualFacts({}),
        readFactsForQuery: (q) => engine.exportVisualFacts(q),
        readSnapshotV2ForFacts: (f) => {
          const snap = engine.exportVisualSnapshotV2({
            branchId: f.branchId,
            dayOfBook: f.dayOfBook,
            atTick: f.atTick,
            observerId: f.observerId,
          })
          // Simulate a distant ELS shot to verify smart defaultSolidifyDebut === false!
          return {
            ...snap,
            shot: {
              ...(snap.shot ?? {}),
              request_summary: '极远景 ELS 俯瞰整条旧街巷与背影',
            },
          } as typeof snap
        },
        createClient: () => ({
          ok: true,
          label: '内置画室 V3',
          client: {
            kind: 'memory-mock',
            identity: 'builtin:mock',
            capabilities: async () => ({
              ok: true,
              http: 200,
              exitCode: 0,
              value: {
                protocol: RC1_PROTOCOL,
                workflow: RC1_WORKFLOW,
                schemas: [RC1_SCHEMA, SNAPSHOT_V2_SCHEMA],
                target,
              },
            }),
            submit: async () => ({
              ok: true,
              http: 202,
              exitCode: 0,
              value: {
                http: 202,
                job: {
                  schema: SNAPSHOT_V2_SCHEMA,
                  target,
                  id: 'abcd0000111122223333444455556666',
                  release: target.release,
                  state: 'delivered',
                  status_url: '/v1/renders/abcd0000111122223333444455556666',
                  image_url: '/v1/renders/abcd0000111122223333444455556666/image',
                  pending: false,
                  ready: true,
                  can_retry: false,
                  created: '2026-12-26T01:00:00Z',
                  updated: '2026-12-26T01:00:01Z',
                  width: 2,
                  height: 2,
                  bytes: pngBytes.length,
                  sha256,
                },
              },
            }),
            lookup: async () => ({ ok: false, http: 404, exitCode: 4, category: 'http_rejected', cause: 'order_not_found', definiteNotSent: true }),
            status: async () => ({ ok: false, http: 404, exitCode: 4, category: 'http_rejected', cause: 'order_not_found', definiteNotSent: true }),
            image: async (_id, _job, outPath) => {
              writeFileSync(outPath, pngBytes)
              return { ok: true, http: 200, exitCode: 0, value: { path: outPath, width: 2, height: 2, bytes: pngBytes.length, sha256 } }
            },
            adoptDebut: async (_rid, payload) => {
              adoptedDebutIds.push(payload.external_id)
              return {
                ok: true,
                http: 200,
                exitCode: 0,
                value: {
                  http: 200,
                  ok: true,
                  run: 'abcd0000111122223333444455556666',
                  candidateId: payload.candidate_id,
                  worldId: payload.world_id,
                  branchId: payload.branch_id,
                  externalId: payload.external_id,
                  entityId: `char_${payload.external_id}`,
                  bindingId: 'bind_debut_1',
                  materialId: 'mat_debut_1',
                  materialVersion: 1,
                  sha256,
                  scopeMode: 'world_adopted',
                },
              }
            },
          },
        }),
        changed: () => {},
      })

      // 1. Asleep at startup while mode === 'off'
      expect(service.view().source).toBe('builtin')
      expect(service.view().builtinAvailable).toBe(true)
      expect(wakeCalls).toBe(0)

      // 2. 1-click open Studio wakes daemon
      service.dispatch({ type: 'atelier.studio.open' })
      await new Promise((r) => setTimeout(r, 20))
      expect(studioCalls).toBe(1)

      // 3. Switch to manual_stamp and render distant ELS shot -> defaultSolidifyDebut must be false!
      service.dispatch({ type: 'atelier.mode.set', mode: 'manual_stamp', dailyCap: 6 })
      await new Promise((r) => setTimeout(r, 20))
      expect(wakeCalls).toBeGreaterThanOrEqual(1)

      const facts = engine.exportVisualFacts({})
      expect(computeDefaultSolidifyDebut(facts, null, '正面中景半身清透人像')).toBe(true)
      expect(computeDefaultSolidifyDebut(facts, null, '手部特写 CU 翻动线圈笔记本 acg_face_skip')).toBe(false)

      const renderRes = await service.requestRenderForFacts(facts)
      expect(renderRes.ok).toBe(true)
      const slot = service.buildVisualSlot(facts)
      const cand = slot.tier1Atelier.pendingCandidates[0]!
      expect(cand.debutCharacters?.some((d) => d.externalId === 'qingxi')).toBe(true)
      expect(cand.defaultSolidifyDebut).toBe(false)

      // Adopt WITHOUT checking solidifyDebut (defaults to false for ELS!) -> must NOT call adoptDebut
      service.dispatch({
        type: 'atelier.candidate.decide',
        slotId: slot.slotId,
        candidateId: cand.candidateId,
        decision: 'adopt',
        solidifyDebut: cand.defaultSolidifyDebut,
      })
      await new Promise((r) => setTimeout(r, 20))
      expect(adoptedDebutIds).toEqual([])

      // Lights-out & close reap the daemon cleanly
      service.setLightsOut(true)
      await new Promise((r) => setTimeout(r, 15))
      expect(reapReasons).toContain('lights_out')
      await service.close()
      expect(reapReasons).toContain('app_quit')
    } finally {
      sqlite.close()
    }
  })

  it('packs portable LCA book illustration PNGs into .lca-save snapshot while excluding DPAPI configs', () => {
    const root = freshTmp('lca-tri-backup-')
    const owner = { userId: 'local-user', characterId: 'default-character' }
    const ownerHash = worldOwnerKey(owner)
    const worldDir = join(root, 'world', ownerHash)
    const atelierDir = join(worldDir, 'atelier')
    const candidatesDir = join(atelierDir, 'candidates')
    const atelierHome = join(worldDir, 'atelier-home')
    mkdirSync(candidatesDir, { recursive: true })
    mkdirSync(atelierHome, { recursive: true })

    const sqlite = BetterSqliteWorldAdapter.open(join(worldDir, 'world.sqlite'), {
      worldId: 'local',
      initialWallMs: Date.now(),
    })
    const { bytes: pngBytes, sha256 } = makeTinyPng()
    const fileName = 'cand_0123456789abcdef01234567.png'
    writeFileSync(join(candidatesDir, fileName), pngBytes)
    writeFileSync(
      join(atelierDir, 'atelier-candidates.json'),
      JSON.stringify([
        {
          candidateId: 'cand_0123456789abcdef01234567',
          slotId: 'slot:local:main:d1:room',
          fileName,
          sha256,
          width: 2,
          height: 2,
          status: 'adopted',
        },
      ]),
    )
    // Machine-bound DPAPI files that MUST NOT enter .lca-save
    writeFileSync(join(atelierDir, 'atelier-config.json'), JSON.stringify({ workspacePathEnc: 'DPAPI_SECRET' }))
    writeFileSync(join(atelierHome, 'atelier.sqlite'), 'MACHINE_DPAPI_DB')

    try {
      const archiveFiles = exportWorldSqliteSnapshot(root, owner, (dest) => sqlite.exportCleanSnapshot(dest))
      expect(archiveFiles.has(worldAtelierCandidatesIndexPath(owner))).toBe(true)
      expect(archiveFiles.has(`world/${ownerHash}/atelier/candidates/${fileName}`)).toBe(true)
      expect([...archiveFiles.keys()].some((p) => p.includes('atelier-config.json') || p.includes('atelier-home'))).toBe(false)

      const inspected = inspectWorldSqliteArchive(archiveFiles, owner)
      expect(inspected.present).toBe(true)
    } finally {
      sqlite.close()
    }
  })
})
