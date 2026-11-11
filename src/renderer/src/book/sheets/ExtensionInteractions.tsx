import { useEffect, useRef, useState } from 'react'
import type { AppBridge, AppSnapshot } from '../../../../shared'
import type { ExtensionPortsView, ExtensionScheduleItem } from '../../../../shared/extension-ports'
import { sendCommand } from '../command'

export function ExtensionDecisionCard({ entry, bridge, epoch }: { entry: ExtensionPortsView['decisions'][number]; bridge: AppBridge; epoch: string }) {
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
    const observer = new IntersectionObserver(([observed]) => { visible = observed.isIntersecting && observed.intersectionRatio >= 0.5; present() }, { threshold: 0.5 })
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
  const status = entry.state === 'submitting' ? '正在核对结果…' : outcome === 'committed' ? '已记下你的选择；后续变动以最新同步为准。'
    : outcome === 'rejected' ? '这次选择未获通过。' : outcome === 'cancelled' ? '这次操作已取消。'
    : outcome === 'pending' ? '请求已发出，正在等待回应。' : outcome === 'outcome_unknown' ? '结果还没确认，请先核对原操作。'
    : entry.state === 'stale' ? '这组选项已经过期。' : entry.state === 'unavailable' ? '当前暂时无法操作。' : '看过各项说明后再做决定。'
  return <article className="extension-decision" data-decision-id={entry.decision.id} data-version={entry.decision.version} data-state={entry.state}>
    <h3>{entry.decision.title}</h3><p>{entry.decision.summary}</p>
    <dl>{entry.decision.options.map(option => <div key={option.key}><dt>{option.label}</dt><dd>{option.effect}</dd></div>)}</dl>
    <p ref={marker} className="extension-decision-status" role="status">{status}</p>
    {entry.state === 'pending' && <div className="card-actions">{entry.decision.options.map(option => <button type="button" className="btn btn-ghost btn-small" key={option.key}
      disabled={busy || !entry.viewToken || shown !== entry.viewToken} onClick={() => { void choose(option.key) }}>{option.label}</button>)}</div>}
    {outcome && ['pending', 'outcome_unknown'].includes(outcome) && <button type="button" className="link-button" disabled={busy || entry.state === 'submitting'} onClick={() => { void reconcile() }}>核对原操作</button>}
    {failed && <p role="alert">这次操作没能送达，请留意当前状态。</p>}
  </article>
}

export const EXTENSION_SCHEDULE_STATES: Record<ExtensionScheduleItem['state'], string> = {
  proposed: '待确认',
  confirmed: '已确认',
  completed: '已完成',
  cancelled: '已取消',
  superseded: '已替换',
}

const localWindowFormat = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })

