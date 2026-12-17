import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import {
  RC1_PROTOCOL, RC1_SCHEMA, RC1_WORKFLOW, rc1KeySchema,
  type Rc1Capabilities, type Rc1Job, type Rc1Target,
} from '../../../shared/atelier-rc1'
import type { Clock } from '../../clock'
import { systemClock } from '../../clock'
import {
  canonicalJsonForIdempotency, sameRc1Target, validateRc1RequestRaw, verifyRc1Png,
} from './rc1-wire'
import type { AtelierClient, AtelierClientResult, AtelierImageSuccess, AtelierLookupSuccess, AtelierStatusSuccess, AtelierSubmitSuccess } from './rc1-client'

export interface MockLedgerCounters {
  capabilities: number
  submit: number
  accepted: number
  lookup: number
  status: number
  image: number
}

export interface MockStoredOrder {
  id: string
  workspaceId: string
  key: string
  canonicalBody: string
  bodySha256: string
  target: Rc1Target
  job: Rc1Job
  pngBase64?: string
  imageMissing?: boolean
  statusScript?: Rc1Job[]
  statusCursor?: number
  readyAtMs?: number
}

export interface MockLedgerSnapshot {
  version: 1
  counters: MockLedgerCounters
  ordersById: Record<string, MockStoredOrder>
  idByWorkspaceKey: Record<string, string>
  trace: Array<{ op: keyof MockLedgerCounters; alias: string; atMs: number; outcome: string }>
}

export interface MockControl {
  offline?: boolean
  legacyOnly?: boolean
  noRelease?: boolean
  authError?: 401 | 403 | null
  target: Rc1Target
  schemas?: string[]
  submitFault?:
    | null
    | 'drop-receipt'
    | 'timeout'
    | '401'
    | '403'
    | '422'
    | '503'
    | '429-budget'
    | '429-concurrency'
    | '409-target-changed'
    | '409-schema-unavailable'
    | '409-asset-unavailable'
    | 'bad-receipt-bool'
    | 'wrong-id'
    | 'wrong-release'
    | 'wrong-workspace'
  statusFault?:
    | null
    | 'timeout'
    | 'offline'
    | 'bad-receipt-bool'
    | 'wrong-id'
    | 'wrong-release'
    | 'wrong-workspace'
    | 'out-of-order-running'
  imageFault?:
    | null
    | '410-missing'
    | 'corrupt-png'
    | 'wrong-path'
    | 'timeout'
  /** Default terminal state when an order finishes. */
  terminalState?: 'delivered' | 'failed' | 'rejected' | 'unknown' | 'failed-recorded-delivered'
  /** When true, submit returns the terminal state immediately (e.g. delivered/failed/rejected/unknown). */
  submitImmediateTerminal?: boolean
  /** Default delay (in injected clock ms) before a queued order transitions to delivered. */
  delayMs?: number
  /** Optional custom PNG bytes generator for delivered orders. */
  makePng?: (order: MockStoredOrder) => Buffer
  /** Exact fixtures.json sequence override for the next submitted order. */
  sequenceOverride?: {
    submitJob: Rc1Job
    lookupJob: Rc1Job
    statusJob: Rc1Job
    pngBase64: string
    dropSubmitReceipt?: boolean
  } | null
  /** Optional callback fired right after the mock accepts an order into its external ledger. */
  onAccepted?: (order: MockStoredOrder) => void
}

const DEFAULT_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMwLr8LAAJoAYjppdqZAAAAAElFTkSuQmCC'
const sha256 = (data: Buffer | string) => createHash('sha256').update(data).digest('hex')

