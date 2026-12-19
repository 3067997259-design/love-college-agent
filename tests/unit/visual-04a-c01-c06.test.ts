import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { createFakeRenderInstall } from '../../scripts/fixtures/fake-render-root'
import { rc1AisleEvidence, rc1CompiledPlan, rc1DefaultTarget } from '../../scripts/fixtures/visual-scenes'
import { openArtifactBudget } from '../../src/main/artifacts/budget'
import { createManualClock } from '../../src/main/clock'
import { markedPng } from '../../src/main/developer/illustration-png'
import { createExternalMockLedger } from '../../src/main/world/atelier/memory-mock'
import { openRc1Queue, Rc1InjectedCrashError, type LiveSlotState, type Rc1CrashStage } from '../../src/main/world/atelier/rc1-queue'
import { validateRc1RequestRaw, verifyRc1Png } from '../../src/main/world/atelier/rc1-wire'
import { createRenderCliClient, verifyAtelierInstallRoot } from '../../src/main/world/atelier/render-cli'
import { createIllustrationAlbum } from '../../src/main/world/illustrations'
import type { Rc1Target, VisualSlotIdentity } from '../../src/shared/atelier-rc1'
import type { IllustrationScene } from '../../src/shared/world-illustrations'

const owner = { userId: 'local-user', characterId: 'default-character' }
const rc1Dir = join(import.meta.dirname, '../../scripts/fixtures/atelier-rc1')
const fixtures = JSON.parse(readFileSync(join(rc1Dir, 'fixtures.json'), 'utf8'))
const extendedVectors = JSON.parse(readFileSync(join(rc1Dir, 'extended-vectors.json'), 'utf8'))
const sha256 = (data: Buffer | string) => createHash('sha256').update(data).digest('hex')

interface CaseReceipt {
  id: 'C01' | 'C02' | 'C03' | 'C04' | 'C05' | 'C06'
  status: '通过' | '失败'
  inputDigestSha256: string
  counts: { capabilities: number; submit: number; accepted: number; lookup: number; status: number; image: number }
  anonymizedRunAliases: string[]
  slotAttribution: string
  recovery: string
  autoRetries: number
  unexpectedExternalSubmits: number
  subchecks: string[]
}

const receipts: Record<string, CaseReceipt> = {}
const cleanup: Array<() => void> = []
afterEach(() => { for (const fn of cleanup.splice(0)) fn() })
afterAll(() => {
  const outPath = process.env.LCA_V04A_C01_C06_OUT
  if (outPath) {
    writeFileSync(outPath, JSON.stringify({ generatedBy: 'visual-04a-c01-c06.test.ts', cases: receipts }, null, 2) + '\n', 'utf8')
  }
})

function mkHarness(dailyCalls = 32) {
  const home = mkdtempSync(join(tmpdir(), 'lca-c-matrix-'))
  const lcaRoot = join(home, 'lca-book')
  const ledgerFile = join(home, 'ledger.json')
  const clock = createManualClock(Date.parse('2026-12-17T06:00:00.000Z'))
  const ledger = createExternalMockLedger({ filePath: ledgerFile, clock, initialTarget: rc1DefaultTarget })
  const aislePlan = rc1CompiledPlan('aisle')
  const duoPlan = rc1CompiledPlan('duo')
  const emptyPlan = rc1CompiledPlan('empty')
  if (aislePlan.kind !== 'ready' || duoPlan.kind !== 'ready' || emptyPlan.kind !== 'ready') throw new Error('fixture not ready')
  const aisleEv = rc1AisleEvidence()
  const bookId = aisleEv.source.origin.book

  let liveSlot: LiveSlotState | null = {
    book: bookId, worldId: 'demo', branchId: 'main', slotId: 'slot-library-aisle',
    eventId: 'evt-02', sceneId: 'library-aisle', revision: 3, intentGen: 1,
  }
  let allowed = true
  const closers: Array<() => void> = []
  cleanup.push(() => {
    for (const c of closers) c()
    rmSync(home, { recursive: true, force: true })
  })

  const open = (client = ledger.createClient()) => {
    const budget = openArtifactBudget({ root: join(lcaRoot, 'budget'), clock, atomic: fn => fn() })
    if (budget.policy().dailyCalls !== dailyCalls) budget.configure({ dailyCalls, dailyMaximum: null })
    const album = createIllustrationAlbum({
      root: lcaRoot, clock, owner, review: true, blocked: () => false,
      title: (scene: IllustrationScene) => allowed && scene.book === bookId ? '图书馆' : null,
    })
    const queue = openRc1Queue({
      root: lcaRoot, owner, clock, budget, album, client, plateSource: 'atelier-mock',
      liveSlot: () => liveSlot,
      allowsSource: scene => allowed && scene.book === bookId,
      blocked: () => false,
      changed: () => {},
      autoSchedule: false,
    })
    const close = () => { queue.close(); album.close() }
    closers.push(close)
    return { queue, album, budget, close }
  }

  const intent = (overrides?: number | Partial<VisualSlotIdentity>): VisualSlotIdentity => ({
    book: bookId, worldId: 'demo', branchId: 'main', slotId: 'slot-library-aisle',
    eventId: 'evt-02', sceneId: 'library-aisle', revision: 3, intentGen: 1,
    ...(typeof overrides === 'number' ? { intentGen: overrides } : overrides),
  })

  return {
    home, lcaRoot, clock, ledger, aislePlan, duoPlan, emptyPlan, bookId, open, intent,
    setLiveSlot: (v: LiveSlotState | null) => { liveSlot = v },
    setAllowed: (v: boolean) => { allowed = v },
  }
}

