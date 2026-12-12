import { randomUUID } from 'node:crypto'
import { appendFileSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { extensionPortsRuntimePath } from '../../src/main/extensions/history'
import { createManualClock } from '../../src/main/clock'
import { createExtensionPorts, type ExtensionCallContext, type ExtensionPorts } from '../../src/main/extensions/ports'
import { extensionDigest } from '../../dsh/lca-bridge/v2-files.js'
import type { ExtensionError, ExtensionLease } from '../../src/shared/extension-contract'
import { extensionHostRequestSchema, extensionPortRequestSchema, type ExtensionDecision, type ExtensionFocusLink, type ExtensionHostReply, type ExtensionHostRequest, type ExtensionPortRequest, type ExtensionScheduleItem, type ExtensionScheduleSnapshot } from '../../src/shared/extension-ports'

const running: ExtensionPorts[] = []
afterEach(() => { for (const ports of running.splice(0)) ports.close() })
const drain = async () => { for (let i = 0; i < 15; i++) await Promise.resolve() }
function fixture(root = mkdtempSync(join(tmpdir(), 'lca-extension-interactions-')), generation = 1, bindingId = 'binding') {
  const clock = createManualClock(1000), scope = { owner: { userId: 'u', characterId: 'c', profileId: 'p', dataRootId: 'root' }, projectId: null, worldId: null }
  let live = true, blocked = false, conversation = { sessionId: 'session', revision: 'initial', turnId: 'idle' }
  const lease: ExtensionLease = { id: 'lease' + generation, bindingId, instance: { pluginId: 'acme.fixture', instanceId: 'instance', generation }, scope, phase: 'active', capabilities: ['decisions.publish', 'decisions.resolve', 'schedules.publish', 'service.read', 'originals.provide'], authorities: ['external-observation'], issuedAtMs: 0, expiresAtMs: 100000 }
  const auth: ExtensionCallContext = { lease, current: () => live }
  const source = { bindingId, id: 'source', version: 1, sha256: 'a'.repeat(64) }
  const decision = (version = 1): ExtensionDecision => {
    const value = { id: 'choice', version, source, title: '确认安排', summary: '把安排加入本周计划。', options: [{ key: 'yes', label: '接受', effect: '写入一项安排。' }, { key: 'no', label: '拒绝', effect: '保留原安排。' }], expectedVersions: [{ id: 'task', version }], expiresAtMs: 90000 }
    return { ...value, optionsHash: extensionDigest(value) }
  }
  const item: ExtensionScheduleItem = { id: 'block', version: 1, source, title: '完整日程标题'.repeat(150), kind: 'block', state: 'confirmed', time: { kind: 'interval', startsAtMs: 1000, endsAtMs: 90000, timeZone: 'Asia/Shanghai' }, location: null, replaces: null, planId: 'plan', blockId: 'block' }
  const schedule = (overrides: Partial<ExtensionScheduleSnapshot> = {}): ExtensionScheduleSnapshot => ({ cursor: 'c1', asOfMs: 1000, sourceHealth: 'ready', window: { startsAtMs: 0, endsAtMs: 100000 }, previousCursor: null, complete: true, items: [item], tombstones: [], ...overrides })
  const reply = (input: ExtensionHostRequest): ExtensionHostReply => ({ kind: 'operation', operation: { operationId: input.method === 'operations.reconcile' ? input.payload.operationId : input.operationId, requestHash: input.method === 'operations.reconcile' ? input.payload.requestHash : input.requestHash, bindingId, outcome: 'committed', effect: 'confirmed', error: null, atMs: clock.nowMs(), externalReceiptId: 'external-receipt', versions: [{ id: 'task', version: 2 }] } })
  const request = vi.fn<(input: ExtensionHostRequest) => Promise<ExtensionHostReply>>(async input => reply(extensionHostRequestSchema.parse(input))), focus = vi.fn<(link: ExtensionFocusLink) => ExtensionError | undefined>(() => undefined), retireFocus = vi.fn()
  const ports = createExtensionPorts({ dataDir: root, clock, scope: () => scope, conversation: () => conversation, quiet: () => true, blocked: () => blocked, deliveryBusy: () => false, safeText: x => x,
    request, changed: () => {}, deliver: async () => false, cancelDelivery: () => {}, retireSources: () => {}, privacy: () => ({ route: 'isolated', model: null }), focus, retireFocus })
  running.push(ports)
  const publish = (method: ExtensionPortRequest['method'], payload: unknown, operationId = randomUUID()) => ports.publish(extensionPortRequestSchema.parse({ protocolVersion: 1, instance: lease.instance, bindingId, capabilityLease: lease.id, operationId, conversation: null, method, payload,
    requestHash: extensionDigest({ protocolVersion: 1, pluginId: lease.instance.pluginId, bindingId, conversation: null, method, payload }) }), auth)
  const presented = (client = 'book:1') => { const token = ports.view(client).decisions[0].viewToken!; expect(ports.decisionPresented(token, client)).toBeUndefined(); return token }
  return { root, clock, ports, source, lease, decision, item, schedule, request, reply, publish, presented, focus, retireFocus,
    cut() { ports.retireConversation(); conversation = { ...conversation, revision: 'cut' } }, live(value: boolean) { live = value }, block(value: boolean) { blocked = value } }
}

describe('main-owned versioned decisions', () => {
  it('records a terminal choice before applying updates that retire its displayed card', async () => {
    const f = fixture(); await f.publish('decisions.publish', f.decision())
    f.request.mockImplementation(async input => ({ ...f.reply(input), publications: [
      { method: 'decisions.withdraw', payload: { id: f.decision().id, version: f.decision().version } },
      { method: 'originals.retire', payload: { sources: [f.source] } },
    ] } as ExtensionHostReply))
    f.ports.decisionChoose(f.presented(), 'book:1', 'yes')
    f.ports.activate({ lease: structuredClone(f.lease), current: () => true })
    await drain()
    expect(f.ports.view().decisions[0]).toMatchObject({ state: 'settled', operation: { outcome: 'committed' } })
    expect(f.ports.records().some(row => row.type === 'publication' && row.publication.kind === 'decision-withdraw')).toBe(true)
    expect(f.ports.records().some(row => row.type === 'publication' && row.publication.kind === 'retire')).toBe(true)
    expect(f.request).toHaveBeenCalledTimes(1)
  })
  it('does not apply follow-up publications from a late response after recontinue', async () => {
    const f = fixture(); await f.publish('decisions.publish', f.decision())
    let resolve!: (reply: ExtensionHostReply) => void
    let input!: ExtensionHostRequest
    f.request.mockImplementation(async request => { input = request; return new Promise(done => { resolve = done }) })
    f.ports.decisionChoose(f.presented(), 'book:1', 'yes'); await drain(); f.cut()
    resolve({ ...f.reply(input), publications: [{ method: 'decisions.withdraw', payload: { id: f.decision().id, version: f.decision().version } }] } as ExtensionHostReply)
    await drain()
    expect(f.ports.view().decisions[0].operation?.outcome).toBe('outcome_unknown')
    expect(f.ports.records().some(row => row.type === 'publication' && row.publication.kind === 'decision-withdraw')).toBe(false)
  })
  it('requires actual presentation on the issuing client and consumes one choice across two clients', async () => {
    const f = fixture(); await f.publish('decisions.publish', f.decision())
    expect(f.ports.view().decisions[0].viewToken).toBeNull()
    const token = f.ports.view('book:1').decisions[0].viewToken!
    expect(f.ports.decisionChoose(token, 'book:1', 'yes')).toBe('not-presented')
    expect(f.ports.decisionPresented(token, 'book:2')).toBe('not-presented')
    const first = f.presented(), second = f.presented('book:2')
    expect(f.ports.decisionChoose(first, 'book:1', 'yes')).toBeUndefined()
    expect(f.ports.decisionChoose(second, 'book:2', 'no')).toBe('not-presented')
    expect(f.ports.decisionChoose(first, 'book:1', 'yes')).toBe('not-presented')
    await drain(); expect(f.request).toHaveBeenCalledTimes(1); expect(f.ports.view().decisions[0]).toMatchObject({ state: 'settled', operation: { outcome: 'committed' } })
    expect(readFileSync(join(f.root, extensionPortsRuntimePath(f.lease.scope.owner), 'events.jsonl'), 'utf8')).not.toContain('viewToken')
  })
  it('rejects forged hashes, stale options, withdrawal, expiry, disabled bindings and recontinue tokens', async () => {
    const f = fixture()
    expect(await f.publish('decisions.publish', { ...f.decision(), optionsHash: 'b'.repeat(64) })).toMatchObject({ error: 'integrity-mismatch' })
    await f.publish('decisions.publish', f.decision()); const old = f.presented()
    await f.publish('decisions.publish', f.decision(2)); expect(f.ports.decisionChoose(old, 'book:1', 'yes')).toBe('not-presented')
    const current = f.presented(); f.cut(); expect(f.retireFocus).toHaveBeenCalled(); expect(f.ports.decisionChoose(current, 'book:1', 'yes')).toBe('not-presented')
    const again = f.presented(); f.live(false); expect(f.ports.decisionChoose(again, 'book:1', 'yes')).toBe('not-presented'); f.live(true)
    await f.publish('decisions.withdraw', { id: 'choice', version: 2 }); expect(f.ports.view('book:1').decisions[0].viewToken).toBeNull()
    expect(await f.publish('decisions.publish', f.decision(2))).toMatchObject({ error: 'stale-version' })
    await f.publish('decisions.publish', f.decision(3)); const latest = f.presented(); f.clock.advanceBy(90000)
    expect(f.ports.decisionChoose(latest, 'book:1', 'yes')).toBe('not-presented'); expect(f.request).not.toHaveBeenCalled()
  })
  it('keeps dropped write receipts uncertain across restart and only reconciles the original operation', async () => {
    const f = fixture(); f.request.mockRejectedValueOnce(new Error('lost reply')); await f.publish('decisions.publish', f.decision())
    f.ports.decisionChoose(f.presented(), 'book:1', 'yes'); await drain()
    const receipt = f.ports.view().decisions[0].operation!; expect(receipt.outcome).toBe('outcome_unknown')
    const restored = fixture(f.root, 2); await restored.publish('decisions.publish', restored.decision())
    expect(restored.ports.view('book:2').decisions[0].viewToken).toBeNull(); expect(restored.request).not.toHaveBeenCalled()
    expect(restored.ports.decisionReconcile(receipt.operationId)).toBeUndefined(); await drain()
    expect(restored.request).toHaveBeenCalledTimes(1); expect(restored.request.mock.calls[0][0]).toMatchObject({ method: 'operations.reconcile', instance: { generation: 2 }, payload: { operationId: receipt.operationId, requestHash: receipt.requestHash } })
    expect(restored.ports.view().decisions[0].operation?.outcome).toBe('committed')
    expect(restored.ports.decisionReconcile(receipt.operationId)).toBeUndefined(); expect(restored.request).toHaveBeenCalledTimes(1)
    const rebound = fixture(f.root, 3, 'new-backend'); await rebound.publish('decisions.publish', rebound.decision())
    expect(rebound.ports.decisionReconcile(receipt.operationId)).toBe('permission-denied'); expect(rebound.request).not.toHaveBeenCalled()
  })
  it('does not apply late writes after newer decisions, recontinue, disable or source retirement', async () => {
    for (const change of ['version', 'cut', 'disable', 'retire'] as const) {
      const f = fixture(); let release!: (reply: ExtensionHostReply) => void
      f.request.mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
      await f.publish('decisions.publish', f.decision()); f.ports.decisionChoose(f.presented(), 'book:1', 'yes')
      if (change === 'version') await f.publish('decisions.publish', f.decision(2))
      if (change === 'cut') f.cut()
      if (change === 'disable') f.live(false)
      if (change === 'retire') await f.publish('originals.retire', { sources: [f.source] })
      release(f.reply(f.request.mock.calls[0][0])); await drain()
      expect(f.ports.view().decisions[0].operation?.outcome).toBe('outcome_unknown')
      expect(f.ports.view('book:1').decisions[0].viewToken).toBeNull()
    }
  })
  it('rejects a mismatched receipt and does not submit when blocked or the ledger fails', async () => {
    const f = fixture(); await f.publish('decisions.publish', f.decision()); const value = f.presented()
    f.block(true); expect(f.ports.decisionChoose(value, 'book:1', 'yes')).toBe('not-presented'); f.block(false)
    f.request.mockImplementationOnce(async input => { const reply = f.reply(input); if (reply.kind === 'operation') reply.operation.requestHash = 'b'.repeat(64); return reply })
    f.ports.decisionChoose(value, 'book:1', 'yes'); await drain(); expect(f.ports.view().decisions[0].operation?.outcome).toBe('outcome_unknown')
    const broken = fixture(); await broken.publish('decisions.publish', broken.decision()); const shown = broken.presented()
    appendFileSync(join(broken.root, extensionPortsRuntimePath(broken.lease.scope.owner), 'events.jsonl'), 'unexpected write')
    expect(broken.ports.decisionChoose(shown, 'book:1', 'yes')).toBe('unavailable'); expect(broken.request).not.toHaveBeenCalled()
  })
})

describe('lossless schedule windows and local focus links', () => {
  it('orders deltas, prevents cursor rewind, preserves failed-source data and requires full recovery', async () => {
    const f = fixture(); await f.publish('schedules.publish', f.schedule())
    const changed = { ...f.item, version: 2, title: '变更后的完整标题' }
    expect(await f.publish('schedules.publish', f.schedule({ cursor: 'c2', complete: false, previousCursor: 'wrong', items: [changed] }))).toMatchObject({ error: 'stale-version' })
    await f.publish('schedules.publish', f.schedule({ cursor: 'c2', complete: false, previousCursor: 'c1', items: [changed] }))
    expect(await f.publish('schedules.publish', f.schedule())).toMatchObject({ error: 'stale-version' })
    await f.publish('schedules.publish', f.schedule({ cursor: 'failed', asOfMs: 2000, window: { startsAtMs: 200000, endsAtMs: 300000 }, sourceHealth: 'failed', items: [] }))
    expect(f.ports.view().schedules[0].snapshot).toMatchObject({ sourceHealth: 'failed', items: [changed], window: f.schedule().window, asOfMs: 1000 })
    expect(await f.publish('schedules.publish', f.schedule({ cursor: 'c3', complete: false, previousCursor: 'failed', items: [] }))).toMatchObject({ error: 'stale-version' })
    expect(await f.publish('schedules.publish', f.schedule({ cursor: 'c3', items: [changed] }))).toMatchObject({ error: 'stale-version' })
    await f.publish('schedules.publish', f.schedule({ cursor: 'c3', asOfMs: 2000, items: [changed] }))
    expect(f.ports.view().schedules[0].snapshot.sourceHealth).toBe('ready')
  })
  it('keeps proposals separate and enforces item versions/tombstones across full-window replacement', async () => {
    const f = fixture(); await f.publish('schedules.publish', f.schedule())
    expect(await f.publish('schedules.publish', f.schedule({ cursor: 'bad', items: [{ ...f.item, version: 2, state: 'proposed' }] }))).toMatchObject({ error: 'conflict' })
    const proposal = { ...f.item, id: 'change', version: 1, state: 'proposed' as const, replaces: { id: f.item.id, version: 1 } }
    await f.publish('schedules.publish', f.schedule({ cursor: 'c2', complete: false, previousCursor: 'c1', items: [proposal] }))
    expect(f.ports.view().schedules[0].snapshot.items).toHaveLength(2)
    await f.publish('schedules.publish', f.schedule({ cursor: 'c3', items: [], tombstones: [{ id: f.item.id, version: 2 }] }))
    expect(f.ports.view().schedules[0].snapshot.items).toHaveLength(0)
    expect(await f.publish('schedules.publish', f.schedule({ cursor: 'c4' }))).toMatchObject({ error: 'stale-version' })
    expect(await f.publish('schedules.publish', f.schedule({ cursor: 'c4', items: [{ ...f.item, version: 3, state: 'proposed' }] }))).toMatchObject({ error: 'conflict' })
  })
  it('binds the full title and exact confirmed block to a current book token; expiry and cut revoke it', async () => {
    const f = fixture(); await f.publish('schedules.publish', f.schedule())
    expect(f.ports.view().schedules[0].focusTokens).toEqual({})
    const token = f.ports.view('book:1').schedules[0].focusTokens.block
    expect(f.ports.focus(token, 'book:2')).toBe('not-presented'); expect(f.ports.focus(token, 'book:1')).toBeUndefined()
    expect(f.focus).toHaveBeenCalledWith({ bindingId: 'binding', itemId: 'block', version: 1, planId: 'plan', blockId: 'block', title: f.item.title })
    expect(f.ports.focus(token, 'book:1')).toBe('not-presented')
    const next = f.ports.view('book:1').schedules[0].focusTokens.block; f.cut(); expect(f.ports.focus(next, 'book:1')).toBe('not-presented')
    expect(f.ports.focusCurrent(f.focus.mock.calls[0][0])).toBe(true); f.live(false); expect(f.ports.focusCurrent(f.focus.mock.calls[0][0])).toBe(false)
    expect(f.ports.view().schedules[0].snapshot.sourceHealth).toBe('stale')
  })
  it('preserves undated, cancelled, completed and full-length titles without inventing dates or focus permissions', async () => {
    const f = fixture(), items: ExtensionScheduleItem[] = ['proposed', 'cancelled', 'completed'].map((state, index) => ({ ...f.item, id: 'task' + index, kind: 'deadline', state: state as ExtensionScheduleItem['state'], time: { kind: 'unknown', timeZone: 'Asia/Shanghai' }, planId: null, blockId: null }))
    await f.publish('schedules.publish', f.schedule({ items }))
    expect(f.ports.view('book:1').schedules[0]).toMatchObject({ snapshot: { items }, focusTokens: {} })
  })
})

it('expires new use of a decision-only source while retaining stored reads', async () => {
  const f = fixture()
  expect((await f.publish('decisions.publish', f.decision())).ok).toBe(true)
  expect(f.ports.sourceCurrent(f.lease.scope, f.source)).toBe(true)
  f.clock.advanceBy(f.decision().expiresAtMs - f.clock.nowMs())
  expect(f.ports.sourceCurrent(f.lease.scope, f.source)).toBe(false)
  expect(f.ports.sourceCurrent(f.lease.scope, f.source, false)).toBe(true)
})
