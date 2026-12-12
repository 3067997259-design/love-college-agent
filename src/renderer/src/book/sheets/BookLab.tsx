import { useState } from 'react'
import type { AppBridge, AppSnapshot, BookLabView } from '../../../../shared'
import { sendCommand, type CommandBody } from '../command'
import { formatDateTime } from '../format'
import './book-lab.css'

export function BookLab({ snapshot, bridge, story }: { snapshot: AppSnapshot; bridge: AppBridge; story: BookLabView }) {
  const [waiting, setWaiting] = useState(false)
  const [failed, setFailed] = useState(false)
  const { life } = snapshot
  if (!life) return null
  const proposal = life.outings.find(row => row.status === 'proposed')
  const away = life.outings.some(row => row.status === 'away')
  const work = life.userSchedule === 'work'
  const send = async (body: CommandBody) => {
    setWaiting(true)
    const result = await sendCommand(bridge, snapshot.epoch, body)
    setFailed(!result.ok)
    setWaiting(false)
  }
  const advance = () => send({ type: 'developer.clock', frozen: true, nowMs: story.next.atMs })
  return (
    <section className="book-lab" aria-label="书签故事">
      <div className="book-lab-heading">
        <h2 className="sheet-section">一张书签的一百天</h2>
        <span>隔离演示 · {formatDateTime(snapshot.clock.nowMs)}</span>
      </div>
      <p className="book-lab-thought" aria-live="polite">{story.thought}</p>
      <fieldset disabled={waiting || snapshot.companion.lightsOut} aria-label="安排这一天">
        {proposal && !work
          ? <button type="button" className="btn btn-primary" onClick={() => send({ type: 'life.depart', outingId: proposal.id })}>出发</button>
          : <button type="button" className="btn btn-primary" onClick={advance}>{story.next.label}</button>}
        {!away && !proposal && <>
          <button type="button" className="btn btn-ghost" disabled={story.remarkToday}
            onClick={() => send({ type: 'developer.book.mention' })}>{story.remarkToday ? '今天聊过了' : '随口提起书店'}</button>
          <button type="button" className="btn btn-ghost" onClick={() => send({ type: 'life.propose', place: 'lca.place.bookstore' })}>邀请去旧书店</button>
        </>}
        <button type="button" className="btn btn-ghost" onClick={() => send({ type: 'life.schedule', schedule: work ? 'rest' : 'work' })}>
          {work ? '现在有空' : '先忙工作'}
        </button>
        {proposal && !work && <button type="button" className="btn btn-ghost" onClick={advance}>{story.next.label}</button>}
      </fieldset>
      {failed && <p role="alert">这一步暂时做不了，请先查看她当前的安排。</p>}
      {story.entries.length > 0
        ? <ol aria-label="一路上的事">{story.entries.slice().reverse().map(entry =>
          <li key={entry.id} data-kind={entry.kind}>
            <span>{formatDateTime(entry.atMs)}{entry.witnesses.includes('shopkeeper') && ' · 和店主'}</span>
            <p>{entry.text}</p>
          </li>)}</ol>
        : !away && !proposal && !work && <p className="sheet-empty">这里还没有故事。让时间往前走，也可以先约她出门。</p>}
    </section>
  )
}
