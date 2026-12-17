import type { IllustrationScene, KeptIllustration, WorldOutingRecord } from '../../shared'
import type { JournalRecord } from '../journal/schema'
import { peopleKey, personId } from '../life/people'
import { continuationPolicy } from '../recontinue/policy'
import { normalizeLifeState } from '../life/schema'
import type { Clock } from '../clock'

type Occurrence = Pick<IllustrationScene, 'book' | 'worldId' | 'packId' | 'packVersion' | 'visitId' | 'placeId' | 'occurrence' | 'occurrenceId' | 'atMs'>
const key = (s: Occurrence) => JSON.stringify([s.book, s.worldId, s.packId, s.packVersion,
  s.visitId, s.placeId, s.occurrence, s.occurrenceId, s.atMs])

function observationIndex(book: string, wanted?: Set<string>) {
  const sources = new Map<string, { page: string; seq: number; participants: string[] }>()
  let page = ''
  const ingest = (row: JournalRecord) => {
    if (row.type === 'session/header') page = row.sessionId
    if (row.type === 'developer/visual-observation') {
      if (row.book !== book) return
      const id = key({
        book: row.book,
        worldId: row.worldId,
        packId: row.packId,
        packVersion: row.packVersion,
        visitId: row.visitId,
        placeId: row.placeId,
        occurrence: row.occurrence,
        occurrenceId: row.occurrenceId,
        atMs: row.observedAtMs,
      })
      if (row.cancelled) {
        sources.delete(id)
        return
      }
      if (sources.has(id) || (wanted && !wanted.has(id)) || row.observedAtMs > row.atMs) return
      sources.set(id, { page, seq: row.seq, participants: [...row.participants] })
      return
    }
    const outings = row.type === 'life/delta' ? row.patch.outings :
      row.type === 'life/state' ? normalizeLifeState(row.view).outings : []
    for (const outing of outings) {
      if (!outing.visit || outing.worldId !== 'local' || outing.authority !== 'local-rule' ||
        outing.status === 'proposed' || outing.status === 'cancelled') continue
      for (const kind of ['detail', 'event'] as const) {
        for (const item of kind === 'detail' ? outing.visit.details : outing.visit.events) {
          const id = key(illustrationMoment(book, outing, kind, item))
          if (sources.has(id) || (wanted && !wanted.has(id)) || item.atMs < outing.visit.departedAtMs ||
            item.atMs > row.atMs || item.atMs > (outing.settledAtMs ?? Infinity)) continue
          const contacts = kind === 'event' ? outing.visit.events.find(e => e.id === item.id)?.contacts : undefined
          sources.set(id, { page, seq: row.seq, participants: (contacts ?? []).map(c => personId(book, c)) })
        }
      }
    }
  }
  return {
    ingest, page: () => page,
    allows(scene: IllustrationScene, policy: ReturnType<typeof continuationPolicy>) {
      const source = sources.get(key(scene))
      if (!source || policy.withdrawn(source.page, source.seq)) return false
      return [scene.observer, ...scene.subjects.map(s => s.actorId)].every(actor =>
        actor === null || actor === 'taozi' || source.participants.includes(actor))
    },
  }
}

/** Never manufacture an observation from an intended event, a picture or the current page.
 * Keep the first journal coordinates even when the bounded life projection drops a trip. */
export function illustrationOrigins(store: {
  scope: { userId: string; characterId: string; sessionId: string }
  records(): readonly JournalRecord[]
  history?(): readonly JournalRecord[]
}, clock: Pick<Clock, 'nowMs'>) {
  const owner = { userId: store.scope.userId, characterId: store.scope.characterId }
  const rows = store.history?.() ?? store.records()
  const book = peopleKey(owner, rows.find(r => r.type === 'session/header')?.sessionId ?? store.scope.sessionId)
  const index = observationIndex(book)
  let policy = continuationPolicy(rows)
  for (const row of rows) index.ingest(row)
  let tail = store.records().length
  const refresh = () => {
    if (store.scope.userId !== owner.userId || store.scope.characterId !== owner.characterId) return false
    const records = store.records()
    if (index.page() !== store.scope.sessionId) tail = 0
    let changed = false
    for (let i = tail; i < records.length; i++) {
      const row = records[i]
      index.ingest(row)
      if (row.type === 'conversation/recontinued' || row.type === 'conversation/recontinue-undone') changed = true
    }
    if (changed) policy = continuationPolicy(store.history?.() ?? records)
    tail = records.length
    return true
  }
  return {
    book, owner,
    allows(scene: IllustrationScene) {
      if (!refresh() || scene.book !== book || scene.atMs > clock.nowMs()) return false
      return index.allows(scene, policy)
    },
  }
}

export function illustrationMoment(book: string, outing: WorldOutingRecord, occurrence: Occurrence['occurrence'],
  observation: { id: string; atMs: number }): Occurrence {
  return { book, worldId: outing.worldId, packId: outing.source.packId, packVersion: outing.source.packVersion,
    visitId: outing.id, placeId: outing.place, occurrence, occurrenceId: observation.id, atMs: observation.atMs }
}

// Import streams journal pages. Index only requested coordinates before the normal
// validator discards life deltas. No need to retain an entire book of daily state.
export function archiveIllustrationParents(plates: readonly KeptIllustration[] | undefined,
  owner: { userId: string; characterId: string }, savedAtMs: number) {
  if (!plates?.length) return
  let index: ReturnType<typeof observationIndex> | undefined
  return {
    ingest(row: JournalRecord) {
      if (!index && row.type === 'session/header') {
        index = observationIndex(peopleKey(owner, row.sessionId), new Set(plates.map(entry => key(entry.plate.scene))))
      }
      index?.ingest(row)
    },
    verify(records: readonly JournalRecord[]) {
      const policy = continuationPolicy(records)
      for (const entry of plates) {
        if (!index?.allows(entry.plate.scene, policy) || entry.plate.scene.atMs > entry.plate.createdAtMs ||
          entry.decision.atMs > savedAtMs) throw new Error('ILLUSTRATION_PARENT_INVALID')
      }
    },
  }
}
