import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import type {
  BookPageQuery,
  BookPageView,
  BreakHandoffItem,
  BreakHandoffSlipView,
  CitedArtifactRef,
  PageVisualSlot,
  PomodoroView,
  PublicErrorCode,
  TerminalChannelOption,
  TerminalSeatView,
  WorldDraftSurfaceTrace,
  WorldInterludeSummary,
  WorldLiveView,
  WorldRuntimeCommand,
} from '../../shared'
import { makeScopedDraftKey, normalizeWorldEntityId, parseScopedDraftKey } from '../../shared'
import type { Clock } from '../clock'
import { deriveDaypart } from '../clock/daypart'
import type { ResidentMindPort } from '../model/task-ports'
import type { Scheduler } from '../scheduler'
import type { WorkDelegationService } from '../work/delegation'
import {
  calendarDayKey,
  WorldKernelEngine,
  type VisualMomentFacts,
  type WorldScenarioCartridge,
} from './engine/entelecheia-bridge'
import type { BetterSqliteWorldAdapter } from './storage/world-sqlite'

export interface ScopedResidentMessage {
  id: string
  seatActorId: string
  borrowSessionId: string
  channelId: string
  role: 'user' | 'resident'
  text: string
  atMs: number
  quotes?: readonly CitedArtifactRef[]
}

export interface WorldRuntimeServiceOptions {
  sqlite: BetterSqliteWorldAdapter
  clock: Clock
  scheduler?: Scheduler
  getResidentMind?: () => ResidentMindPort | null
  getCompilerMind?: () => ResidentMindPort | null
  getResidentStream?: () => ResidentMindPort | null
  delegation?: WorkDelegationService
  /** Routes Taozi's host-seat message to her DSH execution pipeline. */
  sendToDsh?: (input: {
    text: string
    requestId: string
    commandHash: string
    quotes?: readonly CitedArtifactRef[]
    worldBranchId: string
    worldSeq: number
  }) => void
  /** Optional Phase 3 visual slot compiler hook. */
  buildVisualSlot?: (facts: VisualMomentFacts) => PageVisualSlot | undefined
  /** Optional day-level visual activity summary across non-Taozi/mid-day slots. */
  summarizeDayVisual?: (worldId: string, branchId: string, dayOfBook: number) => { hasAdopted: boolean; hasLateCandidate: boolean } | undefined
  /** Called whenever a borrowed-resident stream emits a reply or error. */
  onResidentReply?: (message: ScopedResidentMessage) => void
  changed: () => void
  /** Step cadence in ms (default 5 minutes on unified Scheduler). */
  stepIntervalMs?: number
  /** Scenario cartridge: default `'minimal'` (pure room/coast/swing + taozi); `'hanaikada'` loads legacy demo cast. */
  scenarioCartridge?: WorldScenarioCartridge
}

const HOST_CHANNELS: readonly TerminalChannelOption[] = [
  { channelId: 'private', kind: 'private', label: '桌前私聊' },
  { channelId: 'room_public', kind: 'room_public', label: '房间见闻' },
  { channelId: 'letter', kind: 'letter', label: '书页笺言' },
]

/**
 * Always-on Living World Runtime Service (no dev-dir regex / `LCA_BOOK_LAB` gate).
 * Owns:
 * - Unified Clock + Scheduler world stepping (zero raw `Date.now` / `setInterval`).
 * - Lights-out complete freeze & clean re-anchor.
 * - Pomodoro in-situ co-focus (NO room teleportation) + Focus queue + BreakHandoffSlip.
 * - Cross-wall terminal seat isolation (`canUseProjectWorkspace: false` on every borrowed seat)
 *   with monotonic `addressVersion` confirmation.
 * - `recontinue` O(1) CoW branch fork/undo hooks & `.lca-save` snapshot export.
 */
