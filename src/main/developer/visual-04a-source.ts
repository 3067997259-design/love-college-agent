import { createHash } from 'node:crypto'
import type { Rc1Target, VisualRc1Mapping } from '../../shared/atelier-rc1'
import type { VisualAtelierEventKind } from '../../shared/visual-atelier'
import type { VisualActor, VisualContact, VisualOrigin, VisualSource } from '../../shared/visual-scene'
import type { IllustrationScene } from '../../shared/world-illustrations'
import type { Clock } from '../clock'
import type { JournalRecord } from '../journal/schema'
import { personId } from '../life/people'
import { continuationPolicy } from '../recontinue/policy'
import { adaptSceneRc1 } from '../world/atelier/adapt'
import { compileScene, type ObservationReader } from '../world/atelier/compile'
import type { WorldPackInput } from '../world/registry'

export const SYNTHETIC_LIBRARY_PACK_ID = 'lca.place.library' as const
export const SYNTHETIC_LIBRARY_PACK_VERSION = '1.0.0' as const
export const SYNTHETIC_LIBRARY_PLACE_ID = 'lca.place.library' as const
export const SYNTHETIC_LIBRARY_TITLE = '图书馆' as const
export const SYNTHETIC_LIBRARY_SLOT_ID = 'slot-library-aisle' as const

const digestHex = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex')
const TAOZI_APPEARANCE = digestHex('visual-04a:look:taozi')
const QINGXI_APPEARANCE = digestHex('visual-04a:look:qingxi')

/**
 * Book-local synthetic library pack registered ONLY inside isolated V04-A/V04-B
 * developer books. `walk: false` ensures autonomous life outings never drift here,
 * while genuine pack/place lookups and `.lca-save` album verification work through
 * the exact same WorldRegistry and IllustrationOrigin checks as real places.
 */
export function syntheticLibraryPack(): WorldPackInput {
  const manifest = {
    lca: 2,
    id: SYNTHETIC_LIBRARY_PACK_ID,
    version: SYNTHETIC_LIBRARY_PACK_VERSION,
    uses: ['world'],
    content: {
      places: ['place.json'],
      assets: 'assets.json',
    },
  }
  const assets = {
    assets: [
      {
        id: 'library-day',
        builtin: 'bookstore-day',
        sha256: '358f09c1482f9814037c5f5a63ea6f3444b4b833a249517bf3b5090d341ebac2',
        focus: '62% 48%',
        align: 'xMaxYMid',
        lighting: 'ambient',
      },
      {
        id: 'library-evening',
        builtin: 'bookstore-evening',
        sha256: '52c18761de844dc8a2f65cb86fbf9b9d2b8a18e6e920a4e6fba84bc45f34141c',
        focus: '62% 48%',
        align: 'xMaxYMid',
        lighting: 'ambient',
      },
      {
        id: 'library-night',
        builtin: 'bookstore-night',
        sha256: '1235ead29ec6012a77aed762b6b389124c04b6e44c7c78de0f5117ba59a4eb64',
        focus: '62% 48%',
        align: 'xMaxYMid',
        lighting: 'baked-night',
      },
    ],
  }
  const place = {
    id: SYNTHETIC_LIBRARY_PLACE_ID,
    name: { zh: SYNTHETIC_LIBRARY_TITLE },
    note: { zh: '在图书馆翻阅书架间的旧书' },
    walk: false,
    art: {
      day: 'library-day',
      evening: 'library-evening',
      night: 'library-night',
    },
    souvenirs: [],
    content: {
      schemaVersion: 1,
      details: [
        {
          id: 'lca.place.library.detail.1',
          text: { zh: '午后的图书馆窗边安静无声，书架影子斜斜落在地面上。' },
          weight: 1,
          cooldownVisits: 1,
        },
      ],
      events: [
        {
          id: 'lca.place.library.event.1',
          text: { zh: '午后的空图书馆安静下来，窗光落在整排书架上。' },
          weight: 1,
          cooldownVisits: 1,
          detailIds: [],
          dayparts: [],
          souvenirId: null,
        },
        {
          id: 'lca.place.library.event.2',
          text: { zh: '桃子在书架间看见晴汐正踮着脚尖够高层的书。' },
          weight: 1,
          cooldownVisits: 1,
          detailIds: [],
          dayparts: [],
          souvenirId: null,
        },
        {
          id: 'lca.place.library.event.3',
          text: { zh: '书架过道里，晴汐把够下来的书递给身旁的桃子。' },
          weight: 1,
          cooldownVisits: 1,
          detailIds: [],
          dayparts: [],
          souvenirId: null,
        },
      ],
      souvenirs: [],
    },
  }
  return {
    directoryId: SYNTHETIC_LIBRARY_PACK_ID,
    builtin: true,
    files: {
      'manifest.json': JSON.stringify(manifest, null, 2),
      'assets.json': JSON.stringify(assets, null, 2),
      'place.json': JSON.stringify(place, null, 2),
    },
  }
}

