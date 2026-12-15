import { useMemo, useState } from 'react'
import type { AppBridge, AppSnapshot, CandidateView, LifeWorkItem, LifeWorkView } from '../../../../shared'
import type { ExtensionScheduleItem } from '../../../../shared/extension-ports'
import copy from '../../voice/book.zh.json'
import { sendCommand, type CommandBody } from '../command'
import { civilFromDays, formatClock, formatDateTime, formatIso } from '../format'
import { dateLabel, dayKeyLabel, fill } from '../life/text'
import { currentAway, userPresent, visitFacts } from '../life/world'
import { locationLabel } from '../labels'
import { SettingsIssue } from '../../tools/SettingsIssue'
import { visibleWorks } from './schedule'
import { ExtensionUpdates } from './ExtensionUpdates'
import { ExtensionInteractions, formatExtensionScheduleTime } from './ExtensionInteractions'
import { ExtensionRecords } from './ExtensionRecords'
import { VisitSceneVignette } from './VisitSceneVignette'
import { BookLab } from './BookLab'

const encounterDate = (day: string) => day.slice(0, 4) + '年' + dayKeyLabel(day)

const storyDate = (event: { atMs: number; dayOnly?: boolean }) =>
  event.dayOnly ? encounterDate(dayKeyOf(event.atMs)) : formatDateTime(event.atMs)

function Interludes({ snapshot, bridge }: { snapshot: AppSnapshot; bridge: AppBridge }) {
  const pages = snapshot.life?.interludes
  const [opened, setOpened] = useState(false)
  const [offset, setOffset] = useState(0)
  const [scene, setScene] = useState<string>()
  if (!pages?.length) return null
  const index = Math.min(offset, pages.length - 1)
  const page = pages[index]
  const move = (delta: number) => { setScene(undefined); setOffset(index + delta) }
  return <details className="book-people book-interludes" onToggle={e => setOpened(e.currentTarget.open)}>
    <summary>间章 · 那些没一起度过的日子</summary>
    {opened && <>
      <nav aria-label="翻看间章">
        <button type="button" disabled={index === pages.length - 1} onClick={() => move(1)}>前一篇</button>
        <span>{encounterDate(page.fromDay)}{page.fromDay !== page.untilDay && ' 至 ' + encounterDate(page.untilDay)}</span>
        <button type="button" disabled={!index} onClick={() => move(-1)}>后一篇</button>
      </nav>
      {!page.entries.length && <p>这段时间没有记下新的见闻。</p>}
      {page.entries.map(entry => {
        const place = locationLabel(entry.place, snapshot.world, 'local')
        const picture = snapshot.worldScenes?.items.find(v => v.visitId === entry.visitId && v.placeId === entry.place &&
          v.worldId === 'local' && !v.hidden && (v.status === 'ready' || v.status === 'static-fallback'))
        return <section key={entry.visitId}>
          <h3>{place}</h3>
          <p><time dateTime={entry.dayKey}>{encounterDate(entry.dayKey)}</time>{entry.text}</p>
          {picture && <button type="button" aria-expanded={scene === entry.visitId}
            onClick={() => setScene(scene === entry.visitId ? undefined : entry.visitId)}>
            {scene === entry.visitId ? '收起画面' : picture.status === 'ready' ? '看当时的画面' : '看地点插图'}
          </button>}
          {picture && scene === entry.visitId && <VisitSceneVignette vignette={picture} placeLabel={place} snapshot={snapshot} bridge={bridge} compact readOnly />}
        </section>
      })}
    </>}
  </details>
}

type TimelineRow =
  | { key: string; sortMs: number; tag: string; title: string; timeText: string; focusToken: null }
  | { key: string; sortMs: number; tag: string; title: string; timeText: string; focusToken: string | null }

/**
 * 日程用来看今天：专注排到哪了、她在哪、接下来有什么事。
 * 装了带独立书签页的插件（如学业、花语乡）后，插件自己的动态、待确认事项和资料详情归各自的书签页；
 * 这里只把已同步的日程块轻巧地合进「接下来」的时间线里。
 */
