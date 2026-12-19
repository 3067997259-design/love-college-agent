import { createHash, randomBytes, randomUUID } from 'node:crypto'
import {
  closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readdirSync,
  readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeSync,
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { z } from 'zod'
import {
  RC1_SCHEMA, rc1JobSchema, rc1KeySchema, rc1RunIdSchema, rc1TargetSchema,
  visualLateReasonSchema, visualSlotIdentitySchema,
  type Rc1Capabilities, type Rc1Job, type Rc1Target, type VisualLateReason, type VisualSlotIdentity,
} from '../../../shared/atelier-rc1'
import { extensionHashSchema, extensionTimeSchema } from '../../../shared/extension-contract'
import { illustrationSceneSchema, type IllustrationPlate, type IllustrationScene } from '../../../shared/world-illustrations'
import type { ArtifactBudget } from '../../artifacts/budget'
import { openArtifactFacts } from '../../artifacts/facts'
import type { Clock } from '../../clock'
import type { IllustrationAlbum } from '../illustrations'
import { worldScenesRuntimePath, type ScenesHistoryOwner } from '../scenes-history'
import type { AtelierClient, AtelierClientErrorCategory } from './rc1-client'
import { sameRc1Target, validateRc1RequestRaw, verifyRc1Png } from './rc1-wire'

export interface Rc1QueueLimits {
  ledgerMaxBytes: number
  ledgerSoftMaxBytes: number
  ledgerMaxRows: number
  ledgerSoftMaxRows: number
  maxPendingOrders: number
  maxBodyFiles: number
  maxBodyTotalBytes: number
  maxTempBytes: number
  maxAlbumPlates: number
  maxConcurrentSubmits: number
  maxConcurrentReads: number
  defaultObservationWindowMs: number
  backoffStepsMs: readonly number[]
  steadyPollMinMs: number
  steadyPollMaxMs: number
}

export const RC1_QUEUE_LIMITS: Rc1QueueLimits = {
  ledgerMaxBytes: 32 * 1024 * 1024,
  ledgerSoftMaxBytes: 30 * 1024 * 1024,
  ledgerMaxRows: 100_000,
  ledgerSoftMaxRows: 95_000,
  maxPendingOrders: 32,
  maxBodyFiles: 2048,
  maxBodyTotalBytes: 64 * 1024 * 1024,
  maxTempBytes: 64 * 1024 * 1024,
  maxAlbumPlates: 4096,
  maxConcurrentSubmits: 1,
  maxConcurrentReads: 2,
  defaultObservationWindowMs: 600_000,
  backoffStepsMs: [1_000, 2_000, 4_000, 8_000],
  steadyPollMinMs: 10_000,
  steadyPollMaxMs: 15_000,
}

export const rc1OrderStateSchema = z.enum([
  'created',
  'reserved',
  'submitting',
  'needs_confirm',
  'needs_lookup',
  'queued',
  'running',
  'delivered',
  'ready',
  'observation_paused',
  'failed',
  'rejected',
  'unknown',
  'withdrawn',
  'scope_rejected',
])
export type Rc1OrderState = z.infer<typeof rc1OrderStateSchema>

const rc1ErrorCategorySchema = z.enum([
  'input_invalid',
  'offline_or_auth',
  'http_rejected',
  'terminal_no_image',
  'timeout',
  'receipt_or_io',
  'process_crashed',
  'root_invalid',
  'budget_exhausted',
  'capacity_limit',
  'workspace_mismatch',
  'source_invalid',
  'body_corrupt',
])
export type Rc1QueueErrorCategory = z.infer<typeof rc1ErrorCategorySchema>

const rc1FactSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('control'),
    enabled: z.boolean(),
    paused: z.boolean(),
    atMs: extensionTimeSchema,
  }),
  z.strictObject({
    kind: z.literal('order'),
    orderId: z.uuid(),
    intentKey: extensionHashSchema,
    intent: visualSlotIdentitySchema,
    taskId: z.uuid(),
    ledgerId: z.uuid(),
    clientIdentity: z.string().min(1).max(160),
    orderKey: rc1KeySchema,
    bodySha256: extensionHashSchema,
    bodyFile: z.string().regex(/^[0-9a-f]{64}\.json$/),
    target: rc1TargetSchema,
    scene: illustrationSceneSchema,
    perspective: z.enum(['first_person', 'third_person']),
    sourceCoord: z.string().min(1).max(200),
    authVersion: z.string().min(1).max(128),
    revision: z.number().int().positive(),
    atMs: extensionTimeSchema,
    mayHaveSent: z.boolean(),
    runId: rc1RunIdSchema.nullable(),
    job: rc1JobSchema.nullable(),
    state: rc1OrderStateSchema,
    errorCategory: rc1ErrorCategorySchema.nullable(),
    cause: z.string().max(120).nullable(),
    httpStatus: z.number().int().min(100).max(599).nullable(),
    recordedState: z.literal('delivered').nullable(),
    placement: z.enum(['current-candidate', 'historical-late']).nullable(),
    lateReason: visualLateReasonSchema.nullable(),
    stagedPlateId: z.uuid().nullable(),
    observationStartedAtMs: extensionTimeSchema.nullable(),
    submittedAtMs: extensionTimeSchema.nullable(),
    acceptedAtMs: extensionTimeSchema.nullable(),
    readyAtMs: extensionTimeSchema.nullable(),
    visibleAtMs: extensionTimeSchema.nullable(),
  }),
])

export type Rc1OrderRecord = Extract<z.infer<typeof rc1FactSchema>, { kind: 'order' }>

export type Rc1CrashStage =
  | 'after-freeze'
  | 'after-reserve'
  | 'after-may-send'
  | 'after-accept-before-persist'
  | 'after-run-id'
  | 'after-download'
  | 'after-stage-before-ready'

export class Rc1InjectedCrashError extends Error {
  constructor(readonly stage: Rc1CrashStage) {
    super(`RC1_INJECTED_CRASH:${stage}`)
  }
}

export interface LiveSlotState {
  book: string
  worldId: string
  branchId: string
  slotId: string
  eventId: string
  sceneId: string
  revision: number
  intentGen: number
}

export interface Rc1AttributionDecision {
  outcome: 'current-candidate' | 'historical-late' | 'rejected-scope'
  lateReason?: VisualLateReason
}

export interface Rc1SubmitInput {
  intent: VisualSlotIdentity
  scene: IllustrationScene
  perspective: 'first_person' | 'third_person'
  body: string
  target: Rc1Target
  sourceCoord: string
  authVersion: string
  /** Optional explicit order key (for exact fixture replay only); otherwise random 128-bit 32-hex. */
  explicitKey?: string
  /** If true, opens a new intent generation on the same revision (explicit user redraw). */
  redraw?: boolean
  /** Skip automatic background polling after submit (for deterministic step-by-step tests). */
  manualSchedule?: boolean
  /** Optional crash injection stage for C03 recovery verification. */
  crashAt?: Rc1CrashStage
}

