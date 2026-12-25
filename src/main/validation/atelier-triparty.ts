import assert from 'node:assert/strict'
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type { Clock } from '../clock'
import { createErrorDetailStore } from '../errors/detail-store'
import {
  createManagedAtelierDaemon,
  resolveBuiltinAtelierLocation,
} from '../world/atelier/managed-daemon'
import { createAtelierService } from '../world/atelier/service'
import { WorldKernelEngine } from '../world/engine/entelecheia-bridge'
import { BetterSqliteWorldAdapter } from '../world/storage/world-sqlite'

export interface ProbeAtelierTripartyOptions {
  dataDir: string
  isPackaged: boolean
  resourcesPath: string
  appRoot: string
  clock: Clock
}

/**
 * Zero-quota, zero-network packaged 3-in-1 integration probe (`--lca-probe=atelier-triparty`):
 * 1. Verifies native BetterSqliteWorldAdapter + bundled Entelecheia `living_v2` minimal genesis
 *    (Day 1 pure Taozi + natural Qingxi far-neighbor emergence at R0 -> R2 `todayMarginalia` + `visual-snapshot/2`).
 * 2. Verifies bundled `atelier-runtime` (isolated Python + locked NodeTool runtime + sanitized V3 seed bootstrap)
 *    wakes lazily on demand, negotiates `visual-snapshot/2`, delivers and verifies a local preview PNG,
 *    and cleanly stops/retires `instance.json` on shutdown.
 */
