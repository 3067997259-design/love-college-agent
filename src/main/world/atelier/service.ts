import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import type { VisualSnapshotV2 } from 'lca-entelecheia'
import {
  RC1_SCHEMA,
  SNAPSHOT_V2_SCHEMA,
  type Rc1Capabilities,
  type Rc1Job,
  type Rc1Target,
  type VisualLateReason,
} from '../../../shared/atelier-rc1'
import type { PublicError, PublicErrorCode } from '../../../shared/state'
import type {
  AtelierAssetRead,
  AtelierConnectionStatus,
  AtelierMode,
  AtelierSettingsView,
  PageVisualSlot,
  Tier1AtelierState,
  Tier1AtelierStatus,
  Tier1CandidateView,
  WorldAtelierCommand,
} from '../../../shared/world-atelier'
import type { Clock } from '../../clock'
import type { ErrorDetailStore } from '../../errors/detail-store'
import type { VisualMomentFacts } from '../engine/entelecheia-bridge'
import {
  buildPageVisualSlot,
  buildSlotId,
  classifyDeliveryPlacement,
  compileVisualToRc1,
  compileVisualToSnapshotV2Order,
  type DebutCharacterAnchor,
} from '../visual/compiler'
import type { AtelierClient } from './rc1-client'
import { sameRc1Target, verifyRc1Png } from './rc1-wire'
import { createRenderCliClient, verifyAtelierInstallRoot, type VerifiedInstallRoot } from './render-cli'
import type { ManagedAtelierDaemon } from './managed-daemon'

export interface AtelierCryptoPort {
  isAvailable(): boolean
  encrypt(plain: string): string
  decrypt(encoded: string): string
}

export interface AtelierServiceOptions {
  root: string
  clock: Clock
  /** Resolve live facts (for late-delivery attribution & slot rendering). */
  readLiveFacts: () => VisualMomentFacts
  /** Resolve historical or specific page facts by branch/day/tick/event/observer. */
  readFactsForQuery: (query: { branchId?: string; dayOfBook?: number; atTick?: number; eventId?: string; observerId?: string }) => VisualMomentFacts
  /** Optional Entelecheia Core v1 visual-snapshot/2 exporter for capability-negotiated visual anchor & constraint orders. */
  readSnapshotV2ForFacts?: (facts: VisualMomentFacts) => VisualSnapshotV2
  /** Optional pre-send order WAL writer override (used by fail-closed tests). */
  writeOrderRecord?: (filePath: string, record: unknown) => void
  /** Native directory picker invoked on `atelier.workspace.pick`. */
  chooseWorkspace?: () => Promise<string | null>
  /** Optional legacy history photo lookup by dayKey (read-only backward compatibility). */
  legacyPhotoUrlForDay?: (dayKey: string) => string | null
  /** Optional DPAPI / safeStorage wrapper for workspace path protection. */
  crypto?: AtelierCryptoPort
  /** Optional Cherry Studio scrubbed error detail store. */
  errorDetails?: ErrorDetailStore
  /** Optional atomic candidate index writer override for persistence tests. */
  writeCandidateIndex?: (filePath: string, records: unknown) => void
  /** Optional test hook to inject deterministic AtelierClient without spawning Python. */
  createClient?: (workspacePath: string) => { ok: true; client: AtelierClient; label: string } | { ok: false; message: string; cause: string }
  /** Optional explicit ATELIER_V2_HOME override (used by isolated tri-party debug runs). */
  atelierHomePath?: string
  /** Optional lazy managed built-in Atelier daemon shipped in the 3-in-1 installer. */
  managedDaemon?: ManagedAtelierDaemon
  /** True when starting after a `.lca-save` backup restore; pre-restore orders are fenced off. */
  restoredFromBackup?: boolean
  /** Optional lights-out / busy guard. */
  isBlocked?: () => boolean
  /** Poll interval for async jobs (default 1500ms). */
  pollIntervalMs?: number
  /** Max poll attempts before pausing (default 60). */
  maxPollAttempts?: number
  changed: () => void
}

interface PersistedConfig {
  version: 1
  mode: AtelierMode
  dailyCap: number
  usedDayKey: string
  usedToday: number
  workspaceLabel: string | null
  useExternalOverride?: boolean
  workspacePathEnc?: string
  workspacePathPlain?: string
  externalConfirmedWorkspaceId?: string | null
  lastTarget?: Rc1Target | null
  solidifiedDebutKeys?: string[]
}

interface StoredCandidate {
  candidateId: string
  slotId: string
  worldId: string
  branchId: string
  epoch: number
  eventId: string | null
  sceneId: string
  sceneRevision: number
  intentGen: number
  runId: string
  viewToken: string
  fileName: string
  width: number
  height: number
  sha256: string
  placement: 'current-candidate' | 'historical-late'
  lateReason?: VisualLateReason
  debutAnchors?: DebutCharacterAnchor[]
  defaultSolidifyDebut?: boolean
  status: 'pending_review' | 'adopted' | 'stashed' | 'rejected'
  createdAtMs: number
}

interface SlotTransientState {
  status: Tier1AtelierStatus
  activeRunId?: string | null
  refusalReason?: string
  error?: PublicError
  intentGen: number
}

interface PersistedOrderRecord {
  orderId: string
  slotId: string
  idempotencyKey: string
  bodySha256: string
  canonicalBody?: string
  target: Rc1Target
  facts: VisualMomentFacts
  intentGen: number
  runId: string | null
  debutAnchors?: DebutCharacterAnchor[]
  defaultSolidifyDebut?: boolean
  state: 'pending_send' | 'awaiting_lookup' | 'queued' | 'running' | 'awaiting_image' | 'delivered' | 'failed' | 'rejected' | 'unknown' | 'rejected_scope'
  createdAtMs: number
}

interface ActiveOrder {
  orderId: string
  slotId: string
  idempotencyKey: string
  bodySha256: string
  canonicalBody?: string
  target: Rc1Target
  facts: VisualMomentFacts
  intentGen: number
  runId: string | null
  debutAnchors?: DebutCharacterAnchor[]
  defaultSolidifyDebut?: boolean
  recoveredAcrossRestart?: boolean
  abort: AbortController
  cancelPoll?: () => void
}

const DISTANT_OR_HEADLESS_SHOT_RE =
  /\b(?:ELS|LS|ECU|extreme_long|long_shot|insert_closeup|hands_only|acg_face_skip)\b|极远景|大远景|远景|背影|剪影|手部特写|指尖特写|局部特写|道具特写|脚部特写|无头特写|不露脸/i

export function computeDefaultSolidifyDebut(
  facts: VisualMomentFacts,
  snapshotV2?: VisualSnapshotV2 | null,
  canonicalBody?: string,
): boolean {
  const probes: string[] = []
  const latestSummary = facts.entries.at(-1)?.summary
  if (latestSummary) probes.push(latestSummary)
  if (snapshotV2 && typeof snapshotV2 === 'object') {
    const shot = (snapshotV2 as unknown as { shot?: Record<string, unknown> }).shot
    if (shot && typeof shot === 'object') {
      for (const k of ['framing', 'camera_preset', 'cameraPreset', 'request_summary', 'requestSummary', 'notes']) {
        const v = shot[k]
        if (typeof v === 'string') probes.push(v)
        else if (Array.isArray(v)) probes.push(v.map(String).join(' '))
      }
    }
  }
  if (canonicalBody && canonicalBody.length <= 16_384) {
    probes.push(canonicalBody)
  }
  return !probes.some((text) => DISTANT_OR_HEADLESS_SHOT_RE.test(text))
}

const DEFAULT_DAILY_CAP = 6
const dayKeyOf = (clock: Clock, ms = clock.nowMs()) => clock.iso(ms + 8 * 3_600_000).slice(0, 10)

function writeJsonAtomic(filePath: string, value: unknown): void {
  const tmp = `${filePath}.${randomBytes(4).toString('hex')}.tmp`
  writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8')
  renameSync(tmp, filePath)
}

