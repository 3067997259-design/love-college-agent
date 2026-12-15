import { useState } from 'react'
import type { WorldScenePreview } from '../../../../shared'
import { awayArtUrl } from './awayArt'

/** Outside the room's capture root. No animation, generation, travel or witness side effects. */
export function TravelPostcard({ preview, close }: { preview: WorldScenePreview; close(): void }) {
  const [failed, setFailed] = useState(false)
  const url = !failed && awayArtUrl(preview.art)
  return (
    <aside className="travel-postcard" aria-label="翻看旧景" data-preview-visit={preview.outingId}>
      <header>
        <span>{preview.dayKey.replaceAll('-', ' · ')} · {url ? '地点插图' : '当时的记录'}</span>
        <button type="button" onClick={close}>收起旧景</button>
      </header>
      {url && <img src={url} alt={preview.label + '的地点插图'} style={{ objectPosition: preview.art?.focus }}
        draggable={false} onError={() => setFailed(true)} />}
      <h3>{preview.label}</h3>
      {preview.detail && <p>{preview.detail}</p>}
    </aside>
  )
}
