import { useState } from 'react'
import { bookmarkPaper } from '../../../../shared/bookmark-paper'
import { PaperInset, VisitSceneVignette } from './VisitSceneVignette'
import type { AppBridge, AppSnapshot, BookReadingView, GeneratedGiftView, QuillView, WorldReadingCommand } from '../../../../shared'
import copy from '../../voice/book.zh.json'
import { sendCommand, type CommandBody } from '../command'
import { GiftModel } from '../life/GiftModel'
import { ObjectSketch } from '../life/objects'
import { SouvenirArt } from '../life/SouvenirArt'
import { dateLabel, dayKeyLabel, fill, giftName, sourceText } from '../life/text'
import { souvenirName, souvenirPlaceLabel, souvenirSketch, souvenirView } from '../life/world'

type Entry =
  | { kind: 'quill'; id: string; at: number; quill: QuillView }
  | { kind: 'gift'; id: string; at: number; gift: GeneratedGiftView }

/**
 * 礼物架（体验设计 §2 书签）：她送你的东西摆在架子上，点开看它来自哪段经历；下面是她出门带回来的。
 * 状态都来自快照：做没做好、送没送出由主进程判定，这里不推导。3D 只在展台上放一个。
 */
export function GiftShelf({ snapshot, bridge }: { snapshot: AppSnapshot; bridge: AppBridge }) {
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  const [recalled, setRecalled] = useState<string | null>(null)
  const quill = snapshot.quill?.state === 'given' ? snapshot.quill : null
  const entries: Entry[] = [
    ...(quill ? [{ kind: 'quill' as const, id: quill.id, at: quill.givenAtMs ?? quill.createdAtMs, quill }] : []),
    ...(snapshot.gifts?.items ?? []).filter((gift) => gift.status !== 'cancelled')
      .map((gift) => ({ kind: 'gift' as const, id: gift.id, at: gift.givenAtMs ?? gift.readyAtMs ?? gift.createdAtMs, gift })),
  ].sort((a, b) => a.at - b.at)
  const selected = entries.find((entry) => entry.id === selectedId) ?? entries.findLast((entry) => entry.kind === 'quill' || entry.gift.status === 'given') ?? entries.at(-1)
  const items = snapshot.life?.items ?? []
  const retainedMedia = snapshot.life?.retainedSouvenirMedia
  const command = async (body: CommandBody) => setFailed(!(await sendCommand(bridge, snapshot.epoch, body)).ok)

  return (
    <section className="page page-right sheet" aria-label={copy.shelf.title}>
      <header className="page-head">
        <span className="page-date">{copy.shelf.title}</span>
        <span className="sheet-lead">{copy.shelf.lead}</span>
      </header>
      <div className="sheet-body">
        <h2 className="sheet-section">{copy.shelf.given}</h2>
        {selected ? <Showcase entry={selected} snapshot={snapshot} failed={failed} onCommand={(body) => { void command(body) }} /> : <p className="sheet-empty">{copy.shelf.empty}</p>}
        {entries.length > 0 && (
          <ul className="shelf" aria-label={copy.shelf.given}>
            {entries.map((entry) => {
              const kind = entry.kind === 'quill' ? 'quill' : entry.gift.objectId
              const name = entry.kind === 'quill' ? copy.objects.quill : giftName(entry.gift)
              return (
                <li key={entry.id}>
                  <button type="button" className="shelf-item" data-active={entry.id === selected?.id}
                    data-status={entry.kind === 'gift' ? entry.gift.status : 'given'} onClick={() => setSelectedId(entry.id)}>
                    <ObjectSketch kind={kind} className={kind === 'quill' ? 'shelf-quill' : 'shelf-sketch'} motif={entry.kind === 'gift' ? entry.gift.motif : 'plain'} />
                    <span>{name}</span>
                  </button>
                </li>
              )
            })}
          </ul>
        )}

        <h2 className="sheet-section">{copy.shelf.brought}</h2>
        {items.length === 0 ? <p className="sheet-empty">{copy.shelf.broughtEmpty}</p> : (
          <ul className="brought">
            {[...items].reverse().map((item) => {
              const souvenir = souvenirView(snapshot.world, item)
              const sketch = souvenirSketch(snapshot.world, item)
              const paper = bookmarkPaper(item)
              const original = paper && snapshot.worldScenes?.items.find(scene => scene.visitId === item.outingId && scene.bookmark?.paper === paper)
              const reading = snapshot.life?.readings?.find((entry) => entry.itemId === item.id)
              return (
              <li key={item.id} className="brought-item" data-souvenir-id={item.id}>
                {paper ? <PaperInset paper={paper} folded={!!item.crease} current={snapshot.companion.daypart} /> : sketch ? (
                  <SouvenirArt
                    souvenirId={souvenir?.id}
                    hasArt={Boolean(souvenir && (Object.hasOwn(souvenir, 'assetToken') || souvenir.mediaUrl))}
                    sketch={sketch}
                    mediaUrl={souvenir?.mediaUrl ?? retainedMedia?.[item.id] ?? retainedMedia?.[item.kind]}
                    assetToken={souvenir?.assetToken}
                    bridge={bridge}
                    className="brought-sketch"
                  />
                ) : <span className="brought-placeholder" aria-hidden />}
                <span className="brought-name">{souvenirName(snapshot.world, item)}</span>
                <span className="brought-note">{fill(copy.shelf.broughtOn, { date: dayKeyLabel(item.dayKey), place: souvenirPlaceLabel(snapshot.world, item) })}</span>
                <span className="brought-where">{!sketch ? copy.shelf.kept : item.display === 'desk' ? copy.shelf.onSill : copy.shelf.inDrawer}</span>
                {item.instance && <div className="brought-detail">
                  {item.crease && '拿到时，'}{item.instance.appearance}{item.crease && '后来右下角压出了一道折痕。'}<br />{item.instance.origin}
                  {original && <>
                    <button type="button" className="btn btn-small btn-ghost" aria-expanded={recalled === item.id}
                      onClick={() => setRecalled(recalled === item.id ? null : item.id)}>
                      {recalled === item.id ? '收起旧页' : '看拿到那天'}
                    </button>
                    {recalled === item.id && <VisitSceneVignette vignette={original} readOnly
                      placeLabel={souvenirPlaceLabel(snapshot.world, item)} snapshot={snapshot} bridge={bridge} compact />}
                  </>}
                </div>}
                {reading && <BookReadingRow reading={reading} lightsOut={snapshot.companion.lightsOut} onCommand={(body) => { void command(body) }} />}
              </li>
              )
            })}
          </ul>
        )}
      </div>
    </section>
  )
}

