import { useEffect, useRef, useState } from 'react'
import type { AppBridge, BackupView, CandidateView, DeliveryView, EvidenceView, GeneratedGiftView, PlanStep, PomodoroPlanItem, PomodoroPlanView, PomodoroView, TaskView, ActivityView } from '../../../shared'
import { activityKind, activityText } from '../voice/activity-text'
import book from '../voice/book.zh.json'
import { daysInMonth, formatDateTime, formatIso, weekdayIndex } from './format'
import { momentSrc } from './Character'
import type { ProofSlipData, ProofSlipDiffLine } from './ProofSlipDrawer'
import { GiftModel } from './life/GiftModel'
import { ObjectSketch } from './life/objects'
import { fill, giftName } from './life/text'
import { formatSpan, planSpanMs, rhythmText, tomatoStates, type TomatoState } from './plan'

/* —— 候选卡：证据 → 候选 → 确认，要让评委亲眼看到（体验设计 §2） —— */
export function CandidateCard({ view, bridge, onCommand, entering, onReveal }: {
  view: CandidateView
  bridge: AppBridge
  onCommand: (type: 'candidate.confirm' | 'candidate.ignore', id: string, revision: number, plannedCompletionIso?: string | null) => void
  entering: boolean
  /** D2: one-shot user request to put this original into the next turn. Never a standing grant. */
  onReveal?: () => void
}) {
  const [evidence, setEvidence] = useState<EvidenceView | 'loading' | 'failed' | null>(null)
  const [previousEvidence, setPreviousEvidence] = useState<EvidenceView | 'loading' | 'failed' | null>(null)
  const [planned, setPlanned] = useState('')
  const request = useRef(0)
  const previousRequest = useRef(0)
  useEffect(() => () => { request.current++; previousRequest.current++ }, [])
  const open = evidence !== null

  async function toggleEvidence() {
    const id = ++request.current
    if (open) { setEvidence(null); return }
    setEvidence('loading')
    try { const next = await bridge.readEvidence(view.evidenceRef); if (request.current === id) setEvidence(next) }
    catch { if (request.current === id) setEvidence('failed') }
  }

  return (
    <article className="card card-candidate" data-status={view.status} data-kind={view.kind} data-entering={entering}>
      <header className="card-head">
        <span className="card-source">{view.sourceLabel}</span>
        <span className="card-tag">{view.source === 'fake' ? '合成 · ' : ''}{view.kind === 'event' ? '活动' : '截止'}</span>
      </header>
      <h3 className="card-title">{view.title}</h3>
      <dl className="card-times">
        {view.kind === 'event' && view.eventStartIso && <><dt>活动时间</dt><dd>{formatIso(view.eventStartIso)}{view.eventEndIso ? ` — ${formatIso(view.eventEndIso)}` : ''}</dd></>}
        {view.locationText && <><dt>地点</dt><dd>{view.locationText}</dd></>}
        <dt>{view.kind === 'event' ? '报名截止' : '原始截止'}</dt><dd className="time-deadline">{formatIso(view.deadlineIso)}</dd>
        {view.plannedCompletionIso && <><dt>打算完成</dt><dd className="time-planned">{formatIso(view.plannedCompletionIso)}</dd></>}
      </dl>
      {view.status === 'changed' && <div className="card-note"><p>这封邮件改了时间，还没确认。原来的截止还是 {formatIso(view.change?.previousDeadlineIso ?? null)}。</p>
        {view.change?.previousEventStartIso && <p>原活动时间：{formatIso(view.change.previousEventStartIso)}</p>}
        {!view.readOnly && <p>确认后可导出更新的日程文件，原文件会保留。</p>}
        {view.change && <button type="button" className="link-button" onClick={() => {
          const id = ++previousRequest.current
          if (previousEvidence) { setPreviousEvidence(null); return }
          setPreviousEvidence('loading'); void bridge.readEvidence(view.change!.previousEvidenceRef).then((value) => { if (previousRequest.current === id) setPreviousEvidence(value) }, () => { if (previousRequest.current === id) setPreviousEvidence('failed') })
        }}>{previousEvidence ? '收起原确认邮件' : '看原确认邮件'}</button>}
        {previousEvidence && <Evidence state={previousEvidence} />}
      </div>}

      <button className="link-button" onClick={() => void toggleEvidence()} aria-expanded={open}>
        {open ? '收起原文' : '看原文'}
      </button>
      {onReveal && !view.readOnly && view.status !== 'ignored' && (
        <button className="link-button" onClick={onReveal}>
          发给她看原文
        </button>
      )}
      {open && <Evidence state={evidence} />}

      {view.readOnly ? <p className="card-stamp card-stamp-muted">旧记录，仅供查看；最新安排请重新核对来源。</p> : view.status === 'confirmed'
        ? <p className="card-stamp">已确认</p>
        : view.status === 'ignored'
          ? <p className="card-stamp card-stamp-muted">已忽略</p>
          : (
            <footer className="card-actions">
              <PlannedPicker view={view} planned={planned} setPlanned={setPlanned} />
              <button className="btn btn-primary" onClick={() => onCommand('candidate.confirm', view.id, view.revision ?? 1, planned ? planned + (planned.length === 16 ? ':00' : '') + '+08:00' : undefined)}>确认</button>
              <button className="btn btn-ghost" onClick={() => onCommand('candidate.ignore', view.id, view.revision ?? 1)}>忽略</button>
            </footer>
          )}
    </article>
  )
}