export interface SyntheticObservationEntry {
  eventKey: string
  kind: VisualAtelierEventKind
  label: string
  visitId: string
  occurrenceId: string
  slotId: string
  sceneId: string
  revision: number
  observedAtMs: number
  seq: number
  page: string
  participants: readonly string[]
  orderable: boolean
  perspective: 'first_person' | 'third_person'
  subjectsCount: number
  sourceCoord: string
}

export function syntheticEventLabel(kind: VisualAtelierEventKind): string {
  switch (kind) {
    case 'empty': return '空图书馆（第三人称无人物）'
    case 'aisle': return '书架间踮脚够书（桃子第一人称看晴汐）'
    case 'duo': return '过道递书（第三人称双人同框）'
    case 'after-duo': return '双人后一幕（推进槽位至修订 5，不下单）'
    case 'unrelated': return '无关书桌小事（不推进书架槽位）'
  }
}

export function qingxiActorId(book: string): `person:${string}` {
  return personId(book, {
    schemaVersion: 1,
    role: 'visitor',
    firstEventId: 'evt-01',
    previousEventId: null,
    label: '晴汐',
    text: '在图书馆书架间翻书。',
  }) as `person:${string}`
}

export function buildSyntheticJournalInput(
  book: string,
  kind: VisualAtelierEventKind,
  observedAtMs: number,
  unrelatedIndex: number,
): Extract<JournalRecord, { type: 'developer/visual-observation' }> extends infer T
  ? Omit<T, 'version' | 'seq' | 'atMs'>
  : never {
  const qingxi = qingxiActorId(book)
  if (kind === 'empty') {
    return {
      type: 'developer/visual-observation',
      book,
      worldId: 'local',
      packId: SYNTHETIC_LIBRARY_PACK_ID,
      packVersion: SYNTHETIC_LIBRARY_PACK_VERSION,
      visitId: 'visit-evt-04',
      placeId: SYNTHETIC_LIBRARY_PLACE_ID,
      occurrence: 'event',
      occurrenceId: 'evt-04',
      observedAtMs,
      slotId: SYNTHETIC_LIBRARY_SLOT_ID,
      sceneId: 'library',
      revision: 1,
      eventKind: 'empty',
      participants: [],
    }
  }
  if (kind === 'aisle') {
    return {
      type: 'developer/visual-observation',
      book,
      worldId: 'local',
      packId: SYNTHETIC_LIBRARY_PACK_ID,
      packVersion: SYNTHETIC_LIBRARY_PACK_VERSION,
      visitId: 'visit-evt-02',
      placeId: SYNTHETIC_LIBRARY_PLACE_ID,
      occurrence: 'event',
      occurrenceId: 'evt-02',
      observedAtMs,
      slotId: SYNTHETIC_LIBRARY_SLOT_ID,
      sceneId: 'library-aisle',
      revision: 3,
      eventKind: 'aisle',
      participants: [qingxi],
    }
  }
  if (kind === 'duo') {
    return {
      type: 'developer/visual-observation',
      book,
      worldId: 'local',
      packId: SYNTHETIC_LIBRARY_PACK_ID,
      packVersion: SYNTHETIC_LIBRARY_PACK_VERSION,
      visitId: 'visit-evt-03',
      placeId: SYNTHETIC_LIBRARY_PLACE_ID,
      occurrence: 'event',
      occurrenceId: 'evt-03',
      observedAtMs,
      slotId: SYNTHETIC_LIBRARY_SLOT_ID,
      sceneId: 'library-aisle',
      revision: 4,
      eventKind: 'duo',
      participants: [qingxi],
    }
  }
  if (kind === 'after-duo') {
    return {
      type: 'developer/visual-observation',
      book,
      worldId: 'local',
      packId: SYNTHETIC_LIBRARY_PACK_ID,
      packVersion: SYNTHETIC_LIBRARY_PACK_VERSION,
      visitId: 'visit-evt-05',
      placeId: SYNTHETIC_LIBRARY_PLACE_ID,
      occurrence: 'event',
      occurrenceId: 'evt-05',
      observedAtMs,
      slotId: SYNTHETIC_LIBRARY_SLOT_ID,
      sceneId: 'library-aisle',
      revision: 5,
      eventKind: 'after-duo',
      participants: [qingxi],
    }
  }
  return {
    type: 'developer/visual-observation',
    book,
    worldId: 'local',
    packId: SYNTHETIC_LIBRARY_PACK_ID,
    packVersion: SYNTHETIC_LIBRARY_PACK_VERSION,
    visitId: `visit-unrelated-${unrelatedIndex}`,
    placeId: SYNTHETIC_LIBRARY_PLACE_ID,
    occurrence: 'detail',
    occurrenceId: `unrelated-${unrelatedIndex}`,
    observedAtMs,
    slotId: 'slot-unrelated',
    sceneId: 'unrelated',
    revision: unrelatedIndex,
    eventKind: 'unrelated',
    participants: [],
  }
}

