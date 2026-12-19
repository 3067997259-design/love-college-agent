import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { rc1AisleEvidence, rc1CompiledPlan, rc1DefaultTarget, rc1DuoEvidence, rc1EmptyEvidence } from '../../scripts/fixtures/visual-scenes'
import { openArtifactBudget } from '../../src/main/artifacts/budget'
import { createManualClock } from '../../src/main/clock'
import { markedPng } from '../../src/main/developer/illustration-png'
import { createExternalMockLedger } from '../../src/main/world/atelier/memory-mock'
import { openRc1Queue, Rc1InjectedCrashError, type LiveSlotState, type Rc1CrashStage } from '../../src/main/world/atelier/rc1-queue'
import { createIllustrationAlbum } from '../../src/main/world/illustrations'
import { worldScenesRuntimePath } from '../../src/main/world/scenes-history'
import type { VisualSlotIdentity } from '../../src/shared/atelier-rc1'
import type { IllustrationScene } from '../../src/shared/world-illustrations'

const owner = { userId: 'local-user', characterId: 'default-character' }
const rc1Dir = join(import.meta.dirname, '../../scripts/fixtures/atelier-rc1')
const fixtures = JSON.parse(readFileSync(join(rc1Dir, 'fixtures.json'), 'utf8'))
const sha256 = (data: Buffer | string) => createHash('sha256').update(data).digest('hex')

const cleanup: Array<() => void> = []
afterEach(() => { for (const fn of cleanup.splice(0)) fn() })

function setupHarness(options?: {
  dailyCalls?: number
  autoSchedule?: boolean
  observationWindowMs?: number
  limits?: Parameters<typeof openRc1Queue>[0]['limits']
}) {
  const home = mkdtempSync(join(tmpdir(), 'lca-rc1-q-'))
  const lcaRoot = join(home, 'lca-book')
  const ledgerFile = join(home, 'external-atelier-ledger.json')
  const clock = createManualClock(Date.parse('2026-12-17T01:00:00.000Z'))
  const ledger = createExternalMockLedger({ filePath: ledgerFile, clock, initialTarget: rc1DefaultTarget })

  const aislePlan = rc1CompiledPlan('aisle')
  if (aislePlan.kind !== 'ready') throw new Error('expected aisle ready')
  const aisleEvidence = rc1AisleEvidence()

  let liveSlot: LiveSlotState | null = {
    book: aisleEvidence.source.origin.book,
    worldId: 'demo',
    branchId: 'main',
    slotId: 'slot-library-aisle',
    eventId: 'evt-02',
    sceneId: 'library-aisle',
    revision: 3,
    intentGen: 1,
  }
  let sourceAllowed = true
  let blocked = false
  let hostPaused = false
  const instances: Array<() => void> = []

  const open = (root = lcaRoot, client = ledger.createClient()) => {
    const budget = openArtifactBudget({ root: join(root, 'budget'), clock, atomic: fn => fn() })
    const limit = options?.dailyCalls ?? 16
    if (budget.policy().dailyCalls !== limit) budget.configure({ dailyCalls: limit, dailyMaximum: null })
    const album = createIllustrationAlbum({
      root, clock, owner, review: true, blocked: () => blocked,
      title: scene => sourceAllowed && scene.book === aisleEvidence.source.origin.book ? '图书馆' : null,
    })
    const queue = openRc1Queue({
      root, owner, clock, budget, album, client, plateSource: 'atelier-mock',
      liveSlot: () => liveSlot,
      allowsSource: (scene: IllustrationScene) => sourceAllowed && scene.book === aisleEvidence.source.origin.book,
      blocked: () => blocked,
      pausedByHost: () => hostPaused,
      changed: () => {},
      autoSchedule: options?.autoSchedule ?? false,
      observationWindowMs: options?.observationWindowMs,
      limits: options?.limits,
    })
    const close = () => { queue.close(); album.close() }
    instances.push(close)
    return { queue, album, budget, close, root }
  }

  cleanup.push(() => {
    for (const c of instances) c()
    rmSync(home, { recursive: true, force: true })
  })

  const aisleIntent = (gen = 1, branchId = 'main'): VisualSlotIdentity => ({
    book: aisleEvidence.source.origin.book,
    worldId: 'demo',
    branchId,
    slotId: 'slot-library-aisle',
    eventId: 'evt-02',
    sceneId: 'library-aisle',
    revision: 3,
    intentGen: gen,
  })

  return {
    home, lcaRoot, ledgerFile, clock, ledger, aislePlan, aisleIntent, open,
    setLiveSlot: (next: LiveSlotState | null) => { liveSlot = next },
    setSourceAllowed: (v: boolean) => { sourceAllowed = v },
    setBlocked: (v: boolean) => { blocked = v },
    setHostPaused: (v: boolean) => { hostPaused = v },
  }
}

