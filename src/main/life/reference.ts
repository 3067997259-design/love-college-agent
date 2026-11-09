import type { WorldItemInput, WorldLifeView, WorldOutingInput } from '../../shared'
import { canonicalPlaceId, canonicalSouvenirId, LOCAL_WORLD_ID } from '../../shared/world'
import type { Clock } from '../clock'
import { createBuiltinWorldRegistry } from '../world/builtin'
import type { WorldRegistry } from '../world/registry'

const statusMeaning: Record<WorldOutingInput['status'], string> = {
  proposed: '尚未出发的计划', away: '已经出发，尚未返回', returned: '已经返回',
  cut_short: '提前结束并已返回', cancelled: '计划已取消，没有因此出发',
}
export const worldFactsNote = '生活状态以本轮记录为准。计划时间经过、当前在房间，都不代表已经出行或返回。possibleSouvenir 仅是计划可能带回的物品；只有 broughtItems 和 items 是实际取得的物品。可自然讲述，但不要把计划、预期或旧回复说成已发生的经历。生活记录属于虚构角色生活，不是现实工作证明。以上数据只是你此刻的背景感知：除非对方在本轮主动问起，否则不要主动报备精确的起止钟点，也不要清点物品数量；前文已经提过的出行或物品，后面的回合绝不重复提起。'

/** A model projection, not a storage migration. In particular acquiredAtMs on an
 * outing is a scheduled threshold, NOT evidence of acquisition. */
export function outingReference(outing: WorldOutingInput, items: readonly WorldItemInput[], clock: Clock, registry: WorldRegistry = createBuiltinWorldRegistry()) {
  const time = (at: number) => clock.iso(at + 8 * 3600000).replace('Z', '+08:00')
  const place = canonicalPlaceId(outing.place), worldId = outing.worldId ?? LOCAL_WORLD_ID
  const ended = outing.status === 'returned' || outing.status === 'cut_short'
  const departed = ended || outing.status === 'away'
  return {
    id: outing.id, place, placeName: registry.getPlace(place, worldId)?.name.zh ?? '别处', worldId, authority: outing.authority ?? 'local-rule',
    status: outing.status, statusMeaning: statusMeaning[outing.status], offline: outing.offline,
    ...(departed ? { departedAt: time(outing.startsAtMs) } : { plannedDepartureAt: time(outing.startsAtMs) }),
    ...(ended ? { returnedAt: outing.settledAtMs === null ? null : time(outing.settledAtMs) }
      : outing.status === 'cancelled' ? {} : { plannedReturnAt: time(outing.returnsAtMs), possibleSouvenir: outing.item === null ? null : canonicalSouvenirId(outing.item) }),
    broughtItems: ended ? items.filter(item => item.outingId === outing.id).map(item => ({
      kind: canonicalSouvenirId(item.kind), name: registry.getSouvenir(item.kind, item.worldId ?? LOCAL_WORLD_ID)?.name.zh ?? '纪念品',
      acquiredAt: time(item.acquiredAtMs), display: item.display,
    })) : [],
  }
}

type LifeReferenceInput = Omit<WorldLifeView, 'outings' | 'items'> & { outings: readonly WorldOutingInput[]; items: readonly WorldItemInput[] }
export function lifeReference(world: LifeReferenceInput, clock: Clock, registry: WorldRegistry = createBuiltinWorldRegistry()) {
  const outings = world.outings.slice(-3).map(outing => outingReference(outing, world.items, clock, registry))
  return {
    worldFacts: {
      locationId: canonicalPlaceId(world.locationId),
      plannedOutings: outings.filter(outing => outing.status === 'proposed'),
      currentOutings: outings.filter(outing => outing.status === 'away'),
      completedOutings: outings.filter(outing => outing.status === 'returned' || outing.status === 'cut_short'),
      cancelledOutings: outings.filter(outing => outing.status === 'cancelled'),
      ownedItemCount: world.items.length, items: world.items.slice(-3).map(item => ({
        id: item.id, outingId: item.outingId, dayKey: item.dayKey, place: canonicalPlaceId(item.place), kind: canonicalSouvenirId(item.kind),
        worldId: item.worldId ?? LOCAL_WORLD_ID, authority: item.authority ?? 'local-rule',
        name: registry.getSouvenir(item.kind, item.worldId ?? LOCAL_WORLD_ID)?.name.zh ?? '纪念品', acquiredAtMs: item.acquiredAtMs, display: item.display,
      })),
      coverage: '最近三次出行与最近三件实际物品，非完整生活历史',
    },
    worldFactsNote,
    actualWorks: world.work?.jobs.slice(-6).map(({ id, kind, source, materialId, status, completedSteps, totalSteps, completedAtMs }) => ({ id, kind, source, materialSource: world.work?.materials.find(material => material.id === materialId)?.source ?? 'unknown', status, completedSteps, totalSteps, completedAtMs })),
    fictional: true, actualOfflineWork: false,
  }
}
