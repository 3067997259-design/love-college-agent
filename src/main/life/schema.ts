import type { WorldLifeState, WorldProvenance } from '../../shared/world'
import { canonicalPlaceId, canonicalSouvenirId, LEGACY_WORLD_IDS, LOCAL_WORLD_ID } from '../../shared/world'
import { worldLifeInputSchema, worldLifeStateSchema, worldOutingInputSchema, worldPlaceIdSchema } from '../../shared/world-schema'

/** Journal parsing retains the original record shape. Never require an installed pack to read history. */
export const outingPlaceSchema = worldPlaceIdSchema
export const outingSchema = worldOutingInputSchema
export const lifeSchema = worldLifeInputSchema
export const LIFE_PROJECTION_BYTES = 1024 * 1024

/** Bound the current projection, never rewrite the append-only source history. */
export function boundLifeProjection(state: WorldLifeState): void {
  let bytes = Buffer.byteLength(JSON.stringify(state))
  if (bytes <= LIFE_PROJECTION_BYTES) return
  const active = new Set(state.outings.filter(row => row.status === 'away' || row.status === 'proposed').map(row => row.id))
  const candidates = [
    ...state.outings.filter(row => !active.has(row.id)).map(row => ({ at: row.startsAtMs, bytes: Buffer.byteLength(JSON.stringify(row)), remove: () => { state.outings = state.outings.filter(value => value !== row) } })),
    ...(state.decisions ?? []).filter(row => row.outcome !== 'accepted' || !active.has(row.plan.outingId)).map(row => ({ at: row.decidedAtMs, bytes: Buffer.byteLength(JSON.stringify(row)), remove: () => { state.decisions = state.decisions!.filter(value => value !== row) } })),
    ...state.items.filter(row => row.display !== 'desk').map(row => ({ at: row.acquiredAtMs, bytes: Buffer.byteLength(JSON.stringify(row)), remove: () => { state.items = state.items.filter(value => value !== row) } })),
  ].sort((a, b) => a.at - b.at)
  for (const row of candidates) { if (bytes <= LIFE_PROJECTION_BYTES) break; row.remove(); bytes -= row.bytes }
  if (Buffer.byteLength(JSON.stringify(state)) > LIFE_PROJECTION_BYTES) throw new Error('LIFE_PROJECTION_TOO_LARGE')
}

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
