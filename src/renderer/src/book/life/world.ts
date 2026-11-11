import type { WorldItemRecord, WorldOutingRecord, WorldView } from '../../../../shared'
import { canonicalPlaceId, canonicalSouvenirId, LOCAL_WORLD_ID } from '../../../../shared/world'

export const currentAway = (outings: readonly WorldOutingRecord[] | undefined, place: string) =>
  outings?.findLast(outing => outing.status === 'away' && canonicalPlaceId(outing.place) === canonicalPlaceId(place))

/** UI reads the safe main projection; it never loads packs or invents a missing definition. */
export const placeView = (world: WorldView | undefined, id: string, worldId: string = LOCAL_WORLD_ID) =>
  world?.places.find(place => place.worldId === worldId && place.id === canonicalPlaceId(id))

export const souvenirView = (world: WorldView | undefined, item: Pick<WorldItemRecord, 'place' | 'worldId' | 'kind'>) =>
  placeView(world, item.place, item.worldId)?.souvenirs.find(souvenir => souvenir.id === canonicalSouvenirId(item.kind))

/** Instance text survives missing/updated packs; only a registered adopted sketch is drawable. */
export const souvenirName = (world: WorldView | undefined, item: WorldItemRecord) => item.instance?.name ?? souvenirView(world, item)?.name ?? '纪念品'

export const visitFacts = (outing: WorldOutingRecord | undefined) => outing && ['away', 'returned', 'cut_short'].includes(outing.status)
  ? [...(outing.visit?.details ?? []), ...(outing.visit?.events ?? [])].map(({ id, text }) => ({ id, text })) : []
