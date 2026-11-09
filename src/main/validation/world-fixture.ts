import { builtinWorldPacks } from '../world/builtin'
import { createWorldRegistry } from '../world/registry'
import { worldPlaceDefinitionSchema } from '../../shared/world-schema'

/** Synthetic acquisition fixture for lifecycle/archive probes, not a production content override. */
export function createAcquiringWorld() {
  return createWorldRegistry(builtinWorldPacks().map((pack) => {
    const place = worldPlaceDefinitionSchema.parse(JSON.parse(String(pack.files['place.json'])))
    if (!place.content) throw new Error('WORLD_FIXTURE_CONTENT_MISSING')
    place.content.events = place.content.events.filter((event) => event.souvenirId !== null)
    if (!place.content.events.length) throw new Error('WORLD_FIXTURE_ITEM_EVENT_MISSING')
    return { ...pack, files: { ...pack.files, 'place.json': place } }
  }))
}