export function formatExtensionScheduleTime(item: ExtensionScheduleItem): string {
  const time = item.time
  if (time.kind === 'unknown') return '时间待定'
  const formatter = new Intl.DateTimeFormat('zh-CN', { timeZone: time.timeZone, month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
  return time.kind === 'deadline'
    ? `截止 ${formatter.format(time.atMs)}`
    : `${formatter.format(time.startsAtMs)} — ${formatter.format(time.endsAtMs)}`
}

export function ExtensionDecisionsSection({ snapshot, bridge, bindingId, excludeBindingIds, heading = '待你决定', emptyText }: {
  snapshot: AppSnapshot
  bridge: AppBridge
  bindingId?: string
  excludeBindingIds?: ReadonlySet<string>
  heading?: string
  emptyText?: string
}) {
  const all = snapshot.extensionPorts?.decisions ?? []
  const decisions = all.filter(entry => bindingId ? entry.bindingId === bindingId : !excludeBindingIds?.has(entry.bindingId))
  if (!decisions.length && !emptyText) return null
  return <section className="extension-decisions-block" aria-label={heading}>
    <h2 className="sheet-section">{heading}</h2>
    {decisions.length === 0
      ? <p className="sheet-empty">{emptyText}</p>
      : decisions.map(entry => <ExtensionDecisionCard key={entry.bindingId + ':' + entry.decision.id + ':' + entry.decision.version} entry={entry} bridge={bridge} epoch={snapshot.epoch} />)}
  </section>
}

export function ExtensionSchedulesSection({ snapshot, bridge, bindingId, excludeBindingIds, heading = '日程记录', states, emptyText }: {
  snapshot: AppSnapshot
  bridge: AppBridge
  bindingId?: string
  excludeBindingIds?: ReadonlySet<string>
  heading?: string
  states?: readonly ('proposed' | 'confirmed' | 'completed')[]
  emptyText?: string
}) {
  const [message, setMessage] = useState('')
  const all = snapshot.extensionPorts?.schedules ?? []
  const schedules = all.filter(entry => bindingId ? entry.bindingId === bindingId : !excludeBindingIds?.has(entry.bindingId))
  if (!schedules.length) {
    if (!emptyText) return null
    return <section aria-label={heading}>
      <h2 className="sheet-section">{heading}</h2>
      <p className="sheet-empty">{emptyText}</p>
    </section>
  }
  const allowedStates = states ? new Set<string>(states) : null
  return <>
    {schedules.map(entry => {
      const items = allowedStates ? entry.snapshot.items.filter(item => allowedStates.has(item.state)) : entry.snapshot.items
      return <section key={entry.bindingId} aria-label={heading}>
        <h2 className="sheet-section">{heading}</h2>
        <p className="extension-schedule-window">涵盖时段：{localWindowFormat.format(entry.snapshot.window.startsAtMs)} — {localWindowFormat.format(entry.snapshot.window.endsAtMs)}</p>
        {entry.snapshot.sourceHealth !== 'ready' && <p className="extension-health-note" role="status">{entry.snapshot.sourceHealth === 'failed' ? '最近一次同步没成功，' : '连接恢复前，'}这里保留上次核对过的安排。</p>}
        {items.length === 0 && <p className="sheet-empty">{entry.snapshot.sourceHealth === 'ready' ? (emptyText ?? '这段时间里没有安排。') : '暂时无法确认这段时间有没有新安排。'}</p>}
        {items.map(item => <article className="extension-schedule-item" key={item.id} data-schedule-id={item.id}>
          <strong>{item.title}</strong>
          <p>{EXTENSION_SCHEDULE_STATES[item.state]} · {formatExtensionScheduleTime(item)}{item.location ? ' · ' + item.location : ''}</p>
          {item.replaces && <p className="extension-schedule-note">这是对原有安排的调整提议；原安排仍单独保留。</p>}
          {entry.focusTokens[item.id] && <button type="button" className="link-button" onClick={() => {
            void sendCommand(bridge, snapshot.epoch, { type: 'extension.schedule.focus', viewToken: entry.focusTokens[item.id] })
              .then(result => setMessage(result.ok ? '专注草案已放到对话页，翻回去确认就能开始。' : '眼下还不便关联专注，请先看看当前专注计划。'))
          }}>为此排一次专注</button>}
        </article>)}
      </section>
    })}
    {message && <p className="extension-feedback" role="status">{message}</p>}
  </>
}

export function ExtensionInteractions({ snapshot, bridge, bindingId, excludeBindingIds }: {
  snapshot: AppSnapshot
  bridge: AppBridge
  bindingId?: string
  excludeBindingIds?: ReadonlySet<string>
}) {
  const ports = snapshot.extensionPorts
  if (!ports) return null
  const match = (id: string) => (bindingId ? id === bindingId : !excludeBindingIds?.has(id))
  const hasDecisions = ports.decisions.some(entry => match(entry.bindingId))
  const hasSchedules = ports.schedules.some(entry => match(entry.bindingId))
  if (!hasDecisions && !hasSchedules) return null
  return <section className="extension-interactions" aria-label="扩展决定与日程">
    <ExtensionDecisionsSection snapshot={snapshot} bridge={bridge} bindingId={bindingId} excludeBindingIds={excludeBindingIds} />
    <ExtensionSchedulesSection snapshot={snapshot} bridge={bridge} bindingId={bindingId} excludeBindingIds={excludeBindingIds} />
  </section>
}