export interface Rc1QueueMetrics {
  capabilities: number
  submitAttempts: number
  accepted: number
  lookup: number
  status: number
  image: number
  currentCandidates: number
  historicalLate: number
  rejectedScope: number
  traces: Array<{ op: string; alias: string; orderId?: string; outcome: string; atMs: number }>
}

const sha256 = (value: Buffer | string) => createHash('sha256').update(value).digest('hex')

export function intentIdentityKey(intent: VisualSlotIdentity): string {
  return sha256(JSON.stringify([
    intent.book, intent.worldId, intent.branchId, intent.slotId,
    intent.eventId, intent.sceneId, intent.revision, intent.intentGen,
  ]))
}

function isTerminalState(state: Rc1OrderState): boolean {
  return state === 'ready' || state === 'failed' || state === 'rejected'
    || state === 'unknown' || state === 'withdrawn' || state === 'scope_rejected'
}

function isPendingState(state: Rc1OrderState): boolean {
  return state === 'created' || state === 'reserved' || state === 'submitting'
    || state === 'needs_lookup' || state === 'queued' || state === 'running'
    || state === 'delivered' || state === 'observation_paused'
}

function atomicWritePrivate(filePath: string, bytes: Buffer, expectedSha256: string) {
  mkdirSync(dirname(filePath), { recursive: true })
  if (existsSync(filePath)) {
    const existing = readFileSync(filePath)
    if (sha256(existing) === expectedSha256) return
    throw new Error('BODY_DIGEST_CONFLICT')
  }
  const tmp = `${filePath}.${randomBytes(8).toString('hex')}.tmp`
  const fd = openSync(tmp, 'wx', 0o600)
  try {
    let offset = 0
    while (offset < bytes.length) {
      const n = writeSync(fd, bytes, offset, bytes.length - offset)
      if (!n) throw new Error('SHORT_WRITE')
      offset += n
    }
    fsyncSync(fd)
  } catch (err) {
    closeSync(fd)
    try { unlinkSync(tmp) } catch { /* best-effort */ }
    throw err
  }
  closeSync(fd)
  const readback = readFileSync(tmp)
  if (sha256(readback) !== expectedSha256) {
    try { unlinkSync(tmp) } catch { /* best-effort */ }
    throw new Error('READBACK_MISMATCH')
  }
  renameSync(tmp, filePath)
}

function sameResolvedPath(a: string, b: string): boolean {
  const ra = realpathSync.native(resolve(a))
  const rb = realpathSync.native(resolve(b))
  return process.platform === 'win32' ? ra.toLowerCase() === rb.toLowerCase() : ra === rb
}