/** 日期选择器：纸色手绘月历，不调用原生 datetime 日历；文本仍可直接输入。 */
function PlannedPicker({ view, planned, setPlanned }: { view: CandidateView; planned: string; setPlanned: (value: string) => void }) {
  const [open, setOpen] = useState(false)
  const anchor = planned || view.eventStartIso || view.deadlineIso || '2026-01-01T00:00'
  const [month, setMonth] = useState(anchor.slice(0, 7))
  const [year, monthNumber] = month.split('-').map(Number)
  const startOffset = (weekdayIndex(year, monthNumber, 1) + 6) % 7
  const dayCount = daysInMonth(year, monthNumber)
  const time = planned.includes('T') ? planned.slice(11, 16) : '20:00'
  const move = (delta: number) => {
    let nextMonth = monthNumber + delta; let nextYear = year
    if (nextMonth < 1) { nextMonth = 12; nextYear -= 1 }
    if (nextMonth > 12) { nextMonth = 1; nextYear += 1 }
    setMonth(`${nextYear}-${String(nextMonth).padStart(2, '0')}`)
  }
  const choose = (day: number) => {
    setPlanned(`${month}-${String(day).padStart(2, '0')}T${time}`)
    setOpen(false)
  }
  return <div className="planned-picker">
    <label>打算什么时候做？（选填）<input type="text" inputMode="numeric" aria-label="计划完成时间" placeholder="2026-10-23T20:00" value={planned} onChange={(event) => setPlanned(event.target.value)} /></label>
    <button type="button" className="link-button planned-open" aria-expanded={open} onClick={() => setOpen(!open)}>{book.calendar.choose}</button>
    {open && <div className="planned-calendar" role="dialog" aria-label={book.calendar.title}>
      <header>
        <button type="button" aria-label={book.calendar.previous} onClick={() => move(-1)}>‹</button>
        <strong>{year} 年 {monthNumber} 月</strong>
        <button type="button" aria-label={book.calendar.next} onClick={() => move(1)}>›</button>
      </header>
      <div className="planned-weekdays" aria-hidden>{book.calendar.weekdays.map((day) => <span key={day}>{day}</span>)}</div>
      <div className="planned-days">
        {Array.from({ length: startOffset }, (_, index) => <span key={`blank-${index}`} aria-hidden />)}
        {Array.from({ length: dayCount }, (_, index) => <button key={index + 1} type="button" onClick={() => choose(index + 1)}>{index + 1}</button>)}
      </div>
      <footer>
        <button type="button" className="link-button" onClick={() => { setPlanned(''); setOpen(false) }}>{book.calendar.clear}</button>
        <button type="button" className="link-button" onClick={() => setOpen(false)}>{book.calendar.close}</button>
      </footer>
    </div>}
  </div>
}

