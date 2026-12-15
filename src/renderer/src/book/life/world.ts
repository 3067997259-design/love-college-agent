import type { WorldItemRecord, WorldOutingRecord, WorldView } from '../../../../shared'
import { canonicalPlaceId, canonicalSouvenirId, LOCAL_WORLD_ID } from '../../../../shared/world'

export const currentAway = (outings: readonly WorldOutingRecord[] | undefined, place: string) =>
  outings?.findLast(outing => outing.status === 'away' && canonicalPlaceId(outing.place) === canonicalPlaceId(place))

const participation = (outing?: WorldOutingRecord) => outing?.attendance?.findLast(p => p.actorId === 'user' && p.end === null)
export const userPresent = (outing?: WorldOutingRecord) => !!participation(outing)
export function companionCaption(outing: WorldOutingRecord | undefined, place: string) {
  const segment = participation(outing)
  if (!segment) return
  return segment.arrival === 'departure' ? '一起去了' + place : '会合了 · ' + place
}

/** UI reads the safe main projection; it never loads packs or invents a missing definition. */
export const placeView = (world: WorldView | undefined, id: string, worldId: string = LOCAL_WORLD_ID) =>
  world?.places.find(place => place.worldId === worldId && place.id === canonicalPlaceId(id))

export const souvenirView = (world: WorldView | undefined, item: Pick<WorldItemRecord, 'place' | 'worldId' | 'kind'>) =>
  placeView(world, item.place, item.worldId)?.souvenirs.find(souvenir => souvenir.id === canonicalSouvenirId(item.kind))

/** Instance and tombstone text survive missing/updated packs; sketch falls back to the tombstone when a pack is removed. */
export const souvenirName = (world: WorldView | undefined, item: WorldItemRecord) =>
  item.instance?.name ?? souvenirView(world, item)?.name ?? item.tombstone?.name ?? '纪念品'

export const souvenirSketch = (world: WorldView | undefined, item: WorldItemRecord) =>
  souvenirView(world, item)?.sketch ?? item.tombstone?.sketchFallback ?? null

export const souvenirPlaceLabel = (world: WorldView | undefined, item: Pick<WorldItemRecord, 'place' | 'worldId' | 'tombstone'>) =>
  item.place === 'room' ? '房间' : placeView(world, item.place, item.worldId)?.name ?? item.tombstone?.placeLabel ?? '别处'

export const visitFacts = (outing: WorldOutingRecord | undefined) => outing && ['away', 'returned', 'cut_short'].includes(outing.status)
  ? [...(outing.visit?.details ?? []), ...(outing.visit?.events ?? [])].map(({ id, text }) => ({ id, text })) : []
