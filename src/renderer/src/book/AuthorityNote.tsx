import type { AppSnapshot, AuthoritySeat } from '../../../shared'
import type { CommandBody } from './command'
import { formatIso } from './format'

const seats = { taozi: '桃子', visitor: '叶子 · 来客', namesake: '叶子 · 同名来客', vacant: '无人使用' }
const status = {
  pending: '正在等答复……', stopped: '已停止等待。', unknown: '结果待核实，没有重新发送。',
  denied: '这次发言包含无法接受的请求，未执行。', withheld: '内容超出了本次获准的范围，未转达。',
  conflict: '这句话与活动来源不符。日程里仍有这场活动，请核对原文。',
  idle: '', delivered: '',
}

export function AuthorityNote({ snapshot, send }: { snapshot: AppSnapshot; send(body: CommandBody): void }) {
  const lab = snapshot.authorityLab
  const conflict = snapshot.scheduleConflict
  if (!lab && !conflict) return null
  const event = snapshot.candidates.find(c => conflict
    ? c.id === conflict.candidateId && (c.revision ?? 1) === conflict.revision
    : c.kind === 'event' && c.title === '光谱讲座' && c.source === 'fake')
  return <aside className="authority-note" aria-label="书写者的日程核对" data-photo-omit>
    {conflict && event && <p role="alert">回复与日程可能不符。日程里仍有这场活动，请核对原文。</p>}
    {event && <div className="authority-source">{event.sourceLabel.includes(event.title) ? event.sourceLabel : event.title} · {formatIso(event.eventStartIso)} · {event.status === 'ignored'
      ? '已由你忽略' : event.status === 'confirmed' ? '已确认' : event.status === 'changed' ? '有变动，待核实' : '待确认'}
      {lab && <span> · 待提醒 {snapshot.notifications?.pendingCount ?? 0} · 近一小时已提醒 {snapshot.notifications?.sentLastHour ?? 0}</span>}
    </div>}
    {lab && <>
      <div className="authority-seats">
        <label>合成书 · 电脑前
          <select aria-label="电脑前的人" value={lab.seat} onChange={e => send({ type: 'developer.authority.seat',
            seat: e.currentTarget.value as AuthoritySeat, ticket: lab.ticket })}>
            {Object.entries(seats).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select>
        </label>
        {lab.outcome === 'pending'
          ? <button onClick={() => send({ type: 'developer.authority.stop', ticket: lab.ticket })}>停止等待</button>
          : lab.seat !== 'vacant' && <>
            <button onClick={() => send({ type: 'developer.authority.say', topic: 'invite', ticket: lab.ticket })}>发出邀请</button>
            {lab.seat !== 'taozi' && <button onClick={() => send({ type: 'developer.authority.say', topic: 'relay', ticket: lab.ticket })}>请桃子转达</button>}
          </>}
      </div>
      {lab.seat !== 'taozi' && <p>下方私信仍直接发给桃子。借用电脑的人看不到。</p>}
      {lab.outcome !== 'idle' && !(conflict && lab.outcome === 'conflict') && <p role={lab.outcome === 'conflict' ? 'alert' : 'status'}>
        {lab.outcome === 'delivered' ? <><strong>{lab.speaker}</strong>{' '}{lab.reply}</> : status[lab.outcome]}
      </p>}
    </>}
  </aside>
}