export function ScheduleSheet({ snapshot, bridge }: { snapshot: AppSnapshot; bridge: AppBridge }) {
  const { pomodoro, life } = snapshot
  const [failed, setFailed] = useState(false)
  const [exportError, setExportError] = useState('')
  const [focusMessage, setFocusMessage] = useState('')
  const command = async (body: CommandBody) => setFailed(!(await sendCommand(bridge, snapshot.epoch, body)).ok)
  const exportCalendar = async () => {
    const result = await sendCommand(bridge, snapshot.epoch, { type: 'campus.export' })
    setExportError(result.ok ? '' : result.code)
  }
  const start = dayStart(snapshot)
  const today = dayKeyLabel(dayKeyOf(start), true)
  const routine = life && life.userSchedule !== 'auto' ? copy.schedule.routine[life.userSchedule] : ''
  const plan = pomodoro.plan && pomodoro.plan.status !== 'proposed' ? pomodoro.plan : null
  const waiting = !plan && (Boolean(pomodoro.proposal) || pomodoro.plan?.status === 'proposed')
  const done = pomodoro.completedCount ?? Math.max(0, pomodoro.focusIndex - (pomodoro.phase === 'focus' ? 1 : 0))
  const away = currentAway(life?.outings, snapshot.companion.locationId)
  const proposed = life?.outings.findLast((outing) => outing.status === 'proposed')
  const finishedToday = (life?.outings ?? []).filter((outing) => (outing.status === 'returned' || outing.status === 'cut_short') && (outing.settledAtMs ?? outing.returnsAtMs) >= start).slice(-2)
  const work = life?.work
  const jobs = visibleWorks(life)

  const claimedBindings = useMemo(
    () => new Set((snapshot.extensionPorts?.sheets ?? []).map((sheet) => sheet.bindingId)),
    [snapshot.extensionPorts?.sheets],
  )
  const sheetLabelByBinding = useMemo(() => {
    const map = new Map<string, string>()
    for (const sheet of snapshot.extensionPorts?.sheets ?? []) {
      if (!map.has(sheet.bindingId)) map.set(sheet.bindingId, sheet.declaration.tabLabel)
    }
    return map
  }, [snapshot.extensionPorts?.sheets])

  const nextCandidates = snapshot.candidates
    .filter((candidate) => candidate.status === 'confirmed')
    .map((candidate) => ({ candidate, iso: whenOf(candidate) }))

  const timeline: TimelineRow[] = [
    ...nextCandidates.map(({ candidate, iso }): TimelineRow => ({
      key: `cand:${candidate.id}`,
      sortMs: isoSortKey(iso ?? undefined),
      tag: `${candidate.readOnly ? '历史 · ' : ''}${copy.schedule.kinds[candidate.kind]}`,
      title: candidate.title,
      timeText: formatIso(iso ?? undefined),
      focusToken: null,
    })),
    ...(snapshot.extensionPorts?.schedules ?? []).flatMap((entry) => {
      if (!claimedBindings.has(entry.bindingId)) return []
      const prefix = sheetLabelByBinding.get(entry.bindingId) ?? '扩展'
      return entry.snapshot.items
        .filter((item) => item.state === 'confirmed' || item.state === 'proposed')
        .map((item): TimelineRow => ({
          key: `ext:${entry.bindingId}:${item.id}`,
          sortMs: scheduleSortKey(item),
          tag: item.state === 'proposed' ? `${prefix} · 待确认` : prefix,
          title: item.title,
          timeText: formatExtensionScheduleTime(item),
          focusToken: entry.focusTokens[item.id] ?? null,
        }))
    }),
  ].sort((a, b) => a.sortMs - b.sortMs)

  const joinedTrips = (life?.outings ?? []).filter(o => o.attendance?.length).slice(-8).reverse()
  const herNow = away ? fill(copy.schedule.outing.away, { place: locationLabel(away.place, snapshot.world, away.worldId), time: formatClock(away.returnsAtMs) })
    : proposed ? fill(copy.schedule.outing.proposed, { place: locationLabel(proposed.place, snapshot.world, proposed.worldId) })
    : copy.schedule.herInRoom
  const herWas = finishedToday.map((outing) => fill(outing.status === 'cut_short' ? copy.schedule.outing.cut_short : copy.schedule.outing.returned, { place: locationLabel(outing.place, snapshot.world, outing.worldId) }))
  const decision = life?.decisions?.findLast((entry) => entry.invitation && entry.decidedAtMs >= start)
  const showDecision = decision && (decision.outcome === 'accepted' ? proposed?.id === decision.plan.outingId
    : !away && !proposed && !finishedToday.some(outing => outing.startsAtMs >= decision.decidedAtMs)
      && (decision.suggestedAtMs === null || decision.suggestedAtMs > snapshot.clock.nowMs))
  const observed = away ? [away] : finishedToday

  return (
    <section className="page page-right sheet" aria-label={copy.schedule.title}>
      <header className="page-head">
        <span className="page-date">{copy.schedule.title}</span>
        <span className="sheet-lead">{routine ? `${today} · ${routine}` : today}</span>
      </header>
      <div className="sheet-body">
        <Interludes snapshot={snapshot} bridge={bridge} />
        {life?.story && <details className="book-story">
          <summary>{life.story.pending === 'meet' ? '木牌指向的旧书店' : life.story.pending === 'revisit' ? '和店主的约定' : '旧书店的经历'}</summary>
          {life.story.firstMeeting && <p>初遇店主 · {storyDate(life.story.firstMeeting)}<br />{life.story.firstMeeting.text}</p>}
          {life.story.latest && life.story.latest.id !== life.story.firstMeeting?.id && <p>{storyDate(life.story.latest)}<br />{life.story.latest.text}</p>}
        </details>}
        {!!life?.people?.length && <details className="book-people">
          <summary>在旧书店遇见的人</summary>
          {life.people.map(person => <section key={person.id}>
            <h3>{person.latest.label}</h3>
            <p><time dateTime={person.first.dayKey}>初遇 · {encounterDate(person.first.dayKey)}
              {person.latest.label !== person.first.label && ' · ' + person.first.label}</time>{person.first.text}</p>
            {person.latest.eventId !== person.first.eventId && <p>
              <time dateTime={person.latest.dayKey}>再遇 · {encounterDate(person.latest.dayKey)}</time>{person.latest.text}
            </p>}
          </section>)}
        </details>}
        {!!life?.choices?.length && <details className="book-people book-choices">
          <summary>后来，她为什么去了那里</summary>
          {life.choices.map(step => <section key={step.dayKey}>
            <h3>{locationLabel(step.place, snapshot.world, 'local')}</h3>
            <p><time dateTime={step.dayKey}>{encounterDate(step.dayKey)} · 想起了{encounterDate(step.causeDayKey)}的事</time>
              {step.reason}</p>
            {step.finding && <p>{step.finding}</p>}
            {step.interrupted && <p>这趟提前回来了。</p>}
          </section>)}
        </details>}
        {life?.bookLab && <BookLab snapshot={snapshot} bridge={bridge} story={life.bookLab} />}
        <h2 className="sheet-section">{copy.schedule.focus}</h2>
        {plan ? (
          <div className="schedule-plan">
            <p className="schedule-line"><strong>{plan.label}</strong><span>{fill(copy.schedule.done, { done, total: pomodoro.plannedCount })}</span></p>
            {plan.external && <p className="extension-focus-source">关联事项：{plan.external.title}（专注结束后，原记录状态仍以来源为准）</p>}
            {plan.items && plan.items.length > 0 && (
              <ul className="schedule-items">{plan.items.map((item, index) => <li key={index}><span>{item.text}</span><span className="schedule-count">×{item.count}</span></li>)}</ul>
            )}
          </div>
        ) : <p className="sheet-empty">{waiting ? copy.schedule.waiting : copy.schedule.noPlan}</p>}

        <h2 className="sheet-section">{copy.schedule.her}</h2>
        <ul className="schedule-her">
          <li>{userPresent(away) && '你们一起'}{herNow}</li>
          {herWas.map((text, index) => <li key={index} data-state="settled">{text}</li>)}
          {showDecision && <li className="visit-decision" data-outcome={decision.outcome}>{decision.explanation}
            {decision.outcome === 'rescheduled' && <small>{fill(copy.visit.discussLater, { date: dateLabel(decision.suggestedAtMs), time: formatClock(decision.suggestedAtMs) })}</small>}
          </li>}
        </ul>
        {joinedTrips.length > 0 && <details className="book-people travel-together">
          <summary>一起走过的路</summary>
          {joinedTrips.map(outing => {
            const sessions = outing.attendance!.filter(a => a.actorId === 'user')
            const seen = new Set(sessions.flatMap(a => a.witnessedIds))
            return <section key={outing.id}>
              <h3>{locationLabel(outing.place, snapshot.world, outing.worldId)}</h3>
              {sessions.map((a, index) => <p key={index}>
                <time>{storyDate({ atMs: a.joinedAtMs })} · {a.arrival === 'join' ? '中途会合' : '一起出发'}</time>
                {a.end === 'leave' ? '你先离开了' : a.end === 'return' ? '一起回来' : a.end === 'disconnect' ? '同行记录到这里' : a.end === 'interrupted' ? '提前结束' : '正在同行'}
                {a.leftAtMs !== null && ' · ' + formatClock(a.leftAtMs)}
              </p>)}
              {visitFacts(outing).filter(fact => seen.has(fact.id)).map(fact => <p key={fact.id}>{fact.text}</p>)}
            </section>
          })}
        </details>}
        {observed.map((outing) => {
          const facts = visitFacts(outing).filter(fact => !life?.bookLab?.entries.some(entry => entry.id === fact.id))
          const placeName = locationLabel(outing.place, snapshot.world, outing.worldId)
          const vignette = snapshot.worldScenes?.items.find((item) => item.visitId === outing.id)
          return (facts.length > 0 || vignette) && <div className="visit-observations" key={outing.id} data-visit-id={outing.id}>
            <p>{fill(copy.visit.observations, { place: placeName })}</p>
            {facts.length > 0 && <ul>{facts.map((fact) => <li key={fact.id}>{fact.text}</li>)}</ul>}
            {vignette && <VisitSceneVignette vignette={vignette} placeLabel={placeName} snapshot={snapshot} bridge={bridge} />}
          </div>
        })}
        {work?.enabled && jobs.length > 0 && <>
          <ul className="schedule-works">{jobs.map((job) => <WorkRow key={job.id} job={job} work={work} onCommand={(body) => { void command(body) }} />)}</ul>
          {failed && <span className="notice-mark" title="没办成，稍后再试">！</span>}
        </>}

        <h2 className="sheet-section">{copy.schedule.next}</h2>
        {timeline.length === 0 ? <p className="sheet-empty">{copy.schedule.nextEmpty}</p> : <>
          <ul className="schedule-next">
            {timeline.map((row) => (
              <li key={row.key}>
                <span className="card-tag">{row.tag}</span>
                <span className="schedule-title">{row.title}</span>
                <span className="schedule-next-tail">
                  <time>{row.timeText}</time>
                  {row.focusToken && (
                    <button type="button" className="link-button" onClick={() => {
                      void sendCommand(bridge, snapshot.epoch, { type: 'extension.schedule.focus', viewToken: row.focusToken! })
                        .then((result) => setFocusMessage(result.ok ? '专注草案已放到对话页，翻回去确认就能开始。' : '眼下还不便关联专注，请先看看当前专注计划。'))
                    }}>排一次专注</button>
                  )}
                </span>
              </li>
            ))}
          </ul>
          {focusMessage && <p className="extension-feedback" role="status">{focusMessage}</p>}
          <div className="card-actions">
            {nextCandidates.some(({ candidate }) => !candidate.readOnly) && (
              <button type="button" className="btn btn-ghost btn-small" disabled={snapshot.companion.lightsOut} onClick={() => void exportCalendar()}>{copy.schedule.export}</button>
            )}
          </div>
          <SettingsIssue code={exportError} />
        </>}

        {/* 未声明独立书签页的 1.0 扩展或离线恢复档案，仍在底部按只读/兼容区承接 */}
        <ExtensionUpdates snapshot={snapshot} bridge={bridge} excludeBindingIds={claimedBindings} />
        <ExtensionInteractions snapshot={snapshot} bridge={bridge} excludeBindingIds={claimedBindings} />
        <ExtensionRecords snapshot={snapshot} excludeBindingIds={claimedBindings} />
      </div>
    </section>
  )
}

