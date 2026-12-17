import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createFakeRenderInstall } from '../../scripts/fixtures/fake-render-root'
import { openArtifactBudget } from '../../src/main/artifacts/budget'
import { createAppController } from '../../src/main/bridge/controller'
import { createManualClock } from '../../src/main/clock'
import { createVisual04aService } from '../../src/main/developer/visual-04a-service'
import { syntheticLibraryPack } from '../../src/main/developer/visual-04a-source'
import type { JournalInput, JournalRecord } from '../../src/main/journal/schema'
import { peopleKey } from '../../src/main/life/people'
import { builtinWorldPacks } from '../../src/main/world/builtin'
import { illustrationOrigins } from '../../src/main/world/illustration-origin'
import { createIllustrationAlbum } from '../../src/main/world/illustrations'
import { createMutableWorldRegistry } from '../../src/main/world/registry'

const cleanup: Array<() => void> = []
afterEach(() => { for (const fn of cleanup.splice(0)) fn() })

describe('V04-A5 controller projection & command permission boundaries', () => {
  it('exposes visualAtelier ONLY to the owning book client, NEVER to normal books, mini window, diagnostics, or debug snapshot', async () => {
    const work = mkdtempSync(join(tmpdir(), 'lca-a5-perm-'))
    cleanup.push(() => rmSync(work, { recursive: true, force: true }))
    const clock = createManualClock(Date.parse('2026-12-17T04:00:00.000Z'))

    // 1. Normal controller (without visualAtelier attached): absent & permission-denied
    const normalCtrl = createAppController(clock)
    expect(normalCtrl.getSnapshot('book:1').visualAtelier).toBeUndefined()
    expect(normalCtrl.getSnapshot().visualAtelier).toBeUndefined()
    const normalEpoch = normalCtrl.getSnapshot('book:1').epoch
    const normalAck = normalCtrl.dispatch({
      protocolVersion: 1, requestId: randomUUID(), epoch: normalEpoch,
      type: 'developer.visual04a.pick-root',
    }, 'book', 'book:1')
    expect(normalAck.status).toBe('rejected')
    if (normalAck.status === 'rejected') expect(normalAck.error.code).toBe('permission-denied')
    normalCtrl.dispose()

    // 2. Isolated V04-A controller
    const owner = { userId: 'local-user', characterId: 'default-character' }
    const scope = { ...owner, sessionId: 'page-a5' }
    const book = peopleKey(scope, scope.sessionId)
    const rows: JournalRecord[] = [{ type: 'session/header', ...scope, version: 1, seq: 1, atMs: 1 }]
    const store = {
      scope,
      records: () => rows,
      history: () => rows,
      append(input: JournalInput) {
        const rec = { ...input, version: 1 as const, seq: rows.length + 1, atMs: clock.nowMs() } as JournalRecord
        rows.push(rec)
        return rec
      },
    }
    const installRoot = join(work, 'fake-root')
    createFakeRenderInstall({ installRoot, ledgerDir: join(work, 'fake-ledger') })
    const registry = createMutableWorldRegistry([...builtinWorldPacks(), syntheticLibraryPack()])
    const origins = illustrationOrigins(store, clock)
    const budget = openArtifactBudget({ root: join(work, 'budget'), clock, atomic: fn => fn() })
    budget.configure({ dailyCalls: 16, dailyMaximum: null })
    const album = createIllustrationAlbum({
      root: work, owner, clock, review: true, blocked: () => false,
      title: scene => origins.allows(scene) ? registry.observedPlaceTitle(scene.placeId, scene.worldId, scene.packId, scene.packVersion) : null,
    })
    const ctrl = createAppController(clock)
    const service = createVisual04aService({
      dataDir: work, owner, book, clock, budget, album, store,
      allowsOrigin: scene => origins.allows(scene),
      blocked: () => false,
      chooseRootDirectory: async () => installRoot,
      chooseWorkspaceDirectory: async () => null,
      changed: () => ctrl.refresh('mode'),
      autoSchedule: false,
    })
    ctrl.attachVisualAtelier(service)
    await service.bindRootPath(installRoot)

    // Book client sees safe projection without raw path
    const bookSnap = ctrl.getSnapshot('book:42')
    expect(bookSnap.visualAtelier?.rootBound).toBe(true)
    expect(JSON.stringify(bookSnap.visualAtelier)).not.toContain(installRoot)

    // Generic/debug/mini/diagnostics snapshot (client === undefined) NEVER sees visualAtelier!
    expect(ctrl.getSnapshot().visualAtelier).toBeUndefined()
    expect(ctrl.clientSnapshot(ctrl.getSnapshot(), undefined).visualAtelier).toBeUndefined()

    // Non-book surfaces (mini, diagnostics) rejected with permission-denied!
    for (const surface of ['mini', 'diagnostics'] as const) {
      const ack = ctrl.dispatch({
        protocolVersion: 1, requestId: randomUUID(), epoch: bookSnap.epoch,
        type: 'developer.visual04a.check-capabilities',
      }, surface, undefined)
      expect(ack.status).toBe('rejected')
      if (ack.status === 'rejected') expect(ack.error.code).toBe('permission-denied')
    }

    // Book surface accepted
    const okAck = ctrl.dispatch({
      protocolVersion: 1, requestId: randomUUID(), epoch: bookSnap.epoch,
      type: 'developer.visual04a.emit-event', event: 'aisle',
    }, 'book', 'book:42')
    expect(okAck.status).toBe('accepted')

    service.close()
    album.close()
    ctrl.dispose()
  })
})
