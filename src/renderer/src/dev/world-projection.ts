import type { AppSnapshot } from '../../../shared'
import { canonicalPlaceId, LOCAL_WORLD_ID } from '../../../shared/world'
import { DEMO_WORLD } from './world-preview'

/** Synthetic preview data, refreshed after a fake departure, return or daypart change. */
export function withDemoWorld(snapshot: AppSnapshot): AppSnapshot {
  const companion = snapshot.companion, place = canonicalPlaceId(companion.locationId)
  const outing = snapshot.life?.outings.findLast(outing => outing.status === 'away' && outing.place === place)
  const local = !outing || outing.worldId === LOCAL_WORLD_ID
  const awayArt = local && Object.hasOwn(DEMO_WORLD.artByPlace, place) ? DEMO_WORLD.artByPlace[place][companion.daypart] : null
  return { ...snapshot, world: structuredClone(DEMO_WORLD.world), companion: { ...companion, locationId: place, awayArt } }
}
