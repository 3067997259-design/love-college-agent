import type { WorldView } from '../../../shared'
import { placeView } from './life/world'

/** 门牌和去向的叫法：书本左页和迷你窗共用 */
export const MODE_LABEL = { work: '工作中', quiet: '安静', rest: '休息' } as const
export const locationLabel = (id: string, world?: WorldView, worldId = 'local') => id === 'room' ? '房间' : placeView(world, id, worldId)?.name ?? '别处'
