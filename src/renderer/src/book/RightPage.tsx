import { useEffect, useRef, useState } from 'react'
import type { ActivityView, AppBridge, AppSnapshot, CandidateView, DeliveryView, GeneratedGiftView, MessageView, ModelFailureView, PomodoroPlanView, QuillView, TaskView } from '../../../shared'
import { ActivityFold, CandidateCard, DeliveryCard, GiftCard, MadeGiftCard, PlanCard, RestoreCard, TaskCard } from './cards'
import { sourceText } from './life/text'
import { currentAway, placeView, userPresent } from './life/world'
import book from '../voice/book.zh.json'
import slash from '../voice/slash.zh.json'
import { QuoteChip, type Quote } from './history/OldPage'
import { sendCommand, type CommandBody } from './command'
import { civilFromDays, formatClock } from './format'
import { rhythmText, tomatoStates } from './plan'
import { useCountdown } from './useCountdown'
import { FileIntake } from '../tools/FileIntake'
import { QuestionControls } from './QuestionControls'
import { Notice } from './Notice'
import { FailureDetails } from './FailureDetails'
import failureWords from '../voice/failure.zh.json'
import { quoteOnPage } from './history/quote'
import { ApprovalMessage, MsgText, useMarkdown } from './MessageText'
import { MessageRow } from './MessageMenu'
import { VisualFallback } from './VisualFallback'
import { AuthorityNote } from './AuthorityNote'
import { ActionToast } from './ActionToast'
import { RecontinueArchive } from './RecontinueArchive'
import { Starters } from './Starters'
import { ProjectChip } from './ProjectChip'
import { ContinuousWorks } from './ContinuousWorks'

type Item =
  | { kind: 'message'; at: number; id: string; view: MessageView }
  | { kind: 'candidate'; at: number; id: string; view: CandidateView }
  | { kind: 'delivery'; at: number; id: string; view: DeliveryView }
  | { kind: 'plan'; at: number; id: string; view: PomodoroPlanView }
  | { kind: 'gift'; at: number; id: string; view: QuillView }
  | { kind: 'made'; at: number; id: string; view: GeneratedGiftView }
  | { kind: 'task'; at: number; id: string }
  | { kind: 'activities'; at: number; id: string; view: readonly ActivityView[] }

/** 送出了的礼物（主进程判定 given 才算）：在送出的那一刻进对话 */
const givenGifts = (snapshot: AppSnapshot) => (snapshot.gifts?.items ?? []).filter((gift) => gift.status === 'given' && gift.givenAtMs !== null)

/**
 * 入场动画只给“这次运行里新出现的”卡片：首个快照、重启、恢复只挂载不重播（src/shared/README.md）。
 * 换 epoch（恢复存档、切场景）时把当时已有的 id 都记为见过。
 */
function useEnteringIds(snapshot: AppSnapshot): Set<string> {
  const seen = useRef<{ epoch: string; ids: Set<string> } | null>(null)
  const ids = [...snapshot.candidates.map((c) => c.id), ...snapshot.deliveries.map((d) => d.id), ...(snapshot.pomodoro.plan ? [snapshot.pomodoro.plan.id] : []),
    ...(snapshot.pomodoro.proposal ? [snapshot.pomodoro.proposal.id] : []),
    ...(snapshot.quill?.state === 'given' ? [snapshot.quill.id] : []), ...givenGifts(snapshot).map((gift) => gift.id)]
  if (!seen.current || seen.current.epoch !== snapshot.epoch) {
    seen.current = { epoch: snapshot.epoch, ids: new Set(ids) }
    return new Set()
  }
  const fresh = new Set(ids.filter((id) => !seen.current!.ids.has(id)))
  for (const id of fresh) seen.current.ids.add(id)
  return fresh
}

