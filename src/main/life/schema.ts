import type { WorldLifeState, WorldProvenance } from '../../shared/world'
import { canonicalPlaceId, canonicalSouvenirId, LEGACY_WORLD_IDS, LOCAL_WORLD_ID } from '../../shared/world'
import { worldLifeInputSchema, worldLifeStateSchema, worldOutingInputSchema, worldPlaceIdSchema } from '../../shared/world-schema'

/** Journal parsing retains the original record shape. Never require an installed pack to read history. */
export const outingPlaceSchema = worldPlaceIdSchema
export const outingSchema = worldOutingInputSchema
export const lifeSchema = worldLifeInputSchema

export function legacyWorldProvenance(place: string): WorldProvenance {
  const canonical = canonicalPlaceId(place)
  const known = Object.values(LEGACY_WORLD_IDS.places).some((id) => id === canonical)
  return { worldId: LOCAL_WORLD_ID, authority: 'local-rule', source: {
    kind: 'pack', packId: known ? canonical : 'lca.legacy-unknown', packVersion: '0.0.0',
  } }
}
const provenanceFor = (place: string, value: Partial<WorldProvenance>): WorldProvenance => {
  const fallback = legacyWorldProvenance(place)
  return { worldId: value.worldId ?? fallback.worldId, authority: value.authority ?? fallback.authority, source: value.source ?? fallback.source }
}

/** Only the current life projection is normalized. The append-only journal bytes stay untouched. */
export function normalizeLifeState(input: unknown): WorldLifeState {
  const state = lifeSchema.parse(input)
  return worldLifeStateSchema.parse({
    ...state, locationId: canonicalPlaceId(state.locationId),
    outings: state.outings.map((outing) => ({
      ...outing, ...provenanceFor(outing.place, outing),
      place: canonicalPlaceId(outing.place), item: outing.item === null ? null : canonicalSouvenirId(outing.item),
    })),
    items: state.items.map((item) => ({ ...item, ...provenanceFor(item.place, item), place: canonicalPlaceId(item.place), kind: canonicalSouvenirId(item.kind) })),
  })
}
