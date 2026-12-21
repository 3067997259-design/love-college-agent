import { useEffect, useRef, useState } from 'react'
import type {
  ActivityView,
  AppBridge,
  AppSnapshot,
  BookPageView,
  CandidateView,
  CitedArtifactRef,
  DeliveryView,
  GeneratedGiftView,
  MessageView,
  ModelFailureView,
  PomodoroPlanView,
  QuillView,
  TaskView,
} from '../../../shared'
import { ActivityFold, CandidateCard, DeliveryCard, GiftCard, MadeGiftCard, PlanCard, RestoreCard, TaskCard } from './cards'
import type { ProofSlipData } from './ProofSlipDrawer'
import { sourceText } from './life/text'
import book from '../voice/book.zh.json'
import slash from '../voice/slash.zh.json'
import { QuoteChip, type Quote } from './history/OldPage'
import { sendCommand, type CommandBody } from './command'
import { civilFromDays, formatClock, formatIso } from './format'
import { FileIntake } from '../tools/FileIntake'
import { QuestionControls } from './QuestionControls'
import { InlineErrorCard } from '../design/InlineErrorCard'
import { FailureDetails } from './FailureDetails'
import failureWords from '../voice/failure.zh.json'
import { quoteOnPage } from './history/quote'
import { ApprovalMessage, MsgText, useMarkdown } from './MessageText'
import { MessageRow } from './MessageMenu'
import { ActionToast } from './ActionToast'
import { RecontinueArchive } from './RecontinueArchive'
import { Starters } from './Starters'
import { ProjectChip } from './ProjectChip'
import { ContinuousWorks } from './ContinuousWorks'
import { CalendarJumpPopover } from './sheets/ScheduleChronicle'
import { useScopedDrafts } from './useScopedDrafts'
import { BreakHandoffSlip, HumanDelegationCard, PocketWatchControl } from './WorldRhythm'

type Item =
  | { kind: 'message'; at: number; id: string; view: MessageView }
  | { kind: 'candidate'; at: number; id: string; view: CandidateView }
  | { kind: 'delivery'; at: number; id: string; view: DeliveryView }
  | { kind: 'plan'; at: number; id: string; view: PomodoroPlanView }
  | { kind: 'gift'; at: number; id: string; view: QuillView }
  | { kind: 'made'; at: number; id: string; view: GeneratedGiftView }
  | { kind: 'task'; at: number; id: string }
  | { kind: 'activities'; at: number; id: string; view: readonly ActivityView[] }

const givenGifts = (snapshot: AppSnapshot) =>
  (snapshot.gifts?.items ?? []).filter((gift) => gift.status === 'given' && gift.givenAtMs !== null)

function useEnteringIds(snapshot: AppSnapshot): Set<string> {
  const seen = useRef<{ epoch: string; ids: Set<string> } | null>(null)
  const ids = [
    ...snapshot.candidates.map((c) => c.id),
    ...snapshot.deliveries.map((d) => d.id),
    ...(snapshot.pomodoro.plan ? [snapshot.pomodoro.plan.id] : []),
    ...(snapshot.pomodoro.proposal ? [snapshot.pomodoro.proposal.id] : []),
    ...(snapshot.quill?.state === 'given' ? [snapshot.quill.id] : []),
    ...givenGifts(snapshot).map((gift) => gift.id),
  ]
  if (!seen.current || seen.current.epoch !== snapshot.epoch) {
    seen.current = { epoch: snapshot.epoch, ids: new Set(ids) }
    return new Set()
  }
  const fresh = new Set(ids.filter((id) => !seen.current!.ids.has(id)))
  for (const id of fresh) seen.current.ids.add(id)
  return fresh
}