export function openRc1Queue(options: {
  root: string
  owner: ScenesHistoryOwner
  clock: Clock
  budget: ArtifactBudget
  album: IllustrationAlbum
  client: AtelierClient
  plateSource: Extract<IllustrationPlate['source'], 'atelier-mock' | 'atelier-local'>
  /** Only a dedicated external lab can issue a one-use main-process grant. */
  consumeExternalApproval?(input: Rc1SubmitInput): boolean
  /** Returns live slot state for (book, worldId, branchId, slotId), or null if branch/book/slot invalid. */
  liveSlot(intent: VisualSlotIdentity): LiveSlotState | null
  /** Verifies that the historical source observation is still valid and not withdrawn/retired. */
  allowsSource(scene: IllustrationScene, intent: VisualSlotIdentity): boolean
  /** Returns true when book is blocked (backup freeze, recontinue, lights-out, pack retire, closing). */
  blocked(): boolean
  /** Returns true when lights-out / offline pauses background polling. */
  pausedByHost?(): boolean
  changed(): void
  observationWindowMs?: number
  autoSchedule?: boolean
  /** Override soft limits for capacity boundary tests. */
  limits?: Partial<Rc1QueueLimits>
}) {
  const { root, owner, clock, budget, album, client, plateSource } = options
  const limits = { ...RC1_QUEUE_LIMITS, ...options.limits }
  const observationWindowMs = options.observationWindowMs ?? limits.defaultObservationWindowMs
  const autoSchedule = options.autoSchedule ?? true

  const baseDir = join(root, worldScenesRuntimePath(owner))
  const bodiesDir = join(baseDir, 'rc1-bodies')
  const tmpDir = join(baseDir, 'rc1-tmp')
  mkdirSync(bodiesDir, { recursive: true })
  mkdirSync(tmpDir, { recursive: true })

  const log = openArtifactFacts(baseDir, 'atelier-orders', rc1FactSchema)
  const logPath = join(baseDir, 'atelier-orders.jsonl')

  const orders = new Map<string, Rc1OrderRecord>()
  const byIntentKey = new Map<string, string>()
  const activeOps = new Map<string, AbortController>()
  const inFlightIntent = new Map<string, Promise<Rc1OrderRecord>>()
  const pollTimers = new Map<string, { cancel: () => void; attempts: number }>()
  const slotChains = new Map<string, Promise<void>>()

  let enabled = false
  let paused = false
  let backupFrozen = false
  let commitDepth = 0
  let closed = false
  let activeSubmits = 0
  let activeReads = 0
  let lastCapabilities: Rc1Capabilities | null = null
  let oneShotDropNextDuo = false

  const metrics: Rc1QueueMetrics = {
    capabilities: 0,
    submitAttempts: 0,
    accepted: 0,
    lookup: 0,
    status: 0,
    image: 0,
    currentCandidates: 0,
    historicalLate: 0,
    rejectedScope: 0,
    traces: [],
  }

  const nextAlias = (prefix: string) => `${prefix}-${randomBytes(4).toString('hex')}`
  const trace = (op: string, alias: string, outcome: string, orderId?: string) => {
    metrics.traces.push({ op, alias, ...(orderId ? { orderId } : {}), outcome, atMs: clock.nowMs() })
    if (metrics.traces.length > 500) metrics.traces.shift()
  }

  const withCommit = <T>(fn: () => T): T => {
    commitDepth++
    try { return fn() } finally { commitDepth-- }
  }

  const withSlotLock = async <T>(slotKey: string, fn: () => Promise<T>): Promise<T> => {
    const prev = slotChains.get(slotKey) ?? Promise.resolve()
    let release!: () => void
    const current = new Promise<void>(r => { release = r })
    slotChains.set(slotKey, prev.then(() => current))
    await prev
    try { return await fn() } finally {
      release()
      if (slotChains.get(slotKey) === current) slotChains.delete(slotKey)
    }
  }

  const applyRecord = (row: Rc1OrderRecord) => {
    const old = orders.get(row.orderId)
    if (old) {
      if (row.revision !== old.revision + 1) throw new Error('RC1_ORDER_REVISION')
      if (old.mayHaveSent && !row.mayHaveSent) throw new Error('RC1_ORDER_SENT_REGRESS')
      if (old.runId && row.runId !== old.runId) throw new Error('RC1_ORDER_RUNID_MUTATED')
      if (!sameRc1Target(old.target, row.target)) throw new Error('RC1_ORDER_TARGET_MUTATED')
      if (old.bodySha256 !== row.bodySha256 || old.orderKey !== row.orderKey) throw new Error('RC1_ORDER_BODY_MUTATED')
    }
    orders.set(row.orderId, row)
    byIntentKey.set(row.intentKey, row.orderId)
    return row
  }

  const saveOrder = (row: Rc1OrderRecord): Rc1OrderRecord => withCommit(() => {
    // Reject stale writers before they can leave an unreplayable log on disk.
    if (closed || (orders.get(row.orderId)?.revision ?? 0) + 1 !== row.revision) throw new Error('RC1_ORDER_REVISION')
    if (!log.unchanged()) throw new Error('RC1_LOG_TAMPERED')
    log.append(row)
    log.records()
    return applyRecord(row)
  })

  const transition = (
    old: Rc1OrderRecord,
    patch: Partial<Omit<Rc1OrderRecord, 'kind' | 'orderId' | 'intentKey' | 'intent' | 'taskId' | 'ledgerId' | 'clientIdentity' | 'orderKey' | 'bodySha256' | 'bodyFile' | 'target' | 'scene' | 'perspective' | 'sourceCoord' | 'authVersion' | 'revision'>>,
  ): Rc1OrderRecord => saveOrder({
    ...old,
    ...patch,
    revision: old.revision + 1,
    atMs: clock.nowMs(),
  })

  const settleBudget = (order: Rc1OrderRecord, mode: 'release' | 'charge' | 'uncertain') => {
    const held = budget.getByTaskId(order.taskId)
    if (!held || held.ledgerId !== order.ledgerId) return
    if (mode === 'release') {
      if (held.state === 'reserved') budget.release(held.id)
      return
    }
    if (mode === 'charge') {
      if (held.state === 'reserved' || held.state === 'uncertain') budget.charge(held.id)
      return
    }
    if (held.state === 'reserved') budget.charge(held.id)
    const after = budget.getByTaskId(order.taskId)
    if (after && after.state === 'charged') budget.uncertain(after.id)
  }

  // Load durable history on startup
  for (const row of log.records()) {
    if (row.kind === 'control') {
      enabled = row.enabled
      paused = row.paused
    } else {
      applyRecord(row)
    }
  }

  // Startup crash recovery: strictly separate pre-send, lost-receipt, known-runId, and post-stage windows!
  for (const row of [...orders.values()]) {
    if (row.state === 'created' || row.state === 'reserved') {
      // Never replay an un-sent approval after restart; release any held reservation.
      const next = transition(row, { state: 'needs_confirm', errorCategory: null, cause: 'restart_before_send' })
      settleBudget(next, 'release')
    } else if (row.state === 'submitting') {
      // Crashed after marking mayHaveSent=true and before persisting runId -> ONLY lookup allowed!
      const next = transition(row, { state: 'needs_lookup', errorCategory: 'offline_or_auth', cause: 'lost_receipt_on_crash' })
      settleBudget(next, 'uncertain')
    } else if (row.state === 'delivered' && album.has(row.taskId)) {
      // Crashed after staging PNG into album and before marking ready -> idempotent completion!
      const status = album.statusOf(row.taskId)
      const next = transition(row, {
        state: 'ready',
        stagedPlateId: row.taskId,
        visibleAtMs: row.visibleAtMs ?? clock.nowMs(),
        errorCategory: null,
        cause: status === 'rejected' || status === 'withdrawn' ? `prior_${status}` : null,
      })
      settleBudget(next, 'charge')
    } else if (row.state === 'needs_lookup' || row.state === 'unknown') {
      settleBudget(row, 'uncertain')
    }
  }

  const checkCapacityForNewOrder = (): { ok: true } | { ok: false; cause: string } => {
    const rows = log.records().length
    const logBytes = existsSync(logPath) ? statSync(logPath).size : 0
    if (rows >= limits.ledgerSoftMaxRows || logBytes >= limits.ledgerSoftMaxBytes) {
      return { ok: false, cause: 'ledger_capacity_limit' }
    }
    const pendingCount = [...orders.values()].filter(o => isPendingState(o.state)).length
    if (pendingCount >= limits.maxPendingOrders) {
      return { ok: false, cause: 'pending_backlog_limit' }
    }
    const bodyFiles = readdirSync(bodiesDir).filter(f => f.endsWith('.json'))
    let totalBodyBytes = 0
    for (const f of bodyFiles) {
      try { totalBodyBytes += statSync(join(bodiesDir, f)).size } catch { /* ignore */ }
    }
    if (bodyFiles.length >= limits.maxBodyFiles || totalBodyBytes >= limits.maxBodyTotalBytes) {
      return { ok: false, cause: 'body_storage_limit' }
    }
    const tmpFiles = readdirSync(tmpDir)
    let totalTempBytes = 0
    for (const f of tmpFiles) {
      try { totalTempBytes += statSync(join(tmpDir, f)).size } catch { /* ignore */ }
    }
    if (totalTempBytes >= limits.maxTempBytes) {
      return { ok: false, cause: 'temp_storage_limit' }
    }
    return { ok: true }
  }

  const readVerifiedBody = (order: Rc1OrderRecord): string | null => {
    const filePath = join(bodiesDir, order.bodyFile)
    if (!existsSync(filePath)) return null
    try {
      const stat = lstatSync(filePath)
      if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) return null
      const raw = readFileSync(filePath)
      if (sha256(raw) !== order.bodySha256) return null
      return raw.toString('utf8')
    } catch {
      return null
    }
  }

  const evaluateAttribution = (order: Rc1OrderRecord): Rc1AttributionDecision => {
    if (!options.allowsSource(order.scene, order.intent)) {
      return { outcome: 'rejected-scope' }
    }
    const live = options.liveSlot(order.intent)
    if (!live || live.book !== order.intent.book || live.worldId !== order.intent.worldId
      || live.branchId !== order.intent.branchId || live.slotId !== order.intent.slotId) {
      return { outcome: 'rejected-scope' }
    }
    if (live.eventId !== order.intent.eventId || live.sceneId !== order.intent.sceneId) {
      return { outcome: 'historical-late', lateReason: 'event-advanced' }
    }
    if (live.revision !== order.intent.revision) {
      return { outcome: 'historical-late', lateReason: 'revision-superseded' }
    }
    if (live.intentGen !== order.intent.intentGen) {
      return { outcome: 'historical-late', lateReason: 'intent-replaced' }
    }
    return { outcome: 'current-candidate' }
  }

  const cancelPollTimer = (orderId: string) => {
    const t = pollTimers.get(orderId)
    if (t) {
      t.cancel()
      pollTimers.delete(orderId)
    }
  }

  const nextBackoffMs = (attempts: number, orderId: string): number => {
    if (attempts < limits.backoffStepsMs.length) return limits.backoffStepsMs[attempts]
    const span = limits.steadyPollMaxMs - limits.steadyPollMinMs
    const hashByte = parseInt(sha256(`${orderId}:${attempts}`).slice(0, 2), 16)
    return limits.steadyPollMinMs + (span > 0 ? hashByte % (span + 1) : 0)
  }

  const schedulePoll = (orderId: string, attempts = 0, allowDeferredWhileBlocked = false) => {
    if (!autoSchedule || closed || !enabled || backupFrozen || options.pausedByHost?.()) return
    if (!allowDeferredWhileBlocked && options.blocked()) return
    const order = orders.get(orderId)
    if (!order || !order.runId || (order.state !== 'queued' && order.state !== 'running')) return
    cancelPollTimer(orderId)
    const started = order.observationStartedAtMs ?? order.atMs
    if (clock.nowMs() - started >= observationWindowMs) {
      transition(order, { state: 'observation_paused', cause: 'observation_window_elapsed' })
      options.changed()
      return
    }
    const delay = nextBackoffMs(attempts, orderId)
    const cancel = clock.after(delay, () => {
      pollTimers.delete(orderId)
      if (closed || !enabled || backupFrozen || options.pausedByHost?.()) return
      if (options.blocked()) {
        // Host (e.g. backup/recontinue) is transiently busy; re-arm backoff without dropping observation.
        schedulePoll(orderId, attempts + 1, true)
        return
      }
      void reconcileOrder(orderId, { scheduledAttempt: attempts + 1 })
    })
    pollTimers.set(orderId, { cancel, attempts })
  }

  const claimAndStageImage = async (
    order: Rc1OrderRecord,
    job: Rc1Job,
    opts?: { crashAt?: Rc1CrashStage; isReclaim?: boolean },
  ): Promise<Rc1OrderRecord> => {
    if (!order.runId || job.state !== 'delivered' || !job.sha256 || !job.bytes || !job.width || !job.height) {
      return order
    }
    // Check prior decision before downloading/staging so rejected/withdrawn/hidden plates never resurrect!
    const priorStatus = album.statusOf(order.taskId)
    if (priorStatus === 'rejected' || priorStatus === 'withdrawn' || priorStatus === 'hidden') {
      const done = order.state === 'ready' ? order : transition(order, {
        state: 'ready',
        stagedPlateId: order.taskId,
        errorCategory: null,
        cause: `preserved_${priorStatus}`,
      })
      settleBudget(done, 'charge')
      options.changed()
      return done
    }
    if (priorStatus === 'candidate' || priorStatus === 'kept') {
      if (!opts?.isReclaim) {
        const done = order.state === 'ready' ? order : transition(order, {
          state: 'ready',
          stagedPlateId: order.taskId,
          visibleAtMs: order.visibleAtMs ?? clock.nowMs(),
          errorCategory: null,
          cause: null,
        })
        settleBudget(done, 'charge')
        options.changed()
        return done
      }
    }

    // Download to a brand-new private temp path
    const tempOut = join(tmpDir, `${randomUUID()}.png`)
    const alias = nextAlias('img')
    const controller = new AbortController()
    activeOps.set(order.orderId, controller)
    activeReads++
    let download: Awaited<ReturnType<AtelierClient['image']>>
    try {
      metrics.image++
      download = await client.image(order.runId, job, tempOut, controller.signal, alias)
    } finally {
      activeReads--
      if (activeOps.get(order.orderId) === controller) activeOps.delete(order.orderId)
    }

    const cleanupTemp = () => {
      try { if (existsSync(tempOut)) unlinkSync(tempOut) } catch { /* own temp only */ }
    }

    if (closed || backupFrozen) {
      cleanupTemp()
      return order
    }
    if (!download.ok) {
      cleanupTemp()
      trace('image', alias, download.cause ?? download.category, order.orderId)
      const isGone = download.http === 410
      const keepReady = order.state === 'ready' && isGone
      const updated = transition(order, {
        state: keepReady ? 'ready' : isGone ? 'failed' : order.state === 'delivered' ? 'delivered' : order.state,
        errorCategory: download.category,
        cause: keepReady ? 'original_file_gone_410' : (download.cause ?? (isGone ? 'file_missing' : 'image_claim_failed')),
        httpStatus: download.http ?? null,
        ...(isGone ? { recordedState: 'delivered' as const } : {}),
      })
      options.changed()
      return updated
    }

    try {
      // Verify returned path is strictly the new temp file we created
      if (!existsSync(tempOut) || !existsSync(download.value.path) || !sameResolvedPath(download.value.path, tempOut)) {
        cleanupTemp()
        trace('image', alias, 'wrong_out_path', order.orderId)
        const updated = transition(order, {
          errorCategory: 'receipt_or_io',
          cause: 'wrong_output_path',
        })
        options.changed()
        return updated
      }

      // Independent LCA PNG verification (IHDR, CRC, single-frame 8-bit RGB/RGBA, bounded zlib, <=3200px, <=16MiB)
      const rawBytes = readFileSync(tempOut)
      const pngCheck = verifyRc1Png(rawBytes, {
        width: job.width,
        height: job.height,
        bytes: job.bytes,
        sha256: job.sha256,
      })
      if (!pngCheck.ok) {
        cleanupTemp()
        trace('image', alias, `png_${pngCheck.reason}`, order.orderId)
        const updated = transition(order, {
          errorCategory: 'receipt_or_io',
          cause: `png_${pngCheck.reason}`,
        })
        options.changed()
        return updated
      }

      if (opts?.crashAt === 'after-download') {
        cleanupTemp()
        throw new Rc1InjectedCrashError('after-download')
      }

      // Stage 1 check (post-download) + Stage 2 check (inside per-slot serialized commit)
      const slotKey = `${order.intent.book}:${order.intent.worldId}:${order.intent.branchId}:${order.intent.slotId}`
      return await withSlotLock(slotKey, async () => {
        if (closed || backupFrozen) {
          cleanupTemp()
          return order
        }
        const postDownloadAttr = evaluateAttribution(order)
        if (postDownloadAttr.outcome === 'rejected-scope') {
          cleanupTemp()
          metrics.rejectedScope++
          trace('image', alias, 'rejected_scope', order.orderId)
          const updated = transition(order, {
            state: 'scope_rejected',
            errorCategory: 'source_invalid',
            cause: 'scope_or_source_invalid',
            placement: null,
            lateReason: null,
          })
          settleBudget(updated, 'charge')
          options.changed()
          return updated
        }

        // Re-check right before commit (Stage 2) and check prior manual decision
        const preCommitAttr = evaluateAttribution(order)
        if (preCommitAttr.outcome === 'rejected-scope') {
          cleanupTemp()
          metrics.rejectedScope++
          const updated = transition(order, {
            state: 'scope_rejected',
            errorCategory: 'source_invalid',
            cause: 'scope_changed_before_commit',
          })
          settleBudget(updated, 'charge')
          options.changed()
          return updated
        }

        const placement = preCommitAttr.outcome
        const lateReason = preCommitAttr.lateReason
        const currentAlbumStatus = album.statusOf(order.taskId)
        if (currentAlbumStatus === 'none') {
          withCommit(() => {
            album.stage({
              scene: order.scene,
              source: order.target.mode === 'external' ? 'atelier-external' : plateSource,
              intentHash: order.bodySha256,
              release: job.release,
              attribution: {
                version: 1,
                branchId: order.intent.branchId,
                slotId: order.intent.slotId,
                sceneId: order.intent.sceneId,
                sceneRevision: order.intent.revision,
                intentGen: order.intent.intentGen,
                placement,
                ...(lateReason ? { lateReason } : {}),
                perspective: order.perspective,
              },
            }, rawBytes, order.taskId)
          })
          if (placement === 'current-candidate') metrics.currentCandidates++
          else metrics.historicalLate++
        }
        cleanupTemp()

        if (opts?.crashAt === 'after-stage-before-ready') {
          throw new Rc1InjectedCrashError('after-stage-before-ready')
        }

        trace('image', alias, `staged_${preCommitAttr.outcome}`, order.orderId)
        const readyOrder = order.state === 'ready' && opts?.isReclaim
          ? order
          : transition(order, {
            state: 'ready',
            stagedPlateId: order.taskId,
            placement: preCommitAttr.outcome,
            lateReason: preCommitAttr.lateReason ?? null,
            visibleAtMs: clock.nowMs(),
            errorCategory: null,
            cause: null,
          })
        settleBudget(readyOrder, 'charge')
        options.changed()
        return readyOrder
      })
    } catch (err) {
      cleanupTemp()
      throw err
    }
  }

  const handleReceivedJob = async (
    order: Rc1OrderRecord,
    job: Rc1Job,
    httpStatus: number,
    opts?: { manualSchedule?: boolean; scheduledAttempt?: number; crashAt?: Rc1CrashStage; isReclaim?: boolean },
  ): Promise<Rc1OrderRecord> => {
    // Reject runId/target contradiction
    if ((order.runId && order.runId !== job.id) || !sameRc1Target(order.target, job.target) || job.release !== order.target.release) {
      const quarantined = transition(order, {
        errorCategory: 'receipt_or_io',
        ...(order.state === 'submitting' ? { state: 'needs_lookup' as const } : {}),
        cause: 'receipt_target_or_id_conflict',
      })
      options.changed()
      return quarantined
    }
    // Never regress a delivered order back to queued/running on out-of-order status!
    if ((order.job?.state === 'delivered' || order.state === 'delivered' || order.state === 'ready')
      && (job.state === 'queued' || job.state === 'running')) {
      return order
    }

    const now = clock.nowMs()
    let updated = order
    if (!order.runId || order.state !== job.state || order.job?.updated !== job.updated) {
      updated = transition(order, {
        runId: job.id,
        job,
        state: job.state,
        httpStatus,
        errorCategory: job.state === 'failed' || job.state === 'rejected' || job.state === 'unknown' ? 'terminal_no_image' : null,
        cause: job.code ?? (job.state === 'failed' || job.state === 'rejected' || job.state === 'unknown' ? job.state : null),
        recordedState: job.recordedState ?? null,
        acceptedAtMs: order.acceptedAtMs ?? now,
        observationStartedAtMs: order.observationStartedAtMs ?? now,
        ...(job.state === 'delivered' ? { readyAtMs: order.readyAtMs ?? now } : {}),
      })
      if (job.state === 'unknown') settleBudget(updated, 'uncertain')
      else settleBudget(updated, 'charge')
      options.changed()
    }

    if (opts?.crashAt === 'after-run-id') {
      throw new Rc1InjectedCrashError('after-run-id')
    }

    if (job.state === 'delivered') {
      cancelPollTimer(updated.orderId)
      return claimAndStageImage(updated, job, { crashAt: opts?.crashAt, isReclaim: opts?.isReclaim })
    }
    if (job.state === 'failed' || job.state === 'rejected' || job.state === 'unknown') {
      cancelPollTimer(updated.orderId)
      return updated
    }
    if (!opts?.manualSchedule) {
      schedulePoll(updated.orderId, opts?.scheduledAttempt ?? 0)
    }
    return updated
  }

  const checkCapabilities = async (signal?: AbortSignal): Promise<{ ok: true; capabilities: Rc1Capabilities; supportsScene: boolean; isLocal: boolean } | { ok: false; category: AtelierClientErrorCategory; cause: string; http?: number }> => {
    const alias = nextAlias('caps')
    const controller = new AbortController()
    const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
    metrics.capabilities++
    const res = await client.capabilities(combined, alias)
    if (closed) return { ok: false, category: 'root_invalid', cause: 'client_closed' }
    if (!res.ok) {
      trace('capabilities', alias, res.cause ?? res.category)
      return { ok: false, category: res.category, cause: res.cause ?? res.category, http: res.http }
    }
    const caps = res.value
    const supportsScene = caps.schemas.includes(RC1_SCHEMA)
    const isLocal = caps.target.mode === 'local'
    lastCapabilities = caps
    const expectedMode = options.consumeExternalApproval ? 'external' : 'local'
    if (caps.target.mode !== expectedMode) {
      // An unexpected mode always stops new submissions.
      paused = true
      log.append({ kind: 'control', enabled, paused, atMs: clock.nowMs() })
      log.records()
      options.changed()
    }
    trace('capabilities', alias, caps.target.mode === expectedMode && supportsScene ? `ok_${expectedMode}_scene` : `blocked_${caps.target.mode}`)
    return { ok: true, capabilities: caps, supportsScene, isLocal }
  }

  const submitIntent = async (input: Rc1SubmitInput): Promise<Rc1OrderRecord> => {
    if (closed || !enabled || paused || backupFrozen || options.blocked()) {
      throw new Error('RC1_QUEUE_BLOCKED')
    }

    // Resolve intent generation (same revision redraw bumps intentGen)
    let intent = visualSlotIdentitySchema.parse(input.intent)
    if (input.redraw) {
      let maxGen = intent.intentGen
      for (const existing of orders.values()) {
        if (existing.intent.book === intent.book && existing.intent.worldId === intent.worldId
          && existing.intent.branchId === intent.branchId && existing.intent.slotId === intent.slotId
          && existing.intent.eventId === intent.eventId && existing.intent.sceneId === intent.sceneId
          && existing.intent.revision === intent.revision) {
          maxGen = Math.max(maxGen, existing.intent.intentGen)
        }
      }
      intent = { ...intent, intentGen: maxGen + 1 }
    }

    const intentKey = intentIdentityKey(intent)
    // Merge concurrent triggers onto the exact same in-flight promise!
    const existingPromise = inFlightIntent.get(intentKey)
    if (existingPromise) return existingPromise

    // Merge duplicate triggers onto an already durable order for the same intent!
    const existingOrderId = byIntentKey.get(intentKey)
    if (existingOrderId) {
      const existing = orders.get(existingOrderId)!
      if (existing.state !== 'needs_confirm') return existing
    }

    const runPromise = (async (): Promise<Rc1OrderRecord> => {
      // 1. Default queues never accept external targets. External books cannot fall back to local.
      const external = input.target.mode === 'external'
      if (external !== Boolean(options.consumeExternalApproval) || (external && input.redraw)) {
        throw new Error('RC1_EXTERNAL_MODE_FORBIDDEN')
      }
      const validated = validateRc1RequestRaw(input.body, input.target)
      if (!validated.ok) {
        throw new Error(`RC1_INVALID_REQUEST:${validated.code}`)
      }
      if (!options.allowsSource(input.scene, intent)) {
        throw new Error('RC1_SOURCE_NOT_ALLOWED')
      }

      // 2. Re-check capabilities & workspace before creating a new order
      const capCheck = await checkCapabilities()
      if (!capCheck.ok) {
        throw new Error(`RC1_CAPABILITIES_FAILED:${capCheck.cause}`)
      }
      if (!capCheck.supportsScene || !sameRc1Target(capCheck.capabilities.target, input.target)) {
        throw new Error('RC1_TARGET_OR_CAPABILITY_MISMATCH')
      }

      if (closed || !enabled || paused || backupFrozen || options.blocked()) throw new Error('RC1_QUEUE_BLOCKED')

      // 3. Capacity check (leave headroom before facts.ts 32 MiB / 100k row limit)
      const cap = checkCapacityForNewOrder()
      if (!cap.ok) {
        throw new Error(`RC1_CAPACITY_LIMIT:${cap.cause}`)
      }
      if (activeSubmits >= limits.maxConcurrentSubmits) {
        throw new Error('RC1_SUBMIT_CONCURRENCY_BUSY')
      }

      // The durable send boundary, including an unknown outcome, consumes this scene's slot.
      // No await between consuming the native approval and persisting mayHaveSent.
      if (external) {
        const sent = [...orders.values()].filter(row => row.mayHaveSent)
        const first = sent[0]
        const eligible = intent.branchId === 'main' && intent.worldId === 'demo' && intent.intentGen === 1
          && intent.sceneId === 'library-aisle'
          && ((intent.revision === 3 && intent.eventId === 'evt-02' && sent.length === 0)
            || (intent.revision === 4 && intent.eventId === 'evt-03' && sent.length === 1
              && first.intent.revision === 3 && first.state === 'ready' && !first.cause
              && first.target.mode === 'external' && first.target.workspace_id === input.target.workspace_id
              && first.clientIdentity === client.identity))
        if (!eligible || !options.consumeExternalApproval?.(input)) throw new Error('external_not_authorized')
      }

      // 4. Freeze immutable UTF-8 body file atomically + readback verify
      const bodyBytes = Buffer.from(input.body, 'utf8')
      const bodySha = sha256(bodyBytes)
      const bodyFile = `${bodySha}.json`
      atomicWritePrivate(join(bodiesDir, bodyFile), bodyBytes, bodySha)

      const orderKey = input.explicitKey ?? randomBytes(16).toString('hex')
      rc1KeySchema.parse(orderKey)

      const now = clock.nowMs()
      let order = saveOrder({
        kind: 'order',
        orderId: randomUUID(),
        intentKey,
        intent,
        taskId: randomUUID(),
        ledgerId: budget.id,
        clientIdentity: client.identity,
        orderKey,
        bodySha256: bodySha,
        bodyFile,
        target: { ...input.target },
        scene: illustrationSceneSchema.parse(input.scene),
        perspective: input.perspective,
        sourceCoord: input.sourceCoord,
        authVersion: input.authVersion,
        revision: 1,
        atMs: now,
        mayHaveSent: false,
        runId: null,
        job: null,
        state: 'created',
        errorCategory: null,
        cause: null,
        httpStatus: null,
        recordedState: null,
        placement: null,
        lateReason: null,
        stagedPlateId: null,
        observationStartedAtMs: null,
        submittedAtMs: null,
        acceptedAtMs: null,
        readyAtMs: null,
        visibleAtMs: null,
      })
      options.changed()

      if (input.crashAt === 'after-freeze') {
        throw new Rc1InjectedCrashError('after-freeze')
      }

      // 5. Bind one artifact budget reservation
      try {
        budget.reserve(order.taskId)
      } catch {
        order = transition(order, { state: 'failed', errorCategory: 'budget_exhausted', cause: 'budget' })
        options.changed()
        return order
      }
      order = transition(order, { state: 'reserved' })

      if (input.crashAt === 'after-reserve') {
        throw new Rc1InjectedCrashError('after-reserve')
      }

      // Check paused/source right before crossing send boundary!
      if (closed || !enabled || paused || backupFrozen || options.blocked() || !options.allowsSource(order.scene, order.intent)) {
        order = transition(order, { state: 'withdrawn', errorCategory: 'source_invalid', cause: 'stopped_before_send' })
        settleBudget(order, 'release')
        options.changed()
        return order
      }

      // 6. Write durable "mayHaveSent=true" BEFORE invoking client.submit!
      order = transition(order, { state: 'submitting', mayHaveSent: true, submittedAtMs: clock.nowMs() })

      if (input.crashAt === 'after-may-send') {
        throw new Rc1InjectedCrashError('after-may-send')
      }

      const alias = nextAlias('sub')
      const controller = new AbortController()
      activeOps.set(order.orderId, controller)
      activeSubmits++
      metrics.submitAttempts++
      let reply: Awaited<ReturnType<AtelierClient['submit']>>
      try {
        reply = await client.submit(order.orderKey, input.body, controller.signal, { opAlias: alias })
      } finally {
        activeSubmits--
        if (activeOps.get(order.orderId) === controller) activeOps.delete(order.orderId)
      }

      // Crash window right after server accepted but before LCA persists runId
      if (closed) return order // the next opener recovers the durable 'submitting' record
      if (input.crashAt === 'after-accept-before-persist') {
        throw new Rc1InjectedCrashError('after-accept-before-persist')
      }

      // One-shot duo dropped-receipt drill (A5): intercept accepted receipt before business layer persists runId
      if (oneShotDropNextDuo && order.intent.sceneId === 'library-aisle' && order.perspective === 'third_person' && reply.ok) {
        oneShotDropNextDuo = false
        paused = true
        log.append({ kind: 'control', enabled, paused, atMs: clock.nowMs() })
        log.records()
        trace('submit', alias, 'drill_dropped_receipt', order.orderId)
        order = transition(order, {
          state: 'needs_lookup',
          errorCategory: 'offline_or_auth',
          cause: 'drill_dropped_receipt',
        })
        settleBudget(order, 'uncertain')
        options.changed()
        return order
      }

      if (reply.ok) {
        if (reply.value.http === 202) metrics.accepted++
        trace('submit', alias, `http_${reply.value.http}_${reply.value.job.state}`, order.orderId)
        return await handleReceivedJob(order, reply.value.job, reply.value.http, {
          manualSchedule: input.manualSchedule,
          crashAt: input.crashAt,
        })
      }

      // Non-zero exit / error handling
      if (reply.job) {
        // Non-zero exit (e.g. exit 5 failed/rejected/unknown) still carried a verified job!
        trace('submit', alias, `terminal_${reply.job.state}`, order.orderId)
        return await handleReceivedJob(order, reply.job, reply.http ?? 200, {
          manualSchedule: input.manualSchedule,
          crashAt: input.crashAt,
        })
      }

      if (reply.definiteNotSent) {
        trace('submit', alias, `rejected_${reply.cause ?? reply.category}`, order.orderId)
        order = transition(order, {
          state: 'failed',
          errorCategory: reply.category,
          cause: reply.cause ?? reply.category,
          httpStatus: reply.http ?? null,
        })
        settleBudget(order, 'release')
        options.changed()
        return order
      }

      // Ambiguous outcome (dropped receipt, timeout, 5xx, disconnect): keep mayHaveSent=true, move to needs_lookup!
      trace('submit', alias, `needs_lookup_${reply.cause ?? reply.category}`, order.orderId)
      order = transition(order, {
        state: 'needs_lookup',
        runId: reply.knownId ?? order.runId,
        errorCategory: reply.category,
        cause: reply.cause ?? reply.category,
        httpStatus: reply.http ?? null,
      })
      settleBudget(order, 'uncertain')
      options.changed()
      return order
    })()

    inFlightIntent.set(intentKey, runPromise)
    try {
      return await runPromise
    } finally {
      if (inFlightIntent.get(intentKey) === runPromise) inFlightIntent.delete(intentKey)
    }
  }

  const verifyWorkspaceForExistingOrder = async (order: Rc1OrderRecord): Promise<boolean> => {
    if (order.clientIdentity !== client.identity) return false
    // Each Render call rediscovers the service. Do not reuse a previous process's
    // workspace check when sending an old key and body, or when reclaiming.
    // Local-only orders never contact an external target; already-submitted external orders
    // remain read-only recoverable on the same workspace even after Atelier rolls back to local.
    const cap = await checkCapabilities()
    return cap.ok && cap.capabilities.target.workspace_id === order.target.workspace_id
      && (order.target.mode === 'local' ? cap.isLocal : Boolean(options.consumeExternalApproval))
  }

  // A poll, a manual lookup and a reclaim can all refer to the same order.
  // Share their entire read/claim transaction, including the durable transition.
  const pendingReads = new Map<string, Promise<Rc1OrderRecord>>()
  const readOnce = async (id: string, read: () => Promise<Rc1OrderRecord>) => {
    const existing = pendingReads.get(id)
    if (existing) return existing
    const order = orders.get(id)
    if (order && inFlightIntent.has(order.intentKey)) return order
    const pending = read()
    pendingReads.set(id, pending)
    try {
      return await pending
    } finally {
      pendingReads.delete(id)
    }
  }

  const reconcileOrder = (
    orderId: string,
    opts?: { manualSchedule?: boolean; scheduledAttempt?: number; crashAt?: Rc1CrashStage; manualReconcileUnknown?: boolean },
  ): Promise<Rc1OrderRecord> => readOnce(orderId, async () => {
    const order = orders.get(orderId)
    if (!order) throw new Error('RC1_ORDER_NOT_FOUND')
    if (closed || backupFrozen || options.blocked()) return order
    if (order.clientIdentity !== client.identity) {
      return transition(order, { errorCategory: 'workspace_mismatch', cause: 'client_identity_changed' })
    }
    // Terminal orders stop auto-operations; `unknown` allows explicit manual read-only reconcile only.
    const allowUnknown = order.state === 'unknown' && opts?.manualReconcileUnknown === true
    if ((!allowUnknown && isTerminalState(order.state)) || order.state === 'needs_confirm') return order

    const wsOk = await verifyWorkspaceForExistingOrder(order)
    if (closed || backupFrozen || options.blocked()) return order
    if (!wsOk) {
      const updated = transition(order, { errorCategory: 'workspace_mismatch', cause: 'workspace_unverified_or_changed' })
      options.changed()
      return updated
    }

    // Path 1: mayHaveSent=true and no runId -> strictly read-only lookup with original key & frozen body!
    if (!order.runId) {
      if (!order.mayHaveSent) return order
      const body = readVerifiedBody(order)
      if (!body) {
        const updated = transition(order, { state: 'needs_lookup', errorCategory: 'body_corrupt', cause: 'frozen_body_missing_or_corrupt' })
        options.changed()
        return updated
      }
      const alias = nextAlias('lkp')
      const controller = new AbortController()
      activeOps.set(order.orderId, controller)
      activeReads++
      let res: Awaited<ReturnType<AtelierClient['lookup']>>
      try {
        metrics.lookup++
        res = await client.lookup(order.orderKey, body, controller.signal, alias)
      } finally {
        activeReads--
        if (activeOps.get(order.orderId) === controller) activeOps.delete(order.orderId)
      }
      if (closed || backupFrozen) return order
      if (res.ok) {
        trace('lookup', alias, `found_${res.value.job.state}`, order.orderId)
        return await handleReceivedJob(order, res.value.job, res.value.http, {
          manualSchedule: opts?.manualSchedule,
          scheduledAttempt: opts?.scheduledAttempt,
          crashAt: opts?.crashAt,
        })
      }
      if (res.job) {
        trace('lookup', alias, `found_terminal_${res.job.state}`, order.orderId)
        return await handleReceivedJob(order, res.job, res.http ?? 200, {
          manualSchedule: opts?.manualSchedule,
          crashAt: opts?.crashAt,
        })
      }
      trace('lookup', alias, res.cause ?? res.category, order.orderId)
      // 404 order_not_found or 409 key_conflict or transient error: stay needs_lookup, NEVER resubmit!
      const updated = transition(order, {
        state: 'needs_lookup',
        errorCategory: res.category,
        cause: res.cause ?? res.category,
        httpStatus: res.http ?? null,
      })
      options.changed()
      return updated
    }

    // Path 2: already delivered -> claim image by original runId
    if (order.state === 'delivered' && order.job) {
      return await claimAndStageImage(order, order.job, { crashAt: opts?.crashAt })
    }

    // Path 3: known runId, still queued/running/observation_paused -> strictly read-only status(runId)!
    const alias = nextAlias('sts')
    const controller = new AbortController()
    activeOps.set(order.orderId, controller)
    activeReads++
    let res: Awaited<ReturnType<AtelierClient['status']>>
    try {
      metrics.status++
      res = await client.status(order.runId, order.target, controller.signal, alias)
    } finally {
      activeReads--
      if (activeOps.get(order.orderId) === controller) activeOps.delete(order.orderId)
    }
    if (closed || backupFrozen) return order
    if (res.ok) {
      trace('status', alias, res.value.job.state, order.orderId)
      return await handleReceivedJob(order, res.value.job, res.value.http, {
        manualSchedule: opts?.manualSchedule,
        scheduledAttempt: opts?.scheduledAttempt,
        crashAt: opts?.crashAt,
      })
    }
    if (res.job) {
      trace('status', alias, `terminal_${res.job.state}`, order.orderId)
      return await handleReceivedJob(order, res.job, res.http ?? 200, {
        manualSchedule: opts?.manualSchedule,
        crashAt: opts?.crashAt,
      })
    }
    trace('status', alias, res.cause ?? res.category, order.orderId)
    const updated = transition(order, {
      errorCategory: res.category,
      cause: res.cause ?? res.category,
      httpStatus: res.http ?? null,
    })
    options.changed()
    if (!opts?.manualSchedule && (updated.state === 'queued' || updated.state === 'running')) {
      schedulePoll(updated.orderId, (opts?.scheduledAttempt ?? 0))
    }
    return updated
  })

  /** Re-claim original delivered image by runId without creating a new order or reviving rejected decisions. */
  const reclaimOrder = (orderId: string): Promise<Rc1OrderRecord> => readOnce(orderId, async () => {
    const order = orders.get(orderId)
    if (!order || !order.runId || !order.job || order.job.state !== 'delivered') {
      throw new Error('RC1_RECLAIM_NOT_AVAILABLE')
    }
    if (closed || backupFrozen || options.blocked()) return order
    const wsOk = await verifyWorkspaceForExistingOrder(order)
    if (closed || backupFrozen || options.blocked()) return order
    if (!wsOk) {
      return transition(order, { errorCategory: 'workspace_mismatch', cause: 'workspace_unverified_or_changed' })
    }
    return await claimAndStageImage(order, order.job, { isReclaim: true })
  })

  const persistControl = (nextEnabled: boolean, nextPaused: boolean) => withCommit(() => {
    enabled = nextEnabled
    paused = nextPaused
    log.append({ kind: 'control', enabled, paused, atMs: clock.nowMs() })
    log.records()
    if (!enabled) {
      for (const id of [...pollTimers.keys()]) cancelPollTimer(id)
      for (const ctrl of activeOps.values()) ctrl.abort()
      activeOps.clear()
    }
    options.changed()
  })

  return {
    enable: () => persistControl(true, false),
    disable: () => persistControl(false, true),
    pauseNewOrders: () => persistControl(enabled, true),
    resumeNewOrders: () => persistControl(enabled, false),
    isEnabled: () => enabled && !closed,
    isPaused: () => paused,
    lastCapabilities: () => lastCapabilities ? structuredClone(lastCapabilities) : null,
    armOneShotDropNextDuo: (armed: boolean) => { oneShotDropNextDuo = armed },
    isOneShotDropArmed: () => oneShotDropNextDuo,
    checkCapabilities,
    submitIntent,
    reconcileOrder,
    reclaimOrder,
    getOrder: (orderId: string) => orders.get(orderId) ? structuredClone(orders.get(orderId)!) : undefined,
    listOrders: () => [...orders.values()].map(o => structuredClone(o)),
    metrics: (): Rc1QueueMetrics => structuredClone(metrics),
    /** True ONLY during brief local disk/album commit critical sections (safe for backup freeze). */
    busyCommit: () => commitDepth > 0,
    /** True while remote network/subprocess calls or polling timers are active. */
    busyRemote: () => activeOps.size > 0 || activeSubmits > 0 || activeReads > 0 || pollTimers.size > 0,
    pauseForBackup() {
      backupFrozen = true
      for (const id of [...pollTimers.keys()]) cancelPollTimer(id)
      for (const ctrl of activeOps.values()) ctrl.abort()
      activeOps.clear()
    },
    resumeAfterBackup() {
      backupFrozen = false
      if (enabled && !closed && !options.pausedByHost?.()) {
        for (const order of orders.values()) {
          if (order.runId && (order.state === 'queued' || order.state === 'running')) {
            if (!pollTimers.has(order.orderId)) schedulePoll(order.orderId, 0, true)
          }
        }
      }
    },
    retireScope(cause = 'source_retired') {
      for (const id of [...pollTimers.keys()]) cancelPollTimer(id)
      for (const ctrl of activeOps.values()) ctrl.abort()
      activeOps.clear()
      for (const order of [...orders.values()]) {
        if (order.state === 'created' || order.state === 'reserved') {
          const updated = transition(order, { state: 'withdrawn', errorCategory: 'source_invalid', cause })
          settleBudget(updated, 'release')
        }
      }
      options.changed()
    },
    close() {
      closed = true
      for (const id of [...pollTimers.keys()]) cancelPollTimer(id)
      for (const ctrl of activeOps.values()) ctrl.abort()
      activeOps.clear()
    },
  }
}
export type Rc1Queue = ReturnType<typeof openRc1Queue>