export async function probeAtelierTriparty(options: ProbeAtelierTripartyOptions) {
  const probeRoot = join(options.dataDir, 'triparty-probe')
  mkdirSync(probeRoot, { recursive: true })

  // 1. Verify bundled Atelier runtime discovery
  const location = resolveBuiltinAtelierLocation({
    isPackaged: options.isPackaged,
    resourcesPath: options.resourcesPath,
    appRoot: options.appRoot,
  })
  assert.ok(location, 'Bundled atelier-runtime must be discoverable')
  assert.ok(location.seedDir && location.seedBootstrapPy, 'Bundled sanitized V3 seed pack must exist')

  // 2. Verify Entelecheia living_v2 genesis + Qingxi R0->R2 far-neighbor lifecycle
  const worldDbPath = join(probeRoot, 'world.sqlite')
  const sqlite = BetterSqliteWorldAdapter.open(worldDbPath, {
    worldId: 'local',
    initialWallMs: options.clock.nowMs(),
  })

  const managedHomePath = join(probeRoot, 'atelier-home')
  let atelierService: ReturnType<typeof createAtelierService> | null = null

  try {
    const engine = new WorldKernelEngine({
      sqlite,
      clock: options.clock,
    })
    assert.equal(engine.coreTables.getRecord('meta:ecologyMode'), 'living_v2')
    assert.equal(engine.coreTables.getRecord('e:qingxi'), null, 'Qingxi must not spawn on Day 1 minimal genesis')

    // Trigger natural frontier discovery of old-lane bookstore (`frontier_old_lane`)
    engine.coreWorld.mutate('probe-old-lane-footfall', (d) => {
      d.alter('frontier_old_lane', { discoveryFootfall: 3 })
    })
    await engine.stepAutonomousEcology({ allowLlmCompile: false })

    const qingxiCore = engine.coreTables.getRecord<{ id: string }>('e:qingxi')
    assert.ok(qingxiCore, 'Qingxi seed must materialize naturally after old-lane venue expands')
    const r0AtSpawn = engine.resolveAppellationAt('taozi', 'qingxi', engine.getCurrentTick())
    assert.match(r0AtSpawn.appellationAtPage, /女生/, 'Initial R0 appellation must be scene-grounded')

    const spawnTick = engine.getCurrentTick()
    const laterTick = spawnTick + 3 * 1440
    engine.setAppellation({
      observerId: 'taozi',
      actorId: 'qingxi',
      label: '晴汐',
      atTick: laterTick,
      dayOfBook: 4,
      dayKey: '2026-12-29',
    })
    const historicalLookback = engine.resolveAppellationAt('taozi', 'qingxi', spawnTick)
    assert.equal(historicalLookback.appellationAtPage, r0AtSpawn.appellationAtPage)
    assert.equal(historicalLookback.todayMarginalia?.recognizedLabel, '晴汐')

    const snapshotV2 = engine.exportVisualSnapshotV2({})
    assert.equal(snapshotV2.format, 'visual-snapshot/2')

    // 3. Verify lazy ManagedAtelierDaemon + first-boot DPAPI seed bootstrap + local render round-trip
    const managedDaemon = createManagedAtelierDaemon({
      location,
      managedHomePath,
      clock: options.clock,
      preferredPort: 19276,
    })
    assert.equal(managedDaemon.isRunning(), false, 'Managed daemon must stay asleep while mode is off')

    atelierService = createAtelierService({
      root: join(probeRoot, 'atelier-client'),
      clock: options.clock,
      managedDaemon,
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
      errorDetails: createErrorDetailStore({ clock: options.clock, secretValues: () => [] }),
      pollIntervalMs: 120,
      changed: () => {},
    })

    assert.equal(atelierService.view().source, 'builtin')
    assert.equal(atelierService.view().daemonRunning, false)

    atelierService.dispatch({ type: 'atelier.mode.set', mode: 'manual_stamp', dailyCap: 6 })
    const liveFacts = engine.exportVisualFacts({})
    const submitRes = await atelierService.requestRenderForFacts(liveFacts)
    assert.equal(submitRes.ok, true, `Local bundled render submission failed: ${JSON.stringify(submitRes)}`)

    // Wait for local ScenePreview delivery (zero external calls)
    const deadline = options.clock.nowMs() + 25_000
    let deliveredSlot = atelierService.buildVisualSlot(liveFacts)
    while (options.clock.nowMs() < deadline && deliveredSlot.tier1Atelier.status !== 'ready_candidate') {
      await new Promise<void>((r) => { options.clock.after(120, r) })
      deliveredSlot = atelierService.buildVisualSlot(liveFacts)
      if (deliveredSlot.tier1Atelier.status === 'failed') {
        throw new Error(`Bundled local render failed: ${JSON.stringify(deliveredSlot.tier1Atelier)}`)
      }
    }
    assert.equal(deliveredSlot.tier1Atelier.status, 'ready_candidate')
    const candidate = deliveredSlot.tier1Atelier.pendingCandidates[0]
    assert.ok(candidate, 'Delivered candidate must be indexed')

    const asset = atelierService.readAsset(candidate.viewToken)
    assert.ok(asset && asset.dataUrl.startsWith('data:image/png;base64,'), 'Delivered PNG asset must pass SHA-256 readback')

    const decideErr = atelierService.dispatch({
      type: 'atelier.candidate.decide',
      slotId: deliveredSlot.slotId,
      candidateId: candidate.candidateId,
      decision: 'adopt',
      solidifyDebut: false,
    })
    assert.equal(decideErr, undefined)
    assert.equal(atelierService.buildVisualSlot(liveFacts).tier1Atelier.status, 'adopted')

    // 4. Clean shutdown & descriptor retirement
    await atelierService.close()
    atelierService = null
    assert.equal(managedDaemon.isRunning(), false)
    assert.equal(existsSync(join(managedHomePath, 'instance.json')), false, 'instance.json must be retired after clean stop')

    return {
      ok: true,
      probe: 'atelier-triparty',
      livingV2: true,
      qingxiFarNeighborR0ToR2: true,
      bundledSeedBootstrapped: true,
      snapshotV2LocalRenderDelivered: true,
      cleanDaemonShutdown: true,
    }
  } finally {
    if (atelierService) {
      await atelierService.close()
    }
    sqlite.close()
  }
}
