import { useEffect, useRef, useState } from 'react'
import type { AppBridge } from '../../../shared'
import type { IllustrationAlbumView, IllustrationCard, IllustrationCommand } from '../../../shared/world-illustrations'
import { ILLUSTRATION_PAGE_SIZE, MAX_ILLUSTRATION_BYTES } from '../../../shared/world-illustration-limits'
import { sendCommand } from './command'
import './illustration.css'

async function readPlate(bridge: AppBridge, token: string, id: string, signal: AbortSignal) {
  if (!bridge.readArtifact) throw new Error('unavailable')
  let offset = 0, hash = ''
  let bytes: Uint8Array<ArrayBuffer> | undefined
  do {
    const row = await bridge.readArtifact(token, offset)
    signal.throwIfAborted()
    if (!row.ok || row.offset !== offset || row.ref.id !== id || row.mime !== 'image/png' ||
      row.totalBytes <= 0 || row.totalBytes > MAX_ILLUSTRATION_BYTES) throw new Error('invalid')
    if (!bytes) {
      bytes = new Uint8Array(row.totalBytes)
      hash = row.ref.sha256
    }
    if (row.totalBytes !== bytes.length || row.ref.sha256 !== hash) throw new Error('changed')
    const chunk = atob(row.base64)
    if (!chunk.length || chunk.length > 1048576 || offset + chunk.length > bytes.length) throw new Error('invalid')
    for (let i = 0; i < chunk.length; i++) bytes[offset + i] = chunk.charCodeAt(i)
    offset += chunk.length
  } while (offset < bytes.length)
  const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))]
    .map(value => value.toString(16).padStart(2, '0')).join('')
  signal.throwIfAborted()
  if (digest !== hash) throw new Error('changed')
  return new Blob([bytes], { type: 'image/png' })
}

type Props = { bridge: AppBridge; album: IllustrationAlbumView; epoch: string }
type Decision = Extract<IllustrationCommand, { type: 'illustration.decide' }>['action']
function Plate({ bridge, card, decide, pending }: Pick<Props, 'bridge'> & {
  card: IllustrationCard; decide(action: Decision): void; pending: boolean
}) {
  const { viewToken, hidden, historical, title, id } = card
  const [src, setSrc] = useState('')
  const [decoded, setDecoded] = useState(false)
  const [failed, setFailed] = useState(false)
  const [withdraw, setWithdraw] = useState(false)
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    if (hidden) return
    const controller = new AbortController()
    let url = ''
    void readPlate(bridge, viewToken, id, controller.signal).then(blob => {
      if (!controller.signal.aborted) {
        url = URL.createObjectURL(blob)
        setSrc(url)
      }
    }).catch(() => { if (!controller.signal.aborted) setFailed(true) })
    return () => {
      controller.abort()
      if (url) URL.revokeObjectURL(url)
    }
  }, [bridge, viewToken, id, hidden])
  const label = hidden ? '已隐藏' : card.status === 'candidate' ? '待你审看' : card.status === 'selected' ? '已选入' : '早先的画'
  const sourceLabel = historical
    ? '存档只读'
    : card.source === 'atelier-external' ? '画室外发'
    : card.source === 'atelier-local'
      ? '本机画室'
      : card.source === 'atelier-mock'
        ? '画室替身'
        : '合成测试图'
  const lateReasonText = card.lateReason === 'event-advanced'
    ? '事件已推进'
    : card.lateReason === 'revision-superseded'
      ? '修订已更新'
      : card.lateReason === 'intent-replaced'
        ? '意图已替代'
        : ''
  const placementBadge = card.placement === 'current-candidate'
    ? ' · ★ 当前候选'
    : card.placement === 'historical-late'
      ? ` · ◷ 迟到归档${lateReasonText ? `（${lateReasonText}）` : ''}${card.sceneRevision ? ` · r${card.sceneRevision}` : ''}${card.perspective ? ` · ${card.perspective === 'first_person' ? '第一人称' : '第三人称'}` : ''}`
      : ''
  return <>
    <div className="plate-window">
      {hidden ? <p>这张画收起来了。</p> : failed ? <p role="alert">暂时读不到这张画，仍可翻看其他页。</p>
        : src ? <button type="button" aria-label="放大画页" onClick={() => dialog.current?.showModal()}>
          <img src={src} alt={title} draggable={false} onError={() => setFailed(true)}
            onLoad={event => {
              const img = event.currentTarget
              if (img.naturalWidth === card.width && img.naturalHeight === card.height) setDecoded(true)
              else setFailed(true)
            }} />
        </button> : <p role="status">正在取画……</p>}
    </div>
    <div className="plate-caption">
      <span>{label} · {sourceLabel} {card.release}{placementBadge}</span>
      {!hidden && decoded && !failed && <button type="button" onClick={() => dialog.current?.showModal()}>放大</button>}
    </div>
    <div className="plate-actions">
      {historical ? <span>随这本书一同带回的画</span>
        : card.status === 'candidate' ? <>
          <button type="button" disabled={pending} onClick={() => decide('reject')}>不采用</button>
          <button type="button" className="plate-keep" disabled={pending || failed || !decoded} onClick={() => decide('keep')}>选入本书</button>
        </> : withdraw ? <>
          <span>从本书撤下这张画？</span>
          <button type="button" onClick={() => setWithdraw(false)}>取消</button>
          <button type="button" disabled={pending} onClick={() => decide('withdraw')}>确认撤下</button>
        </> : <>
          <button type="button" disabled={pending} onClick={() => setWithdraw(true)}>撤下</button>
          <button type="button" disabled={pending} onClick={() => decide(hidden ? 'show' : 'hide')}>{hidden ? '重新显示' : '隐藏'}</button>
        </>}
    </div>
    {src && !failed && !hidden && <dialog ref={dialog} className="plate-zoom" aria-label="放大的画页">
      <img src={src} alt={title} draggable={false} />
      <button type="button" onClick={() => dialog.current?.close()}>返回画页</button>
    </dialog>}
  </>
}

