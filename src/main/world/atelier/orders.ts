import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { z } from 'zod'
import { visualOrderError, visualOrderState, type VisualLabCommand, type VisualLabView } from '../../../shared/visual-lab'
import { illustrationSceneSchema, type IllustrationScene } from '../../../shared/world-illustrations'
import { renderProtocol, visualLimitation, visualSnapshotSchema, type VisualDisclosure, type VisualWorkflow } from '../../../shared/visual-scene'
import { extensionHashSchema, extensionTimeSchema } from '../../../shared/extension-contract'
import { extensionDigest } from '../../../../dsh/lca-bridge/v2-files.js'
import type { Clock } from '../../clock'
import type { ArtifactBudget } from '../../artifacts/budget'
import { openArtifactFacts } from '../../artifacts/facts'
import { digest } from '../../life/ledger'
import type { IllustrationAlbum } from '../illustrations'
import { worldScenesRuntimePath, type ScenesHistoryOwner } from '../scenes-history'
import { VisualFault, imageSchema, locatorSchema, type OrderError, type RenderReceipt } from './protocol'
import { adaptScene, landscapePlan, type VisualPlan } from './adapt'
import type { CompiledScene } from './compile'
import type { SimulatorClient } from './transport'

const fact = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('disabled') }),
  z.strictObject({ kind: z.literal('order'), operationId: z.uuid(), taskId: z.uuid(), ledgerId: z.uuid(),
    service: extensionHashSchema, scene: illustrationSceneSchema, intentHash: extensionHashSchema.nullable(),
    // Absent on V02 records. One local snapshot at creation, only digests on subsequent transitions.
    snapshot: visualSnapshotSchema.optional(),
    composition: z.strictObject({
      sceneHash: extensionHashSchema, workflowHash: extensionHashSchema, decisionHash: extensionHashSchema,
      protocol: renderProtocol.nullable(), limitations: z.array(visualLimitation).max(16),
    }).optional(),
    revision: z.number().int().positive(), atMs: extensionTimeSchema, sent: z.boolean(),
    locator: locatorSchema.nullable(), image: imageSchema.nullable(),
    state: visualOrderState, error: visualOrderError.nullable() }),
])
type Order = Extract<z.infer<typeof fact>, { kind: 'order' }>
type Running = { controller: AbortController; cancel: () => void; deadline: number; order: Order }
const interrupted = (o: Order) => ['created', 'submitting', 'queued', 'running', 'delivered'].includes(o.state)
const resumable = (o: Order) => o.state === 'unknown' || o.state === 'stopped'
const identity = (o: Order) => extensionDigest([o.operationId, o.taskId, o.ledgerId, o.service, o.scene, o.intentHash, o.composition ?? null])
const timeoutMs = 60_000

/** A single operation journal over the existing artifact quota. A POST cannot be
 * resumed. Only explicit lookup of a durable, same-service receipt can resume waiting. */
