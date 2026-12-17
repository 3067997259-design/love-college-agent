import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createFakeRenderInstall } from '../../scripts/fixtures/fake-render-root'
import { openArtifactBudget } from '../../src/main/artifacts/budget'
import { createManualClock } from '../../src/main/clock'
import { createVisual04aService } from '../../src/main/developer/visual-04a-service'
import {
  buildSyntheticJournalInput, qingxiActorId, SYNTHETIC_LIBRARY_PACK_ID, SYNTHETIC_LIBRARY_PACK_VERSION,
  SYNTHETIC_LIBRARY_PLACE_ID, syntheticLibraryPack,
} from '../../src/main/developer/visual-04a-source'
import type { JournalInput, JournalRecord } from '../../src/main/journal/schema'
import { peopleKey, personId } from '../../src/main/life/people'
import { builtinWorldPacks } from '../../src/main/world/builtin'
import { archiveIllustrationParents, illustrationOrigins } from '../../src/main/world/illustration-origin'
import { createIllustrationAlbum } from '../../src/main/world/illustrations'
import { createMutableWorldRegistry } from '../../src/main/world/registry'
import { exportWorldScenesHistory, inspectWorldScenesHistory } from '../../src/main/world/scenes-history'
import type { IllustrationScene } from '../../src/shared/world-illustrations'

const owner = { userId: 'local-user', characterId: 'default-character' }
const scope = { ...owner, sessionId: 'page-04a' }
const book = peopleKey(scope, scope.sessionId)
const cleanup: Array<() => void> = []

afterEach(() => {
  for (const fn of cleanup.splice(0)) fn()
})

function makeMemoryStore(clock: { nowMs(): number }) {
  const rows: JournalRecord[] = [
    { type: 'session/header', ...scope, version: 1, seq: 1, atMs: 1 },
  ]
  return {
    scope,
    rows,
    records: () => rows,
    history: () => rows,
    append(input: JournalInput): JournalRecord {
      const rec = { ...input, version: 1 as const, seq: rows.length + 1, atMs: clock.nowMs() } as JournalRecord
      rows.push(rec)
      return rec
    },
  }
}

