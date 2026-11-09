import type { WorldItemRecord, WorldView } from '../../../../shared'
import { canonicalPlaceId, canonicalSouvenirId, LOCAL_WORLD_ID } from '../../../../shared/world'

/** UI reads the safe main projection; it never loads packs or invents a missing definition. */
export const placeView = (world: WorldView | undefined, id: string, worldId: string = LOCAL_WORLD_ID) =>
  world?.places.find(place => place.worldId === worldId && place.id === canonicalPlaceId(id))

export const souvenirView = (world: WorldView | undefined, item: Pick<WorldItemRecord, 'place' | 'worldId' | 'kind'>) =>
  placeView(world, item.place, item.worldId)?.souvenirs.find(souvenir => souvenir.id === canonicalSouvenirId(item.kind))