export function createExternalMockLedger(options?: {
  filePath?: string
  clock?: Pick<Clock, 'nowMs' | 'iso'>
  initialTarget?: Rc1Target
}) {
  const filePath = options?.filePath
  const clock = options?.clock ?? systemClock

  const emptyState = (): MockLedgerSnapshot => ({
    version: 1,
    counters: { capabilities: 0, submit: 0, accepted: 0, lookup: 0, status: 0, image: 0 },
    ordersById: {},
    idByWorkspaceKey: {},
    trace: [],
  })

  let state: MockLedgerSnapshot = filePath && existsSync(filePath)
    ? JSON.parse(readFileSync(filePath, 'utf8')) as MockLedgerSnapshot
    : emptyState()

  const persist = () => {
    if (!filePath) return
    mkdirSync(dirname(filePath), { recursive: true })
    const tmp = `${filePath}.${randomBytes(6).toString('hex')}.tmp`
    writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 })
    renameSync(tmp, filePath)
  }

  const reload = () => {
    if (filePath && existsSync(filePath)) {
      state = JSON.parse(readFileSync(filePath, 'utf8')) as MockLedgerSnapshot
    }
  }

  const control: MockControl = {
    target: options?.initialTarget ?? {
      workspace_id: '11111111111111111111111111111111',
      release: 'V2',
      epoch: 2,
      mode: 'local',
    },
    schemas: ['legacy', RC1_SCHEMA],
    terminalState: 'delivered',
  }

  const recordTrace = (op: keyof MockLedgerCounters, alias: string, outcome: string) => {
    state.counters[op]++
    state.trace.push({ op, alias, atMs: clock.nowMs(), outcome })
    persist()
  }

  const makeJob = (
    id: string,
    target: Rc1Target,
    jobState: Rc1Job['state'],
    png?: Buffer,
    extra?: { code?: string; error?: string; recordedState?: 'delivered' },
  ): Rc1Job => {
    const iso = clock.iso(clock.nowMs())
    return {
      schema: RC1_SCHEMA,
      target: { ...target },
      id,
      release: target.release,
      state: jobState,
      status_url: `/v1/renders/${id}`,
      image_url: `/v1/renders/${id}/image`,
      pending: jobState === 'queued' || jobState === 'running',
      ready: jobState === 'delivered',
      can_retry: false,
      created: iso,
      updated: iso,
      ...(jobState === 'delivered' && png ? {
        width: png.readUInt32BE(16),
        height: png.readUInt32BE(20),
        bytes: png.length,
        sha256: sha256(png),
      } : {}),
      ...(extra?.code ? { code: extra.code } : {}),
      ...(extra?.error ? { error: extra.error } : {}),
      ...(extra?.recordedState ? { recordedState: extra.recordedState } : {}),
    }
  }

  const advanceOrder = (order: MockStoredOrder): Rc1Job => {
    if (order.statusScript && order.statusScript.length > 0) {
      const idx = Math.min(order.statusCursor ?? 0, order.statusScript.length - 1)
      order.statusCursor = idx + 1
      order.job = structuredClone(order.statusScript[idx])
      persist()
      return order.job
    }
    if (order.job.state === 'delivered' || order.job.state === 'failed' || order.job.state === 'rejected' || order.job.state === 'unknown') {
      return order.job
    }
    if (order.readyAtMs !== undefined && clock.nowMs() < order.readyAtMs) {
      if (order.job.state === 'queued') {
        order.job = makeJob(order.id, order.target, 'running')
        persist()
      }
      return order.job
    }
    const term = control.terminalState ?? 'delivered'
    if (term === 'delivered') {
      const png = order.pngBase64
        ? Buffer.from(order.pngBase64, 'base64')
        : (control.makePng ? control.makePng(order) : Buffer.from(DEFAULT_PNG_BASE64, 'base64'))
      order.pngBase64 = png.toString('base64')
      order.job = makeJob(order.id, order.target, 'delivered', png)
    } else if (term === 'failed-recorded-delivered') {
      order.imageMissing = true
      order.job = makeJob(order.id, order.target, 'failed', undefined, {
        code: 'file_missing', error: '原件缺失。', recordedState: 'delivered',
      })
    } else if (term === 'failed' || term === 'rejected') {
      order.job = makeJob(order.id, order.target, term, undefined, { code: 'no_delivery', error: '本单无可交付图片。' })
    } else {
      order.job = makeJob(order.id, order.target, 'unknown', undefined, { code: 'pending_review', error: '该单待核对。' })
    }
    persist()
    return order.job
  }

  const createClient = (identity = 'memory-mock:' + sha256(control.target.workspace_id).slice(0, 12)): AtelierClient => ({
    kind: 'memory-mock',
    identity,

    async capabilities(signal, opAlias = 'caps'): Promise<AtelierClientResult<Rc1Capabilities>> {
      reload()
      if (signal.aborted) return { ok: false, category: 'timeout', exitCode: 6, definiteNotSent: true }
      if (control.offline) {
        recordTrace('capabilities', opAlias, 'offline')
        return { ok: false, category: 'offline_or_auth', exitCode: 3, cause: 'offline', definiteNotSent: true }
      }
      if (control.authError) {
        recordTrace('capabilities', opAlias, `http_${control.authError}`)
        return { ok: false, category: 'offline_or_auth', exitCode: 4, http: control.authError, cause: 'unauthorized', definiteNotSent: true }
      }
      if (control.noRelease) {
        recordTrace('capabilities', opAlias, 'no_release')
        return { ok: false, category: 'http_rejected', exitCode: 4, http: 409, cause: 'no_release', definiteNotSent: true }
      }
      const caps: Rc1Capabilities = {
        protocol: RC1_PROTOCOL,
        workflow: RC1_WORKFLOW,
        schemas: control.legacyOnly ? ['legacy'] : [...(control.schemas ?? ['legacy', RC1_SCHEMA])],
        target: { ...control.target },
      }
      recordTrace('capabilities', opAlias, 'ok')
      return { ok: true, http: 200, exitCode: 0, value: caps }
    },

    async submit(key, body, signal, opts): Promise<AtelierClientResult<AtelierSubmitSuccess>> {
      reload()
      const alias = opts?.opAlias ?? 'submit'
      if (signal.aborted) return { ok: false, category: 'timeout', exitCode: 6, definiteNotSent: true }
      if (!rc1KeySchema.safeParse(key).success) {
        recordTrace('submit', alias, 'bad_key')
        return { ok: false, category: 'input_invalid', exitCode: 2, http: 422, cause: 'bad_key', definiteNotSent: true }
      }
      opts?.beforeSend?.()
      if (control.offline) {
        recordTrace('submit', alias, 'offline')
        return { ok: false, category: 'offline_or_auth', exitCode: 3, cause: 'offline', definiteNotSent: false }
      }
      if (control.authError) {
        recordTrace('submit', alias, `http_${control.authError}`)
        return { ok: false, category: 'http_rejected', exitCode: 4, http: control.authError, cause: 'unauthorized', definiteNotSent: true }
      }
      if (control.noRelease) {
        recordTrace('submit', alias, 'no_release')
        return { ok: false, category: 'http_rejected', exitCode: 4, http: 409, cause: 'no_release', definiteNotSent: true }
      }

      // Check idempotency in active workspace FIRST (mirrors RC1 §2 rule)
      let canonical: string
      try {
        canonical = canonicalJsonForIdempotency(body)
      } catch {
        recordTrace('submit', alias, 'bad_json')
        return { ok: false, category: 'input_invalid', exitCode: 2, http: 422, cause: 'bad_json', definiteNotSent: true }
      }
      const wsKey = `${control.target.workspace_id}:${key}`
      const existingId = state.idByWorkspaceKey[wsKey]
      if (existingId) {
        const existing = state.ordersById[existingId]
        if (existing.canonicalBody !== canonical) {
          recordTrace('submit', alias, 'key_conflict')
          return { ok: false, category: 'http_rejected', exitCode: 4, http: 409, cause: 'key_conflict', definiteNotSent: true }
        }
        recordTrace('submit', alias, 'idempotent_200')
        const job = structuredClone(existing.job)
        if (job.state === 'failed' || job.state === 'rejected' || job.state === 'unknown') {
          return {
            ok: false, category: 'terminal_no_image', exitCode: 5, http: 200,
            cause: job.code ?? job.state, definiteNotSent: false, job, knownId: job.id,
            ...(job.recordedState ? { recordedState: job.recordedState } : {}),
          }
        }
        return { ok: true, http: 200, exitCode: 0, value: { http: 200, job } }
      }

      if (control.legacyOnly || control.submitFault === '409-schema-unavailable') {
        recordTrace('submit', alias, 'schema_unavailable')
        return { ok: false, category: 'http_rejected', exitCode: 4, http: 409, cause: 'schema_unavailable', definiteNotSent: true }
      }
      if (control.submitFault === '401' || control.submitFault === '403') {
        const http = control.submitFault === '401' ? 401 : 403
        recordTrace('submit', alias, `http_${http}`)
        return { ok: false, category: 'offline_or_auth', exitCode: 4, http, cause: 'unauthorized', definiteNotSent: true }
      }
      if (control.submitFault === '409-target-changed') {
        recordTrace('submit', alias, 'target_changed')
        return { ok: false, category: 'http_rejected', exitCode: 4, http: 409, cause: 'target_changed', definiteNotSent: true }
      }
      if (control.submitFault === '422') {
        recordTrace('submit', alias, 'invalid_request')
        return { ok: false, category: 'input_invalid', exitCode: 2, http: 422, cause: 'invalid_request', definiteNotSent: true }
      }
      if (control.submitFault === '409-asset-unavailable') {
        recordTrace('submit', alias, 'asset_unavailable')
        return { ok: false, category: 'http_rejected', exitCode: 4, http: 409, cause: 'asset_unavailable', definiteNotSent: true }
      }
      if (control.submitFault === '429-budget' || control.submitFault === '429-concurrency') {
        const cause = control.submitFault === '429-budget' ? 'budget' : 'concurrency'
        recordTrace('submit', alias, cause)
        return { ok: false, category: 'http_rejected', exitCode: 4, http: 429, cause, definiteNotSent: true }
      }

      const validated = validateRc1RequestRaw(body, control.target)
      if (!validated.ok) {
        recordTrace('submit', alias, validated.code)
        return {
          ok: false,
          category: validated.http === 409 ? 'http_rejected' : 'input_invalid',
          exitCode: validated.http === 409 ? 4 : 2,
          http: validated.http,
          cause: validated.code,
          definiteNotSent: true,
        }
      }

      if (control.submitFault === '503') {
        recordTrace('submit', alias, 'http_503')
        return { ok: false, category: 'http_rejected', exitCode: 4, http: 503, cause: 'intake', definiteNotSent: false }
      }
      if (control.submitFault === 'timeout') {
        recordTrace('submit', alias, 'timeout')
        return { ok: false, category: 'timeout', exitCode: 6, cause: 'timeout', definiteNotSent: false }
      }

      // Accept new order into external ledger
      const seq = control.sequenceOverride
      let order: MockStoredOrder
      if (seq) {
        control.sequenceOverride = null
        order = {
          id: seq.submitJob.id,
          workspaceId: seq.submitJob.target.workspace_id,
          key,
          canonicalBody: canonical,
          bodySha256: validated.sha256,
          target: { ...seq.submitJob.target },
          job: structuredClone(seq.submitJob),
          pngBase64: seq.pngBase64,
          statusScript: [structuredClone(seq.lookupJob), structuredClone(seq.statusJob)],
          statusCursor: 0,
        }
      } else {
        const id = randomBytes(16).toString('hex')
        const target = { ...validated.value.target }
        let job: Rc1Job
        let pngBase64: string | undefined
        let imageMissing = false
        if (control.submitImmediateTerminal) {
          const term = control.terminalState ?? 'delivered'
          if (term === 'delivered') {
            const png = control.makePng
              ? control.makePng({ id, workspaceId: target.workspace_id, key, canonicalBody: canonical, bodySha256: validated.sha256, target, job: makeJob(id, target, 'queued') })
              : Buffer.from(DEFAULT_PNG_BASE64, 'base64')
            pngBase64 = png.toString('base64')
            job = makeJob(id, target, 'delivered', png)
          } else if (term === 'failed-recorded-delivered') {
            imageMissing = true
            job = makeJob(id, target, 'failed', undefined, { code: 'file_missing', error: '原件缺失。', recordedState: 'delivered' })
          } else {
            job = makeJob(id, target, term, undefined, { code: term === 'unknown' ? 'pending_review' : 'no_delivery' })
          }
        } else {
          job = makeJob(id, target, 'queued')
        }
        order = {
          id,
          workspaceId: target.workspace_id,
          key,
          canonicalBody: canonical,
          bodySha256: validated.sha256,
          target,
          job,
          ...(pngBase64 ? { pngBase64 } : {}),
          ...(imageMissing ? { imageMissing } : {}),
          ...(control.delayMs !== undefined ? { readyAtMs: clock.nowMs() + control.delayMs } : {}),
        }
      }

      state.ordersById[order.id] = order
      state.idByWorkspaceKey[`${order.workspaceId}:${key}`] = order.id
      state.counters.accepted++
      recordTrace('submit', alias, 'accepted_202')
      control.onAccepted?.(order)

      if (seq?.dropSubmitReceipt || control.submitFault === 'drop-receipt') {
        return { ok: false, category: 'offline_or_auth', exitCode: 3, cause: 'transport', definiteNotSent: false }
      }
      if (control.submitFault === 'bad-receipt-bool' || control.submitFault === 'wrong-id'
        || control.submitFault === 'wrong-release' || control.submitFault === 'wrong-workspace') {
        return { ok: false, category: 'receipt_or_io', exitCode: 7, cause: 'job', definiteNotSent: false }
      }
      if (order.job.state === 'failed' || order.job.state === 'rejected' || order.job.state === 'unknown') {
        return {
          ok: false, category: 'terminal_no_image', exitCode: 5, http: 202,
          cause: order.job.code ?? order.job.state, definiteNotSent: false,
          job: structuredClone(order.job), knownId: order.id,
          ...(order.job.recordedState ? { recordedState: order.job.recordedState } : {}),
        }
      }
      return { ok: true, http: 202, exitCode: 0, value: { http: 202, job: structuredClone(order.job) } }
    },

    async lookup(key, body, signal, opAlias = 'lookup'): Promise<AtelierClientResult<AtelierLookupSuccess>> {
      reload()
      if (signal.aborted) return { ok: false, category: 'timeout', exitCode: 6, definiteNotSent: true }
      if (control.offline) {
        recordTrace('lookup', opAlias, 'offline')
        return { ok: false, category: 'offline_or_auth', exitCode: 3, cause: 'offline', definiteNotSent: true }
      }
      if (control.authError) {
        recordTrace('lookup', opAlias, `http_${control.authError}`)
        return { ok: false, category: 'http_rejected', exitCode: 4, http: control.authError, cause: 'unauthorized', definiteNotSent: true }
      }
      let canonical: string
      try {
        canonical = canonicalJsonForIdempotency(body)
      } catch {
        recordTrace('lookup', opAlias, 'bad_json')
        return { ok: false, category: 'input_invalid', exitCode: 2, http: 422, cause: 'bad_json', definiteNotSent: true }
      }
      const existingId = state.idByWorkspaceKey[`${control.target.workspace_id}:${key}`]
      if (!existingId) {
        recordTrace('lookup', opAlias, 'order_not_found')
        return { ok: false, category: 'http_rejected', exitCode: 4, http: 404, cause: 'order_not_found', definiteNotSent: true }
      }
      const order = state.ordersById[existingId]
      if (order.canonicalBody !== canonical) {
        recordTrace('lookup', opAlias, 'key_conflict')
        return { ok: false, category: 'http_rejected', exitCode: 4, http: 409, cause: 'key_conflict', definiteNotSent: true }
      }
      // If using sequence script, advance to sequence[1] on lookup
      const job = order.statusScript ? advanceOrder(order) : structuredClone(order.job)
      recordTrace('lookup', opAlias, `found_${job.state}`)
      if (job.state === 'failed' || job.state === 'rejected' || job.state === 'unknown') {
        return {
          ok: false, category: 'terminal_no_image', exitCode: 5, http: 200,
          cause: job.code ?? job.state, definiteNotSent: true, job, knownId: job.id,
          ...(job.recordedState ? { recordedState: job.recordedState } : {}),
        }
      }
      return { ok: true, http: 200, exitCode: 0, value: { http: 200, job } }
    },

    async status(id, expectedTarget, signal, opAlias = 'status'): Promise<AtelierClientResult<AtelierStatusSuccess>> {
      reload()
      if (signal.aborted) return { ok: false, category: 'timeout', exitCode: 6, definiteNotSent: true }
      if (control.offline || control.statusFault === 'offline') {
        recordTrace('status', opAlias, 'offline')
        return { ok: false, category: 'offline_or_auth', exitCode: 3, cause: 'offline', definiteNotSent: true }
      }
      if (control.statusFault === 'timeout') {
        recordTrace('status', opAlias, 'timeout')
        return { ok: false, category: 'timeout', exitCode: 6, cause: 'timeout', definiteNotSent: true }
      }
      const order = state.ordersById[id]
      if (!order || order.workspaceId !== control.target.workspace_id) {
        recordTrace('status', opAlias, 'not_found')
        return { ok: false, category: 'http_rejected', exitCode: 4, http: 404, cause: 'not_found', definiteNotSent: true }
      }
      if (control.statusFault === 'bad-receipt-bool') {
        recordTrace('status', opAlias, 'bad_receipt_bool')
        return { ok: false, category: 'receipt_or_io', exitCode: 7, cause: 'job', definiteNotSent: true, knownId: id }
      }
      if (control.statusFault === 'wrong-id' || control.statusFault === 'wrong-release' || control.statusFault === 'wrong-workspace') {
        recordTrace('status', opAlias, control.statusFault)
        return { ok: false, category: 'receipt_or_io', exitCode: 7, cause: 'job', definiteNotSent: true, knownId: id }
      }
      if (control.statusFault === 'out-of-order-running') {
        recordTrace('status', opAlias, 'out_of_order_running')
        return { ok: true, http: 200, exitCode: 0, value: { http: 200, job: makeJob(order.id, order.target, 'running') } }
      }
      const job = advanceOrder(order)
      if (!sameRc1Target(job.target, expectedTarget)) {
        recordTrace('status', opAlias, 'target_mismatch')
        return { ok: false, category: 'receipt_or_io', exitCode: 7, cause: 'job', definiteNotSent: true, knownId: id }
      }
      recordTrace('status', opAlias, job.state)
      if (job.state === 'failed' || job.state === 'rejected' || job.state === 'unknown') {
        return {
          ok: false, category: 'terminal_no_image', exitCode: 5, http: 200,
          cause: job.code ?? job.state, definiteNotSent: true, job, knownId: job.id,
          ...(job.recordedState ? { recordedState: job.recordedState } : {}),
        }
      }
      return { ok: true, http: 200, exitCode: 0, value: { http: 200, job } }
    },

    async image(id, expectedJob, outPath, signal, opAlias = 'image'): Promise<AtelierClientResult<AtelierImageSuccess>> {
      reload()
      if (signal.aborted) return { ok: false, category: 'timeout', exitCode: 6, definiteNotSent: true }
      if (control.offline) {
        recordTrace('image', opAlias, 'offline')
        return { ok: false, category: 'offline_or_auth', exitCode: 3, cause: 'offline', definiteNotSent: true }
      }
      if (control.imageFault === 'timeout') {
        recordTrace('image', opAlias, 'timeout')
        return { ok: false, category: 'timeout', exitCode: 6, cause: 'timeout', definiteNotSent: true }
      }
      if (existsSync(outPath)) {
        recordTrace('image', opAlias, 'exists')
        return { ok: false, category: 'input_invalid', exitCode: 2, cause: 'exists', definiteNotSent: true }
      }
      const order = state.ordersById[id]
      if (!order || order.workspaceId !== control.target.workspace_id) {
        recordTrace('image', opAlias, 'not_found')
        return { ok: false, category: 'http_rejected', exitCode: 4, http: 404, cause: 'not_found', definiteNotSent: true }
      }
      if (order.imageMissing || control.imageFault === '410-missing') {
        recordTrace('image', opAlias, '410')
        return { ok: false, category: 'http_rejected', exitCode: 4, http: 410, cause: 'file_missing', definiteNotSent: true }
      }
      if (order.job.state !== 'delivered' || !order.pngBase64) {
        recordTrace('image', opAlias, 'not_ready')
        return { ok: false, category: 'http_rejected', exitCode: 4, http: 409, cause: 'not_ready', definiteNotSent: true }
      }
      const raw = control.imageFault === 'corrupt-png'
        ? Buffer.from('NOT-A-VALID-PNG-BYTES')
        : Buffer.from(order.pngBase64, 'base64')
      const checked = verifyRc1Png(raw, {
        width: expectedJob.width ?? 0,
        height: expectedJob.height ?? 0,
        bytes: expectedJob.bytes ?? 0,
        sha256: expectedJob.sha256 ?? '',
      })
      if (!checked.ok) {
        recordTrace('image', opAlias, `corrupt_${checked.reason}`)
        return { ok: false, category: 'receipt_or_io', exitCode: 7, cause: 'integrity', definiteNotSent: true, knownId: id }
      }
      mkdirSync(dirname(outPath), { recursive: true })
      writeFileSync(outPath, raw, { flag: 'wx', mode: 0o600 })
      recordTrace('image', opAlias, 'delivered')
      return {
        ok: true, http: 200, exitCode: 0,
        value: {
          path: control.imageFault === 'wrong-path' ? outPath + '.wrong.png' : outPath,
          width: checked.width, height: checked.height, bytes: checked.bytes, sha256: checked.sha256,
        },
      }
    },
  })

  return {
    control,
    createClient,
    snapshot: (): MockLedgerSnapshot => { reload(); return structuredClone(state) },
    counters: (): MockLedgerCounters => { reload(); return { ...state.counters } },
    order: (id: string) => { reload(); return state.ordersById[id] ? structuredClone(state.ordersById[id]) : undefined },
    setOrderJob: (id: string, job: Rc1Job, pngBase64?: string) => {
      reload()
      const row = state.ordersById[id]
      if (!row) throw new Error(`unknown mock order ${id}`)
      row.job = structuredClone(job)
      if (pngBase64 !== undefined) row.pngBase64 = pngBase64
      persist()
    },
  }
}
export type ExternalMockLedger = ReturnType<typeof createExternalMockLedger>
