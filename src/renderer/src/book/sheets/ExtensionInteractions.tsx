import { useEffect, useRef, useState } from 'react'
import type { AppBridge, AppSnapshot } from '../../../../shared'
import type { ExtensionPortsView, ExtensionScheduleItem } from '../../../../shared/extension-ports'
import { sendCommand } from '../command'

function DecisionCard({ entry, bridge, epoch }: { entry: ExtensionPortsView['decisions'][number]; bridge: AppBridge; epoch: string }) {
  const marker = useRef<HTMLParagraphElement>(null)
  const [shown, setShown] = useState<string | null>(null), [busy, setBusy] = useState(false), [failed, setFailed] = useState(false)
  useEffect(() => {
    const value = entry.viewToken, element = marker.current
    if (!value || !element) return
    let visible = false, sent = false, alive = true
    const present = () => {
      if (!visible || sent || document.visibilityState !== 'visible') return
      sent = true
      void sendCommand(bridge, epoch, { type: 'extension.decision.presented', viewToken: value }).then(result => { if (alive && result.ok) setShown(value) })
    }
    const observer = new IntersectionObserver(([entry]) => { visible = entry.isIntersecting && entry.intersectionRatio >= 0.5; present() }, { threshold: 0.5 })
    observer.observe(element); document.addEventListener('visibilitychange', present)
    return () => { alive = false; observer.disconnect(); document.removeEventListener('visibilitychange', present) }
  }, [entry.viewToken, bridge, epoch])
  const choose = async (optionKey: string) => {
    if (!entry.viewToken || busy || shown !== entry.viewToken) return
    setBusy(true); setFailed(false)
    const result = await sendCommand(bridge, epoch, { type: 'extension.decision.choose', viewToken: entry.viewToken, optionKey })
    setFailed(!result.ok); setBusy(false)
  }
  const reconcile = async () => {
    if (!entry.operation || busy) return
    setBusy(true); setFailed(false)
    const result = await sendCommand(bridge, epoch, { type: 'extension.decision.reconcile', operationId: entry.operation.operationId })
    setFailed(!result.ok); setBusy(false)
  }
  const outcome = entry.operation?.outcome
  const status = entry.state === 'submitting' ? '正在核对结果…' : outcome === 'committed' ? '这次选择已写入来源；事项记录以最近同步为准。'
    : outcome === 'rejected' ? '这次选择未获通过。' : outcome === 'cancelled' ? '这次操作已取消。'
    : outcome === 'pending' ? '已收到，结果尚待确认。' : outcome === 'outcome_unknown' ? '结果尚不确定，请核对原操作。'
    : entry.state === 'stale' ? '这组选项已失效。' : entry.state === 'unavailable' ? '当前无法操作。' : '请查看各选项的说明后选择。'
  return <article className="extension-decision" data-decision-id={entry.decision.id} data-version={entry.decision.version} data-state={entry.state}>
    <h3>{entry.decision.title}</h3><p>{entry.decision.summary}</p>
    <dl>{entry.decision.options.map(option => <div key={option.key}><dt>{option.label}</dt><dd>{option.effect}</dd></div>)}</dl>
    <p ref={marker} role="status">{status}</p>
    {entry.state === 'pending' && <div className="card-actions">{entry.decision.options.map(option => <button type="button" className="btn btn-ghost btn-small" key={option.key}
      disabled={busy || !entry.viewToken || shown !== entry.viewToken} onClick={() => { void choose(option.key) }}>{option.label}</button>)}</div>}
    {outcome && ['pending', 'outcome_unknown'].includes(outcome) && <button type="button" className="link-button" disabled={busy || entry.state === 'submitting'} onClick={() => { void reconcile() }}>核对原操作</button>}
    {failed && <p role="alert">这次操作未被接受，请查看当前状态。</p>}
  </article>
}

const states: Record<ExtensionScheduleItem['state'], string> = { proposed: '待确认', confirmed: '已确认', completed: '已完成', cancelled: '已取消', superseded: '已被替换' }
const windowTime = new Intl.DateTimeFormat('zh-CN', { timeZone: 'UTC', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
function timeText(item: ExtensionScheduleItem) {
  const time = item.time
  if (time.kind === 'unknown') return '时间待定'
  const formatter = new Intl.DateTimeFormat('zh-CN', { timeZone: time.timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
  return (time.kind === 'deadline' ? '截止 ' + formatter.format(time.atMs) : formatter.format(time.startsAtMs) + ' — ' + formatter.format(time.endsAtMs)) + ' · ' + time.timeZone
}

export function ExtensionInteractions({ snapshot, bridge }: { snapshot: AppSnapshot; bridge: AppBridge }) {
  const ports = snapshot.extensionPorts
  const [message, setMessage] = useState('')
  if (!ports || !ports.decisions.length && !ports.schedules.length) return null
  return <section className="extension-interactions" aria-label="扩展决定与日程">
    {ports.decisions.length > 0 && <><h2 className="sheet-section">待你决定</h2>{ports.decisions.map(entry => <DecisionCard key={entry.bindingId + ':' + entry.decision.id + ':' + entry.decision.version} entry={entry} bridge={bridge} epoch={snapshot.epoch} />)}</>}
    {ports.schedules.map(entry => <section key={entry.bindingId} aria-label="扩展日程">
      <h2 className="sheet-section">日程记录</h2>
      <p>记录范围（UTC）：{windowTime.format(entry.snapshot.window.startsAtMs)} — {windowTime.format(entry.snapshot.window.endsAtMs)}</p>
      {entry.snapshot.sourceHealth !== 'ready' && <p role="status">{entry.snapshot.sourceHealth === 'failed' ? '本次同步失败。' : '当前显示上次的记录。'}保留已有安排，待连接恢复后更新。</p>}
      {entry.snapshot.items.length === 0 && <p>{entry.snapshot.sourceHealth === 'ready' ? '当前查询范围内没有安排。' : '当前无法确认是否有安排。'}</p>}
      {entry.snapshot.items.map(item => <article className="extension-schedule-item" key={item.id} data-schedule-id={item.id}>
        <strong>{item.title}</strong><p>{states[item.state]} · {timeText(item)}{item.location ? ' · ' + item.location : ''}</p>
        {item.replaces && <p>这是对已有安排的变更提议；原安排另列。</p>}
        {entry.focusTokens[item.id] && <button type="button" className="link-button" onClick={() => { void sendCommand(bridge, snapshot.epoch, { type: 'extension.schedule.focus', viewToken: entry.focusTokens[item.id] }).then(result => setMessage(result.ok ? '专注草案已放进对话页，请确认后开始。' : '暂时不能关联，请核对当前日程和专注计划。')) }}>为此排一次专注</button>}
      </article>)}
    </section>)}
    {message && <p role="status">{message}</p>}
  </section>
}
