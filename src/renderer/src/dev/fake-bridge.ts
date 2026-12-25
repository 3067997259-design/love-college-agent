/**
 * 纯浏览器预览用的假 bridge：没有 preload 时才启用，Electron 里一律走真实接口。
 * 切换场景时换一个 epoch，connectBridge 会按约定重新取快照。
 * 番茄钟照主进程的规则粗略模拟（docs/experience-design.md），只为在浏览器里点得通；
 * 真正的计时、落盘和阶段事件都在主进程，这里点通不代表真实运行通过。
 */
import type {
  AppBridge,
  AppCommand,
  AppEvent,
  AppSnapshot,
  BookPageView,
  CommandAck,
  HistoryPhotoView,
  LifeView,
  OutingView,
  PageVisualSlot,
  PomodoroView,
  PublicErrorCode,
  ScopedResidentMessageView,
  WorldDraftView,
  WorldLiveView,
} from '../../../shared'
import { normalizeWorldEntityId } from '../../../shared'
import { DEFAULT_SCENARIO, evidence, fakeDiary, fakeImpressions, fakeMemberSteps, fakePages, SCENARIOS, type ScenarioId } from './scenarios'
import { withDemoWorld } from './world-projection'

/** 预览用：把几行对话排成一张白底印刷页，返回 data URL（CSP 允许 img-src data:） */
function printedPage(lines: readonly string[]): string {
  const canvas = document.createElement('canvas')
  canvas.width = 480
  canvas.height = 640
  const ctx = canvas.getContext('2d')
  if (!ctx) return ''
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.fillStyle = '#222222'
  ctx.font = '22px "Microsoft YaHei UI", sans-serif'
  lines.forEach((line, index) => ctx.fillText(line, 32, 64 + index * 40, canvas.width - 64))
  return canvas.toDataURL('image/png')
}
import { sceneSrc } from '../book/Character'

/** 假旧页的“照片”：借一张整景图当那天拍下的样子（真实照片由主进程截当时的场景） */
function photoOf(sessionId: string): { photo?: HistoryPhotoView } {
  const page = fakePages[sessionId]
  const imageUrl = page?.photoPose ? sceneSrc(page.photoPose) : undefined
  return imageUrl ? { photo: { id: `photo-${sessionId}`, sessionId, dayKey: page.dayKey, capturedAtMs: 0, reason: 'day-end', imageUrl, width: 1254, height: 1254 } } : {}
}

export interface FakeBridge extends AppBridge {
  setScenario(id: ScenarioId): void
  /** 开发用：当前阶段直接到点，不用干等一分钟 */
  skipPhase(): void
  /** 开发用：模拟“恢复存档后重启”——换 epoch，备份状态为 restored，左页颜色重新长回来 */
  simulateRestore(): void
  /** 开发用：同一个 epoch 里出门／回来／入睡／唤醒／换时段，用来看左页的生活转场（真实的由主进程决定） */
  simulateLife(kind: 'depart' | 'return' | 'sleep' | 'wake' | 'daypart'): void
  readonly scenarioId: ScenarioId
}

const idleTimer = (): PomodoroView => ({ phase: 'idle', status: 'idle', remainingMs: 0, endsAtMs: null, focusIndex: 0, phaseDurationMs: 0, plannedCount: 0 })