function Evidence({ state }: { state: EvidenceView | 'loading' | 'failed' | null }) {
  if (state === 'loading' || state === null) return <div className="evidence evidence-loading">取原文……</div>
  if (state === 'failed') return <div className="evidence"><span className="notice-mark">！</span>没读到原邮件，上面的时间你再对一下。</div>
  // 高亮是 excerpt 的 UTF-16 半开区间；按起点排序后切片
  const parts: { text: string; mark: boolean }[] = []
  let cursor = 0
  for (const h of [...state.highlights].sort((a, b) => a.start - b.start)) {
    if (h.start < cursor) continue
    if (h.start > cursor) parts.push({ text: state.excerpt.slice(cursor, h.start), mark: false })
    parts.push({ text: state.excerpt.slice(h.start, h.end), mark: true })
    cursor = h.end
  }
  parts.push({ text: state.excerpt.slice(cursor), mark: false })
  return (
    <blockquote className="evidence">
      <div className="evidence-meta">{state.senderName} · {state.subject}</div>
      <div className="evidence-body">{parts.map((p, i) => p.mark ? <mark key={i}>{p.text}</mark> : <span key={i}>{p.text}</span>)}</div>
    </blockquote>
  )
}

/* —— 交付卡：从左页越过中缝来到右页，点开就是真实文件 —— */
const KIND_LABEL = { calendar: '日程', markdown: '整理', document: '文件', gift: '礼物' } as const

export function DeliveryCard({ view, onOpen, entering }: { view: DeliveryView; onOpen: (artifactId: string) => void; entering: boolean }) {
  return (
    <article className="card card-delivery" data-kind={view.kind} data-status={view.status} data-entering={entering}>
      <span className="delivery-icon" data-kind={view.kind} aria-hidden />
      <div className="delivery-body">
        <span className="card-source">{view.source === 'fake' ? '合成 · ' : ''}{KIND_LABEL[view.kind]}</span>
        <span className="delivery-name">{view.displayName}</span>
      </div>
      {view.status === 'ready'
        ? <button className="btn btn-primary" onClick={() => onOpen(view.artifactId)}>打开</button>
        : <span className="notice-mark" title="没有生成出来">！</span>}
    </article>
  )
}