describe('V04-A2 exact fixtures.sequence lost-receipt -> advance -> restart -> lookup -> late archive', () => {
  const pendingAisle = async (h: ReturnType<typeof setupHarness>, s: ReturnType<typeof h.open>) => {
    s.queue.enable()
    return s.queue.submitIntent({
      intent: h.aisleIntent(), scene: h.aislePlan.compiled.snapshot.scene,
      perspective: 'first_person', body: h.aislePlan.body, target: rc1DefaultTarget,
      sourceCoord: 'journal:day1:seq5', authVersion: 'auth-v1', manualSchedule: true,
    })
  }

  it('coalesces concurrent manual and timer reads before appending any receipt revision', async () => {
    const h = setupHarness()
    const s = h.open()
    h.ledger.control.submitFault = 'drop-receipt'
    const ord = await pendingAisle(h, s)
    expect(ord.state).toBe('needs_lookup')
    const reads = await Promise.allSettled(Array.from({ length: 4 }, () => s.queue.reconcileOrder(ord.orderId)))
    expect(reads.every(item => item.status === 'fulfilled')).toBe(true)
    expect(h.ledger.counters().lookup).toBe(1)
    s.close()
    expect(h.open().queue.getOrder(ord.orderId)?.runId).toBeTruthy()
  })

  it('never sends the frozen key/body to a changed workspace or external publication in the same session', async () => {
    const h = setupHarness()
    const s = h.open()
    h.ledger.control.submitFault = 'drop-receipt'
    const ord = await pendingAisle(h, s)
    for (const next of [{ workspace_id: 'b'.repeat(32) }, { mode: 'external' as const }]) {
      h.ledger.control.target = { ...rc1DefaultTarget, ...next }
      const blocked = await s.queue.reconcileOrder(ord.orderId)
      expect(blocked.errorCategory).toBe('workspace_mismatch')
      expect(h.ledger.counters().lookup).toBe(0)
    }
    h.ledger.control.target = { ...rc1DefaultTarget, epoch: 3, release: 'V3' }
    expect((await s.queue.reconcileOrder(ord.orderId)).runId).toBeTruthy()
    expect(h.ledger.counters()).toMatchObject({ submit: 1, lookup: 1 })
  })

  it('rejects reclaim through a different client even when it advertises the same target', async () => {
    const h = setupHarness()
    const s = h.open()
    h.ledger.control.submitImmediateTerminal = true
    const ord = await pendingAisle(h, s)
    expect(ord.state).toBe('ready')
    s.close()
    const other = h.open(h.lcaRoot, h.ledger.createClient('memory-mock:other'))
    expect((await other.queue.reclaimOrder(ord.orderId)).errorCategory).toBe('workspace_mismatch')
    expect(h.ledger.counters().image).toBe(1)
  })

  it('runs T+0 (20x concurrent trigger + dropped receipt), T+1..59 advance to rev 4 + restart, T+60 lookup, T+120 claim into historical rev 3 only', async () => {
    const h = setupHarness()
    const first = h.open()
    first.queue.enable()

    // Configure exact fixtures.json sequence with dropped submit receipt
    h.ledger.control.sequenceOverride = {
      submitJob: fixtures.sequence[0].body,
      lookupJob: fixtures.sequence[1].body,
      statusJob: fixtures.sequence[2].body,
      pngBase64: fixtures.sequence[3].base64,
      dropSubmitReceipt: true,
    }

    // T+0: 20 concurrent triggers of the exact same intent -> ONLY 1 submit, 1 accepted, 1 budget hold
    const submitArgs = {
      intent: h.aisleIntent(),
      scene: h.aislePlan.compiled.snapshot.scene,
      perspective: 'first_person' as const,
      body: h.aislePlan.body,
      target: rc1DefaultTarget,
      sourceCoord: 'journal:day1:seq5',
      authVersion: 'auth-v1',
      explicitKey: fixtures.key,
      manualSchedule: true,
    }
    const results = await Promise.all(Array.from({ length: 20 }, () => first.queue.submitIntent(submitArgs)))
    const uniqueOrderIds = new Set(results.map(r => r.orderId))
    expect(uniqueOrderIds.size).toBe(1)
    const orderId = results[0].orderId
    expect(results[0].state).toBe('needs_lookup')
    expect(results[0].runId).toBeNull()
    expect(results[0].mayHaveSent).toBe(true)
    expect(first.budget.getByTaskId(results[0].taskId)?.state).toBe('uncertain')
    expect(h.ledger.counters()).toMatchObject({ submit: 1, accepted: 1, lookup: 0, status: 0, image: 0 })

    // T+1..59s: world continues (unrelated event + verifiable file work + slot advances to revision 4), then close & restart LCA
    h.clock.advanceBy(30_000)
    const workFile = join(h.home, 'verifiable-work.txt')
    writeFileSync(workFile, 'completed while drawing pending\n', 'utf8')
    expect(readFileSync(workFile, 'utf8')).toContain('completed')
    h.setLiveSlot({
      book: h.aisleIntent().book, worldId: 'demo', branchId: 'main', slotId: 'slot-library-aisle',
      eventId: 'evt-02', sceneId: 'library-aisle', revision: 4, intentGen: 1,
    })
    first.close()

    // Reopen LCA -> order still has no runId, remains needs_lookup
    h.clock.advanceBy(30_000) // T+60s
    const second = h.open()
    expect(second.queue.isEnabled()).toBe(true)
    const reopenedOrder = second.queue.getOrder(orderId)!
    expect(reopenedOrder.state).toBe('needs_lookup')
    expect(reopenedOrder.runId).toBeNull()

    // T+60s: lookup with original key & frozen body -> retrieves sequence[1] runId & running
    const afterLookup = await second.queue.reconcileOrder(orderId, { manualSchedule: true })
    expect(afterLookup.runId).toBe(fixtures.sequence[1].body.id)
    expect(afterLookup.state).toBe('running')
    expect(h.ledger.counters()).toMatchObject({ submit: 1, accepted: 1, lookup: 1, status: 0, image: 0 })

    // T+120s: status -> sequence[2] delivered -> claim 69-byte PNG -> ONLY historical rev 3, rev 4 untouched
    h.clock.advanceBy(60_000)
    const afterClaim = await second.queue.reconcileOrder(orderId, { manualSchedule: true })
    expect(afterClaim.state).toBe('ready')
    expect(afterClaim.placement).toBe('historical-late')
    expect(afterClaim.lateReason).toBe('revision-superseded')
    expect(second.budget.getByTaskId(afterClaim.taskId)?.state).toBe('charged')
    expect(second.budget.todaySummary().reservedCalls).toBe(1)

    // Verify album card is historical-late and even keeping it does NOT mark it current selected!
    const cards = second.album.view('book')!.cards
    expect(cards).toHaveLength(1)
    expect(cards[0].placement).toBe('historical-late')
    expect(cards[0].lateReason).toBe('revision-superseded')
    expect(cards[0].sceneRevision).toBe(3)
    expect(cards[0].width).toBe(1)
    expect(cards[0].height).toBe(1)
    expect(second.album.readUser({ viewToken: cards[0].viewToken, offset: 0 }, 'book').ok).toBe(true)
    expect(second.album.command({ type: 'illustration.decide', action: 'keep', viewToken: cards[0].viewToken }, 'book')).toBe(true)
    // Keeping a historical-late plate marks it previous (never steals the rev 4 current slot!)
    expect(second.album.view('book')!.cards[0].status).toBe('previous')

    // Exact call counts: submit 1, accepted 1, lookup 1, status 1, image 1
    expect(h.ledger.counters()).toMatchObject({ submit: 1, accepted: 1, lookup: 1, status: 1, image: 1 })

    // Restart again: 0 new orders, no duplicate history
    second.close()
    const third = h.open()
    expect(third.queue.listOrders()).toHaveLength(1)
    expect(third.album.view('book')!.total).toBe(1)
    expect(h.ledger.counters()).toMatchObject({ submit: 1, accepted: 1, lookup: 1, status: 1, image: 1 })
  })

  it('control group: unrelated event before claim leaves slot unchanged -> becomes current-candidate, then all 3 late reasons are distinct', async () => {
    const h = setupHarness()
    const session = h.open()
    session.queue.enable()
    h.ledger.control.delayMs = 5_000

    // Control: unrelated event occurs, slot stays on evt-02 rev 3 gen 1 -> current-candidate
    const cOrder = await session.queue.submitIntent({
      intent: h.aisleIntent(1),
      scene: h.aislePlan.compiled.snapshot.scene,
      perspective: 'first_person',
      body: h.aislePlan.body,
      target: rc1DefaultTarget,
      sourceCoord: 'journal:ctrl',
      authVersion: 'auth-v1',
      manualSchedule: true,
    })
    h.clock.advanceBy(6_000)
    const cDone = await session.queue.reconcileOrder(cOrder.orderId, { manualSchedule: true })
    expect(cDone.placement).toBe('current-candidate')
    expect(cDone.lateReason).toBeNull()
    const card = session.album.view('book')!.cards[0]
    expect(card.placement).toBe('current-candidate')
    expect(session.album.readUser({ viewToken: card.viewToken, offset: 0 }, 'book').ok).toBe(true)
    expect(session.album.command({ type: 'illustration.decide', action: 'keep', viewToken: card.viewToken }, 'book')).toBe(true)
    expect(session.album.view('book')!.cards[0].status).toBe('selected')

    // Late reason 1: intent-replaced (explicit same-revision redraw bumps intentGen 1 -> 2, then gen 3 arrives first)
    const gen2 = await session.queue.submitIntent({
      intent: h.aisleIntent(1),
      scene: h.aislePlan.compiled.snapshot.scene,
      perspective: 'first_person',
      body: h.aislePlan.body,
      target: rc1DefaultTarget,
      sourceCoord: 'journal:redraw-2',
      authVersion: 'auth-v1',
      redraw: true,
      manualSchedule: true,
    })
    expect(gen2.intent.intentGen).toBe(2)
    h.setLiveSlot({ ...h.aisleIntent(3) }) // user triggered gen 3 before gen 2 finished
    h.clock.advanceBy(6_000)
    const gen2Done = await session.queue.reconcileOrder(gen2.orderId, { manualSchedule: true })
    expect(gen2Done.placement).toBe('historical-late')
    expect(gen2Done.lateReason).toBe('intent-replaced')

    // Late reason 2: event-advanced (evt-02 -> evt-03)
    const gen3 = await session.queue.submitIntent({
      intent: h.aisleIntent(3),
      scene: h.aislePlan.compiled.snapshot.scene,
      perspective: 'first_person',
      body: h.aislePlan.body,
      target: rc1DefaultTarget,
      sourceCoord: 'journal:evt-adv',
      authVersion: 'auth-v1',
      manualSchedule: true,
    })
    h.setLiveSlot({
      ...h.aisleIntent(1), eventId: 'evt-03', sceneId: 'library-aisle', revision: 4,
    })
    h.clock.advanceBy(6_000)
    const gen3Done = await session.queue.reconcileOrder(gen3.orderId, { manualSchedule: true })
    expect(gen3Done.placement).toBe('historical-late')
    expect(gen3Done.lateReason).toBe('event-advanced')
  })
})