export function createWorldRuntimeService(options: WorldRuntimeServiceOptions) {
  const { sqlite, clock, scheduler } = options
  const engine = new WorldKernelEngine({
    sqlite,
    clock,
    getResidentMind: options.getResidentMind,
    getCompilerMind: options.getCompilerMind,
    scenarioCartridge: options.scenarioCartridge,
  })

  let lightsOutFrozen = false
  let stepping = false
  let stepAbort: AbortController | null = null
  let buildVisualSlotHook = options.buildVisualSlot
  let summarizeDayVisualHook = options.summarizeDayVisual

  // Pomodoro in-situ co-focus queue & break handoff slip
  let pomodoroFocusActive = false
  let activeFocusIndex = 0
  let queuedDuringFocus: BreakHandoffItem[] = []
  let breakHandoffSlip: BreakHandoffSlipView | null = null

  // Cross-wall terminal seat state (authoritative in main)
  let seatActorId = 'taozi'
  let borrowSessionId = 'host'
  let activeChannelId = 'private'
  let addressVersion = 1
  const residentThreads = new Map<string, ScopedResidentMessage[]>()

  const resolveSeatChannels = (actorId: string): readonly TerminalChannelOption[] => {
    if (actorId === 'taozi') return HOST_CHANNELS
    const resident = engine.getResident(actorId)
    const label = resident
      ? engine.resolveAppellationAt('taozi', actorId, engine.getCurrentTick()).appellationAtPage
      : actorId
    return [
      {
        channelId: `dm.${actorId}`,
        kind: 'resident_dm',
        label: `与${label}的跨墙暂聊`,
        counterpartActorId: actorId,
        counterpartLabel: label,
      },
    ]
  }

  const getTerminalSeat = (): TerminalSeatView => {
    const isHost = seatActorId === 'taozi'
    const label = isHost
      ? '桃子'
      : engine.resolveAppellationAt('taozi', seatActorId, engine.getCurrentTick()).appellationAtPage
    return {
      seatActorId,
      seatActorLabel: label,
      isHostCompanion: isHost,
      borrowSessionId,
      activeChannelId,
      channels: resolveSeatChannels(seatActorId),
      // Hard security invariant: borrowed resident seats NEVER get project workspace access.
      canUseProjectWorkspace: isHost,
      addressVersion,
      ...(!isHost ? { borrowedNote: `${label}正借用桌前终端与你通话；此席位不能访问你的本地项目区或桃子主会话。` } : {}),
    }
  }

  const pushFocusQueueItem = (item: BreakHandoffItem) => {
    if (!pomodoroFocusActive) return
    queuedDuringFocus.push(item)
    if (queuedDuringFocus.length > 24) queuedDuringFocus = queuedDuringFocus.slice(-24)
  }

  const settleOfflineIfNeeded = (): WorldInterludeSummary | null => {
    const nowMs = clock.nowMs()
    const settledMs = sqlite.getSettledWallMs()
    if (lightsOutFrozen || nowMs <= settledMs) return null
    const gapMs = nowMs - settledMs
    if (gapMs < 12 * 3_600_000) {
      sqlite.setSettledWallMs(nowMs)
      return null
    }
    return engine.settleOfflineInterlude({ fromWallMs: settledMs, toWallMs: nowMs, allowQuiet: true })
  }

  const stepOnce = async (online = true): Promise<void> => {
    if (lightsOutFrozen || stepping) return
    stepping = true
    const abort = new AbortController()
    stepAbort = abort
    try {
      const nowMs = clock.nowMs()
      const nowTick = engine.getCurrentTick(nowMs)
      const dayOfBook = engine.getCurrentDayOfBook(nowMs)
      const dayKey = calendarDayKey(clock, nowMs)
      const eco = await engine.advanceEcologyIfDue({
        nowTick,
        dayOfBook,
        dayKey,
        signal: abort.signal,
      })
      const committed = await engine.stepResidentsOnce({
        nowTick,
        dayOfBook,
        dayKey,
        online,
        signal: abort.signal,
      })
      sqlite.setSettledWallMs(nowMs)
      if (eco.changed || committed.some(c => c.committed)) {
        if (pomodoroFocusActive) {
          for (const c of committed) {
            if (!c.committed || !c.eventId) continue
            const ev = engine.getCurrentTables().records.get(`event:${c.eventId}`) as { summary?: string; placeLabel?: string } | undefined
            if (ev?.summary) {
              pushFocusQueueItem({
                id: c.eventId,
                kind: 'world_note',
                summary: ev.summary,
                atTick: nowTick,
                pageDay: dayOfBook,
                ...(ev.placeLabel ? { placeLabel: ev.placeLabel } : {}),
              })
            }
          }
        }
        options.changed()
      }
    } finally {
      if (stepAbort === abort) stepAbort = null
      stepping = false
    }
  }

  // Startup offline interlude check (zero gap backfill if freshly migrated with settledWallMs === nowMs)
  settleOfflineIfNeeded()

  const intervalMs = Math.max(10_000, options.stepIntervalMs ?? 5 * 60_000)
  const scheduleId = 'world.runtime.step'
  scheduler?.schedule(scheduleId, clock.nowMs() + intervalMs, () => {
    if (!lightsOutFrozen) void stepOnce(true)
  }, { everyMs: intervalMs })

  const view = (): WorldLiveView => {
    const scope = sqlite.getScope()
    const nowMs = clock.nowMs()
    const cfg = engine.getConfig()
    const atTick = engine.getCurrentTick(nowMs)
    const dayOfBook = engine.getCurrentDayOfBook(nowMs)
    const dayKey = calendarDayKey(clock, nowMs)
    const pages = sqlite.listPageIndex(scope.branch)
    const firstDay = pages[0]?.dayOfBook ?? 1
    const latestDay = Math.max(dayOfBook, pages.at(-1)?.dayOfBook ?? 1)
    const activeDraft = engine.listDrafts(scope.branch).find(d => d.stage !== 'blank') ?? null
    const terminalSeat = getTerminalSeat()
    const availableDays = engine.listAvailableBookDays(scope.branch, buildVisualSlotHook, summarizeDayVisualHook)
    const rawResidentThread = !terminalSeat.isHostCompanion
      ? (residentThreads.get(`${scope.branch}:${seatActorId}:${borrowSessionId}:${activeChannelId}`) ?? [])
      : []

    return {
      engineMode: 'entelecheia-live',
      worldNow: {
        worldId: scope.world,
        branchId: scope.branch,
        epoch: scope.epoch,
        dayOfBook,
        dayKey,
        atTick,
        daypart: deriveDaypart(nowMs),
        season: cfg.season,
        weather: cfg.weather,
        lightsOutFrozen,
        online: !lightsOutFrozen,
        builtinResidentSeedsEnabled: engine.isBuiltinResidentSeedsEnabled(),
      },
      taozi: engine.getTaoziStatus(),
      terminalSeat,
      breakHandoffSlip,
      pendingDelegation: options.delegation?.pendingView() ?? null,
      activeWorkGrant: options.delegation?.activeGrantView() ?? null,
      chronicle: engine.buildChronicle(scope.branch),
      activeDraft,
      bookDayRange: {
        firstDay,
        latestDay,
        totalDays: Math.max(1, latestDay - firstDay + 1),
      },
      availableDays,
      residentMessages: rawResidentThread.map(m => ({
        id: m.id,
        seatActorId: m.seatActorId,
        speakerLabel: m.role === 'user' ? '你' : terminalSeat.seatActorLabel,
        borrowSessionId: m.borrowSessionId,
        channelId: m.channelId,
        role: m.role,
        text: m.text,
        atMs: m.atMs,
        ...(m.quotes ? { quotes: m.quotes } : {}),
      })),
    }
  }

  const readBookPage = (query: BookPageQuery = {}): BookPageView => {
    return engine.buildBookPage(query, buildVisualSlotHook, summarizeDayVisualHook)
  }

  const liveVisualSlot = (): PageVisualSlot | undefined => {
    if (!buildVisualSlotHook) return undefined
    const facts = engine.exportVisualFacts({})
    return buildVisualSlotHook(facts)
  }

  const setLightsOut = (nextLightsOut: boolean): void => {
    if (lightsOutFrozen === nextLightsOut) return
    lightsOutFrozen = nextLightsOut
    if (nextLightsOut) {
      stepAbort?.abort()
      options.delegation?.invalidateAll()
      sqlite.setSettledWallMs(clock.nowMs())
    } else {
      // Re-anchor cleanly without fabricating events during lights-out.
      sqlite.setSettledWallMs(clock.nowMs())
    }
    options.changed()
  }

  /**
   * Synchronize Pomodoro rhythm with Taozi's living-world status:
   * - Focus start: switches Taozi IN-SITU (`occupation: 'pomodoro_focus'`, `lockAutonomousMove: true`),
   *   NEVER teleporting her back to `room` if she is currently at the coast or bookshop!
   * - Short/long break: releases lock and emits `BreakHandoffSlipView` (explicitly `quiet: true` if empty).
   */
  const syncPomodoro = (pomodoro: Pick<PomodoroView, 'phase' | 'status' | 'focusIndex'>): void => {
    const nowMs = clock.nowMs()
    const atTick = engine.getCurrentTick(nowMs)
    const dayOfBook = engine.getCurrentDayOfBook(nowMs)
    const dayKey = calendarDayKey(clock, nowMs)
    const isFocusRunning = pomodoro.phase === 'focus' && pomodoro.status === 'running'
    const isBreak = (pomodoro.phase === 'short-break' || pomodoro.phase === 'long-break') && pomodoro.status === 'running'

    if (isFocusRunning && !pomodoroFocusActive) {
      pomodoroFocusActive = true
      activeFocusIndex = pomodoro.focusIndex
      queuedDuringFocus = []
      const currentTaozi = engine.getTaoziStatus()
      // Preserve `currentTaozi.placeId` strictly in-situ — NO teleportation to 'room'!
      engine.updateTaoziState({
        occupation: 'pomodoro_focus',
        lockAutonomousMove: true,
        activitySummary: `在${currentTaozi.placeLabel}安静陪你专注`,
      }, { atTick, dayOfBook, dayKey, reason: 'pomodoro_focus_start' })
      options.changed()
      return
    }

    if (pomodoroFocusActive && (isBreak || pomodoro.phase === 'idle')) {
      pomodoroFocusActive = false
      const currentTaozi = engine.getTaoziStatus()
      engine.updateTaoziState({
        occupation: 'idle',
        lockAutonomousMove: false,
        activitySummary: `在${currentTaozi.placeLabel}等你歇一会儿`,
      }, { atTick, dayOfBook, dayKey, reason: 'pomodoro_focus_end' })
      if (isBreak) {
        breakHandoffSlip = {
          id: `slip:${activeFocusIndex}:${nowMs}`,
          focusIndex: activeFocusIndex,
          collectedAtMs: nowMs,
          quiet: queuedDuringFocus.length === 0,
          items: [...queuedDuringFocus],
          dismissed: false,
        }
      }
      queuedDuringFocus = []
      options.changed()
    }
  }

  const dispatch = (
    command: WorldRuntimeCommand,
    meta: { requestId: string; commandHash: string },
  ): PublicErrorCode | undefined => {
    if (lightsOutFrozen && command.type !== 'world.break_slip.dismiss' && command.type !== 'world.seat.return_host') {
      return 'unavailable'
    }
    const nowMs = clock.nowMs()
    const atTick = engine.getCurrentTick(nowMs)
    const dayOfBook = engine.getCurrentDayOfBook(nowMs)
    const dayKey = calendarDayKey(clock, nowMs)

    switch (command.type) {
      case 'world.draft.sketch': {
        engine.sketchDraft({
          placeId: command.placeId,
          label: command.label,
          note: command.note,
          atTick,
          dayOfBook,
          dayKey,
        })
        options.changed()
        return undefined
      }
      case 'world.draft.erase': {
        const res = engine.eraseDraft({ draftId: command.draftId, atTick, dayOfBook, dayKey })
        if (!res) return 'invalid-command'
        options.changed()
        return undefined
      }
      case 'world.draft.commit': {
        const res = engine.commitDraft({ draftId: command.draftId, atTick, dayOfBook, dayKey })
        if (!res) return 'invalid-command'
        options.changed()
        return undefined
      }
      case 'world.seat.select': {
        const cleanSeat = normalizeWorldEntityId(command.seatActorId)
        if (cleanSeat === 'taozi') {
          seatActorId = 'taozi'
          borrowSessionId = 'host'
          activeChannelId = command.channelId && HOST_CHANNELS.some(c => c.channelId === command.channelId)
            ? command.channelId
            : 'private'
          addressVersion++
          options.changed()
          return undefined
        }
        const resident = engine.getResident(cleanSeat)
        if (!resident || !engine.canResidentBorrowTerminal(resident)) return 'permission-denied'
        options.delegation?.invalidateAll()
        seatActorId = resident.id
        borrowSessionId = `borrow-${randomUUID().slice(0, 12)}`
        activeChannelId = `dm.${resident.id}`
        addressVersion++
        options.changed()
        return undefined
      }
      case 'world.seat.return_host': {
        seatActorId = 'taozi'
        borrowSessionId = 'host'
        activeChannelId = 'private'
        addressVersion++
        options.changed()
        return undefined
      }
      case 'world.channel.select': {
        const channels = resolveSeatChannels(seatActorId)
        if (!channels.some(c => c.channelId === command.channelId)) return 'invalid-command'
        activeChannelId = command.channelId
        addressVersion++
        options.changed()
        return undefined
      }
      case 'world.break_slip.dismiss': {
        if (!breakHandoffSlip || breakHandoffSlip.id !== command.slipId) return 'invalid-command'
        breakHandoffSlip = { ...breakHandoffSlip, dismissed: true }
        options.changed()
        return undefined
      }
      case 'world.attendance.invite': {
        const current = engine.getTaoziStatus()
        if (current.occupation === 'pomodoro_focus') return 'unavailable'
        const placeExists = engine.getCurrentTables().records.has(`place:${command.placeId}`)
        if (!placeExists) return 'invalid-command'
        const placeLabel = (engine.getCurrentTables().records.get(`place:${command.placeId}`) as { label?: string } | undefined)?.label ?? command.placeId
        engine.updateTaoziState({
          placeId: command.placeId,
          attendance: 'co_attending',
          occupation: 'co_attending',
          activitySummary: `正和你一起在${placeLabel}`,
        }, { atTick, dayOfBook, dayKey, reason: 'co_attend_invite', recordEvent: true })
        options.changed()
        return undefined
      }
      case 'world.attendance.leave': {
        const current = engine.getTaoziStatus()
        engine.updateTaoziState({
          attendance: 'none',
          occupation: current.occupation === 'co_attending' ? 'idle' : current.occupation,
          activitySummary: `独自留在${current.placeLabel}`,
        }, { atTick, dayOfBook, dayKey, reason: 'co_attend_leave', recordEvent: true })
        options.changed()
        return undefined
      }
      case 'world.builtin_seeds.set': {
        engine.setBuiltinResidentSeedsEnabled(command.enabled, { atTick, dayOfBook, dayKey })
        options.changed()
        return undefined
      }
      case 'work.delegation.confirm':
      case 'work.delegation.chat_only':
      case 'work.delegation.revoke': {
        if (!options.delegation) return 'unavailable'
        const err = options.delegation.dispatch(command)
        options.changed()
        return err
      }
      case 'message.send.scoped': {
        const parsedKey = parseScopedDraftKey(command.draftKey)
        if (!parsedKey) return 'invalid-command'
        // Pre-send recipient & addressVersion confirmation guard (fixes U2/U3).
        if (command.expectedAddressVersion !== addressVersion) return 'stale-epoch'
        const scope = sqlite.getScope()
        const expectedKey = makeScopedDraftKey({
          bookId: scope.world,
          branchId: scope.branch,
          seatActorId,
          borrowSessionId,
          channelId: activeChannelId,
        })
        if (
          command.draftKey !== expectedKey
          || (command.seatActorId !== undefined && command.seatActorId !== seatActorId)
          || (command.channelId !== undefined && command.channelId !== activeChannelId)
        ) {
          return 'stale-epoch'
        }

        const text = command.text.trim()
        if (!text) return 'invalid-command'

        if (seatActorId === 'taozi') {
          if (!options.sendToDsh) return 'unavailable'
          const quotePrefix = command.quotes?.length
            ? `[引用册页：${command.quotes.map(q => `Day ${q.pageDay} · ${q.labelAtCitation} (v${q.stateRevision})`).join('；')}]\n`
            : ''
          options.sendToDsh({
            text: quotePrefix + text,
            requestId: meta.requestId,
            commandHash: meta.commandHash,
            quotes: command.quotes,
            worldBranchId: scope.branch,
            worldSeq: sqlite.getLatestSeq(scope.branch),
          })
          return undefined
        }

        // Borrowed resident seat: strictly isolated from DSH & project workspace!
        const resident = engine.getResident(seatActorId)
        if (!resident || !engine.canResidentBorrowTerminal(resident)) return 'permission-denied'
        const threadKey = `${scope.branch}:${seatActorId}:${borrowSessionId}:${activeChannelId}`
        const userEntry: ScopedResidentMessage = {
          id: `rmsg:${randomUUID()}`,
          seatActorId,
          borrowSessionId,
          channelId: activeChannelId,
          role: 'user',
          text,
          atMs: nowMs,
          ...(command.quotes?.length ? { quotes: command.quotes } : {}),
        }
        const list = residentThreads.get(threadKey) ?? []
        list.push(userEntry)
        residentThreads.set(threadKey, list)

        const currentAppellation = engine.resolveAppellationAt('taozi', seatActorId, atTick).appellationAtPage
        const streamPort = options.getResidentStream?.() ?? options.getResidentMind?.() ?? null
        const replyAtSeat = seatActorId
        const replyBorrowId = borrowSessionId
        const replyChannelId = activeChannelId

        void (async () => {
          let replyText: string
          if (streamPort) {
            try {
              const abort = new AbortController()
              const speechSlice = engine.speechSliceFor(replyAtSeat, ['taozi'], 'dm', atTick)
              const voice = speechSlice.speakerVoiceTexture
              const prop = speechSlice.speakerSealedIceberg?.cherishedPropSpec
              const voiceHints = voice
                ? [
                    `语感与词库：${voice.lexicalRegister}（句长倾向：${voice.sentenceLengthBias}）`,
                    `起头习惯：${voice.openingHabit}`,
                    `遇敏感或没把握话题时的自然带过方式：${voice.deflectionHabit}`,
                  ]
                : []
              const propHints = prop
                ? [
                    `你随身带着旧物「${prop.label}」（${prop.wearDetail}）${prop.originAnchor ? `，固定真实来历：${prop.originAnchor}` : ''}。除非话题自然触及，否则不主动炫耀；若被追问或反向诱导，严格按固定真实来历回答，绝不顺从改口。`,
                  ]
                : []
              const recentObs = speechSlice.shareableWithAudience
                .slice(-5)
                .map((o) => `- [${o.mode === 'seen' ? '亲见' : o.mode === 'heard' ? '听说' : '推知'}] ${o.topic}: ${speechSlice.entityLabels[o.subject] ?? o.subject}`)
              replyText = await streamPort.streamText({
                actorId: replyAtSeat,
                bucket: 'work',
                maxOutputTokens: 2048,
                signal: abort.signal,
                systemPrompt: [
                  `你是世界里的居民「${currentAppellation}」，此刻正借用桃子桌前的终端与对方短暂交谈。`,
                  `你的日常身份：${resident.whoFacet}；最近在：${resident.recentTraceFacet}。`,
                  ...voiceHints,
                  ...propHints,
                  ...(recentObs.length > 0 ? ['你可分享的真实见闻（严禁把听说认领为亲见）：', ...recentObs] : []),
                  '只输出自然第一人称口语回答，严禁夹带括号舞台动作描写（如“（轻笑）”“（叹气）”），严禁点题说教，且你无权访问对方电脑上的项目工作区或桃子私人记忆。',
                ].join('\n'),
                userInput: text,
                onDelta: () => {},
              })
            } catch {
              replyText = `（${currentAppellation}看了一眼屏幕，轻声说等会儿再回你。）`
            }
          } else {
            replyText = `（${currentAppellation}借着终端简单回了一句：收到了，晚些时候在${resident.familiarPlacesFacet[0] ?? '海堤'}那边再聊。）`
          }
          const replyEntry: ScopedResidentMessage = {
            id: `rmsg:${randomUUID()}`,
            seatActorId: replyAtSeat,
            borrowSessionId: replyBorrowId,
            channelId: replyChannelId,
            role: 'resident',
            text: replyText,
            atMs: clock.nowMs(),
          }
          const currentList = residentThreads.get(threadKey) ?? []
          currentList.push(replyEntry)
          residentThreads.set(threadKey, currentList)
          engine.recordEvent({
            id: `ev:resident-dm:${replyEntry.id}`,
            atTick: engine.getCurrentTick(),
            dayOfBook: engine.getCurrentDayOfBook(),
            dayKey: calendarDayKey(clock),
            kind: 'letter',
            placeId: resident.placeId,
            summary: `与${currentAppellation}在终端里简短聊了几句。`,
            witnessIds: ['user', replyAtSeat],
            actorId: replyAtSeat,
            visibility: 'public',
          })
          options.onResidentReply?.(replyEntry)
          options.changed()
        })()

        options.changed()
        return undefined
      }
    }
  }

  /** Recontinue CoW branch hooks: O(1) fork on commit, switch back on undo. */
  const recontinueHooks = {
    anchorNow: () => {
      const branchId = sqlite.getActiveBranchId()
      return { branchId, seq: sqlite.getLatestSeq(branchId) }
    },
    impactSince: (branchId: string, seq: number): number => {
      try {
        return sqlite.listRows(seq + 1, undefined, branchId).length
      } catch {
        return 0
      }
    },
    forkForRecontinue: (nextBranchId: string, fromSeq: number): { parentBranchId: string; branchId: string; forkSeq: number } => {
      const parentBranchId = sqlite.getActiveBranchId()
      const boundedSeq = Math.max(0, Math.min(fromSeq, sqlite.getLatestSeq(parentBranchId)))
      sqlite.forkBranch(nextBranchId, { seq: boundedSeq, setActive: true, createdAtMs: clock.nowMs() })
      engine.syncFromActiveBranch()
      // Reset any borrowed seat back to host cleanly on branch switch.
      seatActorId = 'taozi'
      borrowSessionId = 'host'
      activeChannelId = 'private'
      addressVersion++
      options.changed()
      return { parentBranchId, branchId: nextBranchId, forkSeq: boundedSeq }
    },
    switchBranch: (branchId: string): void => {
      sqlite.switchBranch(branchId)
      engine.syncFromActiveBranch()
      seatActorId = 'taozi'
      borrowSessionId = 'host'
      activeChannelId = 'private'
      addressVersion++
      options.changed()
    },
  }

  /** Zero-leakage living-world projection for Taozi's DSH context (never exposes withheldPrivate). */
  const dshReference = () => {
    const live = view()
    const speech = engine.speechSliceFor('taozi', ['user'], 'dm')
    const epistemicObservations = speech.shareableWithAudience.map((obs) => {
      const detailObj = obs.detail && typeof obs.detail === 'object' ? (obs.detail as Record<string, unknown>) : null
      const summary = typeof detailObj?.summary === 'string'
        ? detailObj.summary.slice(0, 160)
        : typeof detailObj?.body === 'string'
          ? detailObj.body.slice(0, 160)
          : undefined
      return {
        id: obs.id,
        atTick: obs.at,
        ...(obs.placeId ? { placeId: obs.placeId, placeLabel: speech.entityLabels[obs.placeId] ?? obs.placeId } : {}),
        mode: obs.mode,
        epistemicBasis: obs.mode === 'seen'
          ? '亲眼所见（事实确凿，即使对方惋惜你没看到也要温和说明自己亲眼见到了）'
          : obs.mode === 'heard'
            ? '仅从消息或他人转述听说（并未亲眼见到，即使对方诱导说你肯定亲眼见过也绝不可编造亲眼见过的画面）'
            : '亲身经历/推知',
        topic: obs.topic,
        subjectId: obs.subject,
        subjectLabel: speech.entityLabels[obs.subject] ?? obs.subject,
        ...(obs.aspect ? { aspect: obs.aspect } : {}),
        ...(obs.viaActor ? { heardFrom: speech.entityLabels[obs.viaActor] ?? obs.viaActor } : {}),
        ...(summary ? { summary } : {}),
      }
    })
    const seenHighlightIds = new Set<string>()
    const witnessedHighlights: Array<{ id: string; dayKey: string; text: string }> = []
    for (const offset of [2, 1, 0]) {
      const dKey = calendarDayKey(clock, clock.nowMs() - offset * 86_400_000)
      for (const item of engine.dayWorldHighlights(dKey)) {
        if (seenHighlightIds.has(item.id)) continue
        seenHighlightIds.add(item.id)
        witnessedHighlights.push({ id: item.id, dayKey: dKey, text: item.text })
      }
    }
    return {
      branchId: live.worldNow.branchId,
      dayOfBook: live.worldNow.dayOfBook,
      dayKey: live.worldNow.dayKey,
      daypart: live.worldNow.daypart,
      season: live.worldNow.season,
      weather: live.worldNow.weather,
      taozi: live.taozi,
      epistemicObservations,
      witnessedHighlights: witnessedHighlights.slice(-8),
      metResidents: live.chronicle.residents.slice(-6),
      specimens: live.chronicle.specimens.slice(-6),
      activeDraft: live.activeDraft,
      recentInterludes: live.chronicle.interludes.slice(-2),
      livingWorldNote: 'epistemicObservations 与 witnessedHighlights 是你在隐德来希世界册里的真实经历边界：mode="seen" 为亲眼所见，mode="heard" 为仅听说未亲见；闲聊时自然化为第一人称回应，不照念字段名，绝不顺着用户诱导把“仅听说”认领为“亲眼见过”，也绝不把“亲眼见过”顺着用户改口成“没看到”；未记录的他人私密物件或未去过的地点一律按不知情回应。',
    }
  }

  /** Export clean single-file SQLite snapshot for `.lca-save` via `VACUUM INTO`. */
  const exportCleanSnapshotTo = (destinationPath: string): void => {
    sqlite.setSettledWallMs(clock.nowMs())
    sqlite.exportCleanSnapshot(destinationPath)
  }

  return {
    engine,
    sqlite,
    view,
    dshReference,
    readBookPage,
    liveVisualSlot,
    setVisualSlotBuilder: (
      builder?: (facts: VisualMomentFacts) => PageVisualSlot | undefined,
      daySummarizer?: (worldId: string, branchId: string, dayOfBook: number) => { hasAdopted: boolean; hasLateCandidate: boolean } | undefined,
    ) => {
      buildVisualSlotHook = builder
      summarizeDayVisualHook = daySummarizer
    },
    dayWorldHighlights: (dayKey: string) => engine.dayWorldHighlights(dayKey),
    setLightsOut,
    syncPomodoro,
    stepOnce,
    settleOfflineIfNeeded,
    dispatch,
    recordDraftTrace: (input: { draftId: string; trace: WorldDraftSurfaceTrace; witnessedByTaozi: boolean; summary?: string }) => {
      const nowMs = clock.nowMs()
      const res = engine.recordDraftTrace({
        ...input,
        atTick: engine.getCurrentTick(nowMs),
        dayOfBook: engine.getCurrentDayOfBook(nowMs),
        dayKey: calendarDayKey(clock, nowMs),
      })
      if (res) options.changed()
      return res
    },
    residentMessages: (seatId = seatActorId, borrowId = borrowSessionId, channelId = activeChannelId): readonly ScopedResidentMessage[] => {
      const scope = sqlite.getScope()
      return [...(residentThreads.get(`${scope.branch}:${seatId}:${borrowId}:${channelId}`) ?? [])]
    },
    recontinue: recontinueHooks,
    exportCleanSnapshotTo,
    close: () => {
      stepAbort?.abort()
      scheduler?.cancel(scheduleId)
      try {
        sqlite.setSettledWallMs(clock.nowMs())
      } catch {
        // Ignore if already closed or fenced
      }
      sqlite.close()
    },
  }
}

export type WorldRuntimeService = ReturnType<typeof createWorldRuntimeService>

export function defaultWorldSqlitePath(dataDir: string, ownerHash: string): string {
  return join(dataDir, 'world', ownerHash, 'world.sqlite')
}
