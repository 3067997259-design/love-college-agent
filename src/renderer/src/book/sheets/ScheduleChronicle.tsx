import React, { useMemo, useState } from 'react'
import type {
  AppBridge,
  AppSnapshot,
  BookPageDayIndex,
  CandidateView,
  LightboxOpenPayload,
} from '../../../../shared'
import type { ExtensionScheduleItem } from '../../../../shared/extension-ports'
import copy from '../../voice/book.zh.json'
import { sendCommand, type CommandBody } from '../command'
import { civilFromDays, formatIso } from '../format'
import { dayKeyLabel, fill } from '../life/text'
import { SettingsIssue } from '../../tools/SettingsIssue'
import { ExtensionInteractions, formatExtensionScheduleTime } from './ExtensionInteractions'
import { ExtensionRecords } from './ExtensionRecords'
import { ExtensionUpdates } from './ExtensionUpdates'

/**
 * Calendar jump popover with color-weakness-safe glyph coding:
 * ● has conversation / □ has illustration / ✦ interlude or milestone
 */
export function CalendarJumpPopover({
  open,
  days,
  currentDay,
  onClose,
  onJumpDay,
}: {
  open: boolean
  days: readonly BookPageDayIndex[]
  currentDay: number
  onClose: () => void
  onJumpDay: (dayOfBook: number) => void
}): React.JSX.Element | null {
  if (!open) return null
  return (
    <div className="calendar-jump-popover" role="dialog" aria-label="书册翻页日历">
      <header className="cal-jump-head">
        <strong>📖 翻回以前的书页</strong>
        <button type="button" onClick={onClose}>合上</button>
      </header>
      <p className="cal-jump-legend">
        <span>● 有记录</span>
        <span>□ 有插画</span>
        <span>◇ 待审/迟到候选</span>
        <span>✦ 离线间章</span>
      </p>
      {days.length === 0 ? (
        <p className="cal-jump-empty">这一册刚翻开第一页。</p>
      ) : (
        <div className="cal-milestone-grid">
          {[...days].reverse().slice(0, 24).map((d) => (
            <button
              key={d.dayOfBook}
              type="button"
              className="cal-milestone-card"
              data-active={d.dayOfBook === currentDay || undefined}
              onClick={() => {
                onJumpDay(d.dayOfBook)
                onClose()
              }}
            >
              <div className="cal-m-top">
                <div>
                  <strong>{dayKeyLabel(d.dayKey)}</strong>
                  <em className="page-num-inline">第 {d.dayOfBook} 页</em>
                </div>
                <span className="cal-marks" aria-hidden>
                  ● {d.hasVisual ? '□ ' : ''}{d.hasLateCandidate ? '◇ ' : ''}{d.isInterlude ? '✦' : ''}
                </span>
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

/**
 * Dual-subvolume Schedule & Chronicle sheet (`今日安排` / `风物纪事`):
 * - `今日安排`: Pomodoro checkmarks (`✓ / □`), live Taozi status, host-protected Student Hub schedule & DDL
 * - `风物纪事`: Single-pass offline interludes, 4-facet cross-wall resident dossiers (ZERO affection meters!),
 *   and versioned specimen shelf with jump-to-page & spoiler-free original inspection.
 */
export function ScheduleChronicle({
  snapshot,
  bridge,
  onJumpToDay,
  onOpenLightbox,
  onSelectResidentSeat,
}: {
  snapshot: AppSnapshot
  bridge: AppBridge
  onJumpToDay?: (dayOfBook: number) => void
  onOpenLightbox?: (payload: LightboxOpenPayload) => void
  onSelectResidentSeat?: (actorId: string) => void
}): React.JSX.Element {
  const [subTab, setSubTab] = useState<'today' | 'chronicle'>('today')
  const [exportError, setExportError] = useState('')
  const [focusMessage, setFocusMessage] = useState('')

  const { pomodoro, worldLive } = snapshot
  const plan = pomodoro.plan && pomodoro.plan.status !== 'proposed' ? pomodoro.plan : null
  const done = pomodoro.completedCount ?? Math.max(0, pomodoro.focusIndex - (pomodoro.phase === 'focus' ? 1 : 0))
  const total = pomodoro.plannedCount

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
    .filter((c) => c.status === 'confirmed')
    .map((candidate) => ({ candidate, iso: whenOf(candidate) }))

  const timeline = [
    ...nextCandidates.map(({ candidate, iso }) => ({
      key: `cand:${candidate.id}`,
      sortMs: isoSortKey(iso ?? undefined),
      tag: `${candidate.readOnly ? '历史 · ' : ''}${copy.schedule.kinds[candidate.kind]}`,
      title: candidate.title,
      timeText: formatIso(iso ?? undefined),
      focusToken: null as string | null,
    })),
    ...(snapshot.extensionPorts?.schedules ?? []).flatMap((entry) => {
      if (!claimedBindings.has(entry.bindingId)) return []
      const prefix = sheetLabelByBinding.get(entry.bindingId) ?? '扩展'
      return entry.snapshot.items
        .filter((item) => item.state === 'confirmed' || item.state === 'proposed')
        .map((item) => ({
          key: `ext:${entry.bindingId}:${item.id}`,
          sortMs: scheduleSortKey(item),
          tag: item.state === 'proposed' ? `${prefix} · 待确认` : prefix,
          title: item.title,
          timeText: formatExtensionScheduleTime(item),
          focusToken: entry.focusTokens[item.id] ?? null,
        }))
    }),
  ].sort((a, b) => a.sortMs - b.sortMs)

  const chronicle = worldLive?.chronicle
  const taozi = worldLive?.taozi

  const dispatchCmd = async (body: CommandBody) => {
    const res = await sendCommand(bridge, snapshot.epoch, body)
    if (!res.ok) setExportError(res.code)
  }

  return (
    <section className="page page-right workbench-right sheet" aria-label="日程与风物纪事">
      <header className="wb-page-head">
        <div className="wb-date-wrap">
          <span className="page-date">
            {worldLive ? `第 ${worldLive.worldNow.dayOfBook} 页 · ${dayKeyLabel(worldLive.worldNow.dayKey)}` : copy.schedule.title}
          </span>
        </div>

        <div className="subvolume-tabs" role="tablist" aria-label="日程与风物分卷">
          <button
            type="button"
            role="tab"
            aria-selected={subTab === 'today'}
            data-active={subTab === 'today'}
            onClick={() => setSubTab('today')}
          >
            今日安排
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subTab === 'chronicle'}
            data-active={subTab === 'chronicle'}
            onClick={() => setSubTab('chronicle')}
          >
            风物纪事
          </button>
        </div>
      </header>

      <div className="wb-scroll-body sheet-body">
        {subTab === 'today' ? (
          <div className="clean-today-view">
            <section className="paper-card-lite">
              <h3>今日番茄专注</h3>
              {plan ? (
                <>
                  <p className="today-pomo-row">
                    <strong>{plan.label}</strong>
                    <span>
                      已完成 {done} / {total}（
                      {Array.from({ length: Math.min(total, 12) }, (_, i) => (i < done ? '✓' : '□')).join(' ')}）
                    </span>
                  </p>
                  {plan.external && <small>关联事项：{plan.external.title}（原记录状态由校内来源独立保护）</small>}
                </>
              ) : (
                <p className="sheet-empty">{copy.schedule.noPlan}</p>
              )}
            </section>

            <section className="paper-card-lite">
              <h3>她此刻的动向</h3>
              <p>
                ◉ <strong>{taozi?.placeLabel ?? '书房'}</strong>：{taozi?.activitySummary ?? copy.schedule.herInRoom}
              </p>
              {worldLive && (
                <small>
                  世界时态：{worldLive.worldNow.lightsOutFrozen ? '已熄灯冻结' : '常驻自由运转'} · 节气/天气：{worldLive.worldNow.season} / {worldLive.worldNow.weather}
                </small>
              )}
            </section>

            <section className="paper-card-lite">
              <div className="card-lite-head">
                <h3>近期学业与活动（受宿主独立保护）</h3>
                {nextCandidates.some(({ candidate }) => !candidate.readOnly) && (
                  <button
                    type="button"
                    className="btn btn-ghost btn-small"
                    disabled={snapshot.companion.lightsOut}
                    onClick={() => { void dispatchCmd({ type: 'campus.export' }) }}
                  >
                    {copy.schedule.export}
                  </button>
                )}
              </div>
              {timeline.length === 0 ? (
                <p className="sheet-empty">{copy.schedule.nextEmpty}</p>
              ) : (
                <ul className="clean-timeline">
                  {timeline.map((row) => (
                    <li key={row.key}>
                      <span className="tl-badge">{row.tag}</span>
                      <strong>{row.title}</strong>
                      <time>{row.timeText}</time>
                      {row.focusToken && (
                        <button
                          type="button"
                          className="link-button"
                          onClick={() => {
                            void sendCommand(bridge, snapshot.epoch, { type: 'extension.schedule.focus', viewToken: row.focusToken! })
                              .then((r) => setFocusMessage(r.ok ? '专注草案已放到对话页，翻回去确认即可开始。' : '眼下还不便关联专注。'))
                          }}
                        >
                          排一次专注
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              {focusMessage && <p className="extension-feedback" role="status">{focusMessage}</p>}
              <SettingsIssue code={exportError} />
            </section>

            <ExtensionUpdates snapshot={snapshot} bridge={bridge} excludeBindingIds={claimedBindings} />
            <ExtensionInteractions snapshot={snapshot} bridge={bridge} excludeBindingIds={claimedBindings} />
            <ExtensionRecords snapshot={snapshot} excludeBindingIds={claimedBindings} />
          </div>
        ) : (
          <div className="chronicle-gazetteer">
            <section className="paper-card-lite">
              <div className="card-lite-head">
                <h3>离线间章（单次零模型结算）</h3>
                <span className="tl-badge">无追补伪造</span>
              </div>
              {!chronicle || chronicle.interludes.length === 0 ? (
                <p className="sheet-empty">还没有离线跨日留白间章。</p>
              ) : (
                chronicle.interludes.map((interlude) => (
                  <article key={interlude.id} className="interlude-entry">
                    <div className="card-lite-head">
                      <strong>
                        {dayKeyLabel(interlude.fromDayKey)} 至 {dayKeyLabel(interlude.untilDayKey)}
                      </strong>
                      <span className="tl-badge">{interlude.quiet ? '○ 留白' : `✦ ${interlude.entries.length} 条记事`}</span>
                    </div>
                    {interlude.quiet || interlude.entries.length === 0 ? (
                      <p>这段离开的时间里，小城安静地过了几天，没有强行补写的剧情。</p>
                    ) : (
                      <ul className="dossier-history-list">
                        {interlude.entries.map((entry) => (
                          <li key={entry.id}>
                            第 {entry.dayOfBook} 页 · {entry.placeLabel}：{entry.summary}
                          </li>
                        ))}
                      </ul>
                    )}
                  </article>
                ))
              )}
            </section>

            <section className="paper-card-lite">
              <div className="card-lite-head">
                <h3>结识的人物（四维跨界档）</h3>
                <small>按真实接触记录生长，不设好感度数值条</small>
              </div>
              {!chronicle || chronicle.residents.length === 0 ? (
                <p className="sheet-empty">还没有记下新的居民相遇。</p>
              ) : (
                <div className="people-cards-grid">
                  {chronicle.residents.map((resident) => (
                    <article key={resident.actorId} className="person-dossier">
                      <header>
                        <strong>❖ {resident.currentAppellation}</strong>
                        <span>{resident.canBorrowTerminal ? '可借用终端' : '仅书内相遇'}</span>
                      </header>
                      <small className="dossier-since">
                        {resident.firstMetDay !== null
                          ? `初遇于第 ${resident.firstMetDay} 页${resident.firstMetAppellation && resident.firstMetAppellation !== resident.currentAppellation ? `（当时记作「${resident.firstMetAppellation}」）` : ''}`
                          : '尚未正式结识'}
                      </small>
                      <dl className="facet-mini-list">
                        <div>
                          <dt>谁</dt>
                          <dd>{resident.whoFacet}</dd>
                        </div>
                        <div>
                          <dt>常去处</dt>
                          <dd>{resident.familiarPlacesFacet.join('、') || '—'}</dd>
                        </div>
                        <div>
                          <dt>近期痕迹</dt>
                          <dd>{resident.recentTraceFacet}</dd>
                        </div>
                        <div>
                          <dt>共同经过</dt>
                          <dd>
                            {resident.sharedHistoryFacet.length > 0
                              ? resident.sharedHistoryFacet.slice(-2).map((h) => `第${h.dayOfBook}页：${h.summary}`).join('；')
                              : '暂无共同见闻'}
                          </dd>
                        </div>
                      </dl>
                      {resident.canBorrowTerminal && onSelectResidentSeat && (
                        <button
                          type="button"
                          className="link-dot-btn"
                          onClick={() => onSelectResidentSeat(resident.actorId)}
                        >
                          切换到{resident.currentAppellation}的隔离借用窗口 ›
                        </button>
                      )}
                    </article>
                  ))}
                </div>
              )}
            </section>

            <section className="paper-card-lite">
              <div className="card-lite-head">
                <h3>旧物标本夹（按版本留痕）</h3>
                <small>{chronicle?.specimens.length ?? 0} 件已见物证</small>
              </div>
              {!chronicle || chronicle.specimens.length === 0 ? (
                <p className="sheet-empty">还没有收进标本夹的旧物。</p>
              ) : (
                <div className="specimen-grid">
                  {chronicle.specimens.map((spec) => (
                    <div key={spec.entityId} className="specimen-item">
                      <div>
                        <strong>{spec.label}（v{spec.currentRevision}）</strong>
                        <small>
                          初得于第 {spec.acquiredDay} 页 · {spec.placeLabel}
                        </small>
                        <div className="specimen-rev-actions">
                          {spec.revisions.map((rev) => (
                            <button
                              key={rev.revision}
                              type="button"
                              className="link-dot-btn"
                              onClick={() => onOpenLightbox?.({
                                purpose: 'inspect_original',
                                slotId: `specimen:${spec.entityId}:v${rev.revision}`,
                                entityId: spec.entityId,
                                stateRevision: rev.revision,
                                artifactVariant: rev.variant,
                                labelAtPage: rev.label,
                                pageDay: rev.dayOfBook,
                                ...(rev.note ? { caption: rev.note } : {}),
                              })}
                            >
                              看 v{rev.revision}（第 {rev.dayOfBook} 页）
                            </button>
                          ))}
                          {onJumpToDay && (
                            <button
                              type="button"
                              className="link-dot-btn"
                              onClick={() => onJumpToDay(spec.acquiredDay)}
                            >
                              翻回第 {spec.acquiredDay} 页 ›
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>
        )}
      </div>
    </section>
  )
}

const UTC8 = 8 * 3600_000
const whenOf = (candidate: CandidateView) => candidate.kind === 'event' ? candidate.eventStartIso ?? candidate.deadlineIso : candidate.deadlineIso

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

export { fill }