/* —— 番茄计划卡：她（或你）排的草案，你确认才生效；确认后顶部出现今天的番茄格（技术方案 §3.5） —— */
export function PlanCard({ plan, pomodoro, entering, onConfirm, onDismiss }: {
  plan: PomodoroPlanView
  pomodoro: PomodoroView
  entering: boolean
  onConfirm: () => void
  onDismiss: () => void
}) {
  const proposal = plan.status === 'proposed'
  // 草案的番茄数是今天的总数：已经做完的照主进程的进度画，不从草案重新起算
  const view = proposal ? { ...pomodoro, plannedCount: plan.plannedCount } : pomodoro
  const states = tomatoStates(view)
  const done = pomodoro.completedCount ?? states.filter((state) => state === 'done').length
  const allDone = pomodoro.focusIndex >= plan.plannedCount
  const replacing = proposal && pomodoro.plan && pomodoro.plan !== plan && pomodoro.plan.status === 'confirmed'
  return (
    <article className="card card-plan" data-status={plan.status} data-entering={entering}>
      <header className="card-head">
        <span className="card-source">{plan.source === 'assistant' ? '她排的' : '你排的'}</span>
        <span className="card-tag">{plan.timing === 'demo' ? '演示节奏' : `${plan.plannedCount} 个番茄`}</span>
      </header>
      <h3 className="card-title">{plan.label}</h3>
      {plan.external && <p className="extension-focus-source">关联日程：{plan.external.title}。这次专注不会自动完成来源任务。</p>}
      {plan.items?.length
        ? <PlanItems items={plan.items} states={states} />
        : (
          <div className="plan-tomatoes" role="img" aria-label={`${plan.plannedCount} 个番茄`}>
            {states.map((state, i) => <span key={i} className="tomato" data-state={state} />)}
          </div>
        )}
      <p className="plan-rhythm">{rhythmText(plan)}<span className="plan-span">，一共约 {formatSpan(planSpanMs(plan))}</span></p>
      {replacing && <p className="plan-replace">确认后换掉今天的计划，已经做完的 {done} 个照算。</p>}
      {plan.status === 'proposed'
        ? (
          <footer className="card-actions">
            <button className="btn btn-primary" onClick={onConfirm}>就这么排</button>
            <button className="btn btn-ghost" onClick={onDismiss}>不用了</button>
          </footer>
        )
        : plan.status === 'confirmed'
          ? <p className="card-stamp">排进今天了</p>
          : <p className={allDone ? 'card-stamp' : 'card-stamp card-stamp-muted'}>{allDone ? '做完了' : '收起了'}</p>}
    </article>
  )
}

/** 计划条目按顺序占番茄：第一条占前 count 个，依此类推；她能同时帮忙的标出来（技术方案 §3.5） */
function PlanItems({ items, states }: { items: readonly PomodoroPlanItem[]; states: readonly TomatoState[] }) {
  let offset = 0
  return (
    <ul className="plan-items">
      {items.map((item, i) => {
        const mine = states.slice(offset, offset + item.count)
        offset += item.count
        const done = mine.length > 0 && mine.every((state) => state === 'done')
        return (
          <li key={i} data-done={done}>
            <span className="plan-item-text">{item.text}</span>
            {item.assist && <span className="plan-assist">她帮忙</span>}
            <span className="plan-item-tomatoes" role="img" aria-label={`${item.count} 个番茄`}>
              {mine.map((state, j) => <span key={j} className="tomato" data-state={state} />)}
            </span>
          </li>
        )
      })}
    </ul>
  )
}

/* —— 礼物卡：做完第一件真事以后，她把羽毛笔从左页递过来（第 13 镜）。预制礼物，不说成实时生成 —— */
export function GiftCard({ entering }: { entering: boolean }) {
  const photo = momentSrc('quill-offer')
  return (
    <article className="card card-gift" data-kind="quill" data-entering={entering}>
      {photo && <img className="gift-photo" src={photo} alt="" draggable={false} />}
      <div className="gift-body">
        <span className="card-source">她送你的</span>
        <h3 className="card-title">一支羽毛笔</h3>
        <p className="gift-text">做完第一件事以后，她把这支笔递给你。以后的私人存档，都从书缝里这支笔导出。</p>
      </div>
    </article>
  )
}

/* —— 她做的礼物：休息时送出（主进程判定 given 才出现），带着它来自的那段经历；点一下去礼物架 —— */
export function MadeGiftCard({ gift, from, entering, onShelf }: { gift: GeneratedGiftView; from: string | null; entering: boolean; onShelf?: () => void }) {
  const name = giftName(gift)
  return (
    <article className="card card-gift card-gift-made" data-entering={entering}>
      {gift.assetUrl ? <GiftModel gift={gift} label={name} className="gift-model" /> : <ObjectSketch kind={gift.objectId} className="gift-sketch" motif={gift.motif} />}
      <div className="gift-body">
        <span className="card-source">{book.shelf.card}</span>
        <h3 className="card-title">{name}</h3>
        {from && <p className="gift-text">{fill(book.shelf.from, { text: from })}</p>}
        {onShelf && <button type="button" className="link-button" onClick={onShelf}>{book.shelf.toShelf}</button>}
      </div>
    </article>
  )
}