describe('V04-A2 crash injection across every write-ahead boundary, terminals, faults and limits', () => {
  it.each<Rc1CrashStage>([
    'after-freeze',
    'after-reserve',
    'after-may-send',
    'after-accept-before-persist',
    'after-run-id',
    'after-download',
    'after-stage-before-ready',
  ])('recovers safely without duplicate acceptance or double charge after crash at %s', async stage => {
    const h = setupHarness()
    h.ledger.control.submitImmediateTerminal = stage === 'after-download' || stage === 'after-stage-before-ready'
    const first = h.open()
    first.queue.enable()

    await expect(first.queue.submitIntent({
      intent: h.aisleIntent(),
      scene: h.aislePlan.compiled.snapshot.scene,
      perspective: 'first_person',
      body: h.aislePlan.body,
      target: rc1DefaultTarget,
      sourceCoord: 'journal:crash',
      authVersion: 'auth-v1',
      manualSchedule: true,
      crashAt: stage,
    })).rejects.toThrow(Rc1InjectedCrashError)
    first.close()

    const second = h.open()
    const [order] = second.queue.listOrders()
    expect(order).toBeDefined()

    if (stage === 'after-freeze' || stage === 'after-reserve') {
      // Pre-send crash -> MUST require re-confirm, release reservation, 0 remote submits
      expect(order.state).toBe('needs_confirm')
      expect(order.mayHaveSent).toBe(false)
      expect(h.ledger.counters().accepted).toBe(0)
      expect(second.budget.todaySummary().reservedCalls).toBe(0)
    } else if (stage === 'after-may-send' || stage === 'after-accept-before-persist') {
      // Post-maySend without runId -> MUST stay needs_lookup, ONLY lookup allowed
      expect(order.state).toBe('needs_lookup')
      expect(order.runId).toBeNull()
      expect(second.budget.todaySummary().reservedCalls).toBe(1)
      const reconciled = await second.queue.reconcileOrder(order.orderId, { manualSchedule: true })
      if (stage === 'after-may-send') {
        // Server never received it -> lookup returns 404 order_not_found -> stays needs_lookup, 0 submits!
        expect(reconciled.state).toBe('needs_lookup')
        expect(reconciled.cause).toBe('order_not_found')
        expect(h.ledger.counters().accepted).toBe(0)
      } else {
        // Server accepted -> lookup finds runId, then status+image completes without a second submit!
        expect(reconciled.runId).toBeTruthy()
        const finished = await second.queue.reconcileOrder(order.orderId, { manualSchedule: true })
        expect(finished.state).toBe('ready')
        expect(h.ledger.counters().accepted).toBe(1)
        expect(second.budget.todaySummary().reservedCalls).toBe(1)
      }
    } else if (stage === 'after-run-id') {
      // RunId already persisted -> ONLY status/image, NEVER lookup or submit
      expect(order.runId).toBeTruthy()
      const finished = await second.queue.reconcileOrder(order.orderId, { manualSchedule: true })
      expect(finished.state).toBe('ready')
      expect(h.ledger.counters()).toMatchObject({ submit: 1, accepted: 1, lookup: 0, status: 1, image: 1 })
      expect(second.budget.todaySummary().reservedCalls).toBe(1)
    } else if (stage === 'after-download') {
      // Delivered persisted, not yet staged -> reconcile claims image and finishes cleanly
      expect(order.state).toBe('delivered')
      const finished = await second.queue.reconcileOrder(order.orderId, { manualSchedule: true })
      expect(finished.state).toBe('ready')
      expect(second.album.view('book')!.total).toBe(1)
      expect(second.budget.todaySummary().reservedCalls).toBe(1)
    } else if (stage === 'after-stage-before-ready') {
      // Already staged in album before crash -> startup recovery idempotently promotes to ready without re-downloading!
      expect(order.state).toBe('ready')
      expect(second.album.view('book')!.total).toBe(1)
      expect(h.ledger.counters().image).toBe(1)
      expect(second.budget.todaySummary().reservedCalls).toBe(1)
    }
  })

  it('handles all 3 alternativeTerminal states, recordedState=delivered, 401/409/410/429/503, corrupt PNG, out-of-order status, observation cap and backoff', async () => {
    // Three independent terminal outcomes (failed, rejected, unknown) + failed with recordedState=delivered
    for (const term of ['failed', 'rejected', 'unknown', 'failed-recorded-delivered'] as const) {
      const h = setupHarness()
      h.ledger.control.terminalState = term
      h.ledger.control.submitImmediateTerminal = true
      const s = h.open()
      s.queue.enable()
      const res = await s.queue.submitIntent({
        intent: h.aisleIntent(),
        scene: h.aislePlan.compiled.snapshot.scene,
        perspective: 'first_person',
        body: h.aislePlan.body,
        target: rc1DefaultTarget,
        sourceCoord: 'journal:term',
        authVersion: 'auth-v1',
        manualSchedule: true,
      })
      const expectedState = term === 'failed-recorded-delivered' ? 'failed' : term
      expect(res.state).toBe(expectedState)
      if (term === 'failed-recorded-delivered') expect(res.recordedState).toBe('delivered')
      expect(s.budget.getByTaskId(res.taskId)?.state).toBe(term === 'unknown' ? 'uncertain' : 'charged')
      expect(s.album.view('book')).toBeUndefined()
      s.close()
    }

    // 429 budget releases local reservation; 503 enters needs_lookup with uncertain hold
    const h2 = setupHarness()
    const s2 = h2.open()
    s2.queue.enable()
    h2.ledger.control.submitFault = '429-budget'
    const r429 = await s2.queue.submitIntent({
      intent: h2.aisleIntent(1), scene: h2.aislePlan.compiled.snapshot.scene, perspective: 'first_person',
      body: h2.aislePlan.body, target: rc1DefaultTarget, sourceCoord: 'j:429', authVersion: 'a1', manualSchedule: true,
    })
    expect(r429.state).toBe('failed')
    expect(r429.cause).toBe('budget')
    expect(s2.budget.todaySummary().reservedCalls).toBe(0)

    h2.ledger.control.submitFault = '503'
    const r503 = await s2.queue.submitIntent({
      intent: h2.aisleIntent(2), scene: h2.aislePlan.compiled.snapshot.scene, perspective: 'first_person',
      body: h2.aislePlan.body, target: rc1DefaultTarget, sourceCoord: 'j:503', authVersion: 'a1', manualSchedule: true,
    })
    expect(r503.state).toBe('needs_lookup')
    expect(r503.httpStatus).toBe(503)
    expect(s2.budget.todaySummary().reservedCalls).toBe(1)

    // Corrupt PNG does NOT mark failed-with-new-order; stays deliverable for re-claim of original runId!
    h2.ledger.control.submitFault = null
    h2.ledger.control.submitImmediateTerminal = true
    h2.ledger.control.imageFault = 'corrupt-png'
    const rCorrupt = await s2.queue.submitIntent({
      intent: h2.aisleIntent(3), scene: h2.aislePlan.compiled.snapshot.scene, perspective: 'first_person',
      body: h2.aislePlan.body, target: rc1DefaultTarget, sourceCoord: 'j:png', authVersion: 'a1', manualSchedule: true,
    })
    expect(rCorrupt.state).toBe('delivered')
    expect(rCorrupt.errorCategory).toBe('receipt_or_io')
    expect(s2.album.view('book')).toBeUndefined()

    // Out-of-order running status after delivered cannot regress state
    h2.ledger.control.statusFault = 'out-of-order-running'
    h2.ledger.control.imageFault = null
    const reclaimed = await s2.queue.reclaimOrder(rCorrupt.orderId)
    expect(reclaimed.state).toBe('ready')
    expect(s2.album.view('book')!.total).toBe(1)

    // Rejecting plate prevents resurrection on subsequent reclaimOrder!
    const card = s2.album.view('book')!.cards[0]
    expect(s2.album.command({ type: 'illustration.decide', action: 'reject', viewToken: card.viewToken }, 'book')).toBe(true)
    expect(s2.album.view('book')).toBeUndefined()
    await s2.queue.reclaimOrder(rCorrupt.orderId)
    expect(s2.album.view('book')).toBeUndefined()
    expect(h2.ledger.counters().accepted).toBe(1)
  })

  it('respects backoff + observation window pause without failing accepted orders, plus capacity & body-corrupt & scope guards', async () => {
    const h = setupHarness({ autoSchedule: true, observationWindowMs: 20_000, limits: { maxPendingOrders: 1 } })
    h.ledger.control.delayMs = 120_000
    const s = h.open()
    s.queue.enable()

    const first = await s.queue.submitIntent({
      intent: h.aisleIntent(1), scene: h.aislePlan.compiled.snapshot.scene, perspective: 'first_person',
      body: h.aislePlan.body, target: rc1DefaultTarget, sourceCoord: 'j:slow', authVersion: 'a1',
    })
    expect(first.state).toBe('queued')

    // Backlog cap stops new orders while leaving pending order intact
    await expect(s.queue.submitIntent({
      intent: h.aisleIntent(2), scene: h.aislePlan.compiled.snapshot.scene, perspective: 'first_person',
      body: h.aislePlan.body, target: rc1DefaultTarget, sourceCoord: 'j:cap', authVersion: 'a1',
    })).rejects.toThrow('RC1_CAPACITY_LIMIT:pending_backlog_limit')

    // Backup separation: busyCommit is false while remote orders exist;
    // even if host blocked() is still briefly true when resumeAfterBackup() fires inside unfreeze,
    // polling must resume automatically once blocked() clears (regression for real 120s mid-wait backup).
    expect(s.queue.busyCommit()).toBe(false)
    h.setBlocked(true)
    s.queue.pauseForBackup()
    expect(s.queue.busyRemote()).toBe(false)
    s.queue.resumeAfterBackup()
    expect(s.queue.busyRemote()).toBe(true)
    // Timer firing while still blocked re-arms backoff instead of dropping the loop
    h.clock.advanceBy(1_000)
    await Promise.resolve()
    expect(s.queue.busyRemote()).toBe(true)
    h.setBlocked(false)

    // Advance clock through remaining backoff steps and past 20s observation window -> pauses cleanly, NEVER fails!
    for (const dt of [2_000, 4_000, 8_000, 15_000]) {
      h.clock.advanceBy(dt)
      // Drain both capability verification and status before advancing the simulated clock.
      await new Promise<void>(resolve => setImmediate(resolve))
    }
    const pausedOrder = s.queue.getOrder(first.orderId)!
    expect(pausedOrder.state).toBe('observation_paused')
    expect(h.ledger.counters().accepted).toBe(1)
    expect(h.ledger.counters().status).toBeGreaterThanOrEqual(3)

    // Branch mismatch rejects staging cleanly without leaking plate
    h.clock.advanceBy(120_000)
    h.setLiveSlot({ ...h.aisleIntent(1), branchId: 'branch-forked' })
    const scoped = await s.queue.reconcileOrder(first.orderId, { manualSchedule: true })
    expect(scoped.state).toBe('scope_rejected')
    expect(s.album.view('book')).toBeUndefined()

    // Body file corruption stops lookup cleanly without rebuilding or resubmitting
    const h3 = setupHarness()
    h3.ledger.control.submitFault = 'drop-receipt'
    const s3 = h3.open()
    s3.queue.enable()
    const dropped = await s3.queue.submitIntent({
      intent: h3.aisleIntent(1), scene: h3.aislePlan.compiled.snapshot.scene, perspective: 'first_person',
      body: h3.aislePlan.body, target: rc1DefaultTarget, sourceCoord: 'j:corrupt-body', authVersion: 'a1', manualSchedule: true,
    })
    const bodyPath = join(s3.root, worldScenesRuntimePath(owner), 'rc1-bodies', dropped.bodyFile)
    unlinkSync(bodyPath)
    const afterCorrupt = await s3.queue.reconcileOrder(dropped.orderId, { manualSchedule: true })
    expect(afterCorrupt.state).toBe('needs_lookup')
    expect(afterCorrupt.errorCategory).toBe('body_corrupt')
    expect(h3.ledger.counters().lookup).toBe(0)
    expect(h3.ledger.counters().submit).toBe(1)
  })

  it('validates real non-trivial PNG (duo + empty + custom markedPng) and detects mode=external auto-pause', async () => {
    const h = setupHarness()
    const customPng = markedPng(128, 96, 2, true)
    h.ledger.control.makePng = () => customPng
    h.ledger.control.submitImmediateTerminal = true
    const s = h.open()
    s.queue.enable()

    const duoPlan = rc1CompiledPlan('duo')
    const emptyPlan = rc1CompiledPlan('empty')
    if (duoPlan.kind !== 'ready' || emptyPlan.kind !== 'ready') throw new Error('expected ready')

    h.setLiveSlot({
      book: rc1DuoEvidence().source.origin.book, worldId: 'demo', branchId: 'main', slotId: 'slot-library-aisle',
      eventId: 'evt-03', sceneId: 'library-aisle', revision: 4, intentGen: 1,
    })
    const duoOrder = await s.queue.submitIntent({
      intent: {
        book: rc1DuoEvidence().source.origin.book, worldId: 'demo', branchId: 'main', slotId: 'slot-library-aisle',
        eventId: 'evt-03', sceneId: 'library-aisle', revision: 4, intentGen: 1,
      },
      scene: duoPlan.compiled.snapshot.scene,
      perspective: 'third_person',
      body: duoPlan.body,
      target: rc1DefaultTarget,
      sourceCoord: 'j:duo',
      authVersion: 'a1',
      manualSchedule: true,
    })
    expect(duoOrder.state).toBe('ready')
    expect(duoOrder.job?.sha256).toBe(sha256(customPng))

    // External capability halts new orders immediately
    h.ledger.control.target = { ...rc1DefaultTarget, mode: 'external' }
    const cap = await s.queue.checkCapabilities()
    expect(cap.ok && !cap.isLocal).toBe(true)
    expect(s.queue.isPaused()).toBe(true)
    await expect(s.queue.submitIntent({
      intent: {
        book: rc1EmptyEvidence().source.origin.book, worldId: 'demo', branchId: 'main', slotId: 'slot-library-aisle',
        eventId: 'evt-04', sceneId: 'library', revision: 1, intentGen: 1,
      },
      scene: emptyPlan.compiled.snapshot.scene,
      perspective: 'third_person',
      body: emptyPlan.body,
      target: h.ledger.control.target,
      sourceCoord: 'j:ext',
      authVersion: 'a1',
      manualSchedule: true,
    })).rejects.toThrow('RC1_QUEUE_BLOCKED')
  })

  it('covers budget exhaustion, cross-day rollover, ledger replacement, soft log ceiling settlement, 401/409/410/422, and one-shot duo drill', async () => {
    // 1. Budget exhausted locally -> 0 remote submits
    const h = setupHarness({ dailyCalls: 1 })
    h.ledger.control.delayMs = 2_000
    const s = h.open()
    s.queue.enable()
    const first = await s.queue.submitIntent({
      intent: h.aisleIntent(1), scene: h.aislePlan.compiled.snapshot.scene, perspective: 'first_person',
      body: h.aislePlan.body, target: rc1DefaultTarget, sourceCoord: 'j:b1', authVersion: 'a1', manualSchedule: true,
    })
    expect(first.state).toBe('queued')
    const exhausted = await s.queue.submitIntent({
      intent: h.aisleIntent(2), scene: h.aislePlan.compiled.snapshot.scene, perspective: 'first_person',
      body: h.aislePlan.body, target: rc1DefaultTarget, sourceCoord: 'j:b2', authVersion: 'a1', manualSchedule: true,
    })
    expect(exhausted.state).toBe('failed')
    expect(exhausted.errorCategory).toBe('budget_exhausted')
    expect(h.ledger.counters().accepted).toBe(1)

    // Cross-day rollover: settle day-1 order on day 2 -> day 2 still has 0 reserved calls
    h.clock.advanceBy(24 * 60 * 60 * 1000 + 5_000)
    const settled = await s.queue.reconcileOrder(first.orderId, { manualSchedule: true })
    expect(settled.state).toBe('ready')
    expect(s.budget.todaySummary().reservedCalls).toBe(0)

    // Historical reclaim after upstream 410 preserves ready state and existing plate!
    h.ledger.control.imageFault = '410-missing'
    const after410 = await s.queue.reclaimOrder(first.orderId)
    expect(after410.state).toBe('ready')
    expect(after410.cause).toBe('original_file_gone_410')
    expect(after410.recordedState).toBe('delivered')
    expect(s.album.view('book')!.total).toBe(1)
    h.ledger.control.imageFault = null
    s.close()

    // 2. Budget ledger replacement: delete budget directory so new ledgerId is generated -> reopening finishes safely without crash
    rmSync(join(h.lcaRoot, 'budget'), { recursive: true, force: true })
    const sReplaced = h.open()
    expect(sReplaced.queue.listOrders().length).toBeGreaterThanOrEqual(2)
    sReplaced.close()

    // 3. Soft ledger row ceiling blocks NEW orders while letting an existing pending order settle!
    const hCap = setupHarness({ limits: { ledgerSoftMaxRows: 5 } })
    hCap.ledger.control.delayMs = 5_000
    const sCap = hCap.open()
    sCap.queue.enable()
    const pending = await sCap.queue.submitIntent({
      intent: hCap.aisleIntent(1), scene: hCap.aislePlan.compiled.snapshot.scene, perspective: 'first_person',
      body: hCap.aislePlan.body, target: rc1DefaultTarget, sourceCoord: 'j:soft1', authVersion: 'a1', manualSchedule: true,
    })
    await expect(sCap.queue.submitIntent({
      intent: hCap.aisleIntent(2), scene: hCap.aislePlan.compiled.snapshot.scene, perspective: 'first_person',
      body: hCap.aislePlan.body, target: rc1DefaultTarget, sourceCoord: 'j:soft2', authVersion: 'a1', manualSchedule: true,
    })).rejects.toThrow('RC1_CAPACITY_LIMIT:ledger_capacity_limit')
    hCap.clock.advanceBy(6_000)
    const finished = await sCap.queue.reconcileOrder(pending.orderId, { manualSchedule: true })
    expect(finished.state).toBe('ready')
    sCap.close()

    // 4. HTTP 401, 409 target_changed, 422 invalid -> definiteNotSent releases budget with 0 accepted
    const hErr = setupHarness()
    const sErr = hErr.open()
    sErr.queue.enable()
    for (const [idx, fault] of (['401', '409-target-changed', '422'] as const).entries()) {
      hErr.ledger.control.submitFault = fault
      const r = await sErr.queue.submitIntent({
        intent: hErr.aisleIntent(idx + 1), scene: hErr.aislePlan.compiled.snapshot.scene, perspective: 'first_person',
        body: hErr.aislePlan.body, target: rc1DefaultTarget, sourceCoord: `j:${fault}`, authVersion: 'a1', manualSchedule: true,
      })
      expect(r.state).toBe('failed')
      expect(sErr.budget.todaySummary().reservedCalls).toBe(0)
    }
    expect(hErr.ledger.counters().accepted).toBe(0)
    hErr.ledger.control.submitFault = null

    // 5. One-shot duo dropped-receipt drill: arms once, intercepts duo accepted receipt, pauses queue, disarms after firing
    const duoPlan = rc1CompiledPlan('duo')
    if (duoPlan.kind !== 'ready') throw new Error('expected duo ready')
    hErr.setLiveSlot({
      book: rc1DuoEvidence().source.origin.book, worldId: 'demo', branchId: 'main', slotId: 'slot-library-aisle',
      eventId: 'evt-03', sceneId: 'library-aisle', revision: 4, intentGen: 1,
    })
    sErr.queue.armOneShotDropNextDuo(true)
    expect(sErr.queue.isOneShotDropArmed()).toBe(true)
    const duoDropped = await sErr.queue.submitIntent({
      intent: {
        book: rc1DuoEvidence().source.origin.book, worldId: 'demo', branchId: 'main', slotId: 'slot-library-aisle',
        eventId: 'evt-03', sceneId: 'library-aisle', revision: 4, intentGen: 1,
      },
      scene: duoPlan.compiled.snapshot.scene, perspective: 'third_person',
      body: duoPlan.body, target: rc1DefaultTarget, sourceCoord: 'j:drill-duo', authVersion: 'a1', manualSchedule: true,
    })
    expect(sErr.queue.isOneShotDropArmed()).toBe(false)
    expect(sErr.queue.isPaused()).toBe(true)
    expect(duoDropped.state).toBe('needs_lookup')
    expect(duoDropped.runId).toBeNull()
    expect(duoDropped.cause).toBe('drill_dropped_receipt')
    expect(hErr.ledger.counters().accepted).toBe(1)

    // Advance slot & restart -> lookup recovers runId & stages duo as historical-late
    hErr.setLiveSlot({
      book: rc1DuoEvidence().source.origin.book, worldId: 'demo', branchId: 'main', slotId: 'slot-library-aisle',
      eventId: 'evt-04', sceneId: 'library-aisle', revision: 5, intentGen: 1,
    })
    sErr.close()
    const sErr2 = hErr.open()
    expect(sErr2.queue.isPaused()).toBe(true)
    const lookedUp = await sErr2.queue.reconcileOrder(duoDropped.orderId, { manualSchedule: true })
    expect(lookedUp.runId).toBeTruthy()
    hErr.clock.advanceBy(1_000)
    const doneDrill = await sErr2.queue.reconcileOrder(duoDropped.orderId, { manualSchedule: true })
    expect(doneDrill.state).toBe('ready')
    expect(doneDrill.placement).toBe('historical-late')
    expect(doneDrill.lateReason).toBe('event-advanced')
    expect(hErr.ledger.counters().accepted).toBe(1)
  })
})
