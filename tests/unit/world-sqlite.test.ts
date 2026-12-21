import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createManualClock } from '../../src/main/clock'
import { createLifeLedger } from '../../src/main/life/ledger'
import type { JournalRecord } from '../../src/main/journal/schema'
import { migrateLegacyLifeToWorldSqlite } from '../../src/main/world/storage/migrate-legacy-life'
import { BetterSqliteWorldAdapter, validateWorldSqliteFile } from '../../src/main/world/storage/world-sqlite'
import { WORLD_VISIT_RULE_VERSION, type WorldLifeState } from '../../src/shared'

const dirs: string[] = []
const closers: Array<() => void> = []
const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), 'lca-world-sqlite-'))
  dirs.push(dir)
  return dir
}
function track<T extends { close(): void }>(handle: T): T {
  closers.push(() => {
    try { handle.close() } catch { /* ignore */ }
  })
  return handle
}

afterEach(() => {
  while (closers.length) closers.pop()!()
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true })
})

describe('BetterSqliteWorldAdapter — multi-branch CoW, epoch fencing, VACUUM INTO & migration', () => {
  it('supports O(1) CoW branching, ancestor chain stitching, and time-travel reconstruction', () => {
    const dir = tempDir()
    const dbPath = join(dir, 'world.sqlite')
    const clock = createManualClock(0)
    clock.advanceBy(clock.parse('2026-10-17T10:00:00+08:00'))

    const db = BetterSqliteWorldAdapter.open(dbPath, {
      worldId: 'local',
      initialWallMs: clock.nowMs(),
    })

    db.appendRow({
      seq: 1,
      id: 'dec:1',
      at: 10,
      domain: 'place',
      summary: 'coast',
      reads: [],
      changes: [['place:coast', null, { id: 'coast', label: '海堤' }]],
    })
    db.appendRow({
      seq: 2,
      id: 'dec:2',
      at: 20,
      domain: 'entity',
      summary: 'bookmark v1',
      reads: [],
      changes: [['entity:bookmark', null, { id: 'bookmark', stateRevision: 1 }]],
    })
    expect(db.getLatestSeq('main')).toBe(2)

    // O(1) CoW fork at seq 2 into recontinue-1
    db.forkBranch('recontinue-1', { seq: 2, setActive: true, createdAtMs: clock.nowMs() + 2000 })
    const meta = db.getBranchMeta('recontinue-1')!
    expect(meta.branchId).toBe('recontinue-1')
    expect(meta.parentBranchId).toBe('main')
    expect(meta.forkSeq).toBe(2)
    expect(db.getActiveBranchId()).toBe('recontinue-1')

    // Child branch sees inherited rows via ancestor chain stitching
    expect(db.listRows(1, undefined, 'recontinue-1').map(r => r.seq)).toEqual([1, 2])

    // Append on child branch
    db.appendRow({
      seq: 3,
      id: 'dec:3',
      at: 30,
      domain: 'entity',
      summary: 'bookmark v2',
      reads: [['entity:bookmark', 1]],
      changes: [['entity:bookmark', { id: 'bookmark', stateRevision: 1 }, { id: 'bookmark', stateRevision: 2 }]],
    })
    expect(db.getLatestSeq('recontinue-1')).toBe(3)
    expect(db.getLatestSeq('main')).toBe(2)

    // Child sees rev 2, parent still sees rev 1
    expect((db.reconstructTablesAtSeq(3, 'recontinue-1').records.get('entity:bookmark') as { stateRevision: number }).stateRevision).toBe(2)
    expect((db.reconstructTablesAtSeq(2, 'main').records.get('entity:bookmark') as { stateRevision: number }).stateRevision).toBe(1)

    // Switch back to main (undo recontinue)
    db.switchBranch('main')
    expect(db.getActiveBranchId()).toBe('main')

    // Time-travel at tick 15 sees only coast, not bookmark
    const snapAt15 = db.reconstructTablesAt(15, 'main')
    expect(snapAt15.records.has('place:coast')).toBe(true)
    expect(snapAt15.records.has('entity:bookmark')).toBe(false)

    // Nested grandchild fork
    db.switchBranch('recontinue-1')
    db.forkBranch('recontinue-2', { seq: 3, setActive: true, createdAtMs: clock.nowMs() + 4000 })
    db.appendRow({
      seq: 4,
      id: 'dec:4',
      at: 40,
      domain: 'entity',
      summary: 'petal v1',
      reads: [],
      changes: [['entity:petal', null, { id: 'petal', stateRevision: 1 }]],
    })
    expect(db.listRows(1, undefined, 'recontinue-2').map(r => r.seq)).toEqual([1, 2, 3, 4])

    db.close()
  })

  it('enforces monotonic epoch fencing and sequence conflict rejection', () => {
    const dir = tempDir()
    const dbPath = join(dir, 'world.sqlite')

    const writerA = track(BetterSqliteWorldAdapter.open(dbPath, { worldId: 'local', minEpoch: 5 }))
    expect(writerA.getScope().epoch).toBe(5)

    // Reopening an existing world.sqlite automatically bumps epoch (5 -> 6), fencing stale handles immediately.
    const writerB = track(BetterSqliteWorldAdapter.open(dbPath, { worldId: 'local' }))
    expect(writerB.getScope().epoch).toBe(6)
    const nextEpoch = writerB.bumpEpoch()
    expect(nextEpoch).toBe(7)

    expect(() => writerA.appendRow({
      seq: 1,
      id: 'dec:stale',
      at: 1,
      domain: 'test',
      reads: [],
      changes: [],
    })).toThrow('WORLD_STALE_WRITER')

    // Current writer succeeds, duplicate seq fails with WORLD_SEQ_CONFLICT
    writerB.appendRow({
      seq: 1,
      id: 'dec:1',
      at: 1,
      domain: 'test',
      reads: [],
      changes: [['k:1', null, { v: 1 }]],
    })
    expect(() => writerB.appendRow({
      seq: 1,
      id: 'dec:dup',
      at: 2,
      domain: 'test',
      reads: [],
      changes: [['k:1', null, { v: 2 }]],
    })).toThrow('WORLD_SEQ_CONFLICT')

    writerA.close()
    writerB.close()
  })

  it('exports a clean single-file SQLite snapshot via VACUUM INTO and validates integrity', () => {
    const dir = tempDir()
    const dbPath = join(dir, 'world.sqlite')
    const exportPath = join(dir, 'exported.sqlite')
    const badPath = join(dir, 'corrupt.sqlite')

    const db = BetterSqliteWorldAdapter.open(dbPath, { worldId: 'local', minEpoch: 2 })
    db.appendRow({
      seq: 1,
      id: 'dec:note-1',
      at: 5,
      domain: 'note',
      summary: 'hello',
      reads: [],
      changes: [['note:1', null, { text: 'hello' }]],
    })
    db.exportCleanSnapshot(exportPath)
    db.close()

    const checked = validateWorldSqliteFile(exportPath)
    expect(checked.worldId).toBe('local')
    expect(checked.epoch).toBe(2)
    expect(checked.branchCount).toBe(1)

    const reopened = BetterSqliteWorldAdapter.open(exportPath, { worldId: 'local' })
    expect(reopened.listRows(1)).toHaveLength(1)
    expect((reopened.reconstructTablesAtSeq(1).records.get('note:1') as { text: string }).text).toBe('hello')
    reopened.close()

    writeFileSync(badPath, 'not a sqlite database', 'utf8')
    expect(() => validateWorldSqliteFile(badPath)).toThrow()
  })

  it('losslessly migrates legacy life/state & life/delta with creased bookmark and zero gap backfill', () => {
    const dir = tempDir()
    const clock = createManualClock(0)
    const startMs = clock.parse('2026-10-10T10:00:00+08:00')
    clock.advanceBy(startMs)
    const owner = { userId: 'u1', characterId: 'taozi' }
    const ledger = createLifeLedger(owner)

    const outingStart = startMs + 3_600_000
    const outingReturn = outingStart + 3_600_000
    const acquiredMs = outingStart + 2_100_000
    const creaseMs = outingReturn + 600_000

    const state1: WorldLifeState = {
      dayKey: '2026-10-10',
      userSchedule: 'auto',
      locationId: 'room',
      settledUntilMs: outingReturn,
      agenda: [],
      outings: [{
        id: 'outing:1',
        place: 'lca.place.bookstore',
        worldId: 'local',
        authority: 'local-rule',
        source: { kind: 'pack', packId: 'lca.place.bookstore', packVersion: '1.0.0' },
        startsAtMs: outingStart,
        returnsAtMs: outingReturn,
        acquiredAtMs: acquiredMs,
        item: 'lca.place.bookstore.bookmark',
        status: 'returned',
        settledAtMs: outingReturn,
        offline: false,
        visit: {
          schemaVersion: 1,
          decisionId: 'dec:1',
          departedAtMs: outingStart,
          selection: {
            ruleVersion: WORLD_VISIT_RULE_VERSION,
            seed: 'a'.repeat(64),
            visitIndex: 1,
            daypart: 'day',
            recent: [],
            detailCooldownFallback: false,
            eventCooldownFallback: false,
          },
          details: [],
          plannedEvent: {
            templateId: 'lca.place.bookstore.event.bookmark',
            atMs: acquiredMs,
            text: '在旧书店夹起一枚牛皮纸书签。',
            detailFactIds: [],
            souvenir: { templateId: 'lca.place.bookstore.bookmark', name: '旧书店牛皮纸书签', appearance: '边角微黄的厚牛皮纸书签' },
          },
          events: [{
            id: 'ev:1',
            templateId: 'lca.place.bookstore.event.bookmark',
            atMs: acquiredMs,
            text: '在旧书店夹起一枚牛皮纸书签。',
            detailFactIds: [],
          }],
        },
      }],
      items: [{
        id: 'item:outing:1',
        outingId: 'outing:1',
        dayKey: '2026-10-10',
        place: 'lca.place.bookstore',
        kind: 'lca.place.bookstore.bookmark',
        worldId: 'local',
        authority: 'local-rule',
        source: { kind: 'pack', packId: 'lca.place.bookstore', packVersion: '1.0.0' },
        acquiredAtMs: acquiredMs,
        display: 'desk',
        instance: {
          schemaVersion: 1,
          templateId: 'lca.place.bookstore.bookmark',
          name: '旧书店牛皮纸书签',
          appearance: '边角微黄的厚牛皮纸书签',
          visitId: 'outing:1',
          eventId: 'ev:1',
          origin: '在旧书店夹起一枚牛皮纸书签。',
        },
      }],
    }

    const d1 = ledger.prepare(state1)!
    const rec1: JournalRecord = { ...d1, version: 1, seq: 1, atMs: outingReturn }
    ledger.ingest(rec1)

    const state2: WorldLifeState = structuredClone(state1)
    state2.settledUntilMs = creaseMs + 1000
    state2.items[0].crease = { atMs: creaseMs, corner: 'bottom-right' }
    const d2 = ledger.prepare(state2)!
    const rec2: JournalRecord = { ...d2, version: 1, seq: 2, atMs: creaseMs + 1000 }
    ledger.ingest(rec2)

    const worldDb = track(BetterSqliteWorldAdapter.open(join(dir, 'world.sqlite'), {
      worldId: 'local',
      initialWallMs: state1.settledUntilMs,
    }))

    const res = migrateLegacyLifeToWorldSqlite({
      worldSqlite: worldDb,
      records: [rec1, rec2],
      owner,
      dayKey: '2026-10-17',
    })
    expect(res.migrated).toBe(true)
    expect(res.itemCount).toBe(1)
    expect(res.outingCount).toBe(1)
    // Zero gap backfill: settledWallMs stays anchored to legacy state2.settledUntilMs!
    expect(res.settledWallMs).toBe(state2.settledUntilMs)
    expect(worldDb.getSettledWallMs()).toBe(state2.settledUntilMs)

    const tables = worldDb.reconstructTablesAtSeq(worldDb.getLatestSeq())
    const migratedBookmark = tables.records.get('entity:item:outing:1') as { stateRevision: number; artifactVariant: string }
    expect(migratedBookmark.stateRevision).toBe(2)
    expect(migratedBookmark.artifactVariant).toBe('bookmark-creased')

    // Idempotent second run
    const res2 = migrateLegacyLifeToWorldSqlite({
      worldSqlite: worldDb,
      records: [rec1, rec2],
      owner,
      dayKey: '2026-10-17',
    })
    expect(res2.migrated).toBe(false)

    worldDb.close()
  })
})