function readJsonSafe<T>(filePath: string): T | null {
  if (!existsSync(filePath)) return null
  try {
    return JSON.parse(readFileSync(filePath, 'utf8')) as T
  } catch {
    return null
  }
}

export function createAtelierService(options: AtelierServiceOptions) {
  const { root, clock } = options
  const candidatesDir = join(root, 'candidates')
  const tmpDir = join(root, 'tmp')
  const ordersDir = join(root, 'orders')
  const configPath = join(root, 'atelier-config.json')
  const candidatesPath = join(root, 'atelier-candidates.json')
  mkdirSync(candidatesDir, { recursive: true })
  mkdirSync(tmpDir, { recursive: true })
  mkdirSync(ordersDir, { recursive: true })

  let closed = false
  let mode: AtelierMode = 'off'
  let dailyCap = DEFAULT_DAILY_CAP
  let usedDayKey = dayKeyOf(clock)
  let usedToday = 0
  let workspacePath: string | null = null
  let workspaceLabel: string | null = null
  let useExternalOverride = false
  let connectionStatus: AtelierConnectionStatus = 'disconnected'
  let activeTarget: Rc1Target | null = null
  let supportsSnapshotV2 = false
  let externalConfirmedWorkspaceId: string | null = null
  let lastError: PublicError | undefined
  let client: AtelierClient | null = null
  let verifiedRoot: VerifiedInstallRoot | null = null

  const candidates = new Map<string, StoredCandidate>()
  const byViewToken = new Map<string, string>()
  const slotState = new Map<string, SlotTransientState>()
  const activeOrders = new Map<string, ActiveOrder>()
  const pendingRecoveryOrders = new Map<string, PersistedOrderRecord>()
  const solidifiedDebutKeys = new Set<string>()
  const debutScopeKey = (wsScope: string, worldId: string, branchId: string, externalId: string) =>
    `${wsScope}:${worldId}:${branchId}:${externalId}`
  let reconcilingOrders = false
  let recoveredOrderCount = 0
  let unreconciledOrderCount = 0

  const persistOrderBeforeSend = (rec: PersistedOrderRecord): boolean => {
    try {
      const writer = options.writeOrderRecord ?? writeJsonAtomic
      writer(join(ordersDir, `${rec.orderId}.json`), rec)
      return true
    } catch {
      return false
    }
  }

  const persistOrder = (rec: PersistedOrderRecord) => {
    try {
      const writer = options.writeOrderRecord ?? writeJsonAtomic
      writer(join(ordersDir, `${rec.orderId}.json`), rec)
    } catch {
      // Auxiliary order audit failure must not crash host
    }
  }

  const settlePersistedOrder = (order: ActiveOrder, state: PersistedOrderRecord['state']) => {
    if (pendingRecoveryOrders.delete(order.orderId)) unreconciledOrderCount -= 1
    const rec: PersistedOrderRecord = {
      orderId: order.orderId,
      slotId: order.slotId,
      idempotencyKey: order.idempotencyKey,
      bodySha256: order.bodySha256,
      ...(order.canonicalBody !== undefined ? { canonicalBody: order.canonicalBody } : {}),
      target: order.target,
      facts: order.facts,
      intentGen: order.intentGen,
      runId: order.runId,
      ...(order.debutAnchors && order.debutAnchors.length > 0 ? { debutAnchors: order.debutAnchors } : {}),
      ...(order.defaultSolidifyDebut !== undefined ? { defaultSolidifyDebut: order.defaultSolidifyDebut } : {}),
      state,
      createdAtMs: clock.nowMs(),
    }
    persistOrder(rec)
    if (state === 'awaiting_lookup' || state === 'awaiting_image') {
      pendingRecoveryOrders.set(order.orderId, rec)
      unreconciledOrderCount += 1
    }
  }

  const recordError = (summary: string, code: PublicErrorCode, detail?: { httpStatus?: number; providerCode?: string; rawExcerpt?: string }): PublicError => {
    const retryable = code !== 'permission-denied' && code !== 'invalid-command'
    const detailsId = options.errorDetails?.record({
      code,
      retryable,
      summary,
      ...(detail?.httpStatus !== undefined ? { httpStatus: detail.httpStatus } : {}),
      ...(detail?.providerCode ? { providerCode: detail.providerCode } : {}),
      ...(detail?.rawExcerpt ? { rawExcerpt: detail.rawExcerpt } : {}),
      draftPreserved: true,
    })
    return {
      code,
      retryable,
      ...(detailsId ? { detailsId } : {}),
    }
  }

  const refreshDailyCounter = () => {
    const today = dayKeyOf(clock)
    if (usedDayKey !== today) {
      usedDayKey = today
      usedToday = 0
    }
  }

  const persistConfig = () => {
    refreshDailyCounter()
    const payload: PersistedConfig = {
      version: 1,
      mode,
      dailyCap,
      usedDayKey,
      usedToday,
      workspaceLabel,
      ...(useExternalOverride ? { useExternalOverride: true } : {}),
      externalConfirmedWorkspaceId,
      lastTarget: activeTarget,
      ...(solidifiedDebutKeys.size > 0 ? { solidifiedDebutKeys: [...solidifiedDebutKeys] } : {}),
    }
    if (workspacePath && useExternalOverride) {
      if (options.crypto?.isAvailable()) {
        payload.workspacePathEnc = options.crypto.encrypt(workspacePath)
      } else {
        payload.workspacePathPlain = workspacePath
      }
    } else if (workspacePath && !options.managedDaemon?.isAvailable()) {
      if (options.crypto?.isAvailable()) {
        payload.workspacePathEnc = options.crypto.encrypt(workspacePath)
      } else {
        payload.workspacePathPlain = workspacePath
      }
    }
    try {
      writeJsonAtomic(configPath, payload)
    } catch {
      // Never crash host on transient config write failure
    }
  }

  const persistCandidates = () => {
    try {
      writeJsonAtomic(candidatesPath, [...candidates.values()])
    } catch {
      // Ignore transient persistence failure
    }
  }

  // Older builds wrote "delivered" before saving the image. An indexed candidate
  // proves local completion even if the final journal update was interrupted.
  const committedCandidate = (order: Pick<PersistedOrderRecord, 'slotId' | 'runId' | 'intentGen' | 'facts'>) =>
    [...candidates.values()].find(candidate =>
      candidate.runId === order.runId && candidate.slotId === order.slotId
      && candidate.intentGen === order.intentGen && candidate.worldId === order.facts.worldId
      && candidate.branchId === order.facts.branchId && candidate.epoch === order.facts.epoch
      && candidate.eventId === order.facts.eventId && candidate.sceneId === order.facts.sceneId
      && candidate.sceneRevision === order.facts.sceneRevision,
    )

  const loadPersisted = () => {
    const saved = readJsonSafe<PersistedConfig>(configPath)
    if (saved && saved.version === 1) {
      mode = saved.mode
      dailyCap = Math.max(1, Math.min(100, saved.dailyCap || DEFAULT_DAILY_CAP))
      usedDayKey = saved.usedDayKey || dayKeyOf(clock)
      usedToday = Math.max(0, saved.usedToday || 0)
      workspaceLabel = saved.workspaceLabel ?? null
      useExternalOverride = Boolean(saved.useExternalOverride)
      externalConfirmedWorkspaceId = saved.externalConfirmedWorkspaceId ?? null
      activeTarget = saved.lastTarget ?? null
      if (Array.isArray(saved.solidifiedDebutKeys)) {
        for (const k of saved.solidifiedDebutKeys) {
          if (typeof k === 'string' && k.length > 0) solidifiedDebutKeys.add(k)
        }
      }
      if (saved.workspacePathEnc && options.crypto?.isAvailable()) {
        try { workspacePath = options.crypto.decrypt(saved.workspacePathEnc) } catch { workspacePath = null }
      } else if (saved.workspacePathPlain) {
        workspacePath = saved.workspacePathPlain
      }
      if (!options.managedDaemon?.isAvailable() && workspacePath) {
        useExternalOverride = true
      }
      refreshDailyCounter()
    }
    if (options.managedDaemon?.isAvailable() && !useExternalOverride) {
      workspacePath = null
      workspaceLabel = '内置画室 V3（按需唤醒）'
    }
    const savedCandidates = readJsonSafe<StoredCandidate[]>(candidatesPath)
    if (Array.isArray(savedCandidates)) {
      for (const c of savedCandidates) {
        if (!c || typeof c.candidateId !== 'string' || typeof c.viewToken !== 'string') continue
        if (!existsSync(join(candidatesDir, c.fileName))) continue
        candidates.set(c.candidateId, c)
        byViewToken.set(c.viewToken, c.candidateId)
      }
    }
    try {
      for (const file of readdirSync(ordersDir)) {
        if (!file.endsWith('.json')) continue
        const rec = readJsonSafe<PersistedOrderRecord>(join(ordersDir, file))
        if (!rec || typeof rec.orderId !== 'string' || typeof rec.idempotencyKey !== 'string' || !rec.facts) continue
        const recoverable = rec.state === 'pending_send' || rec.state === 'awaiting_lookup' || rec.state === 'queued'
          || rec.state === 'running' || rec.state === 'awaiting_image' || (rec.state === 'delivered' && rec.runId)
        if (recoverable && rec.runId && committedCandidate(rec)) {
          if (rec.state !== 'delivered') persistOrder({ ...rec, state: 'delivered' })
          continue
        }
        if (recoverable) {
          if (options.restoredFromBackup) {
            persistOrder({ ...rec, state: 'rejected_scope' })
            continue
          }
          pendingRecoveryOrders.set(rec.orderId, rec)
          unreconciledOrderCount += 1
          slotState.set(rec.slotId, {
            status: rec.state === 'running' ? 'rendering' : 'queued',
            ...(rec.runId ? { activeRunId: rec.runId } : {}),
            intentGen: rec.intentGen,
          })
        }
      }
    } catch {
      // Ignore unreadable orders dir during fresh startup
    }
  }

  loadPersisted()

  const toCandidateView = (c: StoredCandidate): Tier1CandidateView => {
    const wsScope = activeTarget?.workspace_id ?? client?.identity ?? 'default'
    const pendingDebuts = (c.debutAnchors ?? []).filter(
      (anchor) => !solidifiedDebutKeys.has(debutScopeKey(wsScope, c.worldId, c.branchId, anchor.externalId)),
    )
    return {
      candidateId: c.candidateId,
      runId: c.runId,
      viewToken: c.viewToken,
      width: c.width,
      height: c.height,
      sceneId: c.sceneId,
      sceneRevision: c.sceneRevision,
      intentGen: c.intentGen,
      placement: c.placement,
      ...(c.lateReason ? { lateReason: c.lateReason } : {}),
      ...(pendingDebuts.length > 0
        ? {
            debutCharacters: pendingDebuts.map((a) => ({ externalId: a.externalId, label: a.name })),
            defaultSolidifyDebut: c.defaultSolidifyDebut ?? true,
          }
        : {}),
      status: c.status,
      createdAtMs: c.createdAtMs,
    }
  }

  const applyCapabilities = (caps: Rc1Capabilities, priorMode: 'local' | 'external' | null): AtelierConnectionStatus => {
    if (!caps.schemas.includes(RC1_SCHEMA) && !caps.schemas.includes(SNAPSHOT_V2_SCHEMA)) {
      supportsSnapshotV2 = false
      connectionStatus = 'error'
      lastError = recordError('本机画室未声明支持 lca.scene/1 或 visual-snapshot/2 场景协议。', 'unavailable', { providerCode: 'unsupported_schema' })
      return connectionStatus
    }
    supportsSnapshotV2 = caps.schemas.includes(SNAPSHOT_V2_SCHEMA)
    const nextTarget = caps.target
    const escalatedToExternal = nextTarget.mode === 'external'
      && (priorMode === 'local' || externalConfirmedWorkspaceId !== nextTarget.workspace_id)
    activeTarget = nextTarget
    lastError = undefined
    if (escalatedToExternal) {
      connectionStatus = 'paused_external_escalation'
    } else if (nextTarget.mode === 'external') {
      connectionStatus = 'ready_external'
    } else {
      connectionStatus = 'ready_local'
    }
    return connectionStatus
  }

  const isUsingBuiltin = () => Boolean(options.managedDaemon?.isAvailable() && !useExternalOverride)

  const connectWorkspace = async (
    dirPath: string,
    connectOpts?: { explicitHomePath?: string; labelOverride?: string; externalOverride?: boolean },
  ): Promise<{ ok: boolean; error?: PublicError }> => {
    if (closed) return { ok: false, error: { code: 'unavailable', retryable: false } }
    const priorTargetMode = activeTarget?.mode ?? null
    connectionStatus = 'connecting'
    lastError = undefined
    options.changed()

    let builtClient: AtelierClient
    let displayLabel: string
    if (options.createClient) {
      const built = options.createClient(dirPath)
      if (!built.ok) {
        connectionStatus = 'error'
        lastError = recordError(built.message, 'invalid-command', { providerCode: built.cause })
        options.changed()
        return { ok: false, error: lastError }
      }
      builtClient = built.client
      displayLabel = connectOpts?.labelOverride ?? built.label
    } else {
      const verified = verifyAtelierInstallRoot(dirPath)
      if (!verified.ok) {
        connectionStatus = 'error'
        lastError = recordError(verified.message, 'invalid-command', { providerCode: verified.cause })
        options.changed()
        return { ok: false, error: lastError }
      }
      verifiedRoot = verified.root
      const effectiveHome = connectOpts?.explicitHomePath ?? options.atelierHomePath
      builtClient = createRenderCliClient({
        root: verified.root,
        clock,
        ...(effectiveHome ? { workspacePath: effectiveHome } : {}),
      })
      displayLabel = connectOpts?.labelOverride ?? (basename(verified.root.rootPath) || 'Atelier')
    }

    const abort = new AbortController()
    const capsRes = await builtClient.capabilities(abort.signal)
    if (closed) return { ok: false }
    if (!capsRes.ok) {
      connectionStatus = 'error'
      lastError = recordError(
        '无法连接到本机画室服务，请确认画室已启动后再重试。',
        'unavailable',
        { httpStatus: capsRes.http, providerCode: capsRes.cause ?? capsRes.category },
      )
      options.changed()
      return { ok: false, error: lastError }
    }

    client = builtClient
    if (connectOpts?.externalOverride !== undefined) {
      useExternalOverride = connectOpts.externalOverride
    }
    workspacePath = useExternalOverride || !options.managedDaemon?.isAvailable() ? dirPath : null
    workspaceLabel = displayLabel
    const nextStatus = applyCapabilities(capsRes.value, priorTargetMode)
    persistConfig()
    options.changed()
    if (pendingRecoveryOrders.size > 0 && (nextStatus === 'ready_local' || nextStatus === 'ready_external')) {
      await reconcilePersistedOrders()
    }
    return { ok: nextStatus === 'ready_local' || nextStatus === 'ready_external' || nextStatus === 'paused_external_escalation' }
  }

  const ensureBuiltinConnected = async (): Promise<boolean> => {
    if (!isUsingBuiltin() || !options.managedDaemon) return false
    options.managedDaemon.touchActivity()
    if (client && options.managedDaemon.isRunning()) {
      const abort = new AbortController()
      const capsRes = await client.capabilities(abort.signal)
      if (capsRes.ok) {
        const priorMode = activeTarget?.mode ?? null
        applyCapabilities(capsRes.value, priorMode)
        workspaceLabel = '内置画室 V3'
        persistConfig()
        options.changed()
        return connectionStatus === 'ready_local' || connectionStatus === 'ready_external'
      }
    }
    connectionStatus = 'connecting'
    options.changed()
    const woke = await options.managedDaemon.ensureAwake()
    if (!woke.ok) {
      connectionStatus = 'error'
      lastError = recordError(woke.message, 'unavailable', { providerCode: woke.cause })
      options.changed()
      return false
    }
    const conn = await connectWorkspace(woke.bundleRoot, {
      explicitHomePath: woke.homePath,
      labelOverride: '内置画室 V3',
      externalOverride: false,
    })
    const statusAfter = connectionStatus as AtelierConnectionStatus
    return conn.ok && (statusAfter === 'ready_local' || statusAfter === 'ready_external')
  }

  const disconnectWorkspace = () => {
    for (const order of activeOrders.values()) {
      order.abort.abort()
      order.cancelPoll?.()
    }
    activeOrders.clear()
    client = null
    verifiedRoot = null
    workspacePath = null
    if (options.managedDaemon?.isAvailable()) {
      useExternalOverride = false
      workspaceLabel = '内置画室 V3（按需唤醒）'
      void options.managedDaemon.reap('mode_off')
    } else {
      workspaceLabel = null
    }
    activeTarget = null
    supportsSnapshotV2 = false
    externalConfirmedWorkspaceId = null
    connectionStatus = 'disconnected'
    mode = 'off'
    lastError = undefined
    persistConfig()
    options.changed()
  }

  const refreshCapabilitiesIfConnected = async (): Promise<boolean> => {
    if (isUsingBuiltin()) {
      return ensureBuiltinConnected()
    }
    if (!client) {
      if (!workspacePath) return false
      const res = await connectWorkspace(workspacePath, { externalOverride: useExternalOverride })
      return res.ok
    }
    const priorMode = activeTarget?.mode ?? null
    const abort = new AbortController()
    const capsRes = await client.capabilities(abort.signal)
    if (!capsRes.ok) {
      connectionStatus = 'error'
      lastError = recordError('刷新画室能力失败，本机画室可能已离线。', 'unavailable', {
        httpStatus: capsRes.http,
        providerCode: capsRes.cause ?? capsRes.category,
      })
      options.changed()
      return false
    }
    applyCapabilities(capsRes.value, priorMode)
    persistConfig()
    options.changed()
    return connectionStatus === 'ready_local' || connectionStatus === 'ready_external'
  }

  const finalizeDeliveredJob = async (order: ActiveOrder, job: Rc1Job): Promise<void> => {
    const deliveryClient = client
    if (closed || !deliveryClient || order.abort.signal.aborted) return
    const failDelivery = (retry: boolean, message: string, detail: { providerCode?: string; httpStatus?: number }) => {
      settlePersistedOrder(order, retry ? 'awaiting_image' : 'failed')
      slotState.set(order.slotId, { status: 'failed', intentGen: order.intentGen, error: recordError(message, 'unavailable', detail) })
      activeOrders.delete(order.orderId)
      options.changed()
    }
    if (job.id !== order.runId || !sameRc1Target(job.target, order.target)) {
      failDelivery(false, '画室成图回执与原单不匹配，已拒绝落盘。', { providerCode: 'delivery_identity_mismatch' })
      return
    }
    if (!job.width || !job.height || !job.bytes || !job.sha256) {
      failDelivery(false, '画室回执缺少图片校验元数据，已保留离线纸面。', { providerCode: 'missing_image_meta' })
      return
    }

    // This is an upstream delivery, not yet a locally committed candidate.
    // The previous durable journal entry is also recoverable if this write fails.
    settlePersistedOrder(order, 'awaiting_image')
    const tempOut = join(tmpDir, `${randomUUID()}.png`)
    const cleanupTmp = () => { try { if (existsSync(tempOut)) unlinkSync(tempOut) } catch { /* ignore */ } }
    const stillActive = () => !closed && client === deliveryClient && !order.abort.signal.aborted
    let rawBytes: Buffer
    try {
      const imgRes = await deliveryClient.image(job.id, job, tempOut, order.abort.signal)
      if (!stillActive()) { cleanupTmp(); return }
      if (!imgRes.ok) {
        cleanupTmp()
        const retry = imgRes.category === 'timeout' || imgRes.category === 'offline_or_auth'
          || imgRes.category === 'process_crashed' || imgRes.cause === 'spawn_failed'
          || (imgRes.http !== undefined && (imgRes.http === 429 || imgRes.http >= 500))
        failDelivery(retry, '拉取画室成图失败，已保留离线纸面与原页面。', {
          httpStatus: imgRes.http, providerCode: imgRes.cause ?? imgRes.category,
        })
        return
      }
      rawBytes = readFileSync(tempOut)
    } catch {
      cleanupTmp()
      if (stillActive()) failDelivery(true, '暂时无法读取画室成图，已保留原单。', { providerCode: 'image_io' })
      return
    }

    const pngCheck = verifyRc1Png(rawBytes, {
      width: job.width, height: job.height, bytes: job.bytes, sha256: job.sha256,
    })
    if (!pngCheck.ok) {
      cleanupTmp()
      failDelivery(false, `成图 PNG 完整性校验未通过（${pngCheck.reason}），已拒绝落盘。`, { providerCode: pngCheck.reason })
      return
    }

    // Authoritative late-delivery & branch/epoch guard.
    // Normal restarts bump world.sqlite's monotonic epoch without restoring a backup;
    // orders reclaimed via lookup() against the same Atelier workspace_id are still valid.
    const live = options.readLiveFacts()
    const currentGen = slotState.get(order.slotId)?.intentGen ?? order.intentGen
    const effectiveDeliveryEpoch =
      order.recoveredAcrossRestart && order.facts.epoch < live.epoch
        ? live.epoch
        : order.facts.epoch
    const placement = classifyDeliveryPlacement({
      worldId: order.facts.worldId,
      branchId: order.facts.branchId,
      epoch: effectiveDeliveryEpoch,
      eventId: order.facts.eventId,
      sceneId: order.facts.sceneId,
      sceneRevision: order.facts.sceneRevision,
      intentGen: order.intentGen,
    }, {
      worldId: live.worldId,
      branchId: live.branchId,
      epoch: live.epoch,
      eventId: live.eventId,
      sceneId: live.sceneId,
      sceneRevision: live.sceneRevision,
      intentGen: currentGen,
    })

    if (placement.outcome === 'rejected-scope') {
      cleanupTmp()
      settlePersistedOrder(order, 'rejected_scope')
      const prior = slotState.get(order.slotId)
      if (prior && (prior.status === 'queued' || prior.status === 'rendering')) {
        slotState.delete(order.slotId)
      }
      activeOrders.delete(order.orderId)
      options.changed()
      return
    }

    const candidateId = `cand_${createHash('sha256').update(order.orderId).digest('hex').slice(0, 24)}`
    const viewToken = `vt_${randomBytes(16).toString('hex')}`
    const fileName = `${candidateId}.png`
    const finalPath = join(candidatesDir, fileName)
    const stored: StoredCandidate = {
      candidateId,
      slotId: order.slotId,
      worldId: order.facts.worldId,
      branchId: order.facts.branchId,
      epoch: order.facts.epoch,
      eventId: order.facts.eventId,
      sceneId: order.facts.sceneId,
      sceneRevision: order.facts.sceneRevision,
      intentGen: order.intentGen,
      runId: job.id,
      viewToken,
      fileName,
      width: pngCheck.width,
      height: pngCheck.height,
      sha256: pngCheck.sha256,
      placement: placement.outcome,
      ...(placement.outcome === 'historical-late' ? { lateReason: placement.lateReason } : {}),
      ...(order.debutAnchors && order.debutAnchors.length > 0 ? { debutAnchors: order.debutAnchors } : {}),
      ...(order.defaultSolidifyDebut !== undefined ? { defaultSolidifyDebut: order.defaultSolidifyDebut } : {}),
      status: 'pending_review',
      createdAtMs: clock.nowMs(),
    }

    try {
      // Publish the candidate only after both the PNG and its index are on disk.
      // A retry after interruption can safely replace its own unindexed PNG.
      renameSync(tempOut, finalPath)
      const writer = options.writeCandidateIndex ?? writeJsonAtomic
      writer(candidatesPath, [...candidates.values(), stored])
    } catch {
      cleanupTmp()
      failDelivery(true, '暂时无法保存画室成图，已保留原单。', { providerCode: 'candidate_persist' })
      return
    }
    candidates.set(candidateId, stored)
    byViewToken.set(viewToken, candidateId)

    // Never overwrite live page status when this delivery belongs to a historical/late slot!
    if (placement.outcome === 'current-candidate') {
      slotState.set(order.slotId, {
        status: 'ready_candidate',
        intentGen: currentGen,
      })
    } else {
      const prior = slotState.get(order.slotId)
      if (!prior || prior.status === 'queued' || prior.status === 'rendering') {
        slotState.set(order.slotId, {
          status: 'ready_candidate',
          intentGen: currentGen,
        })
      }
    }

    settlePersistedOrder(order, 'delivered')
    activeOrders.delete(order.orderId)
    options.changed()
  }

  const reconcileOrders = async (): Promise<void> => {
    const recoveryClient = client
    if (closed || !recoveryClient) return
    const pending = [...pendingRecoveryOrders.values()]
    for (const rec of pending) {
      if (closed || client !== recoveryClient) break
      if (activeOrders.has(rec.orderId)) continue
      if (!activeTarget || rec.target.workspace_id !== activeTarget.workspace_id) {
        pendingRecoveryOrders.delete(rec.orderId)
        unreconciledOrderCount = Math.max(0, unreconciledOrderCount - 1)
        persistOrder({ ...rec, state: 'rejected_scope' })
        const prior = slotState.get(rec.slotId)
        if (prior && (prior.status === 'queued' || prior.status === 'rendering')) {
          slotState.delete(rec.slotId)
        }
        continue
      }
      const abort = new AbortController()
      const res = await recoveryClient.lookup(rec.idempotencyKey, rec.canonicalBody ?? rec.bodySha256, abort.signal)
      if (closed || client !== recoveryClient) break
      if (!res.ok) {
        // A lookup timeout can report definiteNotSent about the read itself.
        // It does not prove that the original submission was absent.
        if (res.http === 404 || res.http === 409 || res.category === 'terminal_no_image') {
          pendingRecoveryOrders.delete(rec.orderId)
          unreconciledOrderCount = Math.max(0, unreconciledOrderCount - 1)
          const terminalNoImage = res.category === 'terminal_no_image'
          persistOrder({ ...rec, state: terminalNoImage ? 'rejected' : 'failed' })
          if (terminalNoImage) {
            const err = recordError('画室评审未通过或任务终态失败，已保留离线纸面。', 'unavailable', {
              httpStatus: res.http,
              providerCode: res.cause ?? res.category,
            })
            lastError = err
            slotState.set(rec.slotId, { status: 'failed', intentGen: rec.intentGen, error: err })
          } else {
            const prior = slotState.get(rec.slotId)
            if (prior && (prior.status === 'queued' || prior.status === 'rendering')) {
              slotState.delete(rec.slotId)
            }
          }
        }
        continue
      }
      const job = res.value.job
      if ((rec.runId && job.id !== rec.runId) || !sameRc1Target(job.target, rec.target)) {
        pendingRecoveryOrders.delete(rec.orderId)
        unreconciledOrderCount -= 1
        persistOrder({ ...rec, state: 'rejected_scope' })
        slotState.set(rec.slotId, {
          status: 'failed', intentGen: rec.intentGen,
          error: recordError('画室查单回执与原单不匹配，已拒绝恢复。', 'unavailable', { providerCode: 'delivery_identity_mismatch' }),
        })
        continue
      }
      if (job.state === 'delivered' && committedCandidate({ ...rec, runId: job.id })) {
        pendingRecoveryOrders.delete(rec.orderId)
        unreconciledOrderCount -= 1
        persistOrder({ ...rec, runId: job.id, state: 'delivered' })
        const prior = slotState.get(rec.slotId)
        if (prior?.intentGen === rec.intentGen) slotState.delete(rec.slotId)
        continue
      }
      const order: ActiveOrder = {
        orderId: rec.orderId,
        slotId: rec.slotId,
        idempotencyKey: rec.idempotencyKey,
        bodySha256: rec.bodySha256,
        ...(rec.canonicalBody !== undefined ? { canonicalBody: rec.canonicalBody } : {}),
        target: rec.target,
        facts: rec.facts,
        intentGen: rec.intentGen,
        runId: job.id,
        ...(rec.debutAnchors && rec.debutAnchors.length > 0 ? { debutAnchors: rec.debutAnchors } : {}),
        ...(rec.defaultSolidifyDebut !== undefined ? { defaultSolidifyDebut: rec.defaultSolidifyDebut } : {}),
        recoveredAcrossRestart: true,
        abort,
      }
      activeOrders.set(order.orderId, order)
      pendingRecoveryOrders.delete(rec.orderId)
      unreconciledOrderCount = Math.max(0, unreconciledOrderCount - 1)
      recoveredOrderCount += 1
      if (job.state === 'delivered') {
        await finalizeDeliveredJob(order, job)
      } else if (job.state === 'failed' || job.state === 'rejected' || job.state === 'unknown') {
        settlePersistedOrder(order, job.state)
        activeOrders.delete(order.orderId)
        slotState.set(order.slotId, {
          status: 'failed',
          intentGen: rec.intentGen,
          error: recordError(`重启核对发现原单未完成（${job.state}）。`, 'unavailable', {
            providerCode: job.code ?? job.state,
            rawExcerpt: job.error,
          }),
        })
      } else {
        persistOrder({ ...rec, runId: job.id, state: job.state === 'running' ? 'running' : 'queued' })
        slotState.set(order.slotId, {
          status: job.state === 'running' ? 'rendering' : 'queued',
          activeRunId: job.id,
          intentGen: rec.intentGen,
        })
        order.cancelPoll = clock.after(options.pollIntervalMs ?? 1500, () => {
          void pollOrder(order, 0)
        })
      }
    }
    options.changed()
  }

  const reconcilePersistedOrders = async (): Promise<void> => {
    if (reconcilingOrders) return
    reconcilingOrders = true
    try { await reconcileOrders() } finally { reconcilingOrders = false }
  }

  const pollOrder = async (order: ActiveOrder, attempt = 0): Promise<void> => {
    if (closed || !client || !order.runId || order.abort.signal.aborted) return
    const maxAttempts = options.maxPollAttempts ?? 60
    if (attempt >= maxAttempts) {
      settlePersistedOrder(order, 'awaiting_lookup')
      slotState.set(order.slotId, {
        status: 'failed',
        intentGen: order.intentGen,
        error: recordError('画室出图等待超时，已保留原单供核对。', 'unavailable', { providerCode: 'poll_timeout' }),
      })
      activeOrders.delete(order.orderId)
      options.changed()
      return
    }
    const statusRes = await client.status(order.runId, order.target, order.abort.signal)
    if (closed || order.abort.signal.aborted) return
    if (!statusRes.ok) {
      const terminalNoImage = statusRes.category === 'terminal_no_image'
      settlePersistedOrder(order, terminalNoImage ? 'rejected' : 'awaiting_lookup')
      slotState.set(order.slotId, {
        status: 'failed',
        intentGen: order.intentGen,
        error: recordError(
          terminalNoImage ? '画室评审未通过或任务终态失败，已保留离线纸面。' : '查询画室任务状态失败，已保留离线纸面。',
          'unavailable',
          {
            httpStatus: statusRes.http,
            providerCode: statusRes.cause ?? statusRes.category,
          },
        ),
      })
      activeOrders.delete(order.orderId)
      options.changed()
      return
    }
    const job = statusRes.value.job
    if (job.state === 'delivered') {
      await finalizeDeliveredJob(order, job)
      return
    }
    if (job.state === 'failed' || job.state === 'rejected' || job.state === 'unknown') {
      settlePersistedOrder(order, job.state)
      slotState.set(order.slotId, {
        status: 'failed',
        intentGen: order.intentGen,
        error: recordError(`画室任务未能完成（${job.state}），已保留离线纸面。`, 'unavailable', {
          providerCode: job.code ?? job.state,
          rawExcerpt: job.error,
        }),
      })
      activeOrders.delete(order.orderId)
      options.changed()
      return
    }
    slotState.set(order.slotId, {
      status: job.state === 'running' ? 'rendering' : 'queued',
      activeRunId: job.id,
      intentGen: order.intentGen,
    })
    options.changed()
    order.cancelPoll = clock.after(options.pollIntervalMs ?? 1500, () => {
      void pollOrder(order, attempt + 1)
    })
  }

  const requestRenderForFacts = async (
    facts: VisualMomentFacts,
    opts?: { requiresUnsupportedHardConstraint?: string | null; encounterIndex?: number },
  ): Promise<{ ok: boolean; status: Tier1AtelierStatus; refusalReason?: string; error?: PublicError }> => {
    refreshDailyCounter()
    const slotId = buildSlotId(facts)
    const nextGen = (slotState.get(slotId)?.intentGen ?? 0) + 1

    if (mode === 'off') {
      return { ok: false, status: 'off', refusalReason: '画室冲印当前处于关闭状态，仅显示离线纸面。' }
    }
    if (options.isBlocked?.()) {
      return { ok: false, status: 'idle', error: { code: 'unavailable', retryable: true } }
    }
    if ([...pendingRecoveryOrders.values()].some(order => order.slotId === slotId)) {
      return { ok: false, status: 'failed', error: recordError('该书页仍有原单待核对，未重新下单。', 'unavailable', { providerCode: 'order_pending_lookup' }) }
    }
    if (usedToday >= dailyCap) {
      const err = recordError(`今日画室冲印额度已用完（${usedToday}/${dailyCap}），已保留离线纸面。`, 'quota-exhausted')
      slotState.set(slotId, { status: 'failed', intentGen: nextGen, error: err })
      options.changed()
      return { ok: false, status: 'failed', error: err }
    }

    // Refresh capabilities (or lazily wake built-in managed daemon) to catch release/epoch updates
    if (isUsingBuiltin()) {
      await ensureBuiltinConnected()
    } else if (client) {
      await refreshCapabilitiesIfConnected()
    }
    if (!client || !activeTarget) {
      const err = lastError ?? recordError('尚未连接本机画室目录，请先在设置页检查画室连接。', 'not-configured')
      slotState.set(slotId, { status: 'failed', intentGen: nextGen, error: err })
      options.changed()
      return { ok: false, status: 'failed', error: err }
    }
    if (connectionStatus === 'paused_external_escalation') {
      const reason = '画室已切换为外发模式（external），请先在设置页确认外发预算后再冲印。'
      slotState.set(slotId, { status: 'refused_local_only', intentGen: nextGen, refusalReason: reason })
      options.changed()
      return { ok: false, status: 'refused_local_only', refusalReason: reason }
    }

    let compiledBody: string
    let compiledSha256: string
    let debutAnchors: DebutCharacterAnchor[] = []
    let snapshotForFraming: VisualSnapshotV2 | null = null
    if (supportsSnapshotV2 && options.readSnapshotV2ForFacts) {
      const snapshotV2 = options.readSnapshotV2ForFacts(facts)
      snapshotForFraming = snapshotV2
      const compiledV2 = compileVisualToSnapshotV2Order(facts, snapshotV2, activeTarget, {
        externalAuthorized: activeTarget.mode === 'local' || externalConfirmedWorkspaceId === activeTarget.workspace_id,
        requiresUnsupportedHardConstraint: opts?.requiresUnsupportedHardConstraint,
      })
      if (!compiledV2.ok) {
        slotState.set(slotId, {
          status: compiledV2.status,
          intentGen: nextGen,
          refusalReason: compiledV2.refusalReason,
        })
        options.changed()
        return { ok: false, status: compiledV2.status, refusalReason: compiledV2.refusalReason }
      }
      compiledBody = compiledV2.canonicalBody
      compiledSha256 = compiledV2.sha256
      debutAnchors = compiledV2.debutAnchors
    } else {
      const compiled = compileVisualToRc1(facts, activeTarget, {
        externalAuthorized: activeTarget.mode === 'local' || externalConfirmedWorkspaceId === activeTarget.workspace_id,
        requiresUnsupportedHardConstraint: opts?.requiresUnsupportedHardConstraint,
        encounterIndex: opts?.encounterIndex,
      })
      if (!compiled.ok) {
        slotState.set(slotId, {
          status: compiled.status,
          intentGen: nextGen,
          refusalReason: compiled.refusalReason,
        })
        options.changed()
        return { ok: false, status: compiled.status, refusalReason: compiled.refusalReason }
      }
      compiledBody = compiled.canonicalBody
      compiledSha256 = compiled.sha256
    }

    // Fail-closed write-before-send order journal for idempotency & crash safety
    const defaultSolidifyDebut = debutAnchors.length > 0
      ? computeDefaultSolidifyDebut(facts, snapshotForFraming, compiledBody)
      : undefined
    const orderId = `ord_${randomUUID().slice(0, 12)}`
    const idempotencyKey = `lca_${createHash('sha256').update(`${slotId}:${nextGen}:${compiledSha256}`).digest('hex').slice(0, 24)}`
    const pendingRec: PersistedOrderRecord = {
      orderId,
      slotId,
      idempotencyKey,
      bodySha256: compiledSha256,
      canonicalBody: compiledBody,
      target: activeTarget,
      facts,
      intentGen: nextGen,
      runId: null,
      ...(debutAnchors.length > 0 ? { debutAnchors, defaultSolidifyDebut } : {}),
      state: 'pending_send',
      createdAtMs: clock.nowMs(),
    }
    if (!persistOrderBeforeSend(pendingRec)) {
      const err = recordError('写入本机冲印订单日志失败，未发出请求。', 'unavailable', {
        providerCode: 'order_wal_write_failed',
      })
      slotState.set(slotId, { status: 'failed', intentGen: nextGen, error: err })
      options.changed()
      return { ok: false, status: 'failed', error: err }
    }

    const abort = new AbortController()
    const order: ActiveOrder = {
      orderId,
      slotId,
      idempotencyKey,
      bodySha256: compiledSha256,
      canonicalBody: compiledBody,
      target: activeTarget,
      facts,
      intentGen: nextGen,
      runId: null,
      ...(debutAnchors.length > 0 ? { debutAnchors, defaultSolidifyDebut } : {}),
      abort,
    }
    activeOrders.set(orderId, order)
    slotState.set(slotId, { status: 'queued', intentGen: nextGen })
    options.changed()

    const submitRes = await client.submit(idempotencyKey, compiledBody, abort.signal)
    if (closed) return { ok: false, status: 'failed' }
    let job: Rc1Job
    if (!submitRes.ok) {
      if (submitRes.definiteNotSent) {
        settlePersistedOrder(order, 'failed')
        activeOrders.delete(orderId)
        const err = recordError('提交画室冲印请求失败，已保留离线纸面。', 'unavailable', {
          httpStatus: submitRes.http,
          providerCode: submitRes.cause ?? submitRes.category,
        })
        slotState.set(slotId, { status: 'failed', intentGen: nextGen, error: err })
        options.changed()
        return { ok: false, status: 'failed', error: err }
      }
      const lookupRes = await client.lookup(idempotencyKey, compiledBody, abort.signal)
      if (closed) return { ok: false, status: 'failed' }
      if (lookupRes.ok) {
        recoveredOrderCount += 1
        job = lookupRes.value.job
      } else if (lookupRes.http === 404 || lookupRes.http === 409) {
        settlePersistedOrder(order, 'failed')
        activeOrders.delete(orderId)
        const err = recordError('只读查单确认画室未受理原单，已保留离线纸面。', 'unavailable', {
          httpStatus: lookupRes.http ?? submitRes.http,
          providerCode: lookupRes.cause ?? submitRes.cause ?? lookupRes.category,
        })
        slotState.set(slotId, { status: 'failed', intentGen: nextGen, error: err })
        options.changed()
        return { ok: false, status: 'failed', error: err }
      } else {
        activeOrders.delete(orderId)
        pendingRecoveryOrders.set(orderId, pendingRec)
        unreconciledOrderCount += 1
        const err = recordError('画室受理回执丢失且查单暂不可达，已记入待核对原单。', 'unavailable', {
          httpStatus: lookupRes.http ?? submitRes.http,
          providerCode: lookupRes.cause ?? submitRes.cause ?? lookupRes.category,
        })
        slotState.set(slotId, { status: 'failed', intentGen: nextGen, error: err })
        options.changed()
        return { ok: false, status: 'failed', error: err }
      }
    } else {
      job = submitRes.value.job
    }

    usedToday++
    persistConfig()

    order.runId = job.id
    persistOrder({
      orderId,
      slotId,
      idempotencyKey,
      bodySha256: compiledSha256,
      canonicalBody: compiledBody,
      target: activeTarget,
      facts,
      intentGen: nextGen,
      runId: job.id,
      ...(debutAnchors.length > 0 ? { debutAnchors } : {}),
      state: job.state === 'delivered' ? 'awaiting_image' : job.state,
      createdAtMs: clock.nowMs(),
    })
    if (job.state === 'delivered') {
      await finalizeDeliveredJob(order, job)
      const result = slotState.get(slotId)
      return { ok: result?.status === 'ready_candidate', status: result?.status ?? 'failed', ...(result?.error ? { error: result.error } : {}) }
    }
    if (job.state === 'failed' || job.state === 'rejected' || job.state === 'unknown') {
      settlePersistedOrder(order, job.state)
      activeOrders.delete(orderId)
      const err = recordError(`画室拒绝或未能完成本次冲印（${job.state}）。`, 'unavailable', {
        providerCode: job.code ?? job.state,
        rawExcerpt: job.error,
      })
      slotState.set(slotId, { status: 'failed', intentGen: nextGen, error: err })
      options.changed()
      return { ok: false, status: 'failed', error: err }
    }

    slotState.set(slotId, {
      status: job.state === 'running' ? 'rendering' : 'queued',
      activeRunId: job.id,
      intentGen: nextGen,
    })
    options.changed()
    order.cancelPoll = clock.after(options.pollIntervalMs ?? 1500, () => {
      void pollOrder(order, 0)
    })
    return { ok: true, status: job.state === 'running' ? 'rendering' : 'queued' }
  }

  const buildVisualSlot = (facts: VisualMomentFacts): PageVisualSlot => {
    const slotId = buildSlotId(facts)
    const slotCandidates = [...candidates.values()]
      .filter(c =>
        c.slotId === slotId
        && c.worldId === facts.worldId
        && c.branchId === facts.branchId
        && c.status !== 'rejected',
      )
      .sort((a, b) => b.createdAtMs - a.createdAtMs)

    const adopted = slotCandidates.find(c => c.status === 'adopted') ?? null
    const pending = slotCandidates.filter(c => c.status === 'pending_review')
    const historicalLateCount = pending.filter(c => c.placement === 'historical-late').length
    const transient = slotState.get(slotId)

    let status: Tier1AtelierStatus
    if (adopted) {
      status = 'adopted'
    } else if (transient && (transient.status === 'queued' || transient.status === 'rendering' || transient.status === 'refused_local_only' || transient.status === 'failed')) {
      status = transient.status
    } else if (pending.length > 0) {
      status = 'ready_candidate'
    } else if (mode === 'off') {
      status = 'off'
    } else {
      status = 'idle'
    }

    const tier1Atelier: Tier1AtelierState = {
      status,
      adoptedCandidate: adopted ? toCandidateView(adopted) : null,
      pendingCandidates: pending.map(toCandidateView),
      historicalLateCount,
      ...(transient?.activeRunId ? { activeRunId: transient.activeRunId } : {}),
      ...(transient?.refusalReason ? { refusalReason: transient.refusalReason } : {}),
      ...(transient?.error ? { error: transient.error } : {}),
    }

    const canRequestRender = mode !== 'off'
      && (
        connectionStatus === 'ready_local'
        || connectionStatus === 'ready_external'
        || (isUsingBuiltin() && connectionStatus !== 'paused_external_escalation')
      )
      && usedToday < dailyCap
      && status !== 'queued'
      && status !== 'rendering'
      && ![...pendingRecoveryOrders.values()].some(order => order.slotId === slotId)

    const legacyPhotoUrl = options.legacyPhotoUrlForDay?.(facts.dayKey) ?? null
    return buildPageVisualSlot(facts, tier1Atelier, {
      canRequestRender,
      legacyHistoryPhotoUrl: legacyPhotoUrl,
    })
  }

  const summarizeDayActivity = (worldId: string, branchId: string, dayOfBook: number): { hasAdopted: boolean; hasLateCandidate: boolean } => {
    const prefix = `slot:${worldId}:${branchId}:d${dayOfBook}:`
    let hasAdopted = false
    let hasLateCandidate = false
    for (const c of candidates.values()) {
      if (c.worldId !== worldId || c.branchId !== branchId || c.status === 'rejected') continue
      if (!c.slotId.startsWith(prefix)) continue
      if (c.status === 'adopted') hasAdopted = true
      if (c.status === 'pending_review') hasLateCandidate = true
    }
    return { hasAdopted, hasLateCandidate }
  }

  const dispatch = (command: WorldAtelierCommand): PublicErrorCode | undefined => {
    if (closed) return 'unavailable'
    switch (command.type) {
      case 'atelier.workspace.pick': {
        if (!options.chooseWorkspace) return 'unavailable'
        void options.chooseWorkspace().then(async dir => {
          if (!dir) return
          if (options.managedDaemon?.isRunning()) {
            await options.managedDaemon.reap('switch_external')
          }
          await connectWorkspace(dir, { externalOverride: true })
        })
        return undefined
      }
      case 'atelier.workspace.use_builtin': {
        if (!options.managedDaemon?.isAvailable()) return 'unavailable'
        for (const order of activeOrders.values()) {
          order.abort.abort()
          order.cancelPoll?.()
        }
        activeOrders.clear()
        useExternalOverride = false
        workspacePath = null
        workspaceLabel = '内置画室 V3（按需唤醒）'
        client = null
        verifiedRoot = null
        activeTarget = null
        connectionStatus = 'disconnected'
        lastError = undefined
        persistConfig()
        options.changed()
        if (mode !== 'off' && !options.isBlocked?.()) {
          void ensureBuiltinConnected()
        }
        return undefined
      }
      case 'atelier.workspace.disconnect': {
        disconnectWorkspace()
        return undefined
      }
      case 'atelier.studio.open': {
        if (!options.managedDaemon?.isAvailable()) return 'unavailable'
        void (async () => {
          const opened = await options.managedDaemon!.openStudio()
          if (!opened.ok) {
            lastError = recordError(opened.message, 'unavailable', { providerCode: opened.cause })
            options.changed()
            return
          }
          if (isUsingBuiltin()) {
            await ensureBuiltinConnected()
          }
          options.changed()
        })()
        return undefined
      }
      case 'atelier.mode.set': {
        mode = command.mode
        if (command.dailyCap !== undefined) {
          if (!Number.isInteger(command.dailyCap) || command.dailyCap < 1 || command.dailyCap > 100) {
            return 'invalid-command'
          }
          dailyCap = command.dailyCap
        }
        if (mode === 'off' && isUsingBuiltin() && activeOrders.size === 0) {
          client = null
          connectionStatus = 'disconnected'
          workspaceLabel = '内置画室 V3（按需唤醒）'
          void options.managedDaemon?.reap('mode_off')
        } else if (mode !== 'off' && isUsingBuiltin() && !options.isBlocked?.()) {
          void ensureBuiltinConnected()
        }
        persistConfig()
        options.changed()
        return undefined
      }
      case 'atelier.external.confirm': {
        if (connectionStatus !== 'paused_external_escalation' || !activeTarget) {
          return 'invalid-command'
        }
        if (command.confirm) {
          externalConfirmedWorkspaceId = activeTarget.workspace_id
          connectionStatus = 'ready_external'
          lastError = undefined
        } else {
          externalConfirmedWorkspaceId = null
          mode = 'off'
        }
        persistConfig()
        options.changed()
        if (command.confirm) void resumePendingOrders()
        return undefined
      }
      case 'atelier.slot.render': {
        if (mode === 'off') return 'unavailable'
        const facts = options.readFactsForQuery({
          ...(command.branchId !== undefined ? { branchId: command.branchId } : {}),
          ...(command.dayOfBook !== undefined ? { dayOfBook: command.dayOfBook } : {}),
          ...(command.atTick !== undefined ? { atTick: command.atTick } : {}),
          ...(command.eventId !== undefined ? { eventId: command.eventId } : {}),
          ...(command.observerId !== undefined ? { observerId: command.observerId } : {}),
        })
        void requestRenderForFacts(facts)
        return undefined
      }
      case 'atelier.candidate.decide': {
        const target = candidates.get(command.candidateId)
        if (!target || target.slotId !== command.slotId) return 'invalid-command'
        if (command.decision === 'adopt') {
          for (const other of candidates.values()) {
            if (other.slotId === command.slotId && other.status === 'adopted' && other.candidateId !== target.candidateId) {
              other.status = 'stashed'
            }
          }
          target.status = 'adopted'
          const shouldSolidify = command.solidifyDebut ?? target.defaultSolidifyDebut ?? true
          const wsScope = activeTarget?.workspace_id ?? client?.identity ?? 'default'
          const pendingAnchors = shouldSolidify
            ? (target.debutAnchors ?? []).filter(
                anchor => !solidifiedDebutKeys.has(debutScopeKey(wsScope, target.worldId, target.branchId, anchor.externalId)),
              )
            : []
          if (pendingAnchors.length > 0) {
            void (async () => {
              if (!client && isUsingBuiltin()) {
                await ensureBuiltinConnected()
              }
              const adoptionClient = client
              const resolvedScope = activeTarget?.workspace_id ?? adoptionClient?.identity ?? wsScope
              if (!adoptionClient?.adoptDebut) {
                lastError = recordError('已采纳图片，但当前画室不支持保存定妆。', 'unavailable', { providerCode: 'adopt_debut_unsupported' })
                options.changed()
                return
              }
              lastError = undefined
              // Image selection is local. Do not claim the separate Atelier write succeeded
              // unless its receipt confirms it, and never retry that write automatically.
              const attempts = await Promise.allSettled(pendingAnchors.map(async anchor => adoptionClient.adoptDebut!(target.runId, {
                adopted: true,
                candidate_id: target.candidateId,
                candidate_sha256: target.sha256,
                world_id: target.worldId,
                branch_id: target.branchId,
                external_id: anchor.externalId,
                name: anchor.name,
                visualIdentityAnchor: anchor.visualAnchor,
              }, new AbortController().signal)))
              let anyConfirmed = false
              attempts.forEach((attempt, idx) => {
                if (attempt.status === 'fulfilled' && attempt.value.ok) {
                  const anchor = pendingAnchors[idx]
                  if (anchor) {
                    solidifiedDebutKeys.add(debutScopeKey(resolvedScope, target.worldId, target.branchId, anchor.externalId))
                    anyConfirmed = true
                  }
                }
              })
              if (anyConfirmed) {
                persistConfig()
                options.changed()
              }
              if (closed || client !== adoptionClient || target.status !== 'adopted') return
              if (attempts.some(attempt => attempt.status === 'rejected' || !attempt.value.ok)) {
                lastError = recordError('已采纳图片，但未能确认所有定妆参考已保存。', 'unavailable', { providerCode: 'adopt_debut_unconfirmed' })
                options.changed()
              }
            })()
          }
        } else if (command.decision === 'stash') {
          target.status = 'stashed'
        } else {
          target.status = 'rejected'
        }
        persistCandidates()
        options.changed()
        return undefined
      }
    }
  }

  const readAsset = (viewToken: string): AtelierAssetRead | null => {
    const candidateId = byViewToken.get(viewToken)
    if (!candidateId) return null
    const stored = candidates.get(candidateId)
    if (!stored || stored.status === 'rejected') return null
    const filePath = join(candidatesDir, stored.fileName)
    if (!existsSync(filePath)) return null
    try {
      const bytes = readFileSync(filePath)
      if (createHash('sha256').update(bytes).digest('hex') !== stored.sha256) return null
      return {
        viewToken,
        mime: 'image/png',
        dataUrl: `data:image/png;base64,${bytes.toString('base64')}`,
        width: stored.width,
        height: stored.height,
      }
    } catch {
      return null
    }
  }

  const view = (): AtelierSettingsView => {
    refreshDailyCounter()
    const pendingReviewCount = [...candidates.values()].filter(c => c.status === 'pending_review').length
    const builtinAvail = Boolean(options.managedDaemon?.isAvailable())
    const activeSource: AtelierSettingsView['source'] = isUsingBuiltin()
      ? 'builtin'
      : workspacePath
        ? 'external'
        : 'none'
    const connected = connectionStatus === 'ready_local' || connectionStatus === 'ready_external' || connectionStatus === 'paused_external_escalation'
    const canRequestWhenBuiltinLazy = isUsingBuiltin() && mode !== 'off' && connectionStatus !== 'paused_external_escalation'
    return {
      workspaceLabel,
      source: activeSource,
      builtinAvailable: builtinAvail,
      daemonRunning: isUsingBuiltin() ? Boolean(options.managedDaemon?.isRunning()) : connected,
      connected: connected || canRequestWhenBuiltinLazy,
      status: connectionStatus,
      mode,
      targetMode: activeTarget?.mode ?? null,
      release: activeTarget?.release ?? null,
      targetEpoch: activeTarget?.epoch ?? null,
      dailyCap,
      usedToday,
      inFlightCount: activeOrders.size + pendingRecoveryOrders.size,
      pendingReviewCount,
      recoveredOrderCount,
      unreconciledOrderCount,
      ...(lastError ? { lastError } : {}),
    }
  }

  const resumePendingOrders = async () => {
    if (closed || mode === 'off') return
    if (isUsingBuiltin()) {
      if (pendingRecoveryOrders.size > 0 || mode === 'daily_budget_auto') {
        await ensureBuiltinConnected()
      }
      return
    }
    if (!workspacePath) return
    if (!client) {
      await connectWorkspace(workspacePath, { externalOverride: useExternalOverride })
    } else if (pendingRecoveryOrders.size > 0 && (connectionStatus === 'ready_local' || connectionStatus === 'ready_external')) {
      await reconcilePersistedOrders()
    }
  }

  const setLightsOut = (lightsOut: boolean) => {
    if (closed) return
    if (lightsOut) {
      for (const order of activeOrders.values()) {
        order.abort.abort()
        order.cancelPoll?.()
      }
      activeOrders.clear()
      if (isUsingBuiltin()) {
        client = null
        connectionStatus = 'disconnected'
        workspaceLabel = '内置画室 V3（已随熄灯休眠）'
        void options.managedDaemon?.reap('lights_out')
        options.changed()
      }
    } else if (isUsingBuiltin()) {
      workspaceLabel = '内置画室 V3（按需唤醒）'
      options.changed()
      if (mode !== 'off' && pendingRecoveryOrders.size > 0) {
        void resumePendingOrders()
      }
    }
  }

  return {
    view,
    dispatch,
    connectWorkspace,
    resumePendingOrders,
    disconnectWorkspace,
    refreshCapabilitiesIfConnected,
    reconcilePersistedOrders,
    requestRenderForFacts,
    buildVisualSlot,
    summarizeDayActivity,
    readAsset,
    setLightsOut,
    verifiedRoot: () => verifiedRoot,
    close: async () => {
      closed = true
      for (const order of activeOrders.values()) {
        order.abort.abort()
        order.cancelPoll?.()
      }
      activeOrders.clear()
      if (options.managedDaemon) {
        await options.managedDaemon.reap('app_quit')
      }
    },
  }
}

export type AtelierService = ReturnType<typeof createAtelierService>