/* —— 恢复结果卡：应用重启后才看得到；数字来自存档清单，不是渲染层自己数的 —— */
export function RestoreCard({ view, onDone }: { view: BackupView; onDone: () => void }) {
  const restored = view.status === 'restored'
  const incoming = view.incoming
  return (
    <article className="card card-restore" data-status={view.status}>
      <h3 className="card-title">{restored ? '存档恢复了' : '这次没恢复成功'}</h3>
      {restored && incoming && (
        <p className="restore-detail">
          来自 {formatDateTime(incoming.savedAtMs)} 的{incoming.source === 'fake' ? '开发' : ''}存档：{incoming.pageCount} 页对话、{incoming.messageCount} 条聊天、{incoming.memoryCount} 条记忆、{incoming.deliveryCount} 份交付。
        </p>
      )}
      <p className="restore-note">
        {restored
          ? (view.safetyBackupId ? '恢复之前，原来的数据先另存了一份。' : '')
          : '现在用的还是恢复前的数据。'}
        {!restored && view.error?.detailsId && <span className="notice-mark" title={`诊断编号 ${view.error.detailsId}`}>！</span>}
      </p>
      <footer className="card-actions">
        <button className="btn btn-primary" onClick={onDone}>{restored ? '好' : '知道了'}</button>
      </footer>
    </article>
  )
}

/* —— 任务卡：update_plan 的步骤逐项打勾，下面是手写体的活动小字 —— */
const STEP_MARK: Record<PlanStep['status'], string> = { pending: '', active: '…', done: '✓', failed: '！' }

/** 正在做的一轮露出最近几步，更早的收起来；做完的一轮整个收成一行。 */
const LIVE_ACTIVITIES = 3
const LIVE = new Set<TaskView['status']>(['queued', 'running', 'waiting-user', 'cancelling'])

export function activityToProofSlip(a: ActivityView): ProofSlipData | null {
  const entries = Object.entries(a.fields ?? {})
  if (entries.length === 0 && !a.error) return null
  const title = activityText(a)
  const statusTag = a.status === 'completed'
    ? '✓ 已完成'
    : a.status === 'failed'
      ? '⚠ 未通过'
      : a.status === 'running'
        ? '… 执行中'
        : `○ ${a.status}`
  const isShell =
    typeof a.fields.command === 'string'
    || /cmd|shell|pwsh|bash|exec|run/i.test(a.templateId)

  if (isShell) {
    const exitCode = typeof a.fields.exitCode === 'number'
      ? a.fields.exitCode
      : (a.status === 'failed' ? 1 : 0)
    const lines = entries
      .filter(([k]) => k !== 'command')
      .map(([k, v]) => `${k}: ${String(v)}`)
    if (a.error) {
      lines.push(`errorCode: ${a.error.code}${a.error.detailsId ? ` (${a.error.detailsId})` : ''}`)
    }
    return {
      id: a.id,
      kind: 'shell',
      title,
      statsList: [statusTag, `工具 ${a.templateId}`],
      command: typeof a.fields.command === 'string' ? a.fields.command : a.templateId,
      exitCode,
      stdoutTail: lines.join('\n') || '（受限活动摘要，不含原始终端隐私输出）',
    }
  }

  const filePath = typeof a.fields.path === 'string'
    ? a.fields.path
    : typeof a.fields.file === 'string'
      ? a.fields.file
      : a.templateId
  const diffLines: ProofSlipDiffLine[] = entries.map(([k, v], idx) => ({
    kind: k === 'removed' || k === 'deleted' ? 'del' : k === 'added' || k === 'written' ? 'add' : 'context',
    newLine: idx + 1,
    code: `${k}: ${String(v)}`,
  }))
  if (a.error) {
    diffLines.push({
      kind: 'del',
      oldLine: diffLines.length + 1,
      code: `error: ${a.error.code}${a.error.detailsId ? ` [${a.error.detailsId}]` : ''}`,
    })
  }
  return {
    id: a.id,
    kind: 'diff',
    title,
    filePath,
    statsList: [
      statusTag,
      ...(typeof a.fields.added === 'number' ? [`+${a.fields.added}`] : []),
      ...(typeof a.fields.removed === 'number' ? [`−${a.fields.removed}`] : []),
    ],
    diffLines,
  }
}