/** 一件书桌作品：读哪份材料／照着哪份写、做到第几步；停下、接着做、看看最新的成品 */
function WorkRow({ job, work, onCommand }: { job: LifeWorkItem; work: LifeWorkView; onCommand: (body: CommandBody) => void }) {
  const material = work.materials.find((item) => item.id === job.materialId)
  const name = material ? baseName(material.path) : '书桌上的材料'
  const text = fill(copy.schedule.works[job.kind], { name })
  const reason = job.reason && job.status !== 'completed' && job.status !== 'running' ? copy.schedule.works.reason[job.reason] : ''
  return (
    <li className="work-row" data-status={job.status} data-work-id={job.id}>
      <span className="work-kind" aria-hidden>{job.kind === 'read' ? '读' : '写'}</span>
      <span className="work-text">{text}{(job.source === 'fake' || material?.source === 'fake') && <small className="demo-tag">{copy.shelf.fake}</small>}</span>
      <span className="work-progress" role="img" aria-label={fill(copy.schedule.works.progress, { done: job.completedSteps, total: job.totalSteps })}>
        {Array.from({ length: job.totalSteps }, (_, index) => <span key={index} data-done={index < job.completedSteps} />)}
      </span>
      <small className="work-status">{copy.schedule.works.status[job.status]}{reason && ` · ${reason}`}</small>
      <span className="work-actions">
        {job.status === 'running' && <button type="button" className="link-button" onClick={() => onCommand({ type: 'life.work.pause', workId: job.id })}>{copy.schedule.works.pause}</button>}
        {(job.status === 'paused' || job.status === 'interrupted') && <button type="button" className="link-button" onClick={() => onCommand({ type: 'life.work.resume', workId: job.id })}>{copy.schedule.works.resume}</button>}
        {job.output && <button type="button" className="link-button" onClick={() => onCommand({ type: 'life.work.open', workId: job.id })}>{copy.schedule.works.open}</button>}
      </span>
    </li>
  )
}

