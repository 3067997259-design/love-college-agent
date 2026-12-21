import React, { useState } from 'react'
import type {
  AppSnapshot,
  BreakHandoffSlipView,
  HumanDelegationPromptView,
} from '../../../shared'
import type { CommandBody } from './command'
import { formatRemaining } from './format'
import { useCountdown } from './useCountdown'

/**
 * Cross-map in-situ Pomodoro pocket-watch control (red-green color-weakness quadruple-coded):
 * - Focus arc: solid continuous stroke + `◉` double-ring running glyph
 * - Break arc: dashed `8 5` stroke + teacup `☕` glyph
 * - Idle: hollow ring `○`
 */
export function PocketWatchControl({
  snapshot,
  onCommand,
}: {
  snapshot: AppSnapshot
  onCommand: (body: CommandBody) => void
}): React.JSX.Element {
  const { pomodoro, companion, worldLive } = snapshot
  const remaining = useCountdown(snapshot)
  const quiet = companion.mode === 'quiet'
  const isFocus = pomodoro.phase === 'focus' && pomodoro.status !== 'idle'
  const isBreak = (pomodoro.phase === 'short-break' || pomodoro.phase === 'long-break') && pomodoro.status !== 'idle'
  const placeLabel = worldLive?.taozi.placeLabel ?? (companion.locationId === 'room' ? '书房' : companion.locationId)
  const plan = pomodoro.plan

  const radius = 11
  const circumference = 2 * Math.PI * radius
  const ratio = pomodoro.phaseDurationMs > 0
    ? Math.max(0, Math.min(1, 1 - remaining / pomodoro.phaseDurationMs))
    : 0
  const dashOffset = circumference * (1 - ratio)

  if (!isFocus && !isBreak) {
    const canStart = plan?.status === 'confirmed' && pomodoro.status === 'idle' && pomodoro.focusIndex < pomodoro.plannedCount
    return (
      <div className="pocket-watch-cluster" aria-label="随身番茄节律与陪伴姿态">
        <button
          type="button"
          className="quiet-posture-pill"
          data-quiet={quiet || undefined}
          disabled={companion.lightsOut}
          onClick={() => onCommand({ type: 'mode.set', mode: quiet ? 'rest' : 'quiet' })}
          title="跨全地图生效的共处姿态"
        >
          {quiet ? '○ 安静陪读' : '◉ 常伴'}
        </button>

        {canStart && plan && (
          <button
            type="button"
            className="watch-start-btn"
            disabled={companion.lightsOut}
            onClick={() => onCommand({ type: 'pomodoro.start', planId: plan.id })}
            title={`在${placeLabel}原地开始专注（不会把她瞬移回书房）`}
          >
            <svg className="watch-svg" viewBox="0 0 28 28" aria-hidden>
              <circle cx="14" cy="15" r="10.5" fill="none" stroke="currentColor" strokeWidth="1.6" />
              <path d="M11 2.5h6M14 2.5v2M14 15V9.5M14 15l4 2.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            </svg>
            <span>{pomodoro.focusIndex === 0 ? '在地专注' : `第 ${pomodoro.focusIndex + 1} 个`}</span>
          </button>
        )}
      </div>
    )
  }

  return (
    <div className="pocket-watch-active" data-phase={isFocus ? 'focus' : 'break'} data-status={pomodoro.status}>
      <svg className="watch-arc-svg" viewBox="0 0 28 28" aria-hidden>
        <circle cx="14" cy="14" r={radius} fill="none" stroke="color-mix(in oklab, var(--pencil) 42%, transparent)" strokeWidth="2.2" />
        <circle
          cx="14"
          cy="14"
          r={radius}
          fill="none"
          stroke={isFocus ? 'var(--navy, #2e3350)' : 'var(--ink-her, #5c3a2e)'}
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeDasharray={isFocus ? `${circumference}` : '8 5'}
          strokeDashoffset={isFocus ? dashOffset : 0}
          transform="rotate(-90 14 14)"
        />
      </svg>

      <span className="watch-time-label">
        <strong>{isFocus ? `◉ ${placeLabel}专注` : '☕ 茶歇'}</strong>
        <em>{formatRemaining(remaining)}</em>
      </span>

      {isFocus && pomodoro.status === 'running' && (
        <button type="button" className="watch-step-btn" onClick={() => onCommand({ type: 'pomodoro.pause' })}>
          暂停
        </button>
      )}
      {pomodoro.status === 'paused' && (
        <button type="button" className="watch-step-btn" disabled={companion.lightsOut} onClick={() => onCommand({ type: 'pomodoro.resume' })}>
          继续
        </button>
      )}
      {isFocus && snapshot.windows?.mode === 'book' && (
        <button
          type="button"
          className="watch-mini-btn"
          onClick={() => onCommand({ type: 'window.mini' })}
          title="收成桌面角落的小窗，计时照走"
        >
          小纸片 ↗
        </button>
      )}
    </div>
  )
}

