import type { WorldItemRecord, WorldOutingRecord, WorldPlaceDefinition, WorldProvenance } from './world'
import { worldItemRecordSchema, worldOutingRecordSchema } from './world-schema'
import { extensionHashSchema } from './extension-contract'
import { placeSceneLayoutSchema, sceneBriefSchema, type BookmarkPaper, type PlaceSceneLayout, type SceneBrief } from './world-scenes'

/** A trusted main-process snapshot, never a model/renderer assertion or approval. */
export interface SceneFactContext {
  place: WorldPlaceDefinition & WorldProvenance
  outing: WorldOutingRecord
  items: readonly WorldItemRecord[]
  nowMs: number
}
const ordered = (value: unknown): unknown => Array.isArray(value) ? value.map(ordered) : value && typeof value === 'object'
  ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, value]) => [key, ordered(value)])) : value
const equal = (a: unknown, b: unknown) => JSON.stringify(ordered(a)) === JSON.stringify(ordered(b))
const fail = (reason: string): never => { throw new Error('SCENE_' + reason) }

/** The close-up belongs to the visit, never to the pre-existing bookmark on the table. */
export function bookmarkPaper(item: WorldItemRecord): BookmarkPaper | undefined {
  if (item.kind !== 'lca.place.bookstore.bookmark' || item.source.packId !== 'lca.place.bookstore' ||
    item.worldId !== 'local' || item.authority !== 'local-rule' || item.instance?.templateId !== item.kind) return
  switch (item.instance.appearance) {
    case '米白纸面有细细的纤维，顶端剪成圆角。': return 'ivory-rounded'
    case '浅褐色的窄纸条，边沿略有压痕。': return 'brown-pressed'
    case '淡灰纸面很平整，一端留着小小的圆孔。': return 'grey-punched'
  }
}

/** Pure contract validation. Callers must separately check current scope, source
 * leases, privacy, budget, adoption, and the exact successful-input hash. */
export function validateSceneBrief(input: unknown, layoutInput: PlaceSceneLayout, place: SceneFactContext['place'], verifiedLayoutHash: string, facts?: SceneFactContext): SceneBrief {
  const brief = sceneBriefSchema.parse(input), layout = placeSceneLayoutSchema.parse(layoutInput), location = layout.location
  if (brief.layoutHash !== extensionHashSchema.parse(verifiedLayoutHash)) fail('LAYOUT_HASH_MISMATCH')
  if (!equal(brief.location, location) || location.worldId !== place.worldId || location.placeId !== place.id
    || location.packId !== place.source.packId || location.packVersion !== place.source.packVersion || place.authority === 'presentation') fail('LOCATION_MISMATCH')
  if (!layout.backgrounds.some(row => row.id === brief.backgroundId && row.daypart === brief.daypart)) fail('BACKGROUND_MISMATCH')
  const details = new Set(place.content?.details.map(row => row.id) ?? [])
  for (const slot of layout.detailSlots) if (slot.variants.some(row => !details.has(row.detailTemplateId))) fail('UNKNOWN_DETAIL_TEMPLATE')
  for (const selected of brief.variants) {
    const slot = layout.detailSlots.find(row => row.id === selected.slotId)
    if (!slot?.variants.some(row => row.id === selected.variantId)) fail('UNKNOWN_VARIANT')
  }
  if (brief.kind === 'place-board') return brief
  if (!facts || !equal(facts.place, place) || !Number.isSafeInteger(facts.nowMs) || facts.nowMs < 0) fail('MISSING_FACT_CONTEXT')
  const context = facts!, outing = worldOutingRecordSchema.parse(context.outing), visit = outing.visit
  if (!visit || !['away', 'returned', 'cut_short'].includes(outing.status) || visit.departedAtMs > context.nowMs
    || outing.id !== brief.visitId || outing.worldId !== location.worldId || outing.place !== location.placeId
    || outing.source.packId !== location.packId || outing.source.packVersion !== location.packVersion || outing.authority !== place.authority) fail('VISIT_MISMATCH')
  if (brief.daypart !== (visit!.selection.daypart === 'morning' ? 'day' : visit!.selection.daypart)) fail('DAYPART_MISMATCH')
  const happened = [...visit!.details, ...visit!.events].filter(row => row.atMs <= context.nowMs && (outing.settledAtMs === null || row.atMs <= outing.settledAtMs))
  const known = new Map(happened.map(row => [row.id, row]))
  for (const factId of brief.detailFactIds) if (!visit!.details.some(row => row.id === factId) || !known.has(factId)
    || !details.has(known.get(factId)!.templateId)) fail('DETAIL_NOT_OBSERVED')
  for (const factId of brief.eventFactIds) {
    const event = visit!.events.find(row => row.id === factId)
    if (!event || !known.has(factId) || !place.content?.events.some(row => row.id === event.templateId)
      || event.detailFactIds.some(id => !brief.detailFactIds.includes(id))) fail('EVENT_NOT_OBSERVED')
  }
  for (const selected of brief.variants) {
    const variant = layout.detailSlots.find(row => row.id === selected.slotId)!.variants.find(row => row.id === selected.variantId)!
    if (!brief.detailFactIds.includes(selected.factId) || known.get(selected.factId)?.templateId !== variant.detailTemplateId) fail('VARIANT_WITHOUT_FACT')
  }
  for (const selected of brief.items) {
    const raw = context.items.find(row => row.id === selected.instanceId)
    if (!raw) fail('ITEM_NOT_ACQUIRED')
    const item = worldItemRecordSchema.parse(raw), event = visit!.events.find(row => row.id === selected.eventId)
    if (item.outingId !== outing.id || item.worldId !== outing.worldId || item.place !== outing.place || !equal(item.source, outing.source)
      || item.authority !== outing.authority || item.acquiredAtMs > context.nowMs || item.acquiredAtMs < visit!.departedAtMs
      || !item.instance || item.instance.visitId !== outing.id || item.instance.eventId !== selected.eventId
      || item.instance.templateId !== item.kind || !event || !brief.eventFactIds.includes(event.id)
      || item.acquiredAtMs < event.atMs || outing.settledAtMs !== null && item.acquiredAtMs > outing.settledAtMs
      || place.content?.events.find(row => row.id === event.templateId)?.souvenirId !== item.kind
      || (selected.bookmark
        ? selected.anchorId !== 'paper-inset' || selected.bookmark.paper !== bookmarkPaper(item) || outing.settledAtMs === null ||
          outing.settledAtMs > context.nowMs || !['returned', 'cut_short'].includes(outing.status)
        : !layout.anchors.some(row => row.id === selected.anchorId && row.role === 'object'))) fail('ITEM_NOT_ACQUIRED')
  }
  return brief
}