const UTC8 = 8 * 3600_000
const pad = (n: number) => String(n).padStart(2, '0')
/** 某天 0 点（UTC+8）的时间戳 → 'YYYY-MM-DD'；渲染层不用 Date */
const dayKeyOf = (ms: number) => { const { year, month, day } = civilFromDays(Math.floor((ms + UTC8) / 86_400_000)); return `${year}-${pad(month)}-${pad(day)}` }
const baseName = (path: string) => (path.split(/[\\/]/).at(-1) ?? path).replace(/\.[^.]+$/, '')
const whenOf = (candidate: CandidateView) => candidate.kind === 'event' ? candidate.eventStartIso ?? candidate.deadlineIso : candidate.deadlineIso

/** Parse basic YYYY-MM-DD[THH:mm] lexicographically into comparable minutes without using Date. */
function isoSortKey(iso: string | undefined): number {
  if (!iso) return Number.MAX_SAFE_INTEGER
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/.exec(iso)
  if (!m) return Number.MAX_SAFE_INTEGER - 1
  return (((Number(m[1]) * 13 + Number(m[2])) * 32 + Number(m[3])) * 24 + Number(m[4] ?? 23)) * 60 + Number(m[5] ?? 59)
}

function scheduleSortKey(item: ExtensionScheduleItem): number {
  const t = item.time
  if (t.kind === 'unknown') return Number.MAX_SAFE_INTEGER
  const ms = t.kind === 'deadline' ? t.atMs : t.startsAtMs
  const { year, month, day } = civilFromDays(Math.floor((ms + UTC8) / 86_400_000))
  const minuteOfDay = Math.floor(((ms + UTC8) % 86_400_000) / 60_000)
  return (((year * 13 + month) * 32 + day) * 24 * 60) + minuteOfDay
}

/** 今天 0 点（UTC+8）：只列今天的外出 */
function dayStart(snapshot: AppSnapshot): number {
  return Math.floor((snapshot.clock.nowMs + UTC8) / 86_400_000) * 86_400_000 - UTC8
}