/**
 * Break handoff slip slid across the gutter when Pomodoro moves into break.
 * Explicitly supports calm `quiet: true` blank state when nothing occurred.
 */
export function BreakHandoffSlip({
  slip,
  placeLabel,
  onStartNext,
  onDismiss,
}: {
  slip: BreakHandoffSlipView
  placeLabel: string
  onStartNext?: () => void
  onDismiss: () => void
}): React.JSX.Element | null {
  if (slip.dismissed) return null
  return (
    <section className="break-handoff-slip" role="status" aria-label="茶歇跨缝便笺">
      <span className="slip-folded-ear" aria-hidden />
      <header className="handoff-slip-head">
        <strong>☕ 休息一会儿（来自{placeLabel}的茶歇便笺）</strong>
        <span>第 {slip.focusIndex} 段专注结束</span>
      </header>
      <div className="handoff-slip-rows">
        {slip.quiet || slip.items.length === 0 ? (
          <p className="handoff-world-line">○ 刚才这段时间书里和外面都很安静，没有打扰你的急事。</p>
        ) : (
          slip.items.map((item) => (
            <p key={item.id} className={item.kind === 'work_checkpoint' ? 'handoff-work-line' : 'handoff-world-line'}>
              {item.kind === 'work_checkpoint' ? '✓ ' : '🍃 '}
              {item.placeLabel ? `[${item.placeLabel}] ` : ''}
              {item.summary}
            </p>
          ))
        )}
      </div>
      <div className="handoff-slip-actions">
        {onStartNext && (
          <button type="button" className="btn-paper-primary" onClick={onStartNext}>
            开始下一段专注
          </button>
        )}
        <button type="button" className="btn-paper-ghost" onClick={onDismiss}>
          收好便笺
        </button>
      </div>
    </section>
  )
}

/**
 * Six-bound explicit Human Delegation confirmation card (replaces brittle regex triggers).
 * Surfaced whenever a turn carries third-party content, resident letters, or seat boundary changes.
 */
export function HumanDelegationCard({
  prompt,
  onConfirm,
  onChatOnly,
}: {
  prompt: HumanDelegationPromptView
  onConfirm: (promptId: string) => void
  onChatOnly: (promptId: string) => void
}): React.JSX.Element {
  const [expanded, setExpanded] = useState(false)
  const reasonText = {
    third_party_source: '当前回合读入了第三方资料或外部内容',
    resident_relay: '当前回合包含居民转述或来信内容',
    seat_transition: '当前处于对话席位切换边界',
    mixed_context: '当前回合混入了外部资料与工作指令',
  }[prompt.reason]

  return (
    <section className="human-approval-card" role="dialog" aria-label="人工交办确认">
      <div className="human-approval-top">
        <div className="human-approval-main">
          <span className="shield-tag">🛡 人工交办确认</span>
          <div>
            <p>{prompt.summary}</p>
            <small>{reasonText}；确认后仅签发单次六边界委托，绝不自动放行。</small>
          </div>
        </div>
        <div className="human-approval-btns">
          <button type="button" className="bounds-toggle-link" aria-expanded={expanded} onClick={() => setExpanded((v) => !v)}>
            {expanded ? '收起六边界 ▴' : '查看六边界 ▾'}
          </button>
          <button type="button" className="btn-paper-primary" onClick={() => onConfirm(prompt.promptId)}>
            ✓ 确认交办
          </button>
          <button type="button" className="btn-paper-ghost" onClick={() => onChatOnly(prompt.promptId)}>
            仅聊天不执行
          </button>
        </div>
      </div>

      {expanded && (
        <dl className="six-bounds-drawer">
          <div>
            <dt>1. 请求人</dt>
            <dd>你（user · 本人显式确认）</dd>
          </div>
          <div>
            <dt>2. 执行者</dt>
            <dd>{prompt.proposedBoundary.executorId === 'taozi' ? '桃子（仅主陪伴者可执行）' : prompt.proposedBoundary.executorId}</dd>
          </div>
          <div>
            <dt>3. 项目根目录</dt>
            <dd><code>{prompt.proposedBoundary.projectRootLabel}</code></dd>
          </div>
          <div>
            <dt>4. 允许动作</dt>
            <dd>{prompt.proposedBoundary.allowedActions.join('、')}</dd>
          </div>
          <div>
            <dt>5. 审批要求</dt>
            <dd>{prompt.proposedBoundary.approvalMode === 'per_risky_action' ? '每个风险命令逐次询问' : '遵循项目信任边界'}</dd>
          </div>
          <div>
            <dt>6. 有效期</dt>
            <dd>单次有效（{Math.max(1, Math.round((prompt.expiresAtMs - prompt.createdAtMs) / 60_000))} 分钟内，停止/重启即失效）</dd>
          </div>
        </dl>
      )}
    </section>
  )
}