export function readObservedSyntheticEvents(
  book: string,
  rows: readonly JournalRecord[],
): { events: SyntheticObservationEntry[]; activeBranchId: string } {
  const policy = continuationPolicy(rows)
  const restores = rows.filter(r => r.type === 'save/restored').length
  const activeBranchId = policy.commits.length === 0 && policy.allCommits.length === 0 && restores === 0
    ? 'main'
    : `main-c${policy.commits.length}-a${policy.allCommits.length}-s${restores}`

  let page = ''
  const byCoord = new Map<string, SyntheticObservationEntry>()
  for (const row of rows) {
    if (row.type === 'session/header') page = row.sessionId
    if (row.type !== 'developer/visual-observation') continue
    if (row.book !== book) continue
    if (policy.withdrawn(page, row.seq)) continue
    if (row.observedAtMs > row.atMs) continue
    const coordKey = `${row.visitId}:${row.occurrenceId}:${row.revision}`
    if (row.cancelled) {
      byCoord.delete(coordKey)
      continue
    }
    const orderable = row.eventKind === 'empty' || row.eventKind === 'aisle' || row.eventKind === 'duo'
    const perspective = row.eventKind === 'aisle' ? 'first_person' : 'third_person'
    const subjectsCount = row.eventKind === 'duo' ? 2 : row.eventKind === 'aisle' ? 1 : 0
    byCoord.set(coordKey, {
      eventKey: `${row.eventKind}_${row.occurrenceId}_r${row.revision}_s${row.seq}`,
      kind: row.eventKind,
      label: syntheticEventLabel(row.eventKind),
      visitId: row.visitId,
      occurrenceId: row.occurrenceId,
      slotId: row.slotId,
      sceneId: row.sceneId,
      revision: row.revision,
      observedAtMs: row.observedAtMs,
      seq: row.seq,
      page,
      participants: [...row.participants],
      orderable,
      perspective,
      subjectsCount,
      sourceCoord: `journal:${page}:${row.seq}`,
    })
  }
  return { events: [...byCoord.values()], activeBranchId }
}

/**
 * Compiles an observed synthetic library event through the exact same
 * compileScene -> adaptSceneRc1 pipeline and IllustrationOrigin guard
 * used by real scenes (never bypassing origin validation).
 */