export function openVisualOrders(options: {
  root: string; owner: ScenesHistoryOwner; clock: Clock; budget: ArtifactBudget; client: SimulatorClient
  album: IllustrationAlbum; scene(): IllustrationScene | null; allows(scene: IllustrationScene): boolean
  /** Resolve the exact historical event again. The host supplies facts and a disclosure,
   * never request bytes from the caller. No resolver means the V02 landscape only. */
  composition?(scene: IllustrationScene): { compiled: CompiledScene; workflow: VisualWorkflow; disclosure: VisualDisclosure } | null
  blocked(): boolean; changed(): void
}) {
  const { root, owner, clock, budget, client, album } = options
  const log = openArtifactFacts(join(root, worldScenesRuntimePath(owner)), 'visual-orders', fact)
  const orders = new Map<string, Order>()
  const active = new Map<string, Running>()
  let enabled = true
  let closed = false
  function prepare(scene: IllustrationScene): VisualPlan | null {
    if (!options.composition) return landscapePlan(scene, clock, options.allows)
    const input = options.composition(scene)
    if (!input || extensionDigest(input.compiled.snapshot.scene) !== extensionDigest(scene)) return null
    return adaptScene(input.compiled, input.workflow, input.disclosure)
  }
  function authorized(order: Order) {
    if (!options.allows(order.scene)) return false
    if (!order.composition) return true // V02 receipt, same-service GET only
    const plan = prepare(order.scene)
    return plan?.kind === 'ready' && plan.decisionHash === order.composition.decisionHash && plan.intentHash === order.intentHash
  }
  function apply(order: Order) {
    const old = orders.get(order.operationId)
    if (order.snapshot && (old || order.composition?.sceneHash !== extensionDigest(order.snapshot) ||
        extensionDigest(order.snapshot.scene) !== extensionDigest(order.scene)) ||
        !old && order.composition && !order.snapshot) throw new VisualFault('receipt')
    if (order.revision !== (old?.revision ?? 0) + 1 || old && (identity(old) !== identity(order) ||
      old.sent && !order.sent || !!old.locator && (old.locator.id !== order.locator?.id || old.locator.release !== order.locator.release) ||
      !!old.image && extensionDigest(old.image) !== extensionDigest(order.image) || !interrupted(old) && !resumable(old))) {
      throw new VisualFault('receipt')
    }
    orders.set(order.operationId, order)
    return order
  }
  function save(order: Order) {
    if (!log.unchanged()) throw new VisualFault('unavailable')
    log.append(order)
    log.records()
    return apply(order)
  }
  function update(old: Order, state: Order['state'], error: Order['error'] = null,
    patch: Partial<Pick<Order, 'locator' | 'image' | 'sent'>> = {}) {
    const next = { ...old, ...patch, revision: old.revision + 1, atMs: clock.nowMs(), state, error }
    delete next.snapshot
    return save(next)
  }
  function settle(order: Order) {
    const held = budget.getByTaskId(order.taskId)
    if (!held || held.ledgerId !== order.ledgerId) return
    if (!order.sent || order.error === 'not-accepted' || order.error === 'conflict') {
      if (held.state === 'reserved') budget.release(held.id)
      return
    }
    const uncertain = resumable(order) || order.state === 'retired'
    if (held.state === 'reserved' || held.state === 'uncertain' && !uncertain) budget.charge(held.id)
    if (uncertain && held.state !== 'uncertain') budget.uncertain(held.id)
  }
  for (const row of log.records()) {
    if (row.kind === 'disabled') enabled = false
    else apply(row)
  }
  // Crash windows: reserved before send, lost acknowledgement, interrupted
  // polling, and candidate committed immediately before a process exit.
  for (let row of orders.values()) {
    if (interrupted(row)) {
      if (row.image && album.has(row.taskId)) row = update(row, 'ready')
      else row = row.sent ? update(row, 'unknown', 'unknown') : update(row, 'failed', 'unavailable')
    }
    settle(row)
  }
  function finish(run: Running, state: Order['state'], error: Order['error'], receipt?: RenderReceipt) {
    if (active.get(run.order.operationId) !== run) return
    active.delete(run.order.operationId)
    run.cancel()
    run.controller.abort()
    try {
      run.order = update(run.order, state, error, receipt ? { locator: receipt.locator } : {})
      settle(run.order)
    } catch {
      // Leave the last durable stage and its hold intact. Never retry the action.
      enabled = false
    }
    if (!closed) options.changed()
  }
  function current(run: Running) {
    if (closed || !enabled || run.controller.signal.aborted || active.get(run.order.operationId) !== run ||
      options.blocked() || !authorized(run.order) || !log.unchanged()) throw new VisualFault('source')
    if (clock.nowMs() >= run.deadline) throw new VisualFault('timeout')
  }
  function wait(run: Running) {
    return new Promise<void>((resolve, reject) => {
      const signal = run.controller.signal
      const cancel = clock.after(1000, () => { signal.removeEventListener('abort', stop); resolve() })
      function stop() { cancel(); reject(new VisualFault('stopped')) }
      signal.addEventListener('abort', stop, { once: true })
    })
  }
  function accept(run: Running, receipt: RenderReceipt) {
    const { state, locator, image } = receipt
    if (state === 'failed' || state === 'rejected' || state === 'unknown') {
      finish(run, state, receipt.missing ? 'missing' : state, receipt)
      return false
    }
    if (state === 'delivered' && (!image || run.order.image && extensionDigest(image) !== extensionDigest(run.order.image) ||
      run.order.composition?.protocol === '2.1.0-model.1' && Math.max(image.width, image.height) > 3200)) {
      finish(run, 'failed', 'integrity', receipt)
      return false
    }
    if (run.order.image && state !== 'delivered') throw new VisualFault('receipt')
    if (!run.order.locator || run.order.state !== state) {
      run.order = update(run.order, state, null, { locator, image })
      settle(run.order)
      options.changed()
    }
    return true
  }
  async function execute(run: Running, body?: string) {
    const { signal } = run.controller
    try {
      current(run)
      if (body !== undefined) {
        const key = extensionDigest(['atelier-v2', run.order.service, run.order.scene.book, run.order.operationId])
        const first = await client.submit(key, body, signal, () => {
          current(run)
          run.order = update(run.order, 'submitting', null, { sent: true })
        })
        current(run)
        if (!accept(run, first)) return
      }
      for (let poll = 0; poll < 60; poll++) {
        current(run)
        const receipt = await client.status(run.order.locator!, signal)
        current(run)
        if (!accept(run, receipt)) return
        if (receipt.state === 'delivered') {
          current(run)
          const png = await client.image(receipt.locator, signal)
          current(run)
          const image = receipt.image!
          if (png.length < 33 || png.length !== image.bytes || digest(png) !== image.sha256 ||
            png.readUInt32BE(16) !== image.width || png.readUInt32BE(20) !== image.height) throw new VisualFault('integrity')
          try {
            album.stage({ scene: run.order.scene, source: 'simulator', intentHash: run.order.intentHash!,
              release: receipt.locator.release }, png, run.order.taskId)
          } catch { throw new VisualFault('integrity') }
          finish(run, 'ready', null)
          return
        }
        await wait(run)
      }
      throw new VisualFault('timeout')
    } catch (error) {
      if (signal.aborted) return
      const code = error instanceof VisualFault ? error.code : 'unavailable'
      const definite = !run.order.sent || ['conflict', 'not-accepted', 'integrity', 'missing'].includes(code)
      finish(run, code === 'source' ? 'retired' : definite ? 'failed' : 'unknown', code)
    }
  }
  function start(order: Order, body?: string) {
    const run: Running = { order, controller: new AbortController(), deadline: clock.nowMs() + timeoutMs,
      cancel: clock.after(timeoutMs, () => finish(run, run.order.sent ? 'unknown' : 'failed', 'timeout')) }
    active.set(order.operationId, run)
    void execute(run, body)
  }
  function submit(operationId: string, old?: Order) {
    const scene = options.scene()
    if (!scene || !options.allows(scene)) return false
    const plan = prepare(scene)
    if (!plan) return false
    const body = plan.kind === 'ready' ? plan.body : undefined
    const intentHash = plan.kind === 'ready' ? plan.intentHash : null
    if (old) return old.service === client.binding && old.intentHash === intentHash &&
      (!old.composition || old.composition.decisionHash === plan.decisionHash) && extensionDigest(old.scene) === extensionDigest(scene)
    const order = save({ kind: 'order', operationId, taskId: randomUUID(), ledgerId: budget.id, service: client.binding,
      scene: plan.compiled.snapshot.scene, snapshot: plan.compiled.snapshot, intentHash,
      composition: { sceneHash: plan.compiled.sceneHash, workflowHash: plan.workflowHash, decisionHash: plan.decisionHash,
        protocol: plan.kind === 'ready' ? plan.protocol : null, limitations: plan.kind === 'ready' ? [] : [...plan.limitations] },
      atMs: clock.nowMs(), revision: 1, sent: false, locator: null, image: null,
      state: body ? 'created' : 'failed', error: body ? null : 'unsupported' })
    if (!body) return true
    try { budget.reserve(order.taskId) }
    catch { update(order, 'failed', 'budget'); return true }
    start(order, body)
    return true
  }
  function retire(error: OrderError = 'source') {
    for (const run of active.values()) finish(run, 'retired', error)
    try {
      for (const order of orders.values()) if (resumable(order)) update(order, 'retired', error)
    } catch { enabled = false }
  }
  return {
    command(command: VisualLabCommand) {
      if (!enabled || closed || options.blocked() || !log.unchanged()) return false
      try {
        if (command.type === 'developer.visual.disable') {
          log.append({ kind: 'disabled' })
          log.records()
          enabled = false
          retire('disabled')
          return true
        }
        const { operationId, action } = command
        const old = orders.get(operationId)
        if (action === 'submit') return submit(operationId, old)
        const run = active.get(operationId)
        if (!old || old.service !== client.binding) return false
        if (action === 'stop' && run) { finish(run, 'stopped', 'stopped'); return true }
        if (action === 'withdraw' && (run || resumable(old))) {
          if (run) finish(run, 'retired', 'source')
          else update(old, 'retired', 'source')
          return true
        }
        if (action !== 'reconcile' || run || !resumable(old) || !old.locator || !authorized(old) ||
          old.ledgerId !== budget.id || budget.getByTaskId(old.taskId)?.state !== 'uncertain') return false
        start(old)
        return true
      } catch { return false }
    },
    view(): VisualLabView {
      try {
        if (!log.unchanged()) throw new VisualFault('unavailable')
        return { enabled: !closed && enabled, orders: [...orders.values()].slice(-16).map(row => ({
          operationId: row.operationId, state: row.state, error: row.error, receipt: !!row.locator, release: row.locator?.release ?? null,
          ...(row.composition?.limitations.length ? { limitations: [...row.composition.limitations] } : {}),
          reservation: budget.getByTaskId(row.taskId)?.state ?? null, upstreamCalls: null, upstreamCost: null,
        })) }
      } catch {
        enabled = false
        return { enabled: false, orders: [] }
      }
    },
    retire, busy: () => active.size > 0,
    close() {
      closed = true
      for (const run of active.values()) finish(run, 'stopped', 'stopped')
    },
  }
}
export type VisualOrders = ReturnType<typeof openVisualOrders>