describe('V04-A4 synthetic library origin, archive validation & service lifecycle', () => {
  it('registers syntheticLibraryPack only when explicitly added, with walk=false, and enforces negative origin checks', () => {
    const builtin = createMutableWorldRegistry(builtinWorldPacks())
    expect(builtin.getPlace(SYNTHETIC_LIBRARY_PLACE_ID, 'local')).toBeUndefined()

    const withLib = createMutableWorldRegistry([...builtinWorldPacks(), syntheticLibraryPack()])
    const libPlace = withLib.getPlace(SYNTHETIC_LIBRARY_PLACE_ID, 'local')
    expect(libPlace).toBeDefined()
    expect(libPlace?.walk).toBe(false)
    expect(withLib.observedPlaceTitle(
      SYNTHETIC_LIBRARY_PLACE_ID, 'local', SYNTHETIC_LIBRARY_PACK_ID, SYNTHETIC_LIBRARY_PACK_VERSION,
    )).toBe('图书馆')

    const clock = createManualClock(1000)
    const store = makeMemoryStore(clock)
    const origins = illustrationOrigins(store, clock)
    const qingxi = qingxiActorId(book)
    const stranger = personId(book, {
      schemaVersion: 1,
      role: 'visitor',
      firstEventId: 'evt-stranger',
      previousEventId: null,
      label: '路人甲',
      text: '路过窗边。',
    }) as `person:${string}`

    // 1. Valid aisle observation
    const aisleInput = buildSyntheticJournalInput(book, 'aisle', 1000, 0)
    store.append(aisleInput)
    const aisleScene: IllustrationScene = {
      schemaVersion: 1, book, worldId: 'local', packId: SYNTHETIC_LIBRARY_PACK_ID,
      packVersion: SYNTHETIC_LIBRARY_PACK_VERSION, visitId: aisleInput.visitId,
      placeId: SYNTHETIC_LIBRARY_PLACE_ID, occurrence: 'event', occurrenceId: aisleInput.occurrenceId,
      atMs: 1000, observer: 'taozi', subjects: [{ actorId: qingxi, appearanceHash: 'a'.repeat(64) }],
    }
    expect(origins.allows(aisleScene)).toBe(true)

    // 2. Late/unobserved actor NOT in participants -> rejected!
    expect(origins.allows({
      ...aisleScene,
      subjects: [{ actorId: stranger, appearanceHash: 'b'.repeat(64) }],
    })).toBe(false)

    // 3. Future-dated observation (observedAtMs > row.atMs) -> rejected!
    const futureInput = buildSyntheticJournalInput(book, 'empty', 5000, 0)
    store.append(futureInput)
    const futureScene: IllustrationScene = {
      schemaVersion: 1, book, worldId: 'local', packId: SYNTHETIC_LIBRARY_PACK_ID,
      packVersion: SYNTHETIC_LIBRARY_PACK_VERSION, visitId: futureInput.visitId,
      placeId: SYNTHETIC_LIBRARY_PLACE_ID, occurrence: 'event', occurrenceId: futureInput.occurrenceId,
      atMs: 5000, observer: null, subjects: [],
    }
    clock.advanceBy(10_000)
    expect(origins.allows(futureScene)).toBe(false)

    // 4. Cancelled observation revokes origin!
    store.append({ ...aisleInput, cancelled: true })
    expect(origins.allows(aisleScene)).toBe(false)

    // 5. Withdrawn via recontinue -> rejected in both live and archiveIllustrationParents!
    const duoInput = buildSyntheticJournalInput(book, 'duo', clock.nowMs(), 0)
    const duoRow = store.append(duoInput)
    const duoScene: IllustrationScene = {
      schemaVersion: 1, book, worldId: 'local', packId: SYNTHETIC_LIBRARY_PACK_ID,
      packVersion: SYNTHETIC_LIBRARY_PACK_VERSION, visitId: duoInput.visitId,
      placeId: SYNTHETIC_LIBRARY_PLACE_ID, occurrence: 'event', occurrenceId: duoInput.occurrenceId,
      atMs: duoInput.observedAtMs, observer: null, subjects: [{ actorId: qingxi, appearanceHash: 'a'.repeat(64) }],
    }
    expect(origins.allows(duoScene)).toBe(true)
    store.append({
      type: 'conversation/recontinued',
      operationId: '11111111-1111-4111-8111-111111111111',
      parentRevision: '0',
      fromSeq: duoRow.seq,
      throughSeq: duoRow.seq,
      targetMessageId: 'msg-1',
      sourceRootId: 'root-1',
      nextRootId: 'root-2',
    } as unknown as JournalInput)
    expect(origins.allows(duoScene)).toBe(false)
  })

  it('runs end-to-end synthetic aisle -> advance -> restart -> late archive -> archive export with zero secret/queue leaks', async () => {
    const work = mkdtempSync(join(tmpdir(), 'lca-a4-'))
    cleanup.push(() => rmSync(work, { recursive: true, force: true }))
    const dataDir = join(work, 'book-data')
    const installRoot = join(work, 'fake-atelier-root')
    const ledgerDir = join(work, 'fake-ledger')

    const fake = createFakeRenderInstall({
      installRoot,
      ledgerDir,
      initialControl: {
        delayMs: 30_000,
        virtualNowMs: Date.parse('2026-12-17T03:00:00.000Z'),
      },
    })

    const clock = createManualClock(Date.parse('2026-12-17T03:00:00.000Z'))
    const store = makeMemoryStore(clock)
    const registry = createMutableWorldRegistry([...builtinWorldPacks(), syntheticLibraryPack()])

    const openStack = () => {
      const budget = openArtifactBudget({ root: join(dataDir, 'budget'), clock, atomic: fn => fn() })
      if (budget.policy().dailyCalls < 16) budget.configure({ dailyCalls: 16, dailyMaximum: null })
      const origins = illustrationOrigins(store, clock)
      const album = createIllustrationAlbum({
        root: dataDir, owner, clock, review: true, blocked: () => false,
        title: scene => origins.allows(scene)
          ? registry.observedPlaceTitle(scene.placeId, scene.worldId, scene.packId, scene.packVersion) : null,
      })
      const service = createVisual04aService({
        dataDir, owner, book, clock, budget, album, store,
        allowsOrigin: scene => origins.allows(scene),
        blocked: () => false,
        chooseRootDirectory: async () => installRoot,
        chooseWorkspaceDirectory: async () => null,
        changed: () => {},
        autoSchedule: false,
      })
      return { service, album, budget, close: () => { service.close(); album.close() } }
    }

    const s1 = openStack()
    // Default off, 0 auto-probing
    expect(s1.service.view('book:1').enabled).toBe(false)
    expect(fake.readLedger().counters.capabilities).toBe(0)

    // Bind root & check capabilities
    expect(await s1.service.bindRootPath(installRoot)).toBe(true)
    expect(s1.service.command({ type: 'developer.visual04a.check-capabilities' }, 'book:1')).toBe(true)
    await new Promise(r => setTimeout(r, 400))
    const afterCaps = s1.service.view('book:1')
    expect(afterCaps.capabilities?.mode).toBe('local')
    expect(afterCaps.capabilities?.supportsScene).toBe(true)
    expect(afterCaps.confirmToken).toBeTruthy()

    // Projection MUST NOT leak raw install root path or full workspace_id!
    const viewJson = JSON.stringify(afterCaps)
    expect(viewJson).not.toContain(installRoot)
    expect(viewJson).not.toContain('11111111111111111111111111111111')

    // Wrong client token rejected; valid client token enables local mode
    expect(s1.service.command({
      type: 'developer.visual04a.set-enabled', enabled: true, confirmToken: afterCaps.confirmToken!,
    }, 'book:OTHER')).toBe(false)
    expect(s1.service.command({
      type: 'developer.visual04a.set-enabled', enabled: true, confirmToken: afterCaps.confirmToken!,
    }, 'book:1')).toBe(true)

    // Emit aisle -> submit with single-use confirm token -> double click rejected!
    expect(s1.service.command({ type: 'developer.visual04a.emit-event', event: 'aisle' }, 'book:1')).toBe(true)
    const beforeSub = s1.service.view('book:1')
    expect(beforeSub.selectedSummary?.perspective).toBe('first_person')
    expect(beforeSub.confirmToken).toBeTruthy()
    expect(s1.service.command({ type: 'developer.visual04a.submit', confirmToken: beforeSub.confirmToken! }, 'book:1')).toBe(true)
    expect(s1.service.command({ type: 'developer.visual04a.submit', confirmToken: beforeSub.confirmToken! }, 'book:1')).toBe(false)

    await new Promise(r => setTimeout(r, 600))
    const afterSub = s1.service.view('book:1')
    expect(afterSub.orders).toHaveLength(1)
    expect(afterSub.orders[0].state).toBe('queued')
    expect(fake.readLedger().counters.accepted).toBe(1)

    // Backup decoupling: while remote order is pending, busyCommit() is FALSE!
    expect(s1.service.busyCommit()).toBe(false)

    // Advance slot with duo + unrelated event, then restart!
    clock.advanceBy(10_000)
    expect(s1.service.command({ type: 'developer.visual04a.emit-event', event: 'duo' }, 'book:1')).toBe(true)
    expect(s1.service.command({ type: 'developer.visual04a.emit-event', event: 'unrelated' }, 'book:1')).toBe(true)
    expect(s1.service.view('book:1').liveSlot?.revision).toBe(4)
    s1.close()

    // Cold restart -> advance fake time so image delivers -> reconcile -> historical-late rev 3!
    clock.advanceBy(35_000)
    fake.setControl({ virtualNowMs: clock.nowMs() })
    const s2 = openStack()
    const ordId = s2.service.view('book:1').orders[0].orderId
    expect(s2.service.command({ type: 'developer.visual04a.reconcile', orderId: ordId }, 'book:1')).toBe(true)
    await new Promise(r => setTimeout(r, 700))

    const doneView = s2.service.view('book:1')
    expect(doneView.orders[0].state).toBe('ready')
    expect(doneView.orders[0].placement).toBe('historical-late')
    expect(doneView.orders[0].lateReason).toBe('event-advanced')

    // Keep the historical plate -> export scenes history -> verify archiveIllustrationParents passes cleanly!
    const card = s2.album.view('book:1')!.cards[0]
    expect(s2.album.readUser({ viewToken: card.viewToken, offset: 0 }, 'book:1').ok).toBe(true)
    expect(s2.album.command({ type: 'illustration.decide', action: 'keep', viewToken: card.viewToken }, 'book:1')).toBe(true)
    const exported = exportWorldScenesHistory(dataDir, owner, [], [], undefined, s2.album.archive())

    // Archive MUST NOT contain RC1 queue logs, bodies, or binding files!
    const exportedKeys = [...exported.keys()]
    expect(exportedKeys.some(k => k.includes('atelier-orders') || k.includes('rc1-bodies') || k.includes('atelier-binding'))).toBe(false)

    const inspected = inspectWorldScenesHistory(exported, owner)
    expect(inspected.illustrations).toHaveLength(1)
    const parents = archiveIllustrationParents(inspected.illustrations, owner, clock.nowMs())!
    for (const row of store.rows) parents.ingest(row)
    expect(() => parents.verify(store.rows)).not.toThrow()
    s2.close()
  })
})