export function compileSyntheticObservationForRc1(options: {
  book: string
  branchId: string
  entry: SyntheticObservationEntry
  target: Rc1Target
  allowExternal?: boolean
  clock: Pick<Clock, 'nowMs'>
  allowsOrigin(scene: IllustrationScene): boolean
}): { ok: true; plan: Extract<ReturnType<typeof adaptSceneRc1>, { kind: 'ready' }> } | { ok: false; reason: string } {
  const { book, branchId, entry, target, clock, allowsOrigin } = options
  if (!entry.orderable) return { ok: false, reason: 'event_not_orderable' }
  const qingxi = qingxiActorId(book)

  const origin: VisualOrigin = {
    schemaVersion: 1,
    book,
    worldId: 'local',
    packId: SYNTHETIC_LIBRARY_PACK_ID,
    packVersion: SYNTHETIC_LIBRARY_PACK_VERSION,
    placeId: SYNTHETIC_LIBRARY_PLACE_ID,
    visitId: entry.visitId,
    occurrence: 'event',
    occurrenceId: entry.occurrenceId,
    atMs: entry.observedAtMs,
  }

  let source: VisualSource
  let contacts: VisualContact[]
  let observer: VisualActor | null
  let mapping: VisualRc1Mapping

  if (entry.kind === 'empty') {
    observer = null
    source = {
      origin,
      revision: entry.revision,
      sequence: entry.seq,
      environment: { kind: 'library', time: 'afternoon' },
      cast: [],
      views: [{ observer: null, visible: [], framing: 'third-person', emotion: null, object: null }],
    }
    contacts = []
    mapping = {
      book,
      worldId: 'demo',
      branchId,
      eventId: entry.occurrenceId,
      sceneId: entry.sceneId,
      slotId: entry.slotId,
      omitPlace: true,
      omitTime: true,
      omitEncounter: true,
      actors: [],
    }
  } else if (entry.kind === 'aisle') {
    observer = 'taozi'
    source = {
      origin,
      revision: entry.revision,
      sequence: entry.seq,
      environment: { kind: 'library', time: 'afternoon' },
      cast: [
        { actorId: 'taozi', label: '桃子', revision: 2, appearanceHash: TAOZI_APPEARANCE, position: 'aisle', action: 'hold-book' },
        { actorId: qingxi, label: '晴汐', revision: 1, appearanceHash: QINGXI_APPEARANCE, position: 'between-shelves', action: 'reach-for-book', outfit: 'summer' },
      ],
      views: [{
        observer: 'taozi',
        visible: [qingxi],
        framing: 'eye-level',
        object: null,
        emotion: { owner: 'taozi', source: 'disclosed', feeling: 'unexpected-reunion', atEvent: entry.occurrenceId },
      }],
    }
    const prevAtMs = Math.max(0, entry.observedAtMs - 60_000)
    const prevSeq = Math.max(1, entry.seq - 1)
    contacts = [
      { book, worldId: 'local', pair: ['taozi', qingxi], eventId: 'evt-01', atMs: prevAtMs, sequence: prevSeq, previous: null },
      { book, worldId: 'local', pair: [qingxi, 'taozi'], eventId: entry.occurrenceId, atMs: entry.observedAtMs, sequence: entry.seq, previous: { eventId: 'evt-01' } },
    ]
    mapping = {
      book,
      worldId: 'demo',
      branchId,
      eventId: entry.occurrenceId,
      sceneId: entry.sceneId,
      slotId: entry.slotId,
      placeId: 'library',
      actors: [
        { actorId: 'taozi', publicId: 'taozi', displayName: '桃子' },
        { actorId: qingxi, publicId: 'qingxi', displayName: '晴汐', outfitId: 'summer' },
      ],
    }
  } else if (entry.kind === 'duo') {
    observer = null
    source = {
      origin,
      revision: entry.revision,
      sequence: entry.seq,
      environment: { kind: 'library', time: 'afternoon' },
      cast: [
        { actorId: 'taozi', label: '桃子', revision: 2, appearanceHash: TAOZI_APPEARANCE, position: 'left', action: 'receive-book' },
        { actorId: qingxi, label: '晴汐', revision: 1, appearanceHash: QINGXI_APPEARANCE, position: 'right', action: 'hand-book' },
      ],
      views: [{ observer: null, visible: ['taozi', qingxi], framing: 'third-person', emotion: null, object: null }],
    }
    const prevAtMs = Math.max(0, entry.observedAtMs - 60_000)
    const prevSeq = Math.max(1, entry.seq - 1)
    contacts = [
      { book, worldId: 'local', pair: ['taozi', qingxi], eventId: 'evt-01', atMs: prevAtMs, sequence: prevSeq, previous: null },
      { book, worldId: 'local', pair: ['taozi', qingxi], eventId: entry.occurrenceId, atMs: entry.observedAtMs, sequence: entry.seq, previous: { eventId: 'evt-01' } },
    ]
    mapping = {
      book,
      worldId: 'demo',
      branchId,
      eventId: entry.occurrenceId,
      sceneId: entry.sceneId,
      slotId: entry.slotId,
      placeId: 'library',
      actors: [
        { actorId: 'taozi', publicId: 'taozi', displayName: '桃子' },
        { actorId: qingxi, publicId: 'qingxi', displayName: '晴汐' },
      ],
    }
  } else {
    return { ok: false, reason: 'event_not_orderable' }
  }

  const reader: ObservationReader = {
    book,
    clock,
    read: () => ({ source, contacts }),
    allows: allowsOrigin,
  }
  const compiled = compileScene({ origin, revision: entry.revision, observer }, reader)
  if (!compiled) return { ok: false, reason: 'origin_not_allowed_or_compile_failed' }

  const plan = adaptSceneRc1(compiled, mapping, target, { allowExternal: options.allowExternal })
  if (plan.kind !== 'ready') {
    return { ok: false, reason: `adapt_blocked:${plan.limitations.join(',')}` }
  }
  return { ok: true, plan }
}
