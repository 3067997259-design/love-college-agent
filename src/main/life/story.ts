import type { WorldVisitRecord } from '../../shared'
import { LOCAL_WORLD_ID } from '../../shared/world'
import type { RegisteredWorldPlace } from '../world/registry'

export const coast = 'lca.place.coast'
export const shop = 'lca.place.bookstore'
export const bookmark = shop + '.bookmark'
export const storyWindow = 3 * 86_400_000
export type Encounter = NonNullable<WorldVisitRecord['story']>

// Both the isolated demonstration and regular book use the adopted pack's
// event and souvenir definitions. Never substitute a missing pack or item.
export function storyPlace(place: RegisteredWorldPlace, kind: Encounter['kind'], detour = false): RegisteredWorldPlace | undefined {
  const { content } = place
  if (!content || place.worldId !== LOCAL_WORLD_ID || place.id !== (kind === 'road' ? coast : shop) || place.source.packId !== place.id) return
  const text = kind === 'road'
    ? detour ? '想起你说的书店，她绕到海堤下的石阶边。在拐角看见一块指向小路的「旧书」木牌。'
      : '海堤尽头有块木牌，箭头指向一条小路。下面写着「旧书」。'
    : kind === 'meeting'
      ? '店主和她打了个招呼。两人约好，这几天再来看看刚到的那箱旧书。她从篮子里抽了一张书签。'
      : '店主认出了她，把上次说好的那箱书从柜台底下搬到了窗边。'
  const event = content.events.find(row => row.id === place.id + (kind === 'meeting' ? '.event.3' : '.event.2'))
  const paper = content.souvenirs.find(item => item.id === bookmark)?.appearances.find(value => value.zh.includes('圆孔'))
  if (!event || (kind === 'meeting' ? !paper || event.souvenirId !== bookmark : event.souvenirId !== null)) return
  return { ...place, content: { ...content, events: (kind === 'revisit' ? content.events.filter(row => row.souvenirId === null) : [event])
      .map(row => ({ ...row, text: { zh: text } })),
    souvenirs: content.souvenirs.map(item => item.id === bookmark && paper ? { ...item, appearances: [paper] } : item),
  } }
}
