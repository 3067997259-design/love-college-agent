import type { WorldItemRecord } from './world'
import type { BookmarkPaper } from './world-scenes'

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