export function RightPage({
  snapshot,
  bridge,
  hidden = false,
  wideLeaf = false,
  onToggleWideLeaf,
  onOpenShelf,
  onOpenPlugins,
  onTurnBack,
  onJumpToWorldDay,
  viewingBookPage = null,
  onReturnToLivePage,
  incomingCitation = null,
  onConsumeCitation,
  quote = null,
  onClearQuote,
  onRestoreQuote,
  onFilePassed,
  onOpenProofSlip,
}: {
  snapshot: AppSnapshot
  bridge: AppBridge
  hidden?: boolean
  wideLeaf?: boolean
  onToggleWideLeaf?: () => void
  onOpenShelf?: () => void
  onOpenPlugins?: () => void
  onTurnBack?: () => void
  onJumpToWorldDay?: (dayOfBook: number) => void
  viewingBookPage?: BookPageView | null
  onReturnToLivePage?: () => void
  incomingCitation?: CitedArtifactRef | null
  onConsumeCitation?: () => void
  quote?: Quote | null
  onClearQuote?: () => void
  onRestoreQuote?: (quote: Quote) => void
  onFilePassed?: (fileName: string) => void
  onOpenProofSlip?: (slip: ProofSlipData) => void
}) {
  const { messages, candidates, deliveries, task, activities, pomodoro, privacy, quill, backup, worldLive } = snapshot
  void onOpenPlugins
  const recall = snapshot.history?.recall
  const herName = snapshot.onboarding?.characterName ?? '桃子'
  const restoreReceipt = backup && (backup.status === 'restored' || (backup.status === 'failed' && backup.error?.code === 'restore-failed')) ? backup : null
  const entering = useEnteringIds(snapshot)
  const streamRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)

  const [calOpen, setCalOpen] = useState(false)
  const [hostTrayOpen, setHostTrayOpen] = useState(false)
  const [channelMenuOpen, setChannelMenuOpen] = useState(false)
  const channelMenuRef = useRef<HTMLDivElement>(null)
  const channelTriggerRef = useRef<HTMLButtonElement>(null)

  // Five-tuple isolated composer draft & citation state (fixes U2 & U3)
  const seat = worldLive?.terminalSeat
  const isBorrowedSeat = Boolean(seat && !seat.isHostCompanion)
  const scoped = useScopedDrafts(
    {
      bookId: worldLive?.worldNow.worldId ?? 'local',
      branchId: worldLive?.worldNow.branchId ?? 'main',
      seatActorId: seat?.seatActorId ?? 'taozi',
      borrowSessionId: seat?.borrowSessionId ?? 'host',
      channelId: seat?.activeChannelId ?? 'private',
      addressVersion: seat?.addressVersion ?? 1,
    },
    seat?.seatActorLabel ?? herName,
    snapshot.recontinue?.completed?.draft ?? '',
  )

  useEffect(() => {
    setCalOpen(false)
    setHostTrayOpen(false)
    setChannelMenuOpen(false)
    setSlashHidden(true)
  }, [seat?.seatActorId, seat?.borrowSessionId, seat?.activeChannelId])

  useEffect(() => {
    if (!channelMenuOpen) return
    const onPointerDown = (ev: PointerEvent) => {
      if (channelMenuRef.current && !channelMenuRef.current.contains(ev.target as Node)) {
        setChannelMenuOpen(false)
      }
    }
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.stopPropagation()
        setChannelMenuOpen(false)
        channelTriggerRef.current?.focus()
      }
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [channelMenuOpen])

  useEffect(() => {
    const el = inputRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(156, Math.max(36, el.scrollHeight))}px`
  }, [scoped.text])

  useEffect(() => {
    if (!incomingCitation) return
    scoped.addQuote(incomingCitation)
    onConsumeCitation?.()
    inputRef.current?.focus()
  }, [incomingCitation, scoped, onConsumeCitation])

  const continued = useRef(snapshot.recontinue?.completed?.operationId)
  const [receipt, setReceipt] = useState<{ operationId: string; draft: string } | null>(null)
  const [archiveOpen, setArchiveOpen] = useState(false)
  const continuing = snapshot.recontinue?.phase === 'committing' || snapshot.recontinue?.phase === 'previewing'

  useEffect(() => {
    const result = snapshot.recontinue?.completed
    if (!result || continued.current === result.operationId) return
    continued.current = result.operationId
    scoped.setText(scoped.text.trim() ? `${scoped.text}\n\n${result.draft}` : result.draft)
    setReceipt({ operationId: result.operationId, draft: result.draft })
  }, [snapshot.recontinue?.completed, scoped])

  const [sending, setSending] = useState(false)
  const [commandError, setCommandError] = useState<{ code: string; summary: string } | null>(null)
  const [slashIndex, setSlashIndex] = useState(0)
  const [slashHidden, setSlashHidden] = useState(false)
  const composerState = useRef({ draft: scoped.text, quote, epoch: snapshot.epoch })
  composerState.current = { draft: scoped.text, quote, epoch: snapshot.epoch }
  const restoring = useRef(false)

  async function restoreRequest(source: MessageView, failure: ModelFailureView) {
    if (scoped.text.trim() || quote || restoring.current) {
      setCommandError({ code: 'invalid-command', summary: failureWords.draftExists })
      return
    }
    restoring.current = true
    const epoch = snapshot.epoch
    try {
      let restored: Quote | null = null
      if (failure.sourceRecallAnchor) {
        if (!bridge.readSession || !onRestoreQuote) throw new Error('RECALL_UNAVAILABLE')
        const anchor = failure.sourceRecallAnchor
        const page = await bridge.readSession(anchor.sessionId)
        const text = page.messages.find((message) => message.id === anchor.messageId)?.text.slice(anchor.start, anchor.end) ?? ''
        restored = text.trim() && anchor.start >= 0 && anchor.end > anchor.start ? quoteOnPage({ anchor, text, dayKey: page.dayKey }, page) : null
        if (!restored) throw new Error('RECALL_UNAVAILABLE')
      }
      if (composerState.current.epoch !== epoch) return
      if (composerState.current.draft.trim() || composerState.current.quote) {
        setCommandError({ code: 'invalid-command', summary: failureWords.draftExists })
        return
      }
      if (restored) onRestoreQuote?.(restored)
      setCommandError(null)
      scoped.setText(source.text)
      inputRef.current?.focus()
    } catch {
      setCommandError({ code: 'unavailable', summary: failureWords.recallUnavailable })
    } finally {
      restoring.current = false
    }
  }

  const lastUserIndex = messages.findLastIndex((m) => m.role === 'user')
  const reply = lastUserIndex >= 0 ? messages[lastUserIndex + 1] : undefined
  const lastUserAt = (reply?.role === 'assistant' ? reply : messages[lastUserIndex])?.createdAtMs ?? 0
  const pastTurns = new Map<string, ActivityView[]>()
  for (const activity of activities) {
    if (activity.taskId !== task?.id) {
      pastTurns.set(activity.taskId, [...(pastTurns.get(activity.taskId) ?? []), activity])
    }
  }
  const asking = snapshot.question?.status === 'waiting' ? snapshot.question.id : null
  const items: Item[] = [
    ...messages.filter((view) => view.id !== asking).map((view) => ({ kind: 'message' as const, at: view.createdAtMs, id: view.id, view })),
    ...[...pastTurns].map(([taskId, view]) => ({ kind: 'activities' as const, at: Math.min(...view.map((a) => a.startedAtMs ?? Number.MAX_SAFE_INTEGER)), id: 'activities:' + taskId, view })),
    ...candidates.filter((c) => c.status !== 'ignored').map((view) => ({ kind: 'candidate' as const, at: view.createdAtMs, id: view.id, view })),
    ...deliveries.map((view) => ({ kind: 'delivery' as const, at: view.createdAtMs, id: view.id, view })),
    ...(pomodoro.plan ? [{ kind: 'plan' as const, at: pomodoro.plan.createdAtMs, id: pomodoro.plan.id, view: pomodoro.plan }] : []),
    ...(pomodoro.proposal ? [{ kind: 'plan' as const, at: pomodoro.proposal.createdAtMs, id: pomodoro.proposal.id, view: pomodoro.proposal }] : []),
    ...(quill?.state === 'given' && quill.givenAtMs !== null ? [{ kind: 'gift' as const, at: quill.givenAtMs, id: quill.id, view: quill }] : []),
    ...givenGifts(snapshot).map((view) => ({ kind: 'made' as const, at: view.givenAtMs!, id: view.id, view })),
    ...(task ? [{ kind: 'task' as const, at: taskAt(task, activities, lastUserAt), id: task.id }] : []),
  ].sort((a, b) => a.at - b.at)

  // Frame-synced instant scroll during streaming (eliminates smooth-scroll jitter)
  const pinned = useRef(true)
  const dragging = useRef(false)
  const atBottom = (el: HTMLElement) => el.scrollHeight - el.scrollTop - el.clientHeight < 80
  const streamEvents = {
    onScroll: () => {
      const el = streamRef.current
      if (!el) return
      if (dragging.current) pinned.current = atBottom(el)
      else if (atBottom(el)) pinned.current = true
    },
    onWheel: (event: React.WheelEvent) => { if (event.deltaY < 0) pinned.current = false },
    onKeyDown: (event: React.KeyboardEvent) => { if (event.key === 'PageUp' || event.key === 'ArrowUp' || event.key === 'Home') pinned.current = false },
    onPointerDown: (event: React.PointerEvent<HTMLDivElement>) => { if (event.nativeEvent.offsetX > event.currentTarget.clientWidth) dragging.current = true },
    onPointerUp: () => { dragging.current = false },
  }
  const dockKey = [snapshot.question?.id, snapshot.question?.status].join(':')
  const isStreaming = messages.at(-1)?.status === 'streaming'
  useEffect(() => {
    const el = streamRef.current
    if (el && pinned.current) {
      el.scrollTo({ top: el.scrollHeight, behavior: isStreaming ? 'instant' : 'smooth' })
    }
  }, [items.length, messages.at(-1)?.text, restoreReceipt?.status, dockKey, isStreaming])

  async function dispatch(body: CommandBody) {
    const result = await sendCommand(bridge, snapshot.epoch, body)
    const isMessage = body.type === 'message.send' || body.type === 'message.send.scoped'
    if (result.ok) {
      setCommandError(null)
    } else {
      setCommandError({
        code: result.code,
        summary: result.code === 'disconnected'
          ? (isMessage ? '连接暂时中断，文字已保留。' : '连接暂时中断，请稍后重试。')
          : isMessage && result.code === 'not-configured'
            ? '聊天模型还没接上，你写的字还在。'
            : result.code === 'stale-epoch'
              ? '对话席位或频道刚变化，请核对收件人后再发，草稿已保留。'
              : '没办成，草稿与状态均已保留，稍后再试。',
      })
    }
    return result.ok
  }

  async function sendStarter(text: string) {
    if (sending) return false
    setSending(true)
    pinned.current = true
    try {
      const ok = await dispatch({ type: 'message.send', text })
      if (!ok) {
        scoped.setText(scoped.text.includes(text) ? scoped.text : scoped.text.trim() ? `${scoped.text}\n\n${text}` : text)
        inputRef.current?.focus()
      } else if (scoped.text === text) {
        scoped.clearCurrent()
      }
      return ok
    } finally {
      setSending(false)
    }
  }

  async function send() {
    const text = scoped.text.trim()
    if (!text || sending) return
    if (scoped.needsRecipientConfirm) {
      scoped.acknowledgeDrift()
      return
    }
    setSending(true)
    pinned.current = true
    try {
      let body: CommandBody
      if (quote) {
        body = { type: 'history.recall', anchor: quote.anchor, question: text }
      } else if (worldLive && (!seat?.isHostCompanion || scoped.quotes.length > 0)) {
        body = {
          type: 'message.send.scoped',
          draftKey: scoped.activeKey,
          expectedAddressVersion: scoped.addressVersion,
          text,
          ...(scoped.quotes.length > 0 ? { quotes: scoped.quotes } : {}),
          ...(seat ? { seatActorId: seat.seatActorId, channelId: seat.activeChannelId } : {}),
        }
      } else {
        body = { type: 'message.send', text }
      }
      if (await dispatch(body)) {
        scoped.clearCurrent()
        if (quote) onClearQuote?.()
      }
    } finally {
      setSending(false)
    }
  }

  const recalling = recall?.status === 'recalling'
  const slashMatches = slash.items.filter((item) => item.value.startsWith(scoped.text))
  const slashOpen = scoped.text.startsWith('/') && !scoped.text.includes('\n') && !slashHidden && slashMatches.length > 0
  const activeSlash = Math.min(slashIndex, Math.max(0, slashMatches.length - 1))
  const chooseSlash = (value: string) => {
    scoped.setText(value)
    setSlashHidden(true)
    setSlashIndex(0)
    inputRef.current?.focus()
  }

  const activeGrant = worldLive?.activeWorkGrant ?? null
  const hostRealityCount = candidates.filter((c) => c.status === 'confirmed').length
    + (snapshot.extensionPorts?.schedules ?? []).reduce((n, s) => n + s.snapshot.items.length, 0)
    + (activeGrant?.status === 'active' ? 1 : 0)
  const canUseWorkspace = seat ? seat.canUseProjectWorkspace : true
  const residentMessages = worldLive?.residentMessages ?? []

  return (
    <section className="page page-right" aria-label="你的页面" hidden={hidden}>
      <header className="page-head">
        <span className="page-head-date pop-anchor">
          <button
            type="button"
            className="link-button"
            aria-expanded={calOpen}
            onClick={() => setCalOpen((v) => !v)}
            title="翻看书册日历与历史页"
          >
            <span className="page-date">{dayTitle(snapshot.clock.nowMs)}</span>
            {worldLive && <em className="page-num-inline">第 {worldLive.worldNow.dayOfBook} 页 ▾</em>}
          </button>
          {onTurnBack && (
            <button type="button" className="link-button turn-back" onClick={onTurnBack}>
              ‹ {book.history.back}
            </button>
          )}
          <CalendarJumpPopover
            open={calOpen}
            days={viewingBookPage?.availableDays ?? worldLive?.availableDays ?? (worldLive ? [{ dayOfBook: worldLive.worldNow.dayOfBook, dayKey: worldLive.worldNow.dayKey, hasVisual: false, isInterlude: false }] : [])}
            currentDay={viewingBookPage?.moment.dayOfBook ?? worldLive?.worldNow.dayOfBook ?? 1}
            onClose={() => setCalOpen(false)}
            onJumpDay={(day) => onJumpToWorldDay?.(day)}
          />
        </span>

        <div className="wb-head-controls">
          <PocketWatchControl snapshot={snapshot} onCommand={(body) => { void dispatch(body) }} />

          {!isBorrowedSeat && (
            <div className="pop-anchor">
              <button
                type="button"
                className="host-tray-btn"
                aria-expanded={hostTrayOpen}
                onClick={() => setHostTrayOpen((v) => !v)}
                title="查看独立于角色对话的真实提醒、学业截止与单次工作授权"
              >
                📌 真实事项 ({hostRealityCount})
              </button>
              {hostTrayOpen && (
                <section className="host-reality-popover" role="dialog" aria-label="宿主真实事项">
                  <header className="host-pop-head">
                    <strong>📌 宿主保护的真实事项</strong>
                    <button type="button" className="btn-paper-ghost" onClick={() => setHostTrayOpen(false)}>合上</button>
                  </header>
                  <small>直连校内信源与本机账本，任何角色台词无权静音或篡改。</small>
                  {candidates.filter((c) => c.status === 'confirmed').length === 0 ? (
                    <p className="sheet-empty">暂无已确认的现实提醒。</p>
                  ) : (
                    candidates.filter((c) => c.status === 'confirmed').slice(0, 6).map((c) => (
                      <div key={c.id} className="paper-card-lite">
                        <strong>{c.title}</strong>
                        <small>{formatIso(c.eventStartIso ?? c.deadlineIso ?? undefined)}</small>
                      </div>
                    ))
                  )}
                  <div className="host-grant-section">
                    <small className="host-grant-kicker">生效中的单次工作委托</small>
                    {!activeGrant ? (
                      <p className="sheet-empty">暂无生效中的跨源单次工作委托。</p>
                    ) : (
                      <div className="paper-card-lite host-grant-card" data-grant-status={activeGrant.status}>
                        <div className="host-grant-top">
                          <strong>
                            {activeGrant.status === 'active'
                              ? '✓ 生效中'
                              : activeGrant.status === 'expired'
                                ? '○ 已到期'
                                : '− 已撤销'}
                            {' · '}受托人：{herName}
                          </strong>
                          {activeGrant.status === 'active' && (
                            <button
                              type="button"
                              className="btn-paper-ghost"
                              onClick={() => { void dispatch({ type: 'work.delegation.revoke', grantId: activeGrant.grantId }) }}
                            >
                              立即撤销
                            </button>
                          )}
                        </div>
                        <small>
                          目录：<code>{activeGrant.boundary.projectRootLabel}</code> ｜ 动作：{activeGrant.boundary.allowedActions.join('、')}
                        </small>
                      </div>
                    )}
                  </div>
                </section>
              )}
            </div>
          )}

          {onToggleWideLeaf && (
            <button
              type="button"
              className="foldout-toggle-btn"
              data-wide={wideLeaf || undefined}
              onClick={onToggleWideLeaf}
              title={wideLeaf ? '恢复标准书页宽度' : '向右摊宽页面，方便看代码和表格'}
            >
              {wideLeaf ? '收窄' : '↔ 加宽'}
            </button>
          )}
        </div>
      </header>

      <div className="stream" ref={streamRef} {...streamEvents}>
        {snapshot.degraded?.active && (
          <p className="msg msg-narrator degraded-note" role="status">
            她刚读了外部原文：为安全起见，这一轮改文件或运行命令前都会先问过你。
          </p>
        )}

        {worldLive?.breakHandoffSlip && !worldLive.breakHandoffSlip.dismissed && (
          <BreakHandoffSlip
            slip={worldLive.breakHandoffSlip}
            placeLabel={worldLive.taozi.placeLabel}
            onStartNext={
              pomodoro.plan && pomodoro.status === 'idle'
                ? () => { void dispatch({ type: 'pomodoro.start', planId: pomodoro.plan!.id }) }
                : undefined
            }
            onDismiss={() => {
              void dispatch({ type: 'world.break_slip.dismiss', slipId: worldLive.breakHandoffSlip!.id })
            }}
          />
        )}

        {seat && !seat.isHostCompanion && (
          <div className="isolated-guest-sheet-head" role="status">
            <div>
              <strong>❖ {seat.seatActorLabel}的临时借用窗口</strong>
              <div>{seat.borrowedNote ?? '桃子的私聊、项目工作区与权限均已隔离隐藏。'}</div>
            </div>
            <button
              type="button"
              className="btn-paper-ghost"
              onClick={() => { void dispatch({ type: 'world.seat.return_host' }) }}
            >
              切回{herName}
            </button>
          </div>
        )}

        {viewingBookPage && (
          <div className="scoped-drift-banner" role="status">
            <span>📖 左页正在回看第 {viewingBookPage.moment.dayOfBook} 页（{viewingBookPage.placeLabel}）；此处对话仍发往此刻实况。</span>
            {onReturnToLivePage && (
              <button type="button" className="btn-paper-ghost" onClick={onReturnToLivePage}>
                回到今天 ›
              </button>
            )}
          </div>
        )}

        {isBorrowedSeat ? (
          residentMessages.length === 0 ? (
            <p className="msg msg-narrator borrowed-empty-note" role="status">
              空白的跨墙暂聊页：写下的话只留在这一次借用会话中，离席即封存。
            </p>
          ) : (
            residentMessages.map((rmsg) => (
              <div
                key={rmsg.id}
                className={`msg ${rmsg.role === 'user' ? 'msg-user' : 'msg-assistant'} resident-isolated-msg`}
                data-resident-role={rmsg.role}
              >
                {rmsg.role === 'resident' && (
                  <span className="resident-speaker-badge">❖ {rmsg.speakerLabel}</span>
                )}
                {rmsg.quotes && rmsg.quotes.length > 0 && (
                  <div className="resident-msg-quotes">
                    {rmsg.quotes.map((q) => (
                      <small key={q.refId}>引用：第 {q.pageDay} 页 · {q.labelAtCitation} (v{q.stateRevision})</small>
                    ))}
                  </div>
                )}
                <span>{rmsg.text}</span>
                <time className="msg-time">{formatClock(rmsg.atMs)}</time>
              </div>
            ))
          )
        ) : (
          <>
            {items.map((item) => {
              switch (item.kind) {
                case 'message': {
                  const failure = item.view.failure
                  if (!failure) {
                    const candidate = snapshot.recontinue?.candidates?.[item.id]
                    const retryTarget = snapshot.recontinue?.retryTargets?.[item.id]
                    const blocked = continuing || !!scoped.text.trim() || !!quote || snapshot.session?.rolloverPending ? '请先处理输入框中的草稿或引用' : undefined
                    return (
                      <MessageRow
                        key={item.id}
                        view={item.view}
                        candidate={candidate}
                        retryTarget={retryTarget}
                        disabledHint={blocked}
                        onRecontinue={
                          snapshot.recontinue
                            ? () => {
                                void dispatch({
                                  type: 'recontinue.preview',
                                  sessionId: snapshot.scope.sessionId,
                                  messageId: item.id,
                                  revision: snapshot.recontinue!.revision,
                                })
                              }
                            : undefined
                        }
                        onRetry={
                          retryTarget
                            ? () => {
                                void dispatch({
                                  type: 'recontinue.preview',
                                  sessionId: snapshot.scope.sessionId,
                                  messageId: retryTarget,
                                  revision: snapshot.recontinue!.revision,
                                })
                              }
                            : undefined
                        }
                        onFeedback={(verdict) => { void dispatch({ type: 'reply.feedback', messageId: item.id, verdict }) }}
                      >
                        <Message view={item.view} herName={herName} />
                      </MessageRow>
                    )
                  }
                  const source = failure.sourceMessageId ? messages.find((message) => message.role === 'user' && message.id === failure.sourceMessageId) : undefined
                  const canRetry = !!source && ['connection-failed', 'upstream-busy'].includes(failure.code) && snapshot.recontinue?.candidates?.[source.id]?.available === true
                  return (
                    <div key={item.id} className="narration">
                      <Message view={item.view} herName={herName} />
                      <FailureDetails
                        failure={failure}
                        bridge={bridge}
                        onDraft={source ? () => { void restoreRequest(source, failure) } : undefined}
                        onRetry={canRetry && source ? () => { void dispatch({ type: 'message.retry', messageId: source.id }) } : undefined}
                      />
                    </div>
                  )
                }
                case 'task': return task && <TaskCard key={item.id} task={task} activities={activities} onOpenProofSlip={onOpenProofSlip} />
                case 'activities': return <ActivityFold key={item.id} activities={item.view} onOpenProofSlip={onOpenProofSlip} />
                case 'candidate': return (
                  <CandidateCard
                    key={`${item.id}:${item.view.revision ?? 0}`}
                    view={item.view}
                    bridge={bridge}
                    entering={entering.has(item.id)}
                    onReveal={() => { void dispatch({ type: 'context.reveal', source: 'mail', ref: item.view.evidenceRef }) }}
                    onCommand={(type, candidateId, expectedRevision, plannedCompletionIso) => {
                      void dispatch(type === 'candidate.confirm' ? { type, candidateId, expectedRevision, plannedCompletionIso } : { type, candidateId, expectedRevision })
                    }}
                  />
                )
                case 'delivery': return (
                  <DeliveryCard
                    key={item.id}
                    view={item.view}
                    entering={entering.has(item.id)}
                    onOpen={(artifactId) => { void dispatch({ type: 'artifact.open', artifactId }) }}
                  />
                )
                case 'gift': return <GiftCard key={item.id} entering={entering.has(item.id)} />
                case 'made': return (
                  <MadeGiftCard
                    key={item.id}
                    gift={item.view}
                    from={sourceText(snapshot, item.view.sourceMemoryId)}
                    entering={entering.has(item.id)}
                    onShelf={onOpenShelf}
                  />
                )
                case 'plan': return (
                  <PlanCard
                    key={item.id}
                    plan={item.view}
                    pomodoro={pomodoro}
                    entering={entering.has(item.id)}
                    onConfirm={() => { void dispatch({ type: 'pomodoro.confirm', planId: item.id }) }}
                    onDismiss={() => { void dispatch({ type: 'pomodoro.discard', planId: item.id }) }}
                  />
                )
              }
            })}
            {restoreReceipt && <RestoreCard view={restoreReceipt} onDone={() => { void dispatch({ type: 'backup.cancel' }) }} />}
            {recalling && <p className="msg msg-narrator recall-line" role="status">{book.history.recalling.replace('{name}', herName)}</p>}
          </>
        )}
      </div>

      <div className="dock">
        {!isBorrowedSeat && worldLive?.pendingDelegation && (
          <HumanDelegationCard
            prompt={worldLive.pendingDelegation}
            onConfirm={(promptId) => { void dispatch({ type: 'work.delegation.confirm', promptId }) }}
            onChatOnly={(promptId) => { void dispatch({ type: 'work.delegation.chat_only', promptId }) }}
          />
        )}
        {!isBorrowedSeat && <ContinuousWorks snapshot={snapshot} bridge={bridge} />}
        {!isBorrowedSeat && <QuestionControls snapshot={snapshot} bridge={bridge} />}
        {commandError && (
          <InlineErrorCard
            code={commandError.code}
            summary={commandError.summary}
            bridge={bridge}
            onDismiss={() => setCommandError(null)}
          />
        )}
      </div>

      {!isBorrowedSeat && <FileIntake snapshot={snapshot} bridge={bridge} onFilePassed={onFilePassed} />}

      {receipt && (
        <ActionToast
          onClose={() => setReceipt(null)}
          actions={[
            { label: '查看撤下的内容', onClick: () => setArchiveOpen(true) },
            ...(snapshot.recontinue?.versions.find((version) => version.operationId === receipt.operationId)?.undoable
              ? [{
                  label: '撤销',
                  onClick: () => {
                    void dispatch({ type: 'recontinue.undo', operationId: receipt.operationId })
                    setArchiveOpen(false)
                    setReceipt(null)
                    if (scoped.text === receipt.draft) scoped.clearCurrent()
                  },
                }]
              : []),
          ]}
        >
          已从这里继续{snapshot.recontinue?.versions.find((version) => version.operationId === receipt.operationId) ? `，撤下 ${snapshot.recontinue.versions.find((version) => version.operationId === receipt.operationId)!.messages} 条` : ''}
        </ActionToast>
      )}
      {archiveOpen && <RecontinueArchive bridge={bridge} sessionId={snapshot.scope.sessionId} onClose={() => setArchiveOpen(false)} />}

      {snapshot.recontinue?.phase === 'ready' && snapshot.recontinue.preview && (
        <section className="recontinue-preview" role="dialog" aria-label="从这里重新继续">
          <p>从这条消息之前重新继续，将撤下 {snapshot.recontinue.preview.messages} 条消息，并同步分叉世界时间线。</p>
          <blockquote>{snapshot.recontinue.preview.text.slice(0, 500)}</blockquote>
          <p>
            涉及 {snapshot.recontinue.preview.memories} 条已抽取记忆、{snapshot.recontinue.preview.works} 项关联工作、
            {snapshot.recontinue.preview.effects} 条已记录执行结果。原文保留为历史分支，可随时撤销。
          </p>
          <button
            type="button"
            className="btn btn-primary btn-small"
            disabled={!!scoped.text.trim() || !!quote}
            onClick={() => { void dispatch({ type: 'recontinue.commit', previewId: snapshot.recontinue!.preview!.id }) }}
          >
            确认重新继续
          </button>
          <button type="button" className="link-button" onClick={() => { void dispatch({ type: 'recontinue.cancel' }) }}>
            取消
          </button>
        </section>
      )}

      {continuing && <p role="status">{snapshot.recontinue?.phase === 'committing' ? '正在停止旧回合并准备继续位置……' : '正在核对切点和影响范围……'}</p>}
      {snapshot.recontinue?.error && <InlineErrorCard summary={snapshot.recontinue.error} bridge={bridge} />}

      {!isBorrowedSeat && <Starters snapshot={snapshot} sending={sending} say={sendStarter} pickProject={() => { void dispatch({ type: 'project.pick' }) }} />}

      {scoped.driftNotice && (
        <div className="scoped-drift-banner" role="status">
          <span>✎ {scoped.driftNotice}</span>
          {scoped.needsRecipientConfirm && (
            <button type="button" className="btn-paper-primary" onClick={scoped.acknowledgeDrift}>
              确认发往「{seat?.seatActorLabel ?? herName}」
            </button>
          )}
        </div>
      )}

      {scoped.quotes.length > 0 && (
        <div className="scoped-quotes-bar" aria-label="当前频道引用">
          {scoped.quotes.map((q) => (
            <span key={q.refId} className="scoped-quote-chip">
              <span>引用：第 {q.pageDay} 页 · {q.labelAtCitation} (v{q.stateRevision})</span>
              <button type="button" aria-label="移除引用" onClick={() => scoped.removeQuote(q.refId)}>×</button>
            </span>
          ))}
        </div>
      )}

      <footer className="composer">
        {canUseWorkspace && <ProjectChip snapshot={snapshot} bridge={bridge} />}
        {seat && seat.channels.length > 1 ? (() => {
          const channelVisual = (kind: string, channelId: string) => {
            if (kind === 'private' || channelId === 'private') return { glyph: '●', hint: '只对她说的话' }
            if (kind === 'room_public' || channelId === 'room_public') return { glyph: '◎', hint: '此刻房间里公开听见' }
            if (kind === 'letter' || channelId === 'letter' || channelId === 'page_margin') return { glyph: '✎', hint: '夹在书页边上的留信' }
            return { glyph: '❖', hint: '当次独立借用会话' }
          }
          const activeChannel = seat.channels.find((ch) => ch.channelId === seat.activeChannelId) ?? seat.channels[0]
          const activeMeta = channelVisual(activeChannel.kind, activeChannel.channelId)
          return (
            <div className="composer-channel-anchor" ref={channelMenuRef}>
              <button
                ref={channelTriggerRef}
                type="button"
                className="composer-channel-trigger"
                aria-label="选择对话频道"
                aria-haspopup="listbox"
                aria-expanded={channelMenuOpen}
                onClick={() => setChannelMenuOpen((v) => !v)}
              >
                <span className="ch-glyph" aria-hidden>{activeMeta.glyph}</span>
                <span>{activeChannel.label}</span>
                <span className="ch-caret" aria-hidden>{channelMenuOpen ? '▾' : '▴'}</span>
              </button>
              {channelMenuOpen && (
                <div className="composer-channel-menu" role="listbox" aria-label="对话频道列表">
                  {seat.channels.map((ch) => {
                    const active = ch.channelId === seat.activeChannelId
                    const meta = channelVisual(ch.kind, ch.channelId)
                    return (
                      <button
                        key={ch.channelId}
                        type="button"
                        role="option"
                        aria-selected={active}
                        data-active={active || undefined}
                        className="composer-channel-option"
                        onClick={() => {
                          setChannelMenuOpen(false)
                          if (!active) void dispatch({ type: 'world.channel.select', channelId: ch.channelId })
                        }}
                      >
                        <span className="ch-opt-row">
                          <span className="ch-opt-title">
                            <span aria-hidden>{meta.glyph}</span>
                            <strong>{ch.label}</strong>
                          </span>
                          {active && <span className="ch-opt-check" aria-hidden>✓</span>}
                        </span>
                        <small className="ch-opt-hint">{meta.hint}</small>
                      </button>
                    )
                  })}
                </div>
              )}
            </div>
          )
        })() : seat ? (
          <span className="composer-recipient-pill" data-borrowed={isBorrowedSeat || undefined}>
            {isBorrowedSeat ? `❖ 发给：${seat.seatActorLabel}` : `● ${seat.channels[0]?.label ?? herName}`}
          </span>
        ) : null}
        {slashOpen && (
          <div className="slash-menu" role="listbox" aria-label={slash.label}>
            {slashMatches.map((item, index) => (
              <button
                key={item.value}
                type="button"
                role="option"
                aria-selected={index === activeSlash}
                data-active={index === activeSlash}
                onMouseDown={(event) => { event.preventDefault(); chooseSlash(item.value) }}
              >
                <code>{item.value.trim()}</code><span>{item.label}</span><small>{item.hint}</small>
              </button>
            ))}
          </div>
        )}
        {quote && <QuoteChip quote={quote} onClear={() => onClearQuote?.()} />}
        {privacy.fileFilteringEnabled && <span className="filter-mark" title="隐私保护中：附件和拖进来的文件先经隐私模型处理">隐私保护中</span>}
        <textarea
          ref={inputRef}
          className="composer-input"
          rows={1}
          value={scoped.text}
          readOnly={continuing}
          placeholder={
            seat && !seat.isHostCompanion
              ? `在${seat.seatActorLabel}的隔离借用窗口里回一句话……`
              : quote
                ? book.history.placeholder
                : '写点什么……'
          }
          onChange={(e) => {
            scoped.setText(e.target.value)
            setSlashHidden(false)
            setSlashIndex(0)
          }}
          onKeyDown={(e) => {
            if (slashOpen) {
              if (e.key === 'ArrowDown') { e.preventDefault(); setSlashIndex((value) => (value + 1) % slashMatches.length); return }
              if (e.key === 'ArrowUp') { e.preventDefault(); setSlashIndex((value) => (value - 1 + slashMatches.length) % slashMatches.length); return }
              if (e.key === 'Escape') { e.preventDefault(); setSlashHidden(true); return }
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); chooseSlash(slashMatches[activeSlash].value); return }
            }
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send() }
          }}
        />
        {task && (task.status === 'running' || task.status === 'queued' || task.status === 'waiting-user') ? (
          <button className="btn btn-ghost" onClick={() => { void dispatch({ type: 'turn.stop', taskId: task.id }) }}>
            停止
          </button>
        ) : null}
        <button
          className="btn btn-primary"
          onClick={() => { void send() }}
          disabled={!scoped.text.trim() || sending || continuing || (!!quote && recalling)}
        >
          {scoped.needsRecipientConfirm ? '确认收件人' : '发送'}
        </button>
      </footer>
      {pomodoro.phase === 'focus' && <div className="focus-veil" aria-hidden />}
    </section>
  )
}

function taskAt(task: TaskView, activities: readonly ActivityView[], lastUserAt: number): number {
  if (['queued', 'running', 'waiting-user', 'cancelling'].includes(task.status)) return Number.MAX_SAFE_INTEGER
  const started = activities.flatMap((a) => a.taskId === task.id && a.startedAtMs !== undefined ? [a.startedAtMs] : [])
  return started.length ? Math.min(...started) : lastUserAt + 0.5
}

function Message({ view, herName }: { view: MessageView; herName: string }) {
  const md = useMarkdown(view.role === 'assistant' && !view.kind ? view.text : '')
  if (view.kind) return <ApprovalMessage view={view} time={formatClock(view.createdAtMs)} />
  const rich = view.role === 'assistant'
  const Tag = rich && !md.plain ? 'div' : 'p'
  return (
    <Tag className={`msg msg-${view.role}`} data-status={view.status} data-rich={rich && !md.plain ? 'block' : undefined}>
      {view.role === 'assistant' && <span className="msg-who" aria-label={herName} />}
      {view.role === 'narrator' && <span className="narrator-tag">{failureWords.label}</span>}
      <MsgText md={rich ? md : null} text={view.text} />
      {view.status === 'streaming' && <span className="speech-caret" />}
      {(view.status === 'interrupted' || view.status === 'undelivered') && (
        <span className="notice-mark" title={view.status === 'interrupted' ? '说到一半断了' : '没有送达'}>！</span>
      )}
      <time className="msg-time">{formatClock(view.createdAtMs)}</time>
    </Tag>
  )
}

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
function dayTitle(ms: number): string {
  const days = Math.floor((ms + 8 * 3600_000) / 86_400_000)
  const { month, day } = civilFromDays(days)
  return `${month}月${day}日 ${WEEKDAYS[(days + 4) % 7]}`
}
