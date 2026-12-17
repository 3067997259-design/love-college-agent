import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import { type Rc1Capabilities, type Rc1Target } from '../../shared/atelier-rc1'
import type {
  VisualAtelierCommand, VisualAtelierErrorNotice, VisualAtelierView,
} from '../../shared/visual-atelier'
import type { IllustrationScene } from '../../shared/world-illustrations'
import type { ArtifactBudget } from '../artifacts/budget'
import type { Clock } from '../clock'
import type { JournalInput, JournalRecord } from '../journal/schema'
import { sameRc1Target } from '../world/atelier/rc1-wire'
import { openRc1Queue, type LiveSlotState, type Rc1OrderRecord, type Rc1Queue } from '../world/atelier/rc1-queue'
import {
  assertInstallRootUnchanged, createRenderCliClient, verifyAtelierInstallRoot, verifyAtelierWorkspace,
  type VerifiedInstallRoot,
} from '../world/atelier/render-cli'
import type { IllustrationAlbum } from '../world/illustrations'
import { worldScenesRuntimePath } from '../world/scenes-history'
import {
  buildSyntheticJournalInput, compileSyntheticObservationForRc1, readObservedSyntheticEvents,
  SYNTHETIC_LIBRARY_SLOT_ID, SYNTHETIC_LIBRARY_TITLE, type SyntheticObservationEntry,
} from './visual-04a-source'

const bindingFileSchema = z.strictObject({
  version: z.literal(1),
  installRootPath: z.string().min(1).max(1024),
  workspacePath: z.string().min(1).max(1024).nullable().optional(),
})

const sha256Text = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex')

interface IssuedConfirm {
  token: string
  client: string
  purpose: 'enable' | 'submit'
  rootIdentity: string
  targetKey: string
  eventKey: string | null
  branchId: string
  revision: number
  intentGen: number
}

export interface Visual04aServiceOptions {
  dataDir: string
  owner: { userId: string; characterId: string }
  book: string
  clock: Clock
  processClock?: Pick<Clock, 'nowMs' | 'after'>
  budget: ArtifactBudget
  album: IllustrationAlbum
  store: {
    records(): readonly JournalRecord[]
    history?(): readonly JournalRecord[]
    append(input: JournalInput): void | JournalRecord
  }
  allowsOrigin(scene: IllustrationScene): boolean
  blocked(): boolean
  pausedByHost?(): boolean
  allowRealAtelier?: boolean
  chooseRootDirectory(): Promise<string | null>
  chooseWorkspaceDirectory(): Promise<string | null>
  confirmNativeRoot?(detail: { rootPath: string; workspacePath: string | null; fingerprintShort: string }): Promise<boolean>
  changed(): void
  autoSchedule?: boolean
  observationWindowMs?: number
}

function summarizeError(cause: string, http?: number | null): VisualAtelierErrorNotice {
  const map: Record<string, string> = {
    real_atelier_forbidden: '当前测试模式禁止指向真实画室目录。',
    invalid_root_path: '安装根路径无效，请重新通过本机目录选择器指定。',
    reparse_or_symlink_forbidden: '安装根或工作区包含符号链接/重解析点，已拒绝。',
    install_root_binary_changed: '安装根内的解释器或客户端脚本已变化，已停止新单，请重新核对。',
    external_mode_forbidden: '检测到画室当前为 external 模式，已立即暂停新单，禁止自动外发。',
    no_scene_schema: '该画室实例不支持 lca.scene/1，请核对画室版本。',
    offline: '画室当前离线或无法通信，世界继续运行。',
    transport: '与画室通信中断；若已发出提交请使用只读核对，勿重复下单。',
    timeout: '客户端等待超时；若已发出提交请使用只读核对。',
    unauthorized: '本机画室令牌未就绪或鉴权失败。',
    no_release: '画室当前未发布可用工作流。',
    target_changed: '画室目标版本或 epoch 已变化，原确认已失效，请重新查能力。',
    budget: '本地或画室额度已达上限，已停止本次下单。',
    key_conflict: '原键对应正文冲突，已中止以保护既有记录。',
    order_not_found: '画室侧未查到该键对应订单，保持待核对状态。',
    frozen_body_missing_or_corrupt: '本地冻结正文缺失或摘要不符，停止核对且不重建补投。',
    drill_dropped_receipt: '一次性丢执演练已截断回执并暂停自动核对，请重启后按原键找回。',
    original_file_gone_410: '画室原图已过期（410），现有历史展示版仍保留。',
  }
  return {
    summary: map[cause] ?? '本机画室操作未完成，详情见展开代码。',
    code: cause,
    ...(http !== undefined ? { http } : {}),
  }
}