export function IllustrationAlbum({ bridge, album, epoch }: Props) {
  const [cursor, setCursor] = useState<{ id: string; index: number } | null>(null)
  const [pending, setPending] = useState(false)
  const [failed, setFailed] = useState(false)
  if (!album.cards.length) return null
  if (!cursor) return <button className="plate-tab" type="button"
    onClick={() => setCursor({ id: album.cards[0].id, index: 0 })}>画页 · {album.total}</button>
  const card = album.cards.find(row => row.id === cursor.id) ?? album.cards[Math.min(cursor.index, album.cards.length - 1)]
  const index = album.cards.indexOf(card)
  const number = album.page * ILLUSTRATION_PAGE_SIZE + index + 1
  const submit = async (body: IllustrationCommand) => {
    setPending(true)
    const result = await sendCommand(bridge, epoch, body)
    setFailed(!result.ok)
    setPending(false)
    return result.ok
  }
  const turn = async (direction: -1 | 1) => {
    const next = album.cards[index + direction]
    if (next) {
      setFailed(false)
      setCursor({ id: next.id, index: index + direction })
    } else if (await submit({ type: 'illustration.page', page: album.page + direction })) {
      setCursor({ id: '', index: direction > 0 ? 0 : ILLUSTRATION_PAGE_SIZE - 1 })
    }
  }
  return <section className="plate-album" aria-label="本书画页" data-photo-omit>
    <div className="plate-heading">
      <div><span>{card.dayKey.replaceAll('-', ' · ')}</span><h2>{card.title}</h2></div>
      <button type="button" onClick={() => { setCursor(null); setFailed(false) }}>回到当前页</button>
    </div>
    <Plate key={card.viewToken} card={card} bridge={bridge} pending={pending}
      decide={action => void submit({ type: 'illustration.decide', action, viewToken: card.viewToken })} />
    {failed && <p role="alert">这页有变化，请重新翻开。</p>}
    <nav aria-label="翻画页">
      <button type="button" disabled={pending || number === 1} onClick={() => void turn(-1)}>‹ 上一幅</button>
      <span aria-live="polite">{number} / {album.total}</span>
      <button type="button" disabled={pending || number === album.total} onClick={() => void turn(1)}>下一幅 ›</button>
    </nav>
  </section>
}