export function RightPage({ snapshot, bridge, hidden = false, onOpenShelf, onOpenPlugins, onTurnBack, quote = null, onClearQuote, onRestoreQuote }: {
  snapshot: AppSnapshot
  bridge: AppBridge
  /** 翻到别的书签时这一页留着（草稿和滚动位置都在），只是不显示 */
  hidden?: boolean
  onOpenShelf?: () => void
  onOpenPlugins?: () => void
  /** 有前几天的页才能往回翻 */
  onTurnBack?: () => void
  /** 从旧页引用来的一段：发送时连同问题交给主进程回忆（history.recall），不当普通消息发 */
  quote?: Quote | null
  onClearQuote?: () => void
  onRestoreQuote?: (quote: Quote) => void
}) {
  const { messages, candidates, deliveries, task, activities, pomodoro, privacy, quill, backup } = snapshot
  // 插件中心已统一到右侧书签，输入框不再放重复的入口；prop 留给调用方，这里不渲染。
  void onOpenPlugins
  const recall = snapshot.history?.recall
  const herName = snapshot.onboarding?.characterName ?? '桃子'
  // 恢复完成（或恢复失败）的回执一直留着，直到你点“好”收起（backup.cancel 清掉回执）
  const restoreReceipt = backup && (backup.status === 'restored' || (backup.status === 'failed' && backup.error?.code === 'restore-failed')) ? backup : null
  const entering = useEnteringIds(snapshot)
  const streamRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const [draft, setDraft] = useState(snapshot.recontinue?.completed?.draft ?? '')
  const writer = snapshot.writer
  const address = writer?.address
  const game = ['playing', 'checking', 'stopping'].includes(snapshot.minecraft?.status ?? '')
  const [draftConversation, setDraftConversation] = useState(address?.conversation)
  const [importing, setImporting] = useState(false)
  const trip = currentAway(snapshot.life?.outings, snapshot.companion.locationId)
  const place = trip ? placeView(snapshot.world, trip.place, trip.worldId)?.name ?? '外面' : '房间'
  const staleDraft = !!draft.trim() && !!address && draftConversation !== address.conversation
  const files = writer?.documentIds.length ?? 0
  const blocked = staleDraft || importing || !!writer && (!writer.available || !!quote && !!files)
  useEffect(() => {
    if (!draft.trim()) setDraftConversation(address?.conversation)
  }, [address?.conversation, draft])
  const continued = useRef(snapshot.recontinue?.completed?.operationId)
  const [receipt, setReceipt] = useState<{ operationId: string; draft: string } | null>(null)
  const [archiveOpen, setArchiveOpen] = useState(false)
  const continuing = snapshot.recontinue?.phase === 'committing' || snapshot.recontinue?.phase === 'previewing'
  useEffect(() => {
    const result = snapshot.recontinue?.completed
    if (!result || continued.current === result.operationId) return
    continued.current = result.operationId
    if (!composerState.current.draft.trim()) setDraftConversation(address?.conversation)
    // Preserve any draft written while the IPC receipt was travelling.
    setDraft(current => current.trim() ? current + '\n\n' + result.draft : result.draft)
    setReceipt({ operationId: result.operationId, draft: result.draft })
  }, [snapshot.recontinue?.completed, address?.conversation])
  const [sending, setSending] = useState(false)
  const [commandError, setCommandError] = useState('')
  const [slashIndex, setSlashIndex] = useState(0)
  const [slashHidden, setSlashHidden] = useState(false)
  const composerState = useRef({ draft, quote, epoch: snapshot.epoch }); composerState.current = { draft, quote, epoch: snapshot.epoch }
  const restoring = useRef(false)
  async function restoreRequest(source: MessageView, failure: ModelFailureView) {
    if (draft.trim() || quote || restoring.current) { setCommandError(failureWords.draftExists); return }
    restoring.current = true; const epoch = snapshot.epoch
    try {
      let restored: Quote | null = null
      if (failure.sourceRecallAnchor) {
        if (!bridge.readSession || !onRestoreQuote) throw new Error('RECALL_UNAVAILABLE')
        const anchor = failure.sourceRecallAnchor; const page = await bridge.readSession(anchor.sessionId)
        const text = page.messages.find((message) => message.id === anchor.messageId)?.text.slice(anchor.start, anchor.end) ?? ''
        restored = text.trim() && anchor.start >= 0 && anchor.end > anchor.start ? quoteOnPage({ anchor, text, dayKey: page.dayKey }, page) : null
        if (!restored) throw new Error('RECALL_UNAVAILABLE')
      }
      // A page read can finish after a new draft, quote or profile has arrived.
      if (composerState.current.epoch !== epoch) return
      if (composerState.current.draft.trim() || composerState.current.quote) { setCommandError(failureWords.draftExists); return }
      if (restored) onRestoreQuote?.(restored)
      setCommandError(''); setDraft(source.text); inputRef.current?.focus()
    } catch { setCommandError(failureWords.recallUnavailable) }
    finally { restoring.current = false }
  }

  // 任务卡没有时间戳：放在发起它的那条用户消息、以及她紧接着的那句应答后面
  const lastUserIndex = messages.findLastIndex((m) => m.role === 'user')
  const reply = lastUserIndex >= 0 ? messages[lastUserIndex + 1] : undefined
  const lastUserAt = (reply?.role === 'assistant' ? reply : messages[lastUserIndex])?.createdAtMs ?? 0
  // 之前各轮的活动收成一行，留在那一轮里它们开始的位置；当前这一轮的在任务卡里
  const pastTurns = new Map<string, ActivityView[]>()
  for (const activity of activities) if (activity.taskId !== task?.id) pastTurns.set(activity.taskId, [...(pastTurns.get(activity.taskId) ?? []), activity])
  // 等你回答时，问题只在输入框上方的卡片里出现一次；答完再回到对话里，接着是你的回答
  const asking = snapshot.question?.status === 'waiting' ? snapshot.question.id : null
  const items: Item[] = [
    ...messages.filter((view) => view.id !== asking).map((view) => ({ kind: 'message' as const, at: view.createdAtMs, id: view.id, view })),
    ...[...pastTurns].map(([taskId, view]) => ({ kind: 'activities' as const, at: Math.min(...view.map((a) => a.startedAtMs ?? Number.MAX_SAFE_INTEGER)), id: 'activities:' + taskId, view })),
    ...candidates.filter((c) => c.status !== 'ignored').map((view) => ({ kind: 'candidate' as const, at: view.createdAtMs, id: view.id, view })),
    ...deliveries.map((view) => ({ kind: 'delivery' as const, at: view.createdAtMs, id: view.id, view })),
    ...(pomodoro.plan ? [{ kind: 'plan' as const, at: pomodoro.plan.createdAtMs, id: pomodoro.plan.id, view: pomodoro.plan }] : []),
    // 草案单独一张卡：确认前不动生效的计划和已经做完的番茄（src/shared/README.md）
    ...(pomodoro.proposal ? [{ kind: 'plan' as const, at: pomodoro.proposal.createdAtMs, id: pomodoro.proposal.id, view: pomodoro.proposal }] : []),
    ...(quill?.state === 'given' && quill.givenAtMs !== null ? [{ kind: 'gift' as const, at: quill.givenAtMs, id: quill.id, view: quill }] : []),
    ...givenGifts(snapshot).map((view) => ({ kind: 'made' as const, at: view.givenAtMs!, id: view.id, view })),
    ...(task ? [{ kind: 'task' as const, at: taskAt(task, activities, lastUserAt), id: task.id }] : []),
  ].sort((a, b) => a.at - b.at)

  // 只在你本来就看着最新一句时跟着滚；你往上翻旧消息时，她说话、来卡片都不把你拽回底部。翻回底部或你发消息时重新跟随。
  // 只有你的操作（滚轮往上、上翻键、拖滚动条）会取消跟随：程序平滑滚动途中的 scroll 事件不算
  const pinned = useRef(true)
  const dragging = useRef(false)
  const atBottom = (el: HTMLElement) => el.scrollHeight - el.scrollTop - el.clientHeight < 80
  const streamEvents = {
    onScroll: () => { const el = streamRef.current; if (!el) return; if (dragging.current) pinned.current = atBottom(el); else if (atBottom(el)) pinned.current = true },
    onWheel: (event: React.WheelEvent) => { if (event.deltaY < 0) pinned.current = false },
    onKeyDown: (event: React.KeyboardEvent) => { if (event.key === 'PageUp' || event.key === 'ArrowUp' || event.key === 'Home') pinned.current = false },
    onPointerDown: (event: React.PointerEvent<HTMLDivElement>) => { if (event.nativeEvent.offsetX > event.currentTarget.clientWidth) dragging.current = true },
    onPointerUp: () => { dragging.current = false },
  }
  const dockKey = [snapshot.question?.id, snapshot.question?.status].join(':')
  useEffect(() => {
    const el = streamRef.current
    if (el && pinned.current) el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
  }, [items.length, messages.at(-1)?.text, restoreReceipt?.status, dockKey])

  async function dispatch(body: CommandBody) {
    const result = await sendCommand(bridge, snapshot.epoch, body)
    const isMessage = body.type === 'message.send'
    setCommandError(result.ok ? '' : ['stale-epoch', 'stale-candidate', 'source-blocked'].includes(result.code)
      ? '这句话还没送出。请核对当前对话和资料，文字已保留。'
      : result.code === 'disconnected'
      ? (isMessage ? '连接暂时中断，文字已保留。' : '连接暂时中断，请稍后重试。')
      : (isMessage && result.code === 'not-configured' ? '聊天模型还没接上，你写的字还在。' : '没办成，稍后再试。'))
    return result.ok
  }
  async function sendStarter(text: string) {
    if (sending || blocked || files) return false
    setSending(true)
    pinned.current = true
    try {
      const ok = await dispatch({ type: 'message.send', text, address })
      if (!ok) {
        setDraft(current => current.includes(text) ? current : current.trim() ? current + '\n\n' + text : text)
        inputRef.current?.focus()
      } else setDraft(current => current === text ? '' : current)
      return ok
    } finally { setSending(false) }
  }
  async function send() {
    const text = draft.trim()
    if (!text || sending || blocked || continuing) return
    setSending(true)
    pinned.current = true
    try {
      const body: CommandBody = quote ? { type: 'history.recall', anchor: quote.anchor, question: text, address } : { type: 'message.send', text, address }
      if (await dispatch(body)) {
        setDraft((current) => current.trim() === text ? '' : current)
        if (quote) onClearQuote?.()
      }
    } finally { setSending(false) }
  }
  const recalling = recall?.status === 'recalling'
  const slashMatches = slash.items.filter((item) => item.value.startsWith(draft))
  const slashOpen = draft.startsWith('/') && !draft.includes('\n') && !slashHidden && slashMatches.length > 0
  const activeSlash = Math.min(slashIndex, Math.max(0, slashMatches.length - 1))
  const chooseSlash = (value: string) => {
    setDraft(value); setSlashHidden(true); setSlashIndex(0); inputRef.current?.focus()
  }

  return (
    <section className="page page-right" aria-label="你的页面" hidden={hidden}>
      <header className="page-head">
        <span className="page-head-date">
          <span className="page-date">{dayTitle(snapshot.clock.nowMs)}</span>
          {onTurnBack && <button type="button" className="link-button turn-back" onClick={onTurnBack}>‹ {book.history.back}</button>}
        </span>
        <PlanHead snapshot={snapshot} onCommand={(body) => { void dispatch(body) }} />
      </header>
      <AuthorityNote snapshot={snapshot} send={body => { void dispatch(body) }} />

      <div className="stream" ref={streamRef} {...streamEvents}>
        {snapshot.degraded?.active && <p className="msg msg-narrator degraded-note" role="status">她刚读了外部原文：为安全起见，这一轮改文件或运行命令前都会先问过你。</p>}
        {items.map((item) => {
          switch (item.kind) {
            case 'message': {
              const failure = item.view.failure
              if (!failure) {
                const candidate = snapshot.recontinue?.candidates?.[item.id]
                const retryTarget = snapshot.recontinue?.retryTargets?.[item.id]
                const blocked = continuing || !!draft.trim() || !!quote || snapshot.session?.rolloverPending ? '请先处理输入框中的草稿或引用' : undefined
                return <MessageRow key={item.id} view={item.view} candidate={candidate} retryTarget={retryTarget} disabledHint={blocked}
                  onRecontinue={snapshot.recontinue ? () => { void dispatch({ type: 'recontinue.preview', sessionId: snapshot.scope.sessionId, messageId: item.id, revision: snapshot.recontinue!.revision }) } : undefined}
                  onRetry={retryTarget ? () => { void dispatch({ type: 'recontinue.preview', sessionId: snapshot.scope.sessionId, messageId: retryTarget, revision: snapshot.recontinue!.revision }) } : undefined}
                  onFeedback={(verdict) => { void dispatch({ type: 'reply.feedback', messageId: item.id, verdict }) }}>
                  {snapshot.scheduleConflict?.messageId === item.view.id
                    ? <details className="disputed-line"><summary>日程待核实 · 查看这句回复</summary><Message view={item.view} /></details>
                    : <Message view={item.view} />}
                </MessageRow>
              }
              // 失败旁白：书的旁白，不是她说的话；和原因、带回原请求放在一块
              const source = failure.sourceMessageId ? messages.find((message) => message.role === 'user' && message.id === failure.sourceMessageId) : undefined
              const canRetry = !!source && ['connection-failed', 'upstream-busy'].includes(failure.code) && snapshot.recontinue?.candidates?.[source.id]?.available === true
              return (
                <div key={item.id} className="narration">
                  <Message view={item.view} />
                  <FailureDetails failure={failure} onDraft={source ? () => { void restoreRequest(source, failure) } : undefined}
                    onRetry={canRetry && source ? () => { void dispatch({ type: 'message.retry', messageId: source.id }) } : undefined} />
                </div>
              )
            }
            case 'task': return task && <TaskCard key={item.id} task={task} activities={activities} />
            case 'activities': return <ActivityFold key={item.id} activities={item.view} />
            case 'candidate': return (
              <CandidateCard key={`${item.id}:${item.view.revision ?? 0}`} view={item.view} bridge={bridge} entering={entering.has(item.id)}
                onReveal={() => { void dispatch({ type: 'context.reveal', source: 'mail', ref: item.view.evidenceRef }) }}
                onCommand={(type, candidateId, expectedRevision, plannedCompletionIso) => { void dispatch(type === 'candidate.confirm' ? { type, candidateId, expectedRevision, plannedCompletionIso } : { type, candidateId, expectedRevision }) }} />
            )
            case 'delivery': return (
              <DeliveryCard key={item.id} view={item.view} entering={entering.has(item.id)}
                onOpen={(artifactId) => { void dispatch({ type: 'artifact.open', artifactId }) }} />
            )
            case 'gift': return <GiftCard key={item.id} entering={entering.has(item.id)} />
            case 'made': return <MadeGiftCard key={item.id} gift={item.view} from={sourceText(snapshot, item.view.sourceMemoryId)} entering={entering.has(item.id)} onShelf={onOpenShelf} />
            case 'plan': return (
              <PlanCard key={item.id} plan={item.view} pomodoro={pomodoro} entering={entering.has(item.id)}
                onConfirm={() => { void dispatch({ type: 'pomodoro.confirm', planId: item.id }) }}
                onDismiss={() => { void dispatch({ type: 'pomodoro.discard', planId: item.id }) }} />
            )
          }
        })}
        {restoreReceipt && <RestoreCard view={restoreReceipt} onDone={() => { void dispatch({ type: 'backup.cancel' }) }} />}
        {/* 回忆中：书本旁白一样的小字，不替她说话；她的回答照常作为她的话出现 */}
        {recalling && <p className="msg msg-narrator recall-line" role="status">{book.history.recalling.replace('{name}', herName)}</p>}
      </div>

      {/* 停在输入框上面：她的提问和要你批准的事；你的话没送达也在这里说明 */}
      <div className="dock">
        {snapshot.visualLab && <VisualFallback lab={snapshot.visualLab} />}
        <ContinuousWorks snapshot={snapshot} bridge={bridge} />
        <QuestionControls snapshot={snapshot} bridge={bridge} />
        {commandError && <Notice>{commandError}</Notice>}
      </div>
      {writer && (files > 0 || !game && (trip || snapshot.illustrations || snapshot.authorityLab || snapshot.life?.preview || staleDraft)) &&
        <div className="writer-line" aria-label="对话去向">
          <strong>{game ? '游戏对话' : '私下问' + herName}</strong>
          {!game && <span>{userPresent(trip) ? '正在同行 · ' : '她在'}{place}{trip ? ' · ' + formatClock(trip.returnsAtMs) + ' 回来' : ''}</span>}
          {files > 0 && <button type="button" onClick={() => void dispatch({ type: 'writer.detach', address: writer.address })}
            title="只解除本次对话的绑定，已导入的资料保留">移除随信资料 · {files}</button>}
        </div>}
      {staleDraft && <div className="writer-change" role="alert">对话或工作目录已变化，草稿还在。
        <button type="button" onClick={() => setDraftConversation(address?.conversation)}>在当前对话继续写</button></div>}
      {writer && !writer.available && <Notice>资料的授权范围已变。请移除随信资料，按需重新选择。</Notice>}
      {quote && files > 0 && <Notice>引用旧话时不会附带资料。请先移除引用或随信资料。</Notice>}
      <FileIntake snapshot={snapshot} bridge={bridge} onBusy={setImporting} />
      {receipt && <ActionToast onClose={() => setReceipt(null)}
        actions={[
          { label: '查看撤下的内容', onClick: () => setArchiveOpen(true) },
          ...(snapshot.recontinue?.versions.find(version => version.operationId === receipt.operationId)?.undoable ? [{ label: '撤销', onClick: () => {
            void dispatch({ type: 'recontinue.undo', operationId: receipt.operationId })
            setArchiveOpen(false); setReceipt(null)
            setDraft(current => current === receipt.draft ? '' : current)
          } }] : []),
        ]}>已从这里继续{snapshot.recontinue?.versions.find(version => version.operationId === receipt.operationId) ? `，撤下 ${snapshot.recontinue.versions.find(version => version.operationId === receipt.operationId)!.messages} 条` : ''}</ActionToast>}
      {archiveOpen && <RecontinueArchive bridge={bridge} sessionId={snapshot.scope.sessionId} onClose={() => setArchiveOpen(false)} />}
      {snapshot.recontinue?.phase === 'ready' && snapshot.recontinue.preview && <section className="recontinue-preview" role="dialog" aria-label="从这里重新继续">
        <p>从这条消息之前重新继续，将撤下 {snapshot.recontinue.preview.messages} 条消息，并排除相关记忆及摘要。</p>
        <blockquote>{snapshot.recontinue.preview.text.slice(0, 500)}</blockquote>
        <p>涉及 {snapshot.recontinue.preview.memories} 条已抽取记忆、{snapshot.recontinue.preview.works} 项关联工作、{snapshot.recontinue.preview.effects} 条已记录执行结果。正在运行的工作会停止；文件和已执行动作不会撤销。</p>
        <p>原文保留为历史版本，这条消息会放回输入框，由你修改后发送。</p>
        <button type="button" className="btn btn-primary btn-small" disabled={!!draft.trim() || !!quote} onClick={() => { void dispatch({ type: 'recontinue.commit', previewId: snapshot.recontinue!.preview!.id }) }}>确认重新继续</button>
        <button type="button" className="link-button" onClick={() => { void dispatch({ type: 'recontinue.cancel' }) }}>取消</button>
      </section>}
      {continuing && <p role="status">{snapshot.recontinue?.phase === 'committing' ? '正在停止旧回合并准备继续位置……' : '正在核对切点和影响范围……'}</p>}
      {snapshot.recontinue?.error && <p role="alert">{snapshot.recontinue.error}</p>}
      <Starters snapshot={snapshot} sending={sending} say={sendStarter} pickProject={() => { void dispatch({ type: 'project.pick' }) }} />
      <footer className="composer">
        <ProjectChip snapshot={snapshot} bridge={bridge} />
        {slashOpen && <div className="slash-menu" role="listbox" aria-label={slash.label}>
          {slashMatches.map((item, index) => <button key={item.value} type="button" role="option" aria-selected={index === activeSlash}
            data-active={index === activeSlash} onMouseDown={(event) => { event.preventDefault(); chooseSlash(item.value) }}>
            <code>{item.value.trim()}</code><span>{item.label}</span><small>{item.hint}</small>
          </button>)}
        </div>}
        {quote && <QuoteChip quote={quote} onClear={() => onClearQuote?.()} />}
        {commandError && <span className="notice-mark" title={commandError} aria-hidden>！</span>}
        {/* 插件入口就在右侧书签里；输入框这排只留和这句话直接相关的东西 */}
        {privacy.fileFilteringEnabled && <span className="filter-mark" title="隐私保护中：附件和拖进来的文件先经隐私模型处理">隐私保护中</span>}
        <textarea
          ref={inputRef}
          className="composer-input" rows={1} value={draft} readOnly={continuing} placeholder={quote ? book.history.placeholder : '写点什么……'}
          onChange={(e) => { setDraft(e.target.value); setSlashHidden(false); setSlashIndex(0) }}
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
        {task && (task.status === 'running' || task.status === 'queued' || task.status === 'waiting-user')
          ? <button className="btn btn-ghost" onClick={() => { void dispatch({ type: 'turn.stop', taskId: task.id }) }}>停止</button>
          : null}
        <button className="btn btn-primary" onClick={() => { void send() }} disabled={!draft.trim() || blocked || sending || continuing || (!!quote && recalling)}>发送</button>
      </footer>
      {pomodoro.phase === 'focus' && <div className="focus-veil" aria-hidden />}
    </section>
  )
}