export function TaskCard({
  task,
  activities,
  onOpenProofSlip,
}: {
  task: TaskView
  activities: readonly ActivityView[]
  onOpenProofSlip?: (slip: ProofSlipData) => void
}) {
  const mine = activities.filter((a) => a.taskId === task.id)
  if (!task.steps.length && !mine.length) return null
  const live = LIVE.has(task.status)
  const earlier = live ? mine.slice(0, Math.max(0, mine.length - LIVE_ACTIVITIES)) : []
  return (
    <section className="task" data-status={task.status}>
      {task.steps.length > 0 && (
        <ol className="task-steps">
          {task.steps.map((s) => (
            <li key={s.id} data-status={s.status}><span className="step-box" aria-hidden>{STEP_MARK[s.status]}</span>{s.text}</li>
          ))}
        </ol>
      )}
      {mine.length > 0 && (live
        ? <>
          {earlier.length > 0 && <ActivityFold activities={earlier} label={fill(book.activityFold.earlier, { count: earlier.length })} onOpenProofSlip={onOpenProofSlip} />}
          <ActivityList activities={mine.slice(earlier.length)} onOpenProofSlip={onOpenProofSlip} />
        </>
        : <ActivityFold activities={mine} onOpenProofSlip={onOpenProofSlip} />)}
    </section>
  )
}

function ActivityList({
  activities,
  onOpenProofSlip,
}: {
  activities: readonly ActivityView[]
  onOpenProofSlip?: (slip: ProofSlipData) => void
}) {
  return (
    <ul className="activities">
      {activities.map((a) => {
        const slip = onOpenProofSlip ? activityToProofSlip(a) : null
        return (
          <li key={a.id} className="activity" data-status={a.status}>
            <span>{activityText(a)}</span>
            {a.error && <span className="notice-mark" title={a.error.detailsId ? `诊断编号 ${a.error.detailsId}` : undefined}>！</span>}
            {slip && onOpenProofSlip && (
              <button
                type="button"
                className="link-dot-btn activity-proof-btn"
                onClick={() => onOpenProofSlip(slip)}
              >
                校样 ›
              </button>
            )}
          </li>
        )
      })}
    </ul>
  )
}

/** 一行“做了 N 步：写文件、运行命令”，点开看每一步。 */
export function foldLabel(activities: readonly ActivityView[]): string {
  const kinds = [...new Set(activities.map(activityKind).filter((kind): kind is string => !!kind))]
  const failed = activities.filter((a) => a.status === 'failed').length
  return fill(book.activityFold.done, { count: activities.length })
    + (kinds.length ? fill(book.activityFold.kinds, { kinds: kinds.slice(0, 3).join('、') + (kinds.length > 3 ? book.activityFold.more : '') }) : '')
    + (failed ? fill(book.activityFold.failed, { count: failed }) : '')
}

export function ActivityFold({
  activities,
  label,
  onOpenProofSlip,
}: {
  activities: readonly ActivityView[]
  label?: string
  onOpenProofSlip?: (slip: ProofSlipData) => void
}) {
  return (
    <details className="activity-fold">
      <summary>{label ?? foldLabel(activities)}</summary>
      <ActivityList activities={activities} onOpenProofSlip={onOpenProofSlip} />
    </details>
  )
}