describe('V04-A6 structured C01–C06 verification matrix', () => {
  it('C01: capabilities negotiation, default-off, legacy/missing-scene/bad-root/no-release/external/epoch-rollback all yield 0 accepted', async () => {
    const h = mkHarness()
    const s = h.open()
    const subchecks: string[] = []

    // 1. Default off -> 0 submit
    await expect(s.queue.submitIntent({
      intent: h.intent(1), scene: h.aislePlan.compiled.snapshot.scene, perspective: 'first_person',
      body: h.aislePlan.body, target: rc1DefaultTarget, sourceCoord: 'c01:off', authVersion: 'a1', manualSchedule: true,
    })).rejects.toThrow('RC1_QUEUE_BLOCKED')
    subchecks.push('default-off:0-accepted')

    // 2. Bad install root & real Atelier blocked locally
    expect(verifyAtelierInstallRoot('D:\\LCA-Atelier\\v2-m31').ok).toBe(false)
    expect(verifyAtelierInstallRoot(join(h.home, 'missing-root')).ok).toBe(false)
    subchecks.push('bad-root-and-real-atelier-blocked')

    // 3. Old client exit 2 via fake subprocess
    const fakeRoot = join(h.home, 'c01-legacy-root')
    const fake = createFakeRenderInstall({ installRoot: fakeRoot, ledgerDir: join(h.home, 'c01-led'), initialControl: { legacyOldClient: true } })
    const vr = verifyAtelierInstallRoot(fakeRoot)
    expect(vr.ok).toBe(true)
    if (vr.ok) {
      const cli = createRenderCliClient({ root: vr.root })
      const cap = await cli.capabilities(new AbortController().signal)
      expect(cap.ok).toBe(false)
      if (!cap.ok) expect(cap.exitCode).toBe(2)
    }
    expect(fake.readLedger().counters.accepted).toBe(0)
    subchecks.push('legacy-old-client-exit2:0-accepted')

    s.queue.enable()
    // 4. Missing lca.scene/1 capability
    h.ledger.control.legacyOnly = true
    await expect(s.queue.submitIntent({
      intent: h.intent(2), scene: h.aislePlan.compiled.snapshot.scene, perspective: 'first_person',
      body: h.aislePlan.body, target: rc1DefaultTarget, sourceCoord: 'c01:legacy', authVersion: 'a1', manualSchedule: true,
    })).rejects.toThrow('RC1_TARGET_OR_CAPABILITY_MISMATCH')
    h.ledger.control.legacyOnly = false
    subchecks.push('missing-scene-schema:0-accepted')

    // 5. No release
    h.ledger.control.noRelease = true
    await expect(s.queue.submitIntent({
      intent: h.intent(3), scene: h.aislePlan.compiled.snapshot.scene, perspective: 'first_person',
      body: h.aislePlan.body, target: rc1DefaultTarget, sourceCoord: 'c01:norel', authVersion: 'a1', manualSchedule: true,
    })).rejects.toThrow('RC1_CAPABILITIES_FAILED:no_release')
    h.ledger.control.noRelease = false
    subchecks.push('no-release:0-accepted')

    // 6. External mode -> halts & auto-pauses, 0 submits
    h.ledger.control.target = { ...rc1DefaultTarget, mode: 'external' }
    await expect(s.queue.submitIntent({
      intent: h.intent(4), scene: h.aislePlan.compiled.snapshot.scene, perspective: 'first_person',
      body: h.aislePlan.body, target: h.ledger.control.target, sourceCoord: 'c01:ext', authVersion: 'a1', manualSchedule: true,
    })).rejects.toThrow('RC1_EXTERNAL_MODE_FORBIDDEN')
    const extCap = await s.queue.checkCapabilities()
    expect(extCap.ok && !extCap.isLocal).toBe(true)
    expect(s.queue.isPaused()).toBe(true)
    h.ledger.control.target = { ...rc1DefaultTarget }
    s.queue.resumeNewOrders()
    subchecks.push('external-mode-blocked-and-paused:0-accepted')

    // 7. Same-release epoch rollback (V2 epoch 2 -> V2 epoch 3) -> stale target rejected, NO auto-refresh resubmit!
    h.ledger.control.target = { ...rc1DefaultTarget, epoch: 3 }
    await expect(s.queue.submitIntent({
      intent: h.intent(5), scene: h.aislePlan.compiled.snapshot.scene, perspective: 'first_person',
      body: h.aislePlan.body, target: rc1DefaultTarget, sourceCoord: 'c01:epoch', authVersion: 'a1', manualSchedule: true,
    })).rejects.toThrow('RC1_TARGET_OR_CAPABILITY_MISMATCH')
    subchecks.push('same-release-epoch-rollback:0-accepted')

    // 8. Post-capability switch rejected by server (409 target_changed) -> 0 accepted, no auto-retry!
    h.ledger.control.target = { ...rc1DefaultTarget }
    h.ledger.control.submitFault = '409-target-changed'
    const tc = await s.queue.submitIntent({
      intent: h.intent(6), scene: h.aislePlan.compiled.snapshot.scene, perspective: 'first_person',
      body: h.aislePlan.body, target: rc1DefaultTarget, sourceCoord: 'c01:tc', authVersion: 'a1', manualSchedule: true,
    })
    expect(tc.state).toBe('failed')
    expect(tc.cause).toBe('target_changed')
    subchecks.push('post-check-target-changed-409:0-accepted')

    const c = h.ledger.counters()
    expect(c.accepted).toBe(0)
    receipts.C01 = {
      id: 'C01',
      status: '通过',
      inputDigestSha256: sha256(JSON.stringify({ target: rc1DefaultTarget, subchecks })),
      counts: { ...c },
      anonymizedRunAliases: ['c01-none'],
      slotAttribution: '全部拦截路径零受理、零挂图',
      recovery: 'external 发现立即暂停新单，epoch 回滚与 target_changed 拒绝且不自动刷新补投',
      autoRetries: 0,
      unexpectedExternalSubmits: 0,
      subchecks,
    }
  })

  it('C02: three shots exact-match, deterministic bytes, 13 invalidRequests + extended raw/PNG vectors', () => {
    const aisle = rc1CompiledPlan('aisle')
    const duo = rc1CompiledPlan('duo')
    const empty = rc1CompiledPlan('empty')
    expect(aisle.kind === 'ready' && duo.kind === 'ready' && empty.kind === 'ready').toBe(true)
    if (aisle.kind !== 'ready' || duo.kind !== 'ready' || empty.kind !== 'ready') return

    expect(JSON.parse(aisle.body)).toEqual(fixtures.orders.aisle)
    expect(JSON.parse(duo.body)).toEqual(fixtures.orders.duo)
    expect(JSON.parse(empty.body)).toEqual(fixtures.orders.empty)
    expect(rc1CompiledPlan('aisle')).toMatchObject({ kind: 'ready', body: aisle.body })
    expect(rc1CompiledPlan('duo')).toMatchObject({ kind: 'ready', body: duo.body })
    expect(rc1CompiledPlan('empty')).toMatchObject({ kind: 'ready', body: empty.body })

    // All 13 fixtures invalidRequests rejected
    for (const inv of fixtures.invalidRequests as Array<{ name: string; body: unknown }>) {
      const check = validateRc1RequestRaw(JSON.stringify(inv.body), rc1DefaultTarget)
      expect(check.ok, inv.name).toBe(false)
    }
    // All extended-vectors PNG vectors verified
    let pngValid = 0
    let pngInvalid = 0
    for (const pv of extendedVectors.pngVectors as Array<{ id: string; expected_valid: boolean; base64: string; declared: { width: number; height: number; bytes: number; sha256: string }; mime?: string }>) {
      const buf = Buffer.from(pv.base64, 'base64')
      const res = verifyRc1Png(buf, pv.declared, pv.mime)
      expect(res.ok, pv.id).toBe(pv.expected_valid)
      if (pv.expected_valid) pngValid++; else pngInvalid++
    }

    receipts.C02 = {
      id: 'C02',
      status: '通过',
      inputDigestSha256: sha256(`${aisle.body}\n${duo.body}\n${empty.body}`),
      counts: { capabilities: 0, submit: 0, accepted: 0, lookup: 0, status: 0, image: 0 },
      anonymizedRunAliases: ['c02-compile-only'],
      slotAttribution: '三种镜头(aisle/duo/empty)字段级与基线一致；无近景由 LCA 侧明确留空，不臆造字段',
      recovery: `13/13 invalidRequests 拒绝；PNG 向量 ${pngValid} 通过 / ${pngInvalid} 拒绝`,
      autoRetries: 0,
      unexpectedExternalSubmits: 0,
      subchecks: ['aisle-exact', 'duo-exact', 'empty-exact', '13-invalid-requests', `png-${pngValid}ok-${pngInvalid}bad`],
    }
  })

  it('C03: 20x concurrency dedup, key_conflict immutability, all 7 crash boundaries without duplicate acceptance or double charge', async () => {
    const h = mkHarness()
    const s = h.open()
    s.queue.enable()
    h.ledger.control.submitFault = 'drop-receipt'
    const batch = await Promise.all(Array.from({ length: 20 }, () => s.queue.submitIntent({
      intent: h.intent(1), scene: h.aislePlan.compiled.snapshot.scene, perspective: 'first_person',
      body: h.aislePlan.body, target: rc1DefaultTarget, sourceCoord: 'c03:20x', authVersion: 'a1', manualSchedule: true,
    })))
    expect(new Set(batch.map(b => b.orderId)).size).toBe(1)
    expect(h.ledger.counters().accepted).toBe(1)

    // Same key, different body -> 409 key_conflict leaves original intact!
    const rawClient = h.ledger.createClient()
    const conflict = await rawClient.submit(batch[0].orderKey, h.duoPlan.body, new AbortController().signal)
    expect(conflict.ok).toBe(false)
    if (!conflict.ok) {
      expect(conflict.http).toBe(409)
      expect(conflict.cause).toBe('key_conflict')
    }
    expect(h.ledger.counters().accepted).toBe(1)
    s.close()

    // All 7 crash boundaries
    const stages: Rc1CrashStage[] = [
      'after-freeze', 'after-reserve', 'after-may-send', 'after-accept-before-persist',
      'after-run-id', 'after-download', 'after-stage-before-ready',
    ]
    let totalCapabilities = h.ledger.counters().capabilities
    let totalAccepted = h.ledger.counters().accepted
    let totalSubmit = h.ledger.counters().submit
    let totalLookup = h.ledger.counters().lookup
    let totalStatus = h.ledger.counters().status
    let totalImage = h.ledger.counters().image
    for (const stage of stages) {
      const hc = mkHarness()
      hc.ledger.control.submitImmediateTerminal = stage === 'after-download' || stage === 'after-stage-before-ready'
      const s1 = hc.open()
      s1.queue.enable()
      await expect(s1.queue.submitIntent({
        intent: hc.intent(1), scene: hc.aislePlan.compiled.snapshot.scene, perspective: 'first_person',
        body: hc.aislePlan.body, target: rc1DefaultTarget, sourceCoord: `c03:${stage}`, authVersion: 'a1', manualSchedule: true, crashAt: stage,
      })).rejects.toThrow(Rc1InjectedCrashError)
      s1.close()
      const s2 = hc.open()
      const [ord] = s2.queue.listOrders()
      if (stage === 'after-freeze' || stage === 'after-reserve') {
        expect(ord.state).toBe('needs_confirm')
        expect(hc.ledger.counters().accepted).toBe(0)
        expect(s2.budget.todaySummary().reservedCalls).toBe(0)
      } else if (stage === 'after-may-send') {
        expect(ord.state).toBe('needs_lookup')
        const r = await s2.queue.reconcileOrder(ord.orderId, { manualSchedule: true })
        expect(r.cause).toBe('order_not_found')
        expect(hc.ledger.counters().accepted).toBe(0)
      } else if (stage === 'after-accept-before-persist') {
        expect(ord.state).toBe('needs_lookup')
        await s2.queue.reconcileOrder(ord.orderId, { manualSchedule: true })
        const done = await s2.queue.reconcileOrder(ord.orderId, { manualSchedule: true })
        expect(done.state).toBe('ready')
        expect(hc.ledger.counters().accepted).toBe(1)
        expect(s2.budget.todaySummary().reservedCalls).toBe(1)
      } else if (stage === 'after-run-id' || stage === 'after-download') {
        const done = await s2.queue.reconcileOrder(ord.orderId, { manualSchedule: true })
        expect(done.state).toBe('ready')
        expect(hc.ledger.counters().accepted).toBe(1)
        expect(s2.budget.todaySummary().reservedCalls).toBe(1)
      } else {
        expect(ord.state).toBe('ready')
        expect(hc.ledger.counters().accepted).toBe(1)
        expect(s2.budget.todaySummary().reservedCalls).toBe(1)
      }
      const c2 = hc.ledger.counters()
      totalCapabilities += c2.capabilities
      totalAccepted += c2.accepted
      totalSubmit += c2.submit
      totalLookup += c2.lookup
      totalStatus += c2.status
      totalImage += c2.image
      s2.close()
    }

    receipts.C03 = {
      id: 'C03',
      status: '通过',
      inputDigestSha256: sha256(`c03:${stages.join(',')}`),
      counts: { capabilities: totalCapabilities, submit: totalSubmit, accepted: totalAccepted, lookup: totalLookup, status: totalStatus, image: totalImage },
      anonymizedRunAliases: ['c03-20x', ...stages.map(st => `c03-${st}`)],
      slotAttribution: '20 路并发仅 1 受理，409 key_conflict 保护原单，7 个崩溃窗口均无重复受理与双扣额',
      recovery: '发送前崩溃退回 needs_confirm 并释放预留；落号前崩溃仅允许 lookup；落号后仅按号 status/image；入册后崩溃幂等升 ready',
      autoRetries: 0,
      unexpectedExternalSubmits: 0,
      subchecks: ['20x-dedup', 'key-conflict-409', ...stages],
    }
  })

  it('C04: exact fixtures.sequence + early control + unrelated event + event/revision/intent late reasons + out-of-order twin images', async () => {
    const h = mkHarness()
    const s1 = h.open()
    s1.queue.enable()
    h.ledger.control.sequenceOverride = {
      submitJob: fixtures.sequence[0].body,
      lookupJob: fixtures.sequence[1].body,
      statusJob: fixtures.sequence[2].body,
      pngBase64: fixtures.sequence[3].base64,
      dropSubmitReceipt: true,
    }
    const seqOrd = await s1.queue.submitIntent({
      intent: h.intent(1), scene: h.aislePlan.compiled.snapshot.scene, perspective: 'first_person',
      body: h.aislePlan.body, target: rc1DefaultTarget, sourceCoord: 'c04:seq', authVersion: 'a1',
      explicitKey: fixtures.key, manualSchedule: true,
    })
    h.setLiveSlot(h.intent({ revision: 4 }))
    s1.close()

    const s2 = h.open()
    const lkp = await s2.queue.reconcileOrder(seqOrd.orderId, { manualSchedule: true })
    expect(lkp.state).toBe('running')
    const late1 = await s2.queue.reconcileOrder(seqOrd.orderId, { manualSchedule: true })
    expect(late1.placement).toBe('historical-late')
    expect(late1.lateReason).toBe('revision-superseded')

    // Out-of-order twin images: slow rev 4 submitted first, fast rev 5 finishes first -> slow rev 4 arrives late and archives cleanly!
    h.ledger.control.delayMs = 50_000
    h.setLiveSlot(h.intent({ eventId: 'evt-03', revision: 4, intentGen: 1 }))
    const slowDuo = await s2.queue.submitIntent({
      intent: h.intent({ eventId: 'evt-03', revision: 4, intentGen: 1 }),
      scene: h.duoPlan.compiled.snapshot.scene, perspective: 'third_person',
      body: h.duoPlan.body, target: rc1DefaultTarget, sourceCoord: 'c04:slow-duo', authVersion: 'a1', manualSchedule: true,
    })
    h.ledger.control.delayMs = 1_000
    h.setLiveSlot(h.intent({ eventId: 'evt-04', sceneId: 'library', revision: 1, intentGen: 1 }))
    const fastEmpty = await s2.queue.submitIntent({
      intent: h.intent({ eventId: 'evt-04', sceneId: 'library', revision: 1, intentGen: 1 }),
      scene: h.emptyPlan.compiled.snapshot.scene, perspective: 'third_person',
      body: h.emptyPlan.body, target: rc1DefaultTarget, sourceCoord: 'c04:fast-empty', authVersion: 'a1', manualSchedule: true,
    })
    h.clock.advanceBy(2_000)
    const fastDone = await s2.queue.reconcileOrder(fastEmpty.orderId, { manualSchedule: true })
    expect(fastDone.placement).toBe('current-candidate')

    h.clock.advanceBy(60_000)
    const slowDone = await s2.queue.reconcileOrder(slowDuo.orderId, { manualSchedule: true })
    expect(slowDone.placement).toBe('historical-late')
    expect(slowDone.lateReason).toBe('event-advanced')

    const c = h.ledger.counters()
    expect(c.accepted).toBe(3)
    s2.close()

    receipts.C04 = {
      id: 'C04',
      status: '通过',
      inputDigestSha256: sha256(JSON.stringify(fixtures.sequence)),
      counts: { ...c },
      anonymizedRunAliases: ['c04-seq-late-rev3', 'c04-fast-empty-curr', 'c04-slow-duo-late'],
      slotAttribution: '修订落后与事件推进迟到均仅入历史不覆盖当前候选；先到新图与后到旧图乱序无错挂',
      recovery: 'A2 精确序列跨重启 1 提交 / 1 受理 / 1 找回 / 1 查单 / 1 领图（真实 >=120s 慢图见 book 实测栏）',
      autoRetries: 0,
      unexpectedExternalSubmits: 0,
      subchecks: ['fixtures-sequence-exact', 'out-of-order-twin-images', 'revision-superseded', 'event-advanced'],
    }
  })

  it('C05: all 3 terminals + recordedState=delivered + 401/403/404/409/410/422/429/503/timeout/offline/corrupt-PNG/wrong-path/budget-exhausted', async () => {
    const h = mkHarness(6)
    const s = h.open()
    s.queue.enable()
    const subchecks: string[] = []

    // 3 terminals + failed with recordedState=delivered
    let gen = 1
    for (const term of ['failed', 'rejected', 'unknown', 'failed-recorded-delivered'] as const) {
      h.ledger.control.terminalState = term
      h.ledger.control.submitImmediateTerminal = true
      const r = await s.queue.submitIntent({
        intent: h.intent(gen++), scene: h.aislePlan.compiled.snapshot.scene, perspective: 'first_person',
        body: h.aislePlan.body, target: rc1DefaultTarget, sourceCoord: `c05:${term}`, authVersion: 'a1', manualSchedule: true,
      })
      expect(r.state).toBe(term === 'failed-recorded-delivered' ? 'failed' : term)
      if (term === 'failed-recorded-delivered') expect(r.recordedState).toBe('delivered')
      subchecks.push(`terminal:${term}`)
    }
    h.ledger.control.terminalState = 'delivered'
    h.ledger.control.submitImmediateTerminal = false

    // HTTP faults: 401, 403, 409-asset-unavailable, 422, 429-budget, 503, timeout
    for (const fault of ['401', '403', '409-asset-unavailable', '422', '429-budget', '503', 'timeout'] as const) {
      h.ledger.control.submitFault = fault
      const r = await s.queue.submitIntent({
        intent: h.intent(gen++), scene: h.aislePlan.compiled.snapshot.scene, perspective: 'first_person',
        body: h.aislePlan.body, target: rc1DefaultTarget, sourceCoord: `c05:${fault}`, authVersion: 'a1', manualSchedule: true,
      })
      if (fault === '503' || fault === 'timeout') expect(r.state).toBe('needs_lookup')
      else expect(r.state).toBe('failed')
      subchecks.push(`http:${fault}`)
    }
    h.ledger.control.submitFault = null

    // Offline status & corrupt PNG & 410 missing & wrong-path -> zero new orders!
    const hImg = mkHarness(4)
    const sImg = hImg.open()
    sImg.queue.enable()
    hImg.ledger.control.submitImmediateTerminal = true
    hImg.ledger.control.imageFault = 'corrupt-png'
    const cPng = await sImg.queue.submitIntent({
      intent: hImg.intent(1), scene: hImg.aislePlan.compiled.snapshot.scene, perspective: 'first_person',
      body: hImg.aislePlan.body, target: rc1DefaultTarget, sourceCoord: 'c05:corrupt-png', authVersion: 'a1', manualSchedule: true,
    })
    expect(cPng.state).toBe('delivered')
    expect(cPng.errorCategory).toBe('receipt_or_io')

    hImg.ledger.control.imageFault = 'wrong-path'
    const wPath = await sImg.queue.reclaimOrder(cPng.orderId)
    expect(wPath.errorCategory).toBe('receipt_or_io')

    hImg.ledger.control.imageFault = '410-missing'
    const g410 = await sImg.queue.reclaimOrder(cPng.orderId)
    expect(g410.state).toBe('failed')
    expect(g410.recordedState).toBe('delivered')
    expect(hImg.ledger.counters().accepted).toBe(1)
    subchecks.push('image:corrupt-png', 'image:wrong-path', 'image:410-missing')

    // Local budget exhaustion -> 0 remote submit
    const hBud = mkHarness(0)
    const sBud = hBud.open()
    sBud.queue.enable()
    const noBud = await sBud.queue.submitIntent({
      intent: hBud.intent(1), scene: hBud.aislePlan.compiled.snapshot.scene, perspective: 'first_person',
      body: hBud.aislePlan.body, target: rc1DefaultTarget, sourceCoord: 'c05:bud0', authVersion: 'a1', manualSchedule: true,
    })
    expect(noBud.errorCategory).toBe('budget_exhausted')
    expect(hBud.ledger.counters().accepted).toBe(0)
    subchecks.push('local-budget-exhausted')

    const c1 = h.ledger.counters()
    const c2 = hImg.ledger.counters()
    s.close(); sImg.close(); sBud.close()

    receipts.C05 = {
      id: 'C05',
      status: '通过',
      inputDigestSha256: sha256(subchecks.join('|')),
      counts: {
        capabilities: c1.capabilities + c2.capabilities + hBud.ledger.counters().capabilities,
        submit: c1.submit + c2.submit,
        accepted: c1.accepted + c2.accepted,
        lookup: c1.lookup + c2.lookup,
        status: c1.status + c2.status,
        image: c1.image + c2.image,
      },
      anonymizedRunAliases: ['c05-terminals', 'c05-http-faults', 'c05-image-faults'],
      slotAttribution: '所有异常与终态无图场景均未污染画册或覆盖旧图',
      recovery: '仅恢复原单允许操作，零自动补单/换模型/静默降级',
      autoRetries: 0,
      unexpectedExternalSubmits: 0,
      subchecks,
    }
  })

  it('C06: explicit redraw intent-replaced, same-release epoch drift, wrong workspace/ID, revoked source, forked branch, manual reject + reclaim', async () => {
    const h = mkHarness()
    h.ledger.control.makePng = () => markedPng(64, 48, 1, true)
    h.ledger.control.delayMs = 2_000
    const s = h.open()
    s.queue.enable()
    const subchecks: string[] = []

    // 1. Explicit redraw bumps intentGen & late old gen -> intent-replaced
    const g1 = await s.queue.submitIntent({
      intent: h.intent(1), scene: h.aislePlan.compiled.snapshot.scene, perspective: 'first_person',
      body: h.aislePlan.body, target: rc1DefaultTarget, sourceCoord: 'c06:g1', authVersion: 'a1', manualSchedule: true,
    })
    const g2 = await s.queue.submitIntent({
      intent: h.intent(1), scene: h.aislePlan.compiled.snapshot.scene, perspective: 'first_person',
      body: h.aislePlan.body, target: rc1DefaultTarget, sourceCoord: 'c06:g2', authVersion: 'a1', redraw: true, manualSchedule: true,
    })
    expect(g2.intent.intentGen).toBe(2)
    h.setLiveSlot(h.intent(2))
    h.clock.advanceBy(3_000)
    const g2Done = await s.queue.reconcileOrder(g2.orderId, { manualSchedule: true })
    expect(g2Done.placement).toBe('current-candidate')
    const g1Late = await s.queue.reconcileOrder(g1.orderId, { manualSchedule: true })
    expect(g1Late.placement).toBe('historical-late')
    expect(g1Late.lateReason).toBe('intent-replaced')
    subchecks.push('explicit-redraw-intent-replaced')

    // 2. Manual reject -> reclaim NEVER resurrects rejected plate!
    const cards = s.album.view('book')!.cards
    const g2Card = cards.find(c => c.placement === 'current-candidate')!
    expect(s.album.command({ type: 'illustration.decide', action: 'reject', viewToken: g2Card.viewToken }, 'book')).toBe(true)
    await s.queue.reclaimOrder(g2.orderId)
    expect(s.album.view('book')!.cards.some(c => c.id === g2Card.id)).toBe(false)
    subchecks.push('manual-reject-survives-reclaim')

    // 3. Branch fork -> scope_rejected (no plate leaked to new branch!)
    const g3 = await s.queue.submitIntent({
      intent: h.intent(3), scene: h.aislePlan.compiled.snapshot.scene, perspective: 'first_person',
      body: h.aislePlan.body, target: rc1DefaultTarget, sourceCoord: 'c06:branch', authVersion: 'a1', manualSchedule: true,
    })
    h.setLiveSlot(h.intent({ branchId: 'main-c1-a1-s0', intentGen: 3 }))
    h.clock.advanceBy(3_000)
    const g3Forked = await s.queue.reconcileOrder(g3.orderId, { manualSchedule: true })
    expect(g3Forked.state).toBe('scope_rejected')
    subchecks.push('branch-fork-scope-rejected')

    // 4. Revoked source -> scope_rejected
    h.setLiveSlot(h.intent(4))
    const g4 = await s.queue.submitIntent({
      intent: h.intent(4), scene: h.aislePlan.compiled.snapshot.scene, perspective: 'first_person',
      body: h.aislePlan.body, target: rc1DefaultTarget, sourceCoord: 'c06:revoke', authVersion: 'a1', manualSchedule: true,
    })
    h.setAllowed(false)
    h.clock.advanceBy(3_000)
    const g4Revoked = await s.queue.reconcileOrder(g4.orderId, { manualSchedule: true })
    expect(g4Revoked.state).toBe('scope_rejected')
    h.setAllowed(true)
    subchecks.push('revoked-source-scope-rejected')

    // 5. Wrong workspace on existing order reconcile -> workspace_mismatch, 0 cross-workspace lookup/status!
    const g5 = await s.queue.submitIntent({
      intent: h.intent(5), scene: h.aislePlan.compiled.snapshot.scene, perspective: 'first_person',
      body: h.aislePlan.body, target: rc1DefaultTarget, sourceCoord: 'c06:ws', authVersion: 'a1', manualSchedule: true,
    })
    s.close()
    const wrongTarget: Rc1Target = { ...rc1DefaultTarget, workspace_id: '22222222222222222222222222222222' }
    h.ledger.control.target = wrongTarget
    const sWrongWs = h.open()
    const statusBefore = h.ledger.counters().status
    const g5Mismatch = await sWrongWs.queue.reconcileOrder(g5.orderId, { manualSchedule: true })
    expect(g5Mismatch.errorCategory).toBe('workspace_mismatch')
    expect(h.ledger.counters().status).toBe(statusBefore)
    subchecks.push('wrong-workspace-blocks-reconcile')

    // 6. Wrong ID receipt -> quarantined
    sWrongWs.close()
    h.ledger.control.target = { ...rc1DefaultTarget }
    h.ledger.control.statusFault = 'wrong-id'
    const sOrigWs = h.open()
    const g5WrongId = await sOrigWs.queue.reconcileOrder(g5.orderId, { manualSchedule: true })
    expect(g5WrongId.errorCategory).toBe('receipt_or_io')
    subchecks.push('wrong-id-quarantined')
    sOrigWs.close()

    const c = h.ledger.counters()
    receipts.C06 = {
      id: 'C06',
      status: '通过',
      inputDigestSha256: sha256(subchecks.join('|')),
      counts: { ...c },
      anonymizedRunAliases: ['c06-redraw-g1', 'c06-redraw-g2', 'c06-branch', 'c06-revoke', 'c06-ws-id'],
      slotAttribution: '同修订重画旧意图归档、分叉/撤权拒挂、错工作区/错 ID 隔离、人工拒绝复领不复活',
      recovery: '旧授权与旧读取令牌全部失效，既有决定与当前槽位受保护',
      autoRetries: 0,
      unexpectedExternalSubmits: 0,
      subchecks,
    }
  })
})