export function createVisual04aService(options: Visual04aServiceOptions) {
  const {
    dataDir, owner, book, clock, budget, album, store, allowsOrigin, blocked, pausedByHost, changed,
  } = options
  const allowRealAtelier = options.allowRealAtelier === true && process.env.LCA_FORBID_REAL_ATELIER !== '1'
  const baseDir = join(dataDir, worldScenesRuntimePath(owner))
  const bindingPath = join(baseDir, 'atelier-binding.json')

  let verifiedRoot: VerifiedInstallRoot | null = null
  let workspacePath: string | null = null
  let queue: Rc1Queue | null = null
  let lastCheckedCaps: { caps: Rc1Capabilities; checkedAtMs: number; supportsScene: boolean; isLocal: boolean } | null = null
  let lastError: VisualAtelierErrorNotice | null = null
  let selectedEventKey: string | null = null
  let closed = false
  let unrelatedCounter = 0

  const issuedConfirms = new Map<string, IssuedConfirm>()
  const clientLastToken = new Map<string, string>()

  const invalidateAllConfirms = () => {
    issuedConfirms.clear()
    clientLastToken.clear()
  }

  const readRows = () => store.history?.() ?? store.records()

  const readObservationState = () => readObservedSyntheticEvents(book, readRows())

  const currentLiveSlot = (): LiveSlotState | null => {
    const { events, activeBranchId } = readObservationState()
    // Find latest valid observation targeting the main aisle/library slot (ignoring unrelated events!)
    const slotEvents = events.filter(e => e.slotId === SYNTHETIC_LIBRARY_SLOT_ID)
    const latest = slotEvents.at(-1)
    if (!latest) return null
    let maxGen = 1
    if (queue) {
      for (const ord of queue.listOrders()) {
        if (ord.intent.branchId === activeBranchId && ord.intent.slotId === latest.slotId
          && ord.intent.eventId === latest.occurrenceId && ord.intent.sceneId === latest.sceneId
          && ord.intent.revision === latest.revision) {
          maxGen = Math.max(maxGen, ord.intent.intentGen)
        }
      }
    }
    return {
      book,
      worldId: 'demo',
      branchId: activeBranchId,
      slotId: latest.slotId,
      eventId: latest.occurrenceId,
      sceneId: latest.sceneId,
      revision: latest.revision,
      intentGen: maxGen,
    }
  }

  const saveBinding = () => {
    mkdirSync(dirname(bindingPath), { recursive: true })
    if (!verifiedRoot) {
      if (existsSync(bindingPath)) {
        writeFileSync(bindingPath, '', 'utf8')
      }
      return
    }
    const payload = JSON.stringify({
      version: 1,
      installRootPath: verifiedRoot.rootPath,
      workspacePath,
    }, null, 2) + '\n'
    const tmp = `${bindingPath}.${randomBytes(4).toString('hex')}.tmp`
    writeFileSync(tmp, payload, 'utf8')
    renameSync(tmp, bindingPath)
  }

  const openQueueForVerifiedRoot = (root: VerifiedInstallRoot, wsPath: string | null) => {
    queue?.close()
    const client = createRenderCliClient({
      root,
      ...(wsPath ? { workspacePath: wsPath } : {}),
      allowRealAtelier,
      clock: options.processClock ?? clock,
    })
    queue = openRc1Queue({
      root: dataDir,
      owner,
      clock,
      budget,
      album,
      client,
      plateSource: 'atelier-local',
      liveSlot: () => currentLiveSlot(),
      allowsSource: scene => allowsOrigin(scene),
      blocked,
      pausedByHost,
      changed: () => {
        changed()
      },
      autoSchedule: options.autoSchedule ?? true,
      observationWindowMs: options.observationWindowMs,
    })
  }

  // Restore saved install-root binding across restarts (never auto-probes or auto-enables!)
  if (existsSync(bindingPath)) {
    try {
      const raw = readFileSync(bindingPath, 'utf8').trim()
      if (raw.length > 0) {
        const parsed = bindingFileSchema.parse(JSON.parse(raw))
        const rootCheck = verifyAtelierInstallRoot(parsed.installRootPath, { allowRealAtelier })
        if (rootCheck.ok) {
          let wsOk: string | null = null
          if (parsed.workspacePath) {
            const wc = verifyAtelierWorkspace(parsed.workspacePath, { allowRealAtelier })
            if (wc.ok) wsOk = wc.workspacePath
            else lastError = summarizeError(wc.cause)
          }
          verifiedRoot = rootCheck.root
          workspacePath = wsOk
          openQueueForVerifiedRoot(verifiedRoot, workspacePath)
        } else {
          lastError = summarizeError(rootCheck.cause)
        }
      }
    } catch {
      lastError = summarizeError('invalid_root_path')
    }
  }

  // Initialize unrelated counter from durable journal
  unrelatedCounter = readObservationState().events.filter(e => e.kind === 'unrelated').length

  const computeBlockedReason = (): string | null => {
    if (!verifiedRoot) return 'root_not_bound'
    const drift = assertInstallRootUnchanged(verifiedRoot, { allowRealAtelier })
    if (!drift.ok) return drift.cause
    if (!lastCheckedCaps) return 'capabilities_not_checked'
    if (!lastCheckedCaps.supportsScene) return 'no_scene_schema'
    if (!lastCheckedCaps.isLocal) return 'external_mode_forbidden'
    if (blocked()) return 'host_busy_or_blocked'
    return null
  }

  const findSelectedEntry = (events: readonly SyntheticObservationEntry[]): SyntheticObservationEntry | null => {
    if (selectedEventKey) {
      const match = events.find(e => e.eventKey === selectedEventKey)
      if (match) return match
    }
    // Default selection to the latest orderable synthetic event if any exists
    return [...events].reverse().find(e => e.orderable) ?? null
  }

  const issueOrReuseConfirmToken = (
    client: string,
    purpose: 'enable' | 'submit',
    entry: SyntheticObservationEntry | null,
    activeBranchId: string,
    live: LiveSlotState | null,
  ): string | null => {
    if (!verifiedRoot || !lastCheckedCaps || !lastCheckedCaps.isLocal || !lastCheckedCaps.supportsScene) return null
    const targetKey = JSON.stringify(lastCheckedCaps.caps.target)
    const rev = entry?.revision ?? live?.revision ?? 0
    const gen = live?.intentGen ?? 1
    const eventKey = purpose === 'submit' ? (entry?.eventKey ?? null) : null
    if (purpose === 'submit' && (!entry || !entry.orderable)) return null

    const prevToken = clientLastToken.get(client)
    if (prevToken) {
      const prev = issuedConfirms.get(prevToken)
      if (prev && prev.client === client && prev.purpose === purpose
        && prev.rootIdentity === verifiedRoot.identity && prev.targetKey === targetKey
        && prev.eventKey === eventKey && prev.branchId === activeBranchId
        && prev.revision === rev && prev.intentGen === gen) {
        return prev.token
      }
      issuedConfirms.delete(prevToken)
    }
    const token = `cfm_${randomBytes(12).toString('hex')}`
    issuedConfirms.set(token, {
      token,
      client,
      purpose,
      rootIdentity: verifiedRoot.identity,
      targetKey,
      eventKey,
      branchId: activeBranchId,
      revision: rev,
      intentGen: gen,
    })
    clientLastToken.set(client, token)
    return token
  }

  const handleCheckCapabilities = async (): Promise<void> => {
    if (!verifiedRoot || !queue) {
      lastError = summarizeError('invalid_root_path')
      changed()
      return
    }
    const drift = assertInstallRootUnchanged(verifiedRoot, { allowRealAtelier })
    if (!drift.ok) {
      queue.disable()
      invalidateAllConfirms()
      lastCheckedCaps = null
      lastError = summarizeError(drift.cause)
      changed()
      return
    }
    const res = await queue.checkCapabilities()
    if (!res.ok) {
      invalidateAllConfirms()
      lastError = summarizeError(res.cause, res.http ?? null)
      changed()
      return
    }
    const prevTarget = lastCheckedCaps?.caps.target
    lastCheckedCaps = {
      caps: res.capabilities,
      checkedAtMs: clock.nowMs(),
      supportsScene: res.supportsScene,
      isLocal: res.isLocal,
    }
    if (!prevTarget || !sameRc1Target(prevTarget, res.capabilities.target)) {
      invalidateAllConfirms()
    }
    if (!res.isLocal) {
      invalidateAllConfirms()
      lastError = summarizeError('external_mode_forbidden')
    } else if (!res.supportsScene) {
      invalidateAllConfirms()
      lastError = summarizeError('no_scene_schema')
    } else {
      lastError = null
    }
    changed()
  }

  const bindRootPath = async (picked: string): Promise<boolean> => {
    const check = verifyAtelierInstallRoot(picked, { allowRealAtelier })
    if (!check.ok) {
      lastError = summarizeError(check.cause)
      changed()
      return false
    }
    if (options.confirmNativeRoot) {
      const approved = await options.confirmNativeRoot({
        rootPath: check.root.rootPath,
        workspacePath,
        fingerprintShort: check.root.fingerprintShort,
      })
      if (!approved) return false
    }
    const changedRoot = !verifiedRoot || verifiedRoot.identity !== check.root.identity
    verifiedRoot = check.root
    if (changedRoot) {
      lastCheckedCaps = null
      invalidateAllConfirms()
    }
    openQueueForVerifiedRoot(verifiedRoot, workspacePath)
    if (changedRoot) queue?.disable()
    saveBinding()
    lastError = null
    changed()
    return true
  }

  const bindWorkspacePath = async (picked: string | null): Promise<boolean> => {
    if (picked === null) {
      workspacePath = null
    } else {
      const check = verifyAtelierWorkspace(picked, { allowRealAtelier })
      if (!check.ok) {
        lastError = summarizeError(check.cause)
        changed()
        return false
      }
      workspacePath = check.workspacePath
    }
    lastCheckedCaps = null
    invalidateAllConfirms()
    if (verifiedRoot) {
      openQueueForVerifiedRoot(verifiedRoot, workspacePath)
      queue?.disable()
    }
    saveBinding()
    lastError = null
    changed()
    return true
  }

  const view = (client: string): VisualAtelierView => {
    const { events, activeBranchId } = readObservationState()
    const live = currentLiveSlot()
    const selected = findSelectedEntry(events)
    const enabled = queue?.isEnabled() ?? false
    const paused = queue?.isPaused() ?? true
    const blockedReason = computeBlockedReason()

    let confirmToken: string | null = null
    if (!blockedReason) {
      confirmToken = enabled
        ? issueOrReuseConfirmToken(client, 'submit', selected, activeBranchId, live)
        : issueOrReuseConfirmToken(client, 'enable', null, activeBranchId, live)
    }

    const orders: VisualAtelierView['orders'] = (queue?.listOrders() ?? []).map((ord: Rc1OrderRecord) => {
      const isPending = ord.state === 'needs_lookup' || ord.state === 'queued' || ord.state === 'running'
        || ord.state === 'delivered' || ord.state === 'observation_paused'
      const canReconcile = !closed && Boolean(verifiedRoot) && (isPending || ord.state === 'unknown')
      const canReclaim = !closed && Boolean(verifiedRoot) && Boolean(ord.runId) && ord.job?.state === 'delivered'
      return {
        orderId: ord.orderId,
        opAliasShort: sha256Text(ord.orderId).slice(0, 8),
        label: ord.scene.occurrenceId === 'evt-04' ? '空图书馆'
          : ord.scene.occurrenceId === 'evt-02' ? '书架间踮脚够书'
            : ord.scene.occurrenceId === 'evt-03' ? '过道递书'
              : ord.scene.occurrenceId,
        slotId: ord.intent.slotId,
        sceneId: ord.intent.sceneId,
        revision: ord.intent.revision,
        intentGen: ord.intent.intentGen,
        perspective: ord.perspective,
        state: ord.state,
        placement: ord.placement,
        lateReason: ord.lateReason,
        release: ord.job?.release ?? ord.target.release,
        hasRunId: Boolean(ord.runId),
        errorCategory: ord.errorCategory,
        cause: ord.cause,
        httpStatus: ord.httpStatus,
        recordedState: ord.recordedState,
        canReconcile,
        canReclaim,
        atMs: ord.atMs,
      }
    })

    const m = queue?.metrics() ?? {
      capabilities: 0, submitAttempts: 0, accepted: 0, lookup: 0, status: 0, image: 0,
      currentCandidates: 0, historicalLate: 0, rejectedScope: 0, traces: [],
    }

    return {
      enabled,
      paused,
      rootBound: Boolean(verifiedRoot),
      rootFingerprintShort: verifiedRoot?.fingerprintShort ?? null,
      workspaceBound: Boolean(workspacePath),
      workspaceShortId: lastCheckedCaps
        ? lastCheckedCaps.caps.target.workspace_id.slice(0, 8)
        : workspacePath ? sha256Text(workspacePath.toLowerCase()).slice(0, 8) : null,
      capabilities: lastCheckedCaps ? {
        protocol: lastCheckedCaps.caps.protocol,
        workflow: lastCheckedCaps.caps.workflow,
        supportsScene: lastCheckedCaps.supportsScene,
        workspaceShort: lastCheckedCaps.caps.target.workspace_id.slice(0, 8),
        release: lastCheckedCaps.caps.target.release,
        epoch: lastCheckedCaps.caps.target.epoch,
        mode: lastCheckedCaps.caps.target.mode,
        checkedAtMs: lastCheckedCaps.checkedAtMs,
      } : null,
      blockedReason,
      lastError,
      confirmToken,
      oneShotDropDuoArmed: queue?.isOneShotDropArmed() ?? false,
      activeBranchId,
      liveSlot: live ? {
        slotId: live.slotId,
        eventId: live.eventId,
        sceneId: live.sceneId,
        revision: live.revision,
        intentGen: live.intentGen,
        label: events.findLast(e => e.slotId === live.slotId)?.label ?? live.sceneId,
      } : null,
      selectedEventKey: selected?.eventKey ?? null,
      selectedSummary: selected ? {
        eventKey: selected.eventKey,
        label: selected.label,
        placeTitle: SYNTHETIC_LIBRARY_TITLE,
        perspective: selected.perspective,
        subjectsCount: selected.subjectsCount,
        slotId: selected.slotId,
        revision: selected.revision,
        intentGen: live && live.eventId === selected.occurrenceId && live.revision === selected.revision ? live.intentGen : 1,
        canSubmit: enabled && !paused && !blockedReason && selected.orderable,
        ...(!selected.orderable ? { reason: '该事件只用于推进槽位或对照，不可下单。' } : {}),
      } : null,
      events: events.map(e => ({
        eventKey: e.eventKey,
        kind: e.kind,
        label: e.label,
        sceneId: e.sceneId,
        revision: e.revision,
        atMs: e.observedAtMs,
        orderable: e.orderable,
      })),
      orders,
      counts: {
        capabilities: m.capabilities,
        submitAttempts: m.submitAttempts,
        accepted: m.accepted,
        lookup: m.lookup,
        status: m.status,
        image: m.image,
        currentCandidates: m.currentCandidates,
        historicalLate: m.historicalLate,
      },
    }
  }

  const command = (cmd: VisualAtelierCommand, client: string): boolean => {
    if (closed) return false

    if (cmd.type === 'developer.visual04a.pick-root') {
      void options.chooseRootDirectory().then(picked => {
        if (picked) void bindRootPath(picked)
      })
      return true
    }

    if (cmd.type === 'developer.visual04a.pick-workspace') {
      void options.chooseWorkspaceDirectory().then(picked => {
        if (picked) void bindWorkspacePath(picked)
      })
      return true
    }

    if (cmd.type === 'developer.visual04a.clear-workspace') {
      void bindWorkspacePath(null)
      return true
    }

    if (cmd.type === 'developer.visual04a.unbind-root') {
      queue?.disable()
      queue?.close()
      queue = null
      verifiedRoot = null
      workspacePath = null
      lastCheckedCaps = null
      lastError = null
      invalidateAllConfirms()
      saveBinding()
      changed()
      return true
    }

    if (cmd.type === 'developer.visual04a.check-capabilities') {
      if (!verifiedRoot || !queue) {
        lastError = summarizeError('invalid_root_path')
        changed()
        return false
      }
      void handleCheckCapabilities()
      return true
    }

    if (cmd.type === 'developer.visual04a.set-enabled') {
      if (!queue || !verifiedRoot) return false
      if (!cmd.enabled) {
        queue.disable()
        invalidateAllConfirms()
        changed()
        return true
      }
      if (!cmd.confirmToken) return false
      const issued = issuedConfirms.get(cmd.confirmToken)
      if (!issued || issued.client !== client || issued.purpose !== 'enable' || issued.rootIdentity !== verifiedRoot.identity) {
        return false
      }
      if (!lastCheckedCaps || !lastCheckedCaps.isLocal || !lastCheckedCaps.supportsScene) return false
      if (JSON.stringify(lastCheckedCaps.caps.target) !== issued.targetKey) return false
      issuedConfirms.delete(cmd.confirmToken)
      clientLastToken.delete(client)
      queue.enable()
      lastError = null
      changed()
      return true
    }

    if (cmd.type === 'developer.visual04a.set-paused') {
      if (!queue) return false
      if (cmd.paused) {
        queue.pauseNewOrders()
        invalidateAllConfirms()
      } else {
        if (computeBlockedReason()) return false
        queue.resumeNewOrders()
      }
      changed()
      return true
    }

    if (cmd.type === 'developer.visual04a.emit-event') {
      const idx = cmd.event === 'unrelated' ? ++unrelatedCounter : 0
      const input = buildSyntheticJournalInput(book, cmd.event, clock.nowMs(), idx)
      store.append(input)
      const latestSeq = store.records().at(-1)?.seq ?? 1
      if (cmd.event === 'empty' || cmd.event === 'aisle' || cmd.event === 'duo') {
        selectedEventKey = `${cmd.event}_${input.occurrenceId}_r${input.revision}_s${latestSeq}`
      }
      invalidateAllConfirms()
      changed()
      return true
    }

    if (cmd.type === 'developer.visual04a.select-event') {
      const { events } = readObservationState()
      const found = events.find(e => e.eventKey === cmd.eventKey)
      if (!found) return false
      selectedEventKey = found.eventKey
      invalidateAllConfirms()
      changed()
      return true
    }

    if (cmd.type === 'developer.visual04a.arm-drop-duo') {
      if (!queue) return false
      queue.armOneShotDropNextDuo(cmd.armed)
      changed()
      return true
    }

    if (cmd.type === 'developer.visual04a.submit') {
      if (!queue || !verifiedRoot || !queue.isEnabled() || queue.isPaused() || !lastCheckedCaps) return false
      const drift = assertInstallRootUnchanged(verifiedRoot, { allowRealAtelier })
      if (!drift.ok) {
        queue.disable()
        invalidateAllConfirms()
        lastError = summarizeError(drift.cause)
        changed()
        return false
      }
      const issued = issuedConfirms.get(cmd.confirmToken)
      if (!issued || issued.client !== client || issued.purpose !== 'submit' || issued.rootIdentity !== verifiedRoot.identity) {
        return false
      }
      // Single-use consume BEFORE async work -> blocks double-click, stale window and replay!
      issuedConfirms.delete(cmd.confirmToken)
      clientLastToken.delete(client)

      const { events, activeBranchId } = readObservationState()
      const entry = events.find(e => e.eventKey === issued.eventKey)
      if (!entry || !entry.orderable || activeBranchId !== issued.branchId) {
        lastError = summarizeError('source_invalid')
        changed()
        return false
      }
      const target: Rc1Target = { ...lastCheckedCaps.caps.target }
      if (JSON.stringify(target) !== issued.targetKey || target.mode !== 'local') {
        lastError = summarizeError('target_changed')
        changed()
        return false
      }
      const compiled = compileSyntheticObservationForRc1({
        book,
        branchId: activeBranchId,
        entry,
        target,
        clock,
        allowsOrigin,
      })
      if (!compiled.ok) {
        lastError = summarizeError(compiled.reason)
        changed()
        return false
      }
      const activeQueue = queue
      void activeQueue.submitIntent({
        intent: {
          book,
          worldId: 'demo',
          branchId: activeBranchId,
          slotId: entry.slotId,
          eventId: entry.occurrenceId,
          sceneId: entry.sceneId,
          revision: entry.revision,
          intentGen: issued.intentGen,
        },
        scene: compiled.plan.compiled.snapshot.scene,
        perspective: entry.perspective,
        body: compiled.plan.body,
        target,
        sourceCoord: entry.sourceCoord,
        authVersion: `${verifiedRoot.fingerprintShort}:${target.release}:e${target.epoch}`,
        redraw: cmd.redraw,
      }).then(ord => {
        if (ord.cause) lastError = summarizeError(ord.cause, ord.httpStatus)
        else lastError = null
        changed()
      }, err => {
        const msg = err instanceof Error ? err.message : 'submit_failed'
        const code = msg.includes(':') ? msg.split(':').slice(1).join(':') : msg
        if (code === 'RC1_TARGET_OR_CAPABILITY_MISMATCH') {
          lastError = summarizeError('target_changed')
        } else {
          lastError = summarizeError(code)
        }
        changed()
      })
      changed()
      return true
    }

    if (cmd.type === 'developer.visual04a.reconcile') {
      if (!queue || !verifiedRoot) return false
      const ord = queue.getOrder(cmd.orderId)
      if (!ord) return false
      void queue.reconcileOrder(cmd.orderId, { manualReconcileUnknown: cmd.manualUnknown === true }).then(updated => {
        if (updated.cause) lastError = summarizeError(updated.cause, updated.httpStatus)
        else lastError = null
        changed()
      }, err => {
        lastError = summarizeError(err instanceof Error ? err.message : 'reconcile_failed')
        changed()
      })
      return true
    }

    if (cmd.type === 'developer.visual04a.reclaim') {
      if (!queue || !verifiedRoot) return false
      const ord = queue.getOrder(cmd.orderId)
      if (!ord || !ord.runId || ord.job?.state !== 'delivered') return false
      void queue.reclaimOrder(cmd.orderId).then(updated => {
        if (updated.cause) lastError = summarizeError(updated.cause, updated.httpStatus)
        else lastError = null
        changed()
      }, err => {
        lastError = summarizeError(err instanceof Error ? err.message : 'reclaim_failed')
        changed()
      })
      return true
    }

    return false
  }

  return {
    view,
    command,
    bindRootPath,
    bindWorkspacePath,
    releaseClient(client: string) {
      const prev = clientLastToken.get(client)
      if (prev) issuedConfirms.delete(prev)
      clientLastToken.delete(client)
    },
    busyCommit: () => queue?.busyCommit() ?? false,
    busyRemote: () => queue?.busyRemote() ?? false,
    pauseForBackup() {
      queue?.pauseForBackup()
    },
    resumeAfterBackup() {
      queue?.resumeAfterBackup()
    },
    retireScope(cause?: string) {
      invalidateAllConfirms()
      queue?.retireScope(cause)
    },
    queue: () => queue,
    close() {
      closed = true
      invalidateAllConfirms()
      queue?.close()
    },
  }
}

export type Visual04aService = ReturnType<typeof createVisual04aService>