/** 展台：选中的那一件。做好了的有 3D 就放 3D，没有就是铅笔画 */
function Showcase({ entry, snapshot, failed, onCommand }: { entry: Entry; snapshot: AppSnapshot; failed: boolean; onCommand: (body: CommandBody) => void }) {
  if (entry.kind === 'quill') {
    return (
      <article className="showcase">
        <div className="showcase-art"><ObjectSketch kind="quill" className="showcase-quill" /></div>
        <div className="showcase-text">
          <h3 className="card-title">{copy.objects.quill}</h3>
          <p className="showcase-date">{fill(copy.shelf.givenOn, { date: dateLabel(entry.at) })}</p>
          <p className="showcase-from">{copy.shelf.quillNote}</p>
        </div>
      </article>
    )
  }
  const { gift } = entry
  const name = giftName(gift)
  const from = sourceText(snapshot, gift.sourceMemoryId)
  const status = {
    proposed: gift.acceptedAtMs !== undefined ? copy.shelf.accepted : fill(copy.shelf.proposed, { object: name, measure: copy.measures[gift.objectId] }),
    making: fill(copy.shelf.making, { object: name, measure: copy.measures[gift.objectId] }),
    ready: copy.shelf.ready,
    given: fill(copy.shelf.givenOn, { date: dateLabel(gift.givenAtMs ?? gift.createdAtMs) }),
    failed: copy.shelf.failed,
    cancelled: copy.shelf.cancelled,
  }[gift.status]
  const shown = gift.assetUrl && (gift.status === 'ready' || gift.status === 'given')
  return (
    <article className="showcase" data-status={gift.status}>
      <div className="showcase-art">
        {shown ? <GiftModel gift={gift} label={name} className="showcase-model" /> : <ObjectSketch kind={gift.objectId} className="showcase-sketch" drawing={gift.status === 'making'} motif={gift.motif} />}
      </div>
      <div className="showcase-text">
        <h3 className="card-title">{name}{gift.source === 'fake' && <small className="demo-tag">{copy.shelf.fake}</small>}</h3>
        <p className="showcase-date">{status}</p>
        <p className="showcase-from">{from ? fill(copy.shelf.from, { text: from }) : copy.shelf.fromUnknown}</p>
        {gift.status === 'proposed' && (
          <div className="card-actions">
            {gift.acceptedAtMs === undefined && <button type="button" className="btn btn-primary btn-small"
              onClick={() => onCommand({ type: 'gift.accept', giftId: gift.id })}>{copy.shelf.start}</button>}
            <button type="button" className="btn btn-ghost btn-small" onClick={() => onCommand({ type: 'gift.cancel', giftId: gift.id })}>{copy.shelf.decline}</button>
          </div>
        )}
        {gift.status === 'making' && (
          <div className="card-actions">
            <button type="button" className="btn btn-ghost btn-small" onClick={() => onCommand({ type: 'gift.cancel', giftId: gift.id })}>{copy.shelf.stop}</button>
          </div>
        )}
        {failed && <span className="notice-mark" title="没办成，稍后再试">！</span>}
      </div>
    </article>
  )
}