export function createFakeBridge(initial: ScenarioId = DEFAULT_SCENARIO): FakeBridge {
  const listeners = new Set<(event: AppEvent) => void>()
  let scenarioId = initial
  let generation = 0
  let planCount = 0
  let restoreCount = 0

  let fakeSeatActorId = 'taozi'
  let fakeBorrowId = 'host'
  let fakeChannelId = 'private'
  let fakeAddressVersion = 1
  let fakeAttendance: 'none' | 'co_attending' = 'none'
  let fakeDraft: WorldDraftView | null = null
  const fakeResidentThreads = new Map<string, ScopedResidentMessageView[]>()
  let fakeCandidateStatus: 'pending_review' | 'adopted' | 'stashed' | 'rejected' = 'pending_review'

  let current: AppSnapshot = withEpoch(SCENARIOS[initial])
  // 剩余时间用 performance.now() 外推：渲染层不碰 Date 和 setTimeout（统一时钟规则）
  let anchor = { at: performance.now(), remaining: current.pomodoro.remainingMs }
  let pausedByLights = false
  let frame = 0

  function previewIllustrationDataUrl(label: string): string {
    if (typeof document === 'undefined') return ''
    const canvas = document.createElement('canvas')
    canvas.width = 480
    canvas.height = 300
    const ctx = canvas.getContext('2d')
    if (!ctx) return ''
    ctx.fillStyle = '#efe6d6'
    ctx.fillRect(0, 0, 480, 300)
    ctx.fillStyle = '#cfd8e3'
    ctx.fillRect(0, 175, 480, 125)
    ctx.strokeStyle = '#2e3350'
    ctx.lineWidth = 2.2
    ctx.strokeRect(12, 12, 456, 276)
    ctx.fillStyle = '#2e3350'
    ctx.font = '18px "Microsoft YaHei UI", sans-serif'
    ctx.fillText(label, 28, 52)
    ctx.font = '14px "Microsoft YaHei UI", sans-serif'
    ctx.fillText('离线合成预览插画（CSP data: PNG）', 28, 84)
    return canvas.toDataURL('image/png')
  }

  function buildFakeVisualSlot(dayOfBook: number, placeId: string, placeLabel: string, observerId: string): PageVisualSlot {
    const cand = {
      candidateId: `fake_cand_d${dayOfBook}`,
      runId: '0123456789abcdef0123456789abcdef',
      viewToken: `vt_fake_d${dayOfBook}`,
      width: 480,
      height: 300,
      sceneId: `scene.${placeId}.d${dayOfBook}`,
      sceneRevision: 1,
      intentGen: 1,
      placement: (dayOfBook < 16 ? 'historical-late' : 'current-candidate') as 'historical-late' | 'current-candidate',
      ...(dayOfBook < 16 ? { lateReason: 'event-advanced' as const } : {}),
      status: fakeCandidateStatus,
      createdAtMs: 1_760_000_000_000,
    }
    return {
      slotId: `slot:local:main:d${dayOfBook}:${placeId}`,
      worldId: 'local',
      branchId: 'main',
      epoch: 1,
      dayOfBook,
      atTick: dayOfBook * 1440,
      eventId: `ev.d${dayOfBook}`,
      sceneId: `scene.${placeId}.d${dayOfBook}`,
      sceneRevision: 1,
      observerId,
      perspective: 'first_person',
      tier0Paper: {
        backdropKey: `${placeId}:day`,
        placeId,
        placeLabel,
        daypart: 'day',
        weather: 'breeze',
        artifacts: [],
      },
      tier1Atelier: {
        status: fakeCandidateStatus === 'adopted' ? 'adopted' : fakeCandidateStatus === 'pending_review' ? 'ready_candidate' : 'idle',
        adoptedCandidate: fakeCandidateStatus === 'adopted' ? cand : null,
        pendingCandidates: fakeCandidateStatus === 'pending_review' ? [cand] : [],
        historicalLateCount: dayOfBook < 16 && fakeCandidateStatus === 'pending_review' ? 1 : 0,
      },
      canRequestRender: fakeCandidateStatus !== 'pending_review',
    }
  }

  function enrichWithFakeLivingWorld(snap: AppSnapshot): AppSnapshot {
    const placeId = snap.companion.locationId || 'room'
    const placeLabel = placeId === 'room' ? '房间' : placeId === 'coast' ? '海堤' : placeId === 'bookstore' ? '旧书店' : placeId === 'cafe' ? '街角咖啡馆' : placeId === 'swing' ? '河湾秋千' : placeId
    const isHost = fakeSeatActorId === 'taozi'
    const seatLabel = isHost ? '桃子' : fakeSeatActorId === 'linwan' ? '林湾' : fakeSeatActorId === 'qingxi' ? '晴汐' : '画材店主'
    const threadKey = `${fakeSeatActorId}:${fakeBorrowId}:${fakeChannelId}`
    const isFreshBookScenario = scenarioId === 'morning-idle'
    const demoDay = isFreshBookScenario ? 1 : 16
    const worldLive: WorldLiveView = {
      engineMode: 'entelecheia-live',
      worldNow: {
        worldId: 'local',
        branchId: 'main',
        epoch: 1,
        dayOfBook: demoDay,
        dayKey: isFreshBookScenario ? '2026-10-02' : '2026-10-17',
        atTick: demoDay * 1440,
        daypart: snap.companion.daypart,
        season: '春季',
        weather: '微风',
        lightsOutFrozen: snap.companion.lightsOut,
        online: !snap.companion.lightsOut,
      },
      taozi: {
        placeId,
        placeLabel,
        inRoom: placeId === 'room',
        expectedReturnAtMs: null,
        occupation: snap.pomodoro.phase === 'focus' && snap.pomodoro.status !== 'idle' ? 'pomodoro_focus' : fakeAttendance === 'co_attending' ? 'co_attending' : 'idle',
        attendance: fakeAttendance,
        activitySummary: fakeAttendance === 'co_attending' ? `正和你一起在${placeLabel}` : `在${placeLabel}安静待着`,
      },
      terminalSeat: {
        seatActorId: fakeSeatActorId,
        seatActorLabel: seatLabel,
        isHostCompanion: isHost,
        borrowSessionId: fakeBorrowId,
        activeChannelId: fakeChannelId,
        channels: isHost
          ? [
              { channelId: 'private', kind: 'private', label: '桌前私聊' },
              { channelId: 'room_public', kind: 'room_public', label: '房间见闻' },
              { channelId: 'letter', kind: 'letter', label: '书页笺言' },
            ]
          : [{ channelId: `dm.${fakeSeatActorId}`, kind: 'resident_dm', label: `与${seatLabel}的跨墙暂聊`, counterpartActorId: fakeSeatActorId, counterpartLabel: seatLabel }],
        canUseProjectWorkspace: isHost,
        addressVersion: fakeAddressVersion,
        ...(!isHost ? { borrowedNote: `${seatLabel}正借用桌前终端与你通话；此席位隔离了桃子的私聊与项目目录。` } : {}),
      },
      chronicle: isFreshBookScenario
        ? { interludes: [], residents: [], specimens: [] }
        : {
            interludes: [],
            residents: [
              {
                actorId: 'linwan',
                currentAppellation: '林湾',
                firstMetDay: 8,
                whoFacet: '常在河岸与防波堤边整理木栅的邻居。',
                familiarPlacesFacet: ['海堤', '缓流回水弯'],
                recentTraceFacet: '刚路过下游木桥。',
                sharedHistoryFacet: [{ dayOfBook: 13, summary: '提到西岸春樱正落进回水弯。' }],
                canBorrowTerminal: true,
              },
              {
                actorId: 'qingxi',
                currentAppellation: '晴汐',
                firstMetDay: 13,
                firstMetAppellation: '翻图鉴的来客',
                whoFacet: '带着速写本在河湾写生的植物爱好者。',
                familiarPlacesFacet: ['缓流回水弯', '旧书店'],
                recentTraceFacet: '13:12 在回水弯看见整片花筏，并给桃子发了消息。',
                sharedHistoryFacet: [{ dayOfBook: 13, summary: '在旧书店递回半描高山栎叶脉纸。' }],
                canBorrowTerminal: true,
              },
            ],
            specimens: [
              {
                entityId: 'spec.oak-leaf',
                label: '半描的高山栎叶脉纸',
                placeLabel: '旧书店',
                acquiredDay: 13,
                currentRevision: 1,
                currentVariant: 'oak-leaf-half-penciled',
                revisions: [{ revision: 1, dayOfBook: 13, variant: 'oak-leaf-half-penciled', label: '半描的高山栎叶脉纸' }],
              },
            ],
          },
      activeDraft: fakeDraft,
      bookDayRange: isFreshBookScenario ? { firstDay: 1, latestDay: 1, totalDays: 1 } : { firstDay: 13, latestDay: 16, totalDays: 4 },
      availableDays: isFreshBookScenario
        ? [{ dayOfBook: 1, dayKey: '2026-10-02', hasVisual: false, isInterlude: false }]
        : [
            { dayOfBook: 13, dayKey: '2026-10-14', hasVisual: fakeCandidateStatus === 'adopted', hasLateCandidate: fakeCandidateStatus === 'pending_review', isInterlude: false },
            { dayOfBook: 16, dayKey: '2026-10-17', hasVisual: fakeCandidateStatus === 'adopted', hasLateCandidate: false, isInterlude: false },
          ],
      residentMessages: !isHost ? (fakeResidentThreads.get(threadKey) ?? []) : [],
    }
    return {
      ...snap,
      worldLive: snap.worldLive ?? worldLive,
      liveVisualSlot: snap.liveVisualSlot ?? buildFakeVisualSlot(demoDay, placeId, placeLabel, 'taozi'),
    }
  }

  function withEpoch(snapshot: AppSnapshot): AppSnapshot {
    generation += 1
    return enrichWithFakeLivingWorld(withDemoWorld({ ...snapshot, epoch: `fake-${generation}`, revision: 1 }))
  }
  function emit(reason: AppEvent['reason']) {
    const event: AppEvent = {
      protocolVersion: 1, epoch: current.epoch, revision: current.revision,
      occurredAtMs: current.clock.nowMs, type: 'state.snapshot', reason, snapshot: current,
    }
    for (const listener of listeners) listener(event)
  }
  function ack(command: AppCommand, error?: PublicErrorCode): CommandAck {
    const head = { protocolVersion: 1 as const, requestId: command.requestId, epoch: current.epoch }
    return error ? { ...head, status: 'rejected', error: { code: error, retryable: false } } : { ...head, status: 'accepted' }
  }
  function commit(patch: Partial<AppSnapshot>, reason: AppEvent['reason']) {
    const previous = current.pomodoro
    const merged = withDemoWorld({ ...current, ...patch, revision: current.revision + 1 })
    delete merged.worldLive
    delete merged.liveVisualSlot
    current = enrichWithFakeLivingWorld(merged)
    if (patch.pomodoro) {
      const view = current.pomodoro
      current.pomodoro = { ...view, completedCount: Math.max(0, view.focusIndex - (view.phase === 'focus' ? 1 : 0)) }
      // A draft or confirmation with the same deadline must not restart the preview countdown.
      if (view.phase !== previous.phase || view.status !== previous.status || view.endsAtMs !== previous.endsAtMs) anchor = { at: performance.now(), remaining: view.remainingMs }
    }
    emit(reason)
    watch()
  }

  /* —— 番茄钟 —— */
  function left(): number {
    const { pomodoro, clock } = current
    if (pomodoro.status !== 'running' || clock.frozen) return pomodoro.remainingMs
    return Math.max(0, anchor.remaining - (performance.now() - anchor.at) * clock.rate)
  }
  const run = (view: PomodoroView, remainingMs: number): PomodoroView =>
    ({ ...view, status: 'running', remainingMs, endsAtMs: current.clock.nowMs + remainingMs })
  /** 计时在跑就每帧看一眼，到点按主进程的规则翻到下一阶段 */
  function watch() {
    cancelAnimationFrame(frame)
    if (current.pomodoro.status !== 'running') return
    const tick = () => { if (left() <= 0) advance(false); else frame = requestAnimationFrame(tick) }
    frame = requestAnimationFrame(tick)
  }
  /** 专注到点或提前翻牌 → 休息（提前的不算完成）；休息到点 → 等你开始下一个，不自动开始 */
  function advance(interrupted: boolean) {
    const view = current.pomodoro
    const plan = view.plan
    if (!plan || view.phase === 'idle') return
    if (view.phase === 'focus') {
      const index = interrupted ? Math.max(0, view.focusIndex - 1) : view.focusIndex
      const long = !interrupted && index % plan.longBreakEvery === 0
      const duration = long ? plan.longBreakDurationMs : plan.shortBreakDurationMs
      commit({
        pomodoro: run({ ...view, phase: long ? 'long-break' : 'short-break', focusIndex: index, phaseDurationMs: duration }, duration),
        companion: { ...current.companion, mode: 'rest', pose: 'facing-user', expression: 'smile' },
      }, 'timer')
      return
    }
    const finished = view.focusIndex >= plan.plannedCount
    commit({ pomodoro: { ...view, phase: 'idle', status: 'idle', remainingMs: 0, endsAtMs: null, phaseDurationMs: 0, plan: { ...plan, status: finished ? 'finished' : 'confirmed' } } }, 'timer')
  }
  function pomodoroCommand(command: AppCommand): PublicErrorCode | undefined {
    const view = current.pomodoro
    const plan = view.plan
    const { lightsOut } = current.companion
    switch (command.type) {
      case 'pomodoro.plan': {
        // 草案只写 proposal：不动生效计划、进度和正在走的计时；已有草案就替换草案
        if (command.plan.plannedCount < view.focusIndex) return 'invalid-command'
        const next = { ...command.plan, id: `fake-plan-${++planCount}`, createdAtMs: current.clock.nowMs, status: 'proposed' as const, source: 'user' as const }
        commit({ pomodoro: { ...view, proposal: next } }, 'timer')
        return
      }
      case 'pomodoro.confirm': {
        const proposal = view.proposal
        if (!proposal || proposal.id !== command.planId) return 'invalid-command'
        if (proposal.plannedCount < view.focusIndex) return 'invalid-command'
        // 任何阶段都能确认：当前阶段照走，已完成的保留，总数换成新的
        const { proposal: _dropped, ...rest } = view
        void _dropped
        commit({ pomodoro: { ...rest, plan: { ...proposal, status: view.status === 'idle' && view.focusIndex === proposal.plannedCount ? 'finished' : 'confirmed' }, plannedCount: proposal.plannedCount } }, 'timer')
        return
      }
      case 'pomodoro.discard': {
        if (!view.proposal || view.proposal.id !== command.planId) return 'invalid-command'
        const { proposal: _dropped, ...rest } = view
        void _dropped
        commit({ pomodoro: rest }, 'timer')
        return
      }
      case 'pomodoro.start':
        if (lightsOut || view.status !== 'idle') return 'unavailable'
        if (!plan || plan.id !== command.planId || plan.status !== 'confirmed' || view.focusIndex >= plan.plannedCount) return 'invalid-command'
        commit({
          pomodoro: run({ ...view, phase: 'focus', focusIndex: view.focusIndex + 1, phaseDurationMs: plan.focusDurationMs }, plan.focusDurationMs),
          companion: { ...current.companion, mode: 'quiet', pose: 'desk-computer', expression: 'think' },
        }, 'timer')
        return
      case 'pomodoro.pause':
        if (view.status !== 'running') return 'unavailable'
        pausedByLights = false
        commit({ pomodoro: { ...view, status: 'paused', remainingMs: Math.round(left()), endsAtMs: null } }, 'timer')
        return
      case 'pomodoro.resume':
        if (view.status !== 'paused' || lightsOut) return 'unavailable'
        commit({ pomodoro: run(view, view.remainingMs) }, 'timer')
        return
      case 'pomodoro.stop':
        if (!plan || plan.status === 'finished') return 'unavailable'
        commit({
          pomodoro: { ...idleTimer(), plan: { ...plan, status: 'finished' }, plannedCount: view.plannedCount, focusIndex: Math.max(0, view.focusIndex - (view.phase === 'focus' ? 1 : 0)),
            ...(view.proposal ? { proposal: view.proposal } : {}) },
          companion: { ...current.companion, mode: 'rest' },
        }, 'timer')
        return
      default:
        return 'unavailable'
    }
  }

  watch()
  return {
    get scenarioId() { return scenarioId },
    setScenario(id) {
      scenarioId = id
      current = withEpoch(SCENARIOS[id])
      anchor = { at: performance.now(), remaining: current.pomodoro.remainingMs }
      pausedByLights = false
      emit('restore')
      watch()
    },
    skipPhase() { if (current.pomodoro.status !== 'idle') advance(false) },
    simulateRestore() {
      restoreCount += 1
      current = withEpoch({ ...current, backup: { status: 'restored', operationId: `fake-restore-${Math.round(performance.timeOrigin)}-${restoreCount}`,
        incoming: { savedAtMs: current.clock.nowMs, source: 'fake', pageCount: 2, messageCount: 18, memoryCount: 6, deliveryCount: 2 } } })
      emit('restore')
    },
    simulateLife(kind) {
      const now = current.clock.nowMs
      const life: LifeView = current.life ?? { dayKey: '2026-10-17', userSchedule: 'rest', locationId: 'room', settledUntilMs: now, agenda: [], outings: [], items: [] }
      const companion = current.companion
      if (kind === 'depart') {
        if (life.locationId !== 'room' || companion.sleeping || companion.pose === 'sleeping') return
        const choices = current.world?.places.filter(place => place.hasArt) ?? []
        const destination = choices[life.outings.length % choices.length]
        if (!destination) return
        const place = destination.id
        const outing: OutingView = { id: `out-fake-${life.outings.length + 1}`, place, worldId: destination.worldId, authority: 'local-rule', source: { kind: 'pack', packId: place, packVersion: '1.0.0' }, startsAtMs: now, returnsAtMs: now + 150 * 60_000, acquiredAtMs: now + 90 * 60_000, item: destination.souvenirs[0]?.id ?? null, status: 'away', settledAtMs: null, offline: false }
        commit({ life: { ...life, locationId: place, outings: [...life.outings, outing] }, companion: { ...companion, locationId: place } }, 'task')
      } else if (kind === 'return') {
        const outing = life.outings.find((item) => item.status === 'away')
        if (!outing) return
        const items = [...life.items, ...(outing.item ? [{ id: `item.${outing.id}`, outingId: outing.id, dayKey: life.dayKey, place: outing.place, kind: outing.item, worldId: outing.worldId, authority: outing.authority, source: { ...outing.source }, acquiredAtMs: outing.acquiredAtMs, display: 'desk' as const }] : [])]
        commit({
          life: { ...life, locationId: 'room', outings: life.outings.map((item) => item.id === outing.id ? { ...item, status: 'returned', settledAtMs: now } : item), items: items.map((item, i) => ({ ...item, display: i >= items.length - 3 ? 'desk' : 'drawer' })) },
          companion: { ...companion, locationId: 'room', mode: 'rest', pose: 'facing-user', expression: 'smile' },
          messages: [...current.messages, { id: `back-${outing.id}`, role: 'assistant', text: outing.place === 'lca.place.coast' ? '回来了。海边风很大，捡了一个贝壳。' : '回来了。秋千那儿落了好多叶子，带了一片。', createdAtMs: now, status: 'complete', emotion: 'smile' }],
        }, 'task')
      } else if (kind === 'sleep') {
        if (companion.locationId !== 'room') return
        commit({ companion: { ...companion, sleeping: true, pose: 'sleeping', expression: 'calm' } }, 'mode')
      } else if (kind === 'wake') {
        commit({ companion: { ...companion, sleeping: false, mode: 'rest', pose: 'facing-user', expression: 'calm' } }, 'mode')
      } else {
        const order = ['morning', 'day', 'evening', 'night'] as const
        commit({ companion: { ...companion, daypart: order[(order.indexOf(companion.daypart) + 1) % order.length] } }, 'mode')
      }
    },
    async getSnapshot() { return current },
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    async dispatch(command) {
      if (command.epoch !== current.epoch) {
        return { protocolVersion: 1, requestId: command.requestId, epoch: current.epoch, status: 'rejected', error: { code: 'stale-epoch', retryable: true } }
      }
      if (command.type.startsWith('onboarding.')) {
        const profile = current.onboarding ?? { status: 'needed' as const, userName: null, characterName: '桃子', completedAtMs: null }
        if (command.type === 'onboarding.profile') {
          const next = { ...profile, ...(command.userName !== undefined ? { userName: command.userName.trim() || null } : {}), ...(command.characterName !== undefined ? { characterName: command.characterName.trim() || '桃子' } : {}) }
          if (command.aboutUser !== undefined) { if (command.aboutUser.trim()) next.aboutUser = command.aboutUser.trim(); else delete next.aboutUser }
          commit({ onboarding: next }, 'connection')
        }
        else if (command.type === 'onboarding.complete') commit({ onboarding: { ...profile, status: 'completed', completedAtMs: profile.completedAtMs ?? current.clock.nowMs } }, 'connection')
        else if (command.type === 'onboarding.reset') commit({ onboarding: { ...profile, status: 'needed', completedAtMs: null } }, 'connection')
        return ack(command)
      }
      const view = current.pomodoro
      if (command.type === 'mode.set') {
        // 专注时把门牌翻到“休息”＝提前结束这一段（技术方案 §3.5）
        const interrupt = command.mode === 'rest' && !current.companion.lightsOut && view.phase === 'focus' && view.status !== 'idle'
        commit({ companion: { ...current.companion, mode: command.mode } }, 'mode')
        if (interrupt) advance(true)
        return ack(command)
      }
      if (command.type === 'lights.set') {
        commit({ companion: { ...current.companion, lightsOut: command.lightsOut } }, 'mode')
        if (command.lightsOut && view.status === 'running') {
          pausedByLights = true
          commit({ pomodoro: { ...view, status: 'paused', remainingMs: Math.round(left()), endsAtMs: null } }, 'timer')
        } else if (!command.lightsOut && view.status === 'paused' && pausedByLights) {
          pausedByLights = false
          commit({ pomodoro: run(view, view.remainingMs) }, 'timer')
        }
        return ack(command)
      }
      if (command.type === 'backup.export') {
        if (current.backup && ['exporting', 'validating', 'restoring'].includes(current.backup.status)) return ack(command, 'unavailable')
        commit({ backup: { status: 'exporting', operationId: `fake-export-${current.revision}` } }, 'task')
        // 预览里没有原生对话框：过一会儿当作写好了
        const startedAt = performance.now()
        const wait = () => {
          if (current.backup?.status !== 'exporting') return
          if (performance.now() - startedAt < 1200) { requestAnimationFrame(wait); return }
          commit({ backup: { status: 'exported', operationId: current.backup.operationId, archiveId: 'fake-archive', exportedAtMs: current.clock.nowMs } }, 'task')
        }
        requestAnimationFrame(wait)
        return ack(command)
      }
      if (command.type === 'backup.cancel') {
        commit({ backup: { status: 'idle' } }, 'task')
        return ack(command)
      }
      // 引用回忆：问题作为你的话进对话，“正在回忆”一会儿，再来一句假回答；只为看画面，不是回忆的真实行为
      if (command.type === 'history.recall' && current.history) {
        const page = fakePages[command.anchor.sessionId]
        if (!page?.recallable.includes(command.anchor.messageId) || current.history.recall.status === 'recalling') return ack(command, 'unavailable')
        const requestId = command.requestId
        commit({
          messages: [...current.messages, { id: `q-${requestId}`, role: 'user', text: command.question, createdAtMs: current.clock.nowMs, status: 'complete' }],
          history: { ...current.history, recall: { status: 'recalling', requestId, anchor: command.anchor, dayKey: page.dayKey, sourceCount: 3, ...photoOf(command.anchor.sessionId) } },
        }, 'task')
        const startedAt = performance.now()
        const wait = () => {
          if (current.history?.recall.requestId !== requestId) return
          if (performance.now() - startedAt < 2600) { requestAnimationFrame(wait); return }
          commit({
            messages: [...current.messages, { id: `r-${requestId}`, role: 'assistant', text: '嗯，那天你说写完了想喝点热的。所以杯子是那天记下的。', createdAtMs: current.clock.nowMs, status: 'complete', emotion: 'smile' }],
            history: { ...current.history!, recall: { ...current.history!.recall, status: 'ready' } },
          }, 'task')
        }
        requestAnimationFrame(wait)
        return ack(command)
      }
      // 书桌作品：停下／接着做只改状态，步数不动；“看看”是原生预览，预览里没有
      if ((command.type === 'life.work.pause' || command.type === 'life.work.resume') && current.life?.work) {
        const work = current.life.work
        const job = work.jobs.find((item) => item.id === command.workId)
        const next = command.type === 'life.work.pause' ? (job?.status === 'running' ? 'paused' : null) : (job && ['paused', 'interrupted'].includes(job.status) ? 'running' : null)
        if (!job || !next) return ack(command, 'unavailable')
        commit({ life: { ...current.life, work: { ...work, runningId: next === 'running' ? job.id : null, jobs: work.jobs.map((item) => item.id === job.id ? { ...item, status: next, reason: next === 'paused' ? 'user' : undefined } : item) } } }, 'task')
        return ack(command)
      }
      // 礼物架上点得通：提议的可以开始（只在专注里）或不要，做着的可以停下；做没做好仍是假数据
      if ((command.type === 'gift.start' || command.type === 'gift.cancel') && current.gifts) {
        const gift = current.gifts.items.find((item) => item.id === command.giftId)
        const focusing = view.phase === 'focus' && view.status === 'running'
        const next = command.type === 'gift.start' ? (gift?.status === 'proposed' && focusing ? 'making' : null) : (gift && ['proposed', 'making'].includes(gift.status) ? 'cancelled' : null)
        if (!gift || !next) return ack(command, 'unavailable')
        commit({ gifts: { ...current.gifts, items: current.gifts.items.map((item) => item.id === gift.id ? { ...item, status: next } : item) } }, 'task')
        return ack(command)
      }
      // 问答：只为在预览里看操作反馈，不是真实执行
      if (current.question?.status === 'waiting' && (command.type === 'question.answer' || command.type === 'question.dismiss') && command.questionId === current.question.id) {
        // 回答写成你的话：一问只写答案，几问一问一行（同主进程 questions/service.ts answerText）
        const items = current.question.items ?? []
        const text = command.type !== 'question.answer' ? '' : 'answer' in command ? command.answer
          : command.answers.map((answer, index) => [[answer.selected.join('、'), answer.custom ?? ''].filter(Boolean).join('；'), index] as const).filter(([line]) => line)
            .map(([line, index]) => items.length > 1 ? `${items[index].header ?? items[index].question}：${line}` : line).join('\n')
        commit({ question: undefined, messages: text ? [...current.messages, { id: `ans-${command.requestId}`, role: 'user', text, createdAtMs: current.clock.nowMs, status: 'complete' }] : current.messages }, 'message')
        return ack(command)
      }
      if (command.type === 'world.seat.select') {
        const clean = normalizeWorldEntityId(command.seatActorId)
        fakeSeatActorId = clean
        fakeBorrowId = clean === 'taozi' ? 'host' : `borrow-${++generation}`
        fakeChannelId = clean === 'taozi' ? (command.channelId ?? 'private') : `dm.${clean}`
        fakeAddressVersion += 1
        commit({}, 'mode')
        return ack(command)
      }
      if (command.type === 'world.seat.return_host') {
        fakeSeatActorId = 'taozi'
        fakeBorrowId = 'host'
        fakeChannelId = 'private'
        fakeAddressVersion += 1
        commit({}, 'mode')
        return ack(command)
      }
      if (command.type === 'world.channel.select') {
        fakeChannelId = command.channelId
        fakeAddressVersion += 1
        commit({}, 'mode')
        return ack(command)
      }
      if (command.type === 'world.draft.sketch') {
        fakeDraft = { draftId: 'draft.fake.1', placeId: command.placeId, label: command.label, stage: 'pencil_draft', surfaceTraces: [] }
        commit({}, 'task')
        return ack(command)
      }
      if (command.type === 'world.draft.erase') {
        fakeDraft = null
        commit({}, 'task')
        return ack(command)
      }
      if (command.type === 'world.draft.commit' && fakeDraft) {
        fakeDraft = { ...fakeDraft, stage: 'committed', committedDay: 16, surfaceTraces: ['footprints'] }
        commit({}, 'task')
        return ack(command)
      }
      if (command.type === 'world.attendance.invite') {
        fakeAttendance = 'co_attending'
        commit({}, 'mode')
        return ack(command)
      }
      if (command.type === 'world.attendance.leave') {
        fakeAttendance = 'none'
        commit({}, 'mode')
        return ack(command)
      }
      if (command.type === 'world.builtin_seeds.set' || command.type === 'atelier.studio.open' || command.type === 'atelier.workspace.use_builtin') {
        commit({}, 'mode')
        return ack(command)
      }
      if (command.type === 'atelier.candidate.decide') {
        fakeCandidateStatus = command.decision === 'adopt' ? 'adopted' : command.decision === 'stash' ? 'stashed' : 'rejected'
        commit({}, 'task')
        return ack(command)
      }
      if (command.type === 'atelier.slot.render') {
        fakeCandidateStatus = 'pending_review'
        commit({}, 'task')
        return ack(command)
      }
      if (command.type === 'message.send.scoped') {
        if (fakeSeatActorId !== 'taozi') {
          const seatLabel = fakeSeatActorId === 'linwan' ? '林湾' : fakeSeatActorId === 'qingxi' ? '晴汐' : '画材店主'
          const threadKey = `${fakeSeatActorId}:${fakeBorrowId}:${fakeChannelId}`
          const list = [...(fakeResidentThreads.get(threadKey) ?? [])]
          list.push({
            id: `fake-u-${command.requestId}`,
            seatActorId: fakeSeatActorId,
            speakerLabel: '你',
            borrowSessionId: fakeBorrowId,
            channelId: fakeChannelId,
            role: 'user',
            text: command.text,
            atMs: current.clock.nowMs,
            ...(command.quotes ? { quotes: command.quotes } : {}),
          })
          list.push({
            id: `fake-r-${command.requestId}`,
            seatActorId: fakeSeatActorId,
            speakerLabel: seatLabel,
            borrowSessionId: fakeBorrowId,
            channelId: fakeChannelId,
            role: 'resident',
            text: `（${seatLabel}在独立借用窗口里回了一句：刚才回水弯那片花筏真好看，等桃子回来我们也告诉她。）`,
            atMs: current.clock.nowMs + 1000,
          })
          fakeResidentThreads.set(threadKey, list)
          commit({}, 'message')
          return ack(command)
        }
      }
      // 其余命令明确拒绝，不假装执行过
      return ack(command, command.type.startsWith('pomodoro.') ? pomodoroCommand(command) : 'unavailable')
    },
    async readEvidence(ref) {
      const view = evidence[ref]
      if (!view) throw new Error('evidence not found')
      return view
    },
    async readMemberSteps(address) {
      const member = current.collaboration?.members.find((entry) => JSON.stringify(entry.address) === JSON.stringify(address) && entry.mode !== 'root')
      if (!member) throw new Error('LCA_MEMBER_STEPS_UNAVAILABLE')
      return fakeMemberSteps(member)
    },
    async readSession(id) {
      const page = fakePages[id]
      if (!page) throw new Error('SESSION_UNAVAILABLE')
      return { sessionId: id, dayKey: page.dayKey, messages: page.messages, truncated: false, recallableMessageIds: page.recallable, ...photoOf(id) }
    },
    // 封页小样：预览里用画布现画一张印刷页（真实的是主进程渲染并存进私人资产的 PNG）
    async readOpticalMemory(frameId) {
      const frame = current.opticalMemory?.frames.find((item) => item.id === frameId)
      const impressions = fakeImpressions[frameId]
      if (!frame || !impressions) throw new Error('OPTICAL_UNAVAILABLE')
      return { frameId, imageUrl: printedPage(fakePages[frame.sessionId]?.messages.map((m) => `${m.role === 'user' ? '你' : '她'}：${m.text}`) ?? []), impressions, uncertainty: 'unreviewed-impression' }
    },
    // 和主进程一样：没解锁就打不开
    async readDiary(id) {
      const entry = current.diary?.entries.find((item) => item.id === id)
      const text = fakeDiary[id]
      if (!entry?.unlocked || !text) throw new Error('DIARY_LOCKED')
      return { id, dayKey: entry.dayKey, text, key: 'A1B2C3D4E5F60718', subjective: true }
    },
    async readBookPage(query): Promise<BookPageView> {
      const day = query?.dayOfBook ?? 13
      const isDay13 = day <= 13
      return {
        moment: {
          bookId: 'local',
          branchId: 'main',
          dayOfBook: day,
          dayKey: isDay13 ? '2026-10-14' : '2026-10-17',
          atTick: day * 1440,
          eventId: `ev.d${day}`,
          observerId: isDay13 ? 'qingxi' : 'taozi',
          isLiveHead: day >= 16,
        },
        placeId: isDay13 ? 'slow-bend' : 'coast',
        placeLabel: isDay13 ? '缓流回水弯' : '海堤',
        daypart: 'day',
        weather: '微风',
        actors: isDay13
          ? [{ actorId: 'qingxi', appellationAtPage: '翻图鉴的来客', roleNote: '在西岸俯身写生花筏', todayMarginalia: { recognizedLabel: '晴汐', recognizedDay: 15 } }]
          : [],
        artifacts: isDay13
          ? [
              {
                entityId: 'spec.hanaikada-band',
                labelAtPage: '河湾花筏带速写',
                stateRevision: 1,
                artifactVariant: 'hanaikada-band',
                descriptionAtPage: '13:12 回水弯聚起的粉白花筏；13:20 渡船驶过后化作下游木桥散花。',
                citable: true,
              },
            ]
          : [],
        entries: isDay13
          ? [
              { id: 'ev.h01.1312', atTick: 18072, kind: 'scene', placeLabel: '缓流回水弯', summary: '13:12 西岸春樱落瓣在缓流区聚成花筏。', witnessIds: ['qingxi'] },
              { id: 'ev.h01.1325', atTick: 18085, kind: 'scene', placeLabel: '下游木桥', summary: '13:25 渡船驶过后，桃子在木桥只看见水面散开的花瓣。', witnessIds: ['taozi'] },
            ]
          : [],
        worldDraft: fakeDraft,
        visualSlot: buildFakeVisualSlot(day, isDay13 ? 'slow-bend' : 'coast', isDay13 ? '缓流回水弯' : '海堤', isDay13 ? 'qingxi' : 'taozi'),
        previousDay: day > 13 ? 13 : null,
        nextDay: day < 16 ? 16 : null,
        availableDays: [
          { dayOfBook: 13, dayKey: '2026-10-14', hasVisual: fakeCandidateStatus === 'adopted', hasLateCandidate: fakeCandidateStatus === 'pending_review', isInterlude: false },
          { dayOfBook: 16, dayKey: '2026-10-17', hasVisual: fakeCandidateStatus === 'adopted', hasLateCandidate: false, isInterlude: false },
        ],
      }
    },
    async readAtelierAsset(viewToken) {
      const dataUrl = previewIllustrationDataUrl(viewToken.includes('d13') ? '第 13 页 · 缓流回水弯花筏' : '第 16 页 · 书页插画')
      return dataUrl ? { viewToken, mime: 'image/png', dataUrl, width: 480, height: 300 } : null
    },
  }
}

export function scenarioFromUrl(search: string): ScenarioId {
  const id = new URLSearchParams(search).get('scenario')
  return id && id in SCENARIOS ? (id as ScenarioId) : DEFAULT_SCENARIO
}
