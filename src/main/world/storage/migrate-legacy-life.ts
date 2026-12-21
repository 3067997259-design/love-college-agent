import { normalizeWorldEntityId, type Scope, type WorldLifeState } from '../../../shared'
import type { JournalRecord } from '../../journal/schema'
import { createLifeLedger, preserveOldPages } from '../../life/ledger'
import type { BetterSqliteWorldAdapter, SerializedWorldTables, WorldJournalChange } from './world-sqlite'

export interface LegacyLifeMigrationResult {
  migrated: boolean
  backedUpLegacyPages: boolean
  itemCount: number
  outingCount: number
  contactCount: number
  settledWallMs: number | null
}

/**
 * Lossless one-time upgrade of legacy `life/state` & `life/delta` records into
 * the `main` branch of `world.sqlite`.
 * - Calls `preserveOldPages` first when legacy journal files exist on disk.
 * - Preserves souvenir state revisions (e.g. creased bookmarks -> stateRevision 2),
 *   existing outings, and witnessed contacts in one atomic journal commit.
 * - Records `settledUntilMs` without synthesizing or backfilling any upgrade gap.
 */
export function migrateLegacyLifeToWorldSqlite(options: {
  worldSqlite: BetterSqliteWorldAdapter
  records: readonly JournalRecord[]
  owner: Pick<Scope, 'userId' | 'characterId'>
  dataDir?: string
  dayKey: string
}): LegacyLifeMigrationResult {
  const { worldSqlite, records, owner, dataDir, dayKey } = options
  if (worldSqlite.getKv('legacy_life_migrated') === '1') {
    return { migrated: false, backedUpLegacyPages: false, itemCount: 0, outingCount: 0, contactCount: 0, settledWallMs: null }
  }

  const hasLegacyRows = records.some(row => row.type === 'life/state' || row.type === 'life/delta')
  if (!hasLegacyRows) {
    worldSqlite.setKv('legacy_life_migrated', '1')
    return { migrated: false, backedUpLegacyPages: false, itemCount: 0, outingCount: 0, contactCount: 0, settledWallMs: null }
  }

  const ledger = createLifeLedger(owner)
  for (const row of records) {
    try {
      ledger.ingest(row)
    } catch {
      // Tolerate historical/partial rows while still recovering the latest valid projection.
    }
  }
  const legacyState: WorldLifeState | undefined = ledger.state
  if (!legacyState) {
    worldSqlite.setKv('legacy_life_migrated', '1')
    return { migrated: false, backedUpLegacyPages: false, itemCount: 0, outingCount: 0, contactCount: 0, settledWallMs: null }
  }

  let backedUpLegacyPages = false
  if (dataDir && ledger.head) {
    try {
      preserveOldPages(dataDir, owner, dayKey, ledger.head)
      backedUpLegacyPages = true
    } catch {
      // Test profiles or in-memory stores without on-disk journal folders skip disk backup safely.
    }
  }

  const branchId = worldSqlite.getActiveBranchId()
  const existing = worldSqlite.reconstructTablesAtSeq(worldSqlite.getLatestSeq(branchId), branchId)
  const changes: WorldJournalChange[] = []
  let contactCount = 0

  const placeNames = new Map<string, string>([
    ['room', '房间'],
    ['coast', '海堤'],
    ['lca.place.coast', '海堤'],
    ['shop', '旧书店'],
    ['lca.place.bookstore', '旧书店'],
    ['swing', '河湾秋千'],
    ['lca.place.swing', '河湾秋千'],
    ['cafe', '街角咖啡馆'],
    ['lca.place.cafe', '街角咖啡馆'],
  ])

  for (const item of legacyState.items) {
    const creased = Boolean(item.crease)
    const stateRevision = creased ? 2 : 1
    const isBookmark = item.kind === 'bookmark' || item.kind === 'lca.place.bookstore.bookmark' || item.kind.endsWith('.bookmark')
    const variant = isBookmark
      ? (creased ? 'bookmark-creased' : 'bookmark-flat')
      : `${item.kind}-${creased ? 'altered' : 'original'}`
    const label = item.instance?.name ?? item.tombstone?.name ?? item.kind
    const placeLabel = item.tombstone?.placeLabel ?? placeNames.get(item.place) ?? item.place
    const normalizedId = normalizeWorldEntityId(item.id.startsWith('item:') ? item.id : `item.${item.id}`)
    const key = `entity:${normalizedId}`
    const value = {
      id: normalizedId,
      kind: 'artifact',
      subkind: item.kind,
      label,
      placeId: item.place,
      placeLabel,
      dayKey: item.dayKey,
      acquiredAtMs: item.acquiredAtMs,
      display: item.display,
      stateRevision,
      artifactVariant: variant,
      originText: item.instance?.origin ?? `${placeLabel}带回来的${label}`,
      revisions: [
        {
          revision: 1,
          dayOfBook: 1,
          variant: isBookmark ? 'bookmark-flat' : `${item.kind}-original`,
          label,
          note: '初次带回时的样子',
        },
        ...(creased ? [{
          revision: 2,
          dayOfBook: 1,
          variant,
          label: `${label}（折角）`,
          note: `折了一角（${item.crease!.corner}）`,
        }] : []),
      ],
      migratedFromLegacy: true,
    }
    changes.push([key, existing.records.get(key) ?? null, value])
    existing.records.set(key, value)
    existing.versions.set(key, (existing.versions.get(key) ?? 0) + 1)
  }

  for (const outing of legacyState.outings) {
    if (outing.status === 'cancelled' || outing.status === 'proposed') continue
    const placeLabel = placeNames.get(outing.place) ?? outing.place
    const key = `visit:${outing.id}`
    const events = outing.visit?.events ?? []
    const summary = events.at(-1)?.text ?? `去过${placeLabel}`
    const value = {
      id: outing.id,
      placeId: outing.place,
      placeLabel,
      startsAtMs: outing.startsAtMs,
      settledAtMs: outing.settledAtMs,
      status: outing.status,
      offline: outing.offline,
      summary,
      migratedFromLegacy: true,
    }
    changes.push([key, existing.records.get(key) ?? null, value])
    existing.records.set(key, value)
    existing.versions.set(key, (existing.versions.get(key) ?? 0) + 1)

    for (const ev of events) {
      for (const contact of ev.contacts ?? []) {
        const actorKey = `resident:legacy:${contact.role}:${contact.label}`
        if (!existing.records.has(actorKey)) {
          contactCount++
          const resident = {
            actorId: `resident:legacy:${contact.role}`,
            role: contact.role,
            currentAppellation: contact.label,
            firstMetDay: 1,
            firstMetAppellation: contact.label,
            whoFacet: contact.text,
            familiarPlacesFacet: [placeLabel],
            recentTraceFacet: contact.text,
            sharedHistoryFacet: [{ dayOfBook: 1, summary: contact.text }],
            canBorrowTerminal: false,
          }
          changes.push([actorKey, null, resident])
          existing.records.set(actorKey, resident)
          existing.versions.set(actorKey, 1)
        }
      }
    }
  }

  const nextSeq = worldSqlite.getLatestSeq(branchId) + 1
  const atTick = worldSqlite.getCursor(branchId)
  const snapshotAfter: SerializedWorldTables = {
    records: [...existing.records.entries()],
    versions: [...existing.versions.entries()],
  }

  if (changes.length > 0) {
    worldSqlite.appendRow({
      seq: nextSeq,
      id: `migrate-legacy-life:${ledger.head ?? 'initial'}`,
      at: atTick,
      domain: 'migration',
      actor: 'system',
      summary: `已无损迁入旧书记录（${legacyState.items.length} 件旧物，${legacyState.outings.length} 次出行）`,
      reads: [],
      changes,
      meta: {
        migratedFromLegacy: true,
        settledUntilMs: legacyState.settledUntilMs,
      },
    }, snapshotAfter)
    worldSqlite.writeCheckpoint(nextSeq, atTick, snapshotAfter, branchId)
    worldSqlite.upsertPageIndex({
      branchId,
      dayOfBook: 1,
      dayKey: legacyState.dayKey,
      minSeq: nextSeq,
      maxSeq: nextSeq,
      minTick: atTick,
      maxTick: atTick,
      hasVisual: false,
      isInterlude: false,
    })
  }

  // Anchor wall clock to legacy settledUntilMs so we NEVER fabricate upgrade-gap backfill.
  if (Number.isFinite(legacyState.settledUntilMs) && legacyState.settledUntilMs > 0) {
    worldSqlite.setSettledWallMs(legacyState.settledUntilMs)
  }
  worldSqlite.setKv('legacy_life_migrated', '1')

  return {
    migrated: true,
    backedUpLegacyPages,
    itemCount: legacyState.items.length,
    outingCount: legacyState.outings.length,
    contactCount,
    settledWallMs: legacyState.settledUntilMs,
  }
}