type RightsBasis = Extract<WorldReadingCommand, { type: 'world.reading.bind' }>['rightsBasis']

/** 已带回的可绑定书本：状态、已读字数与节选／整本区分全部来自主进程快照 */
function BookReadingRow({ reading, lightsOut, onCommand }: { reading: BookReadingView; lightsOut: boolean; onCommand: (body: CommandBody) => void }) {
  const [rightsBasis, setRightsBasis] = useState<RightsBasis>('user-authored')
  const { progress } = reading
  const progressLabel = reading.state === 'needs-material' && progress.permittedChars === 0 ? ''
    : progress.state === 'unread' ? fill(copy.shelf.reading.progress.unread, { total: progress.permittedChars })
    : progress.state === 'partial' ? fill(copy.shelf.reading.progress.partial, { done: progress.completedChars, total: progress.permittedChars })
    : fill(progress.completeWorkCoverage ? copy.shelf.reading.progress.complete : copy.shelf.reading.progress.excerptComplete, { done: progress.completedChars, total: progress.permittedChars })
  const canBind = reading.state !== 'ready'
  const canRead = reading.state === 'ready' && progress.state !== 'permitted-range-complete'
  const canOpenNote = progress.completedChars > 0
  const canRevoke = reading.state !== 'revoked' && reading.state !== 'needs-material'

  return (
    <div
      className="brought-reading"
      data-reading-state={reading.state}
      data-reading-progress={progress.state}
      data-reading-complete={String(progress.completeWorkCoverage)}
    >
      <div className="brought-reading-head">
        <span>{reading.title}</span>
        <span className="brought-reading-state">{copy.shelf.reading.state[reading.state]}</span>
        {progressLabel && <span className="brought-reading-progress">{progressLabel}</span>}
      </div>
      <div className="brought-reading-actions">
        {canBind && (
          <>
            <select
              className="brought-reading-rights"
              aria-label={copy.shelf.reading.rightsLabel}
              value={rightsBasis}
              disabled={lightsOut}
              onChange={(event) => setRightsBasis(event.target.value as RightsBasis)}
            >
              <option value="user-authored">{copy.shelf.reading.rights['user-authored']}</option>
              <option value="public-domain">{copy.shelf.reading.rights['public-domain']}</option>
              <option value="licensed">{copy.shelf.reading.rights.licensed}</option>
            </select>
            <button
              type="button"
              className="link-button"
              disabled={lightsOut}
              onClick={() => onCommand({ type: 'world.reading.bind', itemId: reading.itemId, coverage: 'complete-work', rightsBasis })}
            >
              {copy.shelf.reading.bindComplete}
            </button>
            <button
              type="button"
              className="link-button"
              disabled={lightsOut}
              onClick={() => onCommand({ type: 'world.reading.bind', itemId: reading.itemId, coverage: 'excerpt', rightsBasis })}
            >
              {copy.shelf.reading.bindExcerpt}
            </button>
          </>
        )}
        {canRead && (
          <button
            type="button"
            className="link-button"
            disabled={lightsOut}
            onClick={() => onCommand({ type: 'world.reading.read', bindingId: reading.bindingId })}
          >
            {copy.shelf.reading.readStep}
          </button>
        )}
        {canOpenNote && (
          <button
            type="button"
            className="link-button"
            onClick={() => onCommand({ type: 'world.reading.open', bindingId: reading.bindingId })}
          >
            {copy.shelf.reading.openNote}
          </button>
        )}
        {canRevoke && (
          <button
            type="button"
            className="link-button"
            onClick={() => onCommand({ type: 'world.reading.revoke', bindingId: reading.bindingId })}
          >
            {copy.shelf.reading.revoke}
          </button>
        )}
      </div>
    </div>
  )
}