/**
 * 任务卡的位置：她做着的时候停在最底下，像一行进度；做完了收回到这一轮开始干活的地方，和之前各轮一样。
 * 没有活动的（只有计划步骤）仍放在发起它的那条消息和她的应答后面。
 */
function taskAt(task: TaskView, activities: readonly ActivityView[], lastUserAt: number): number {
  if (['queued', 'running', 'waiting-user', 'cancelling'].includes(task.status)) return Number.MAX_SAFE_INTEGER
  const started = activities.flatMap((a) => a.taskId === task.id && a.startedAtMs !== undefined ? [a.startedAtMs] : [])
  return started.length ? Math.min(...started) : lastUserAt + 0.5
}

function Message({ view }: { view: MessageView }) {
  // 她的话按简单 Markdown 排；有列表、代码块这些时整条换成块级排版
  const md = useMarkdown(view.role === 'assistant' && !view.kind ? view.text : '')
  if (view.kind) return <ApprovalMessage view={view} time={formatClock(view.createdAtMs)} />
  const rich = view.role === 'assistant'
  const Tag = rich && !md.plain ? 'div' : 'p'
  return (
    <Tag className={`msg msg-${view.role}`} data-status={view.status} data-rich={rich && !md.plain ? 'block' : undefined}>
      {view.role === 'assistant' && <span className="msg-who" aria-label="桃子" />}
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

const BREAK_TEXT = { 'short-break': '短休息', 'long-break': '长休息' } as const
const clamp01 = (x: number) => Math.min(1, Math.max(0, x))

/**
 * 顶部：今天的计划和番茄格，你确认以后才出现（技术方案 §3.5）。
 * 做完的涂上她的颜色并打勾，正在做的按进度填，没开始的只有铅笔框。
 * 下一个专注不自动开始：休息结束后这里出现“开始第 N 个”，等你点。
 * 这里不排专注：想专注时跟她说，她用番茄钟工具排一份草案，你在对话里的计划卡上确认。
 */
function PlanHead({ snapshot, onCommand }: { snapshot: AppSnapshot; onCommand: (body: CommandBody) => void }) {
  const { pomodoro, companion } = snapshot
  const plan = pomodoro.plan
  const remaining = useCountdown(snapshot)
  if (!plan || plan.status === 'proposed' || pomodoro.plannedCount <= 0) {
    const waiting = Boolean(pomodoro.proposal) || plan?.status === 'proposed'
    return <div className="plan-head plan-head-empty">{waiting && <span>计划等你确认</span>}</div>
  }
  const progress = pomodoro.phaseDurationMs > 0 ? 1 - remaining / pomodoro.phaseDurationMs : 0
  const canStart = plan?.status === 'confirmed' && pomodoro.status === 'idle' && pomodoro.focusIndex < pomodoro.plannedCount
  const lightsHint = companion.lightsOut ? '熄灯时计时暂停，开灯后再继续' : undefined
  return (
    <div className="plan-head">
      {plan && pomodoro.plannedCount <= 10 && <span className="plan-label" title={plan.label}>{plan.label}</span>}
      {plan?.timing === 'demo' && <span className="demo-tag" title={rhythmText(plan)}>演示节奏</span>}
      <div className="tomatoes" data-dense={pomodoro.plannedCount > 6} role="img" aria-label={`第 ${pomodoro.focusIndex} 个，共 ${pomodoro.plannedCount} 个`}>
        {tomatoStates(pomodoro).map((state, i) => (
          <span key={i} className="tomato" data-state={state}>
            {state === 'active' && <span className="tomato-fill" style={{ transform: `scaleY(${clamp01(progress)})` }} />}
          </span>
        ))}
      </div>
      {canStart && (
        <button type="button" className="btn btn-primary btn-small" disabled={companion.lightsOut} title={lightsHint}
          onClick={() => onCommand({ type: 'pomodoro.start', planId: plan.id })}>
          {pomodoro.focusIndex === 0 ? '开始专注' : `开始第 ${pomodoro.focusIndex + 1} 个`}
        </button>
      )}
      {pomodoro.phase === 'focus' && pomodoro.status === 'running' && (
        <button type="button" className="btn btn-ghost btn-small" onClick={() => onCommand({ type: 'pomodoro.pause' })}>暂停</button>
      )}
      {pomodoro.phase === 'focus' && snapshot.windows?.mode === 'book' && (
        <button type="button" className="btn btn-ghost btn-small" title="书合上，缩成桌面角落的小窗，计时照走"
          onClick={() => onCommand({ type: 'window.mini' })}>合上</button>
      )}
      {pomodoro.status === 'paused' && (
        <button type="button" className="btn btn-primary btn-small" disabled={companion.lightsOut} title={lightsHint}
          onClick={() => onCommand({ type: 'pomodoro.resume' })}>继续</button>
      )}
      {(pomodoro.phase === 'short-break' || pomodoro.phase === 'long-break') && <span className="plan-state">{BREAK_TEXT[pomodoro.phase]}</span>}
      {plan?.status === 'finished' && <span className="plan-state">{pomodoro.focusIndex >= pomodoro.plannedCount ? '都做完了' : '收起了'}</span>}
    </div>
  )
}

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
function dayTitle(ms: number): string {
  // 1970-01-01 是周四；按 UTC+8 取日期
  const days = Math.floor((ms + 8 * 3600_000) / 86_400_000)
  const { month, day } = civilFromDays(days)
  return `${month}月${day}日 ${WEEKDAYS[(days + 4) % 7]}`
}
