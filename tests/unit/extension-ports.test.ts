import { createHash, randomUUID } from 'node:crypto'
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { extensionPortsRuntimePath } from '../../src/main/extensions/history'
import { dependentInstancesForFault } from '../../src/main/dsh/host'
import type { ExtensionRuntimeBinding } from '../../src/shared/extension-runtime'
import { createManualClock } from '../../src/main/clock'
import { createExtensionPorts, type ExtensionCallContext, type ExtensionExtractionModel, type ExtensionPorts } from '../../src/main/extensions/ports'
import { extensionTools } from '../../src/main/extensions/tools'
import type { ExtensionHostRequest, ExtensionPortRequest } from '../../src/shared/extension-ports'
import { extensionPortRequestSchema } from '../../src/shared/extension-ports'
import type { ExtensionLease } from '../../src/shared/extension-contract'
import { extensionDigest } from '../../dsh/lca-bridge/v2-files.js'
import { createInputGate } from '../../dsh/lca-bridge/input-gate.js'

const running: ExtensionPorts[] = []
afterEach(() => { for (const service of running.splice(0)) service.close() })
const microtasks = async () => { for (let i = 0; i < 12; i++) await Promise.resolve() }
const sha = (value: string) => createHash('sha256').update(value).digest('hex')
function setup(root = mkdtempSync(join(tmpdir(), 'lca-extension-ports-'))) {
  const clock = createManualClock(1000), scope = { owner: { userId: 'u', characterId: 'c', profileId: 'p', dataRootId: 'd' }, projectId: null, worldId: null }
  let quiet = true, blocked = false, live = true, route: 'isolated' | 'follow-main' = 'isolated'
  let conversation = { sessionId: 'session', revision: 'initial', turnId: 'turn' }
  const lease: ExtensionLease = { id: 'lease', bindingId: 'binding', instance: { pluginId: 'acme.fixture', instanceId: 'instance', generation: 1 }, scope, phase: 'active', capabilities: ['events.publish', 'originals.provide', 'service.read'], authorities: ['external-observation'], issuedAtMs: 0, expiresAtMs: 100_000 }
  const auth: ExtensionCallContext = { lease, current: () => live }
  const body = 'PRIVATE ORIGINAL: the meeting is on Friday.', source = { bindingId: 'binding', id: 'source', version: 1, sha256: sha(body) }
  const event = { id: 'event', version: 1, dedupeKey: 'change:1', origin: 'change' as const, authority: 'external-observation' as const, worldId: null, title: '安排更新', summary: '有一项变化。', sources: [source], occurredAtMs: 1000, expiresAtMs: 20000, urgency: 'urgent' as const, batchKey: 'updates' }
  const original = { id: 'original', source, title: '资料', mediaType: 'text/plain' as const, totalChars: body.length, expiresAtMs: 20000 }
  const request = vi.fn(async (input: ExtensionHostRequest) => {
    if (input.method !== 'originals.read') throw new Error('wrong method')
    const grant = input.payload.grant, text = body.slice(0, grant.maxChars)
    return { kind: 'original' as const, chunk: { grantId: grant.id, source, start: 0, end: text.length, totalChars: body.length, text, sha256: sha(text), truncated: text.length < body.length } }
  })
  const extract = vi.fn<ExtensionExtractionModel['extract']>(async () => ({ summary: '会议安排在周五。', facts: ['周五'] }))
  const model = { extract }
  const deliver = vi.fn(async (input: { id: string; text: string; valid(): boolean }) => input.valid()), cancelDelivery = vi.fn(), retireSources = vi.fn()
  const service = createExtensionPorts({ dataDir: root, clock, scope: () => scope, conversation: () => conversation, quiet: () => quiet, blocked: () => blocked, deliveryBusy: () => false,
    changed: vi.fn(), safeText: value => value, request, privacy: () => ({ route, model }), deliver, cancelDelivery, retireSources })
  running.push(service)
  const input = (method: ExtensionPortRequest['method'], payload: unknown, operationId: string = randomUUID()) => extensionPortRequestSchema.parse({ protocolVersion: 1, instance: lease.instance, bindingId: lease.bindingId,
    capabilityLease: lease.id, operationId, requestHash: extensionDigest({ protocolVersion: 1, pluginId: lease.instance.pluginId, bindingId: lease.bindingId, method, conversation: null, payload }), conversation: null, method, payload })
  const publish = (method: ExtensionPortRequest['method'], payload: unknown, operationId?: string) => service.publish(input(method, payload, operationId), auth)
  return { root, service, clock, auth, source, event, original, body, request, extract, deliver, cancelDelivery, retireSources, input, publish,
    setQuiet: (value: boolean) => { quiet = value }, setBlocked: (value: boolean) => { blocked = value }, setLive: (value: boolean) => { live = value }, setRoute: (value: typeof route) => { route = value },
    getConversation: () => conversation, cut: () => { service.retireConversation(); conversation = { ...conversation, revision: 'cut' } },
  }
}

describe('read-only record collections', () => {
  const page = (source: ReturnType<typeof setup>['source']) => ({ id: 'campus.items', title: '校园事项', cursor: 'p1', previousCursor: null,
    asOfMs: 1000, complete: false, health: 'partial', summary: '一个来源失败；正在读取其余页。',
    items: [{ id: 'undated', version: 1, source, title: '没有日期的通知', category: '通知', status: { label: '已确认', tone: 'neutral' }, fields: [{ label: '时间', value: '未提供日期' }], originalIds: [] }], tombstones: [] })
  it('requires its own capability, orders incomplete pages and refuses rewind or conflicting versions', async () => {
    const f = setup(), first = page(f.source)
    expect(await f.publish('records.publish', first)).toEqual({ ok: false, error: 'permission-denied' })
    f.auth.lease.capabilities.push('records.publish')
    expect((await f.publish('records.publish', first)).ok).toBe(true)
    expect(f.service.view().records![0].snapshot.complete).toBe(false)
    const last = { ...first, cursor: 'p2', previousCursor: 'p1', complete: true, items: [{ ...first.items[0], id: 'cancelled', status: { label: '已取消', tone: 'muted' } }] }
    expect(await f.publish('records.publish', { ...last, previousCursor: 'missing' })).toEqual({ ok: false, error: 'stale-version' })
    expect((await f.publish('records.publish', last)).ok).toBe(true)
    expect(f.service.view().records![0].snapshot.items.map(item => item.id)).toEqual(['undated', 'cancelled'])
    expect(f.service.view().records![0].snapshot).toMatchObject({ complete: true, health: 'partial' })
    expect(await f.publish('records.publish', first)).toEqual({ ok: false, error: 'stale-version' })
    expect(await f.publish('records.publish', { ...first, cursor: 'p3', items: [{ ...first.items[0], title: '同版本被替换' }] })).toEqual({ ok: false, error: 'stale-version' })
  })
  it('keeps failed reads as stale history across restart, with no restored activity or source authority', async () => {
    const f = setup(), first = { ...page(f.source), complete: true }
    f.auth.lease.capabilities.push('records.publish')
    await f.publish('records.publish', first)
    const failed = { ...first, cursor: 'failed', asOfMs: 1001, health: 'failed', summary: '读取失败', items: [] }
    expect((await f.publish('records.publish', failed)).ok).toBe(true)
    expect(f.service.view().records![0].snapshot).toMatchObject({ asOfMs: 1000, health: 'failed', items: first.items })
    f.setLive(false)
    expect(f.service.view().records![0]).toMatchObject({ available: false, snapshot: { health: 'stale', items: first.items } })
    const restored = setup(f.root)
    expect(restored.service.view().records![0]).toMatchObject({ available: false, snapshot: { items: first.items } })
    expect(restored.deliver).not.toHaveBeenCalled()
    restored.auth.lease.scope.owner.characterId = 'other'
    expect(restored.service.view().records).toEqual([])
  })
  it('enforces source retirement and keeps tombstone versions after later complete snapshots', async () => {
    const f = setup(), first = { ...page(f.source), complete: true }
    f.auth.lease.capabilities.push('records.publish')
    await f.publish('records.publish', first)
    expect((await f.publish('records.publish', { ...first, cursor: 'p2', items: [], tombstones: [{ id: 'undated', version: 2 }] })).ok).toBe(true)
    expect(await f.publish('records.publish', { ...first, cursor: 'p3' })).toEqual({ ok: false, error: 'stale-version' })
    await f.publish('originals.retire', { sources: [f.source] })
    expect(await f.publish('records.publish', { ...first, cursor: 'p4', items: [{ ...first.items[0], version: 3 }] })).toEqual({ ok: false, error: 'source-retired' })
  })
})

describe('durable extension events', () => {
  it('deduplicates per binding, refuses changed hashes and authority escalation, and atomically replays receipts', async () => {
    const f = setup(), first = await f.publish('events.publish', f.event, 'op1')
    expect(first.ok).toBe(true)
    expect(await f.publish('events.publish', f.event, 'op1')).toEqual(first)
    expect(await f.publish('events.publish', { ...f.event, summary: 'different' }, 'op1')).toEqual({ ok: false, error: 'idempotency-conflict' })
    expect(await f.publish('events.publish', { ...f.event, id: 'other' })).toEqual({ ok: false, error: 'idempotency-conflict' })
    expect(await f.publish('events.publish', { ...f.event, authority: 'local-rule' })).toEqual({ ok: false, error: 'permission-denied' })
    const next = { ...f.event, version: 2, dedupeKey: 'change:2' }; expect((await f.publish('events.publish', next)).ok).toBe(true)
    expect(await f.publish('events.publish', { ...next, id: 'different-event', dedupeKey: 'change:1' })).toEqual({ ok: false, error: 'idempotency-conflict' })
    const restored = setup(f.root); restored.auth.lease.instance.generation = 2
    expect(await restored.publish('operations.get', { operationId: 'op1' })).toEqual(first)
    expect(restored.service.view().events).toHaveLength(1)
    expect(restored.service.view('book:2').events[0].viewToken).toBeNull()
  })
  it('holds urgent events during quiet time, batches once and waits for successful input acknowledgement', async () => {
    const f = setup(); await f.publish('events.publish', f.event)
    await f.publish('events.publish', { ...f.event, id: 'event2', dedupeKey: 'change:2' })
    f.clock.advanceBy(1000); await microtasks(); expect(f.deliver).not.toHaveBeenCalled()
    expect(f.service.view().events[0].modelStatus).toBe('deferred')
    f.setQuiet(false); f.clock.advanceBy(1000); await microtasks()
    expect(f.deliver).toHaveBeenCalledTimes(1)
    const message = f.deliver.mock.calls[0][0]; expect(JSON.parse(message.text).events).toHaveLength(2)
    expect(f.service.view().events[0].modelStatus).toBe('outcome_unknown')
    f.service.succeeded([message.id]); expect(f.service.view().events.every(entry => entry.modelStatus === 'input-succeeded')).toBe(true)
    expect(f.service.records().filter(row => row.type === 'delivery' && row.receipt.status === 'input-succeeded')).toHaveLength(2)
    const restored = setup(f.root); restored.setQuiet(false); await restored.publish('events.publish', f.event)
    restored.clock.advanceBy(1000); await microtasks(); expect(restored.deliver).not.toHaveBeenCalled()
  })
  it('expires before restart delivery, never catches up expired events or replays uncertain input', async () => {
    const f = setup(); f.setQuiet(false); await f.publish('events.publish', f.event)
    f.clock.advanceBy(1000); await microtasks(); expect(f.deliver).toHaveBeenCalledTimes(1)
    await f.publish('events.publish', { ...f.event, id: 'new-event', dedupeKey: 'new', batchKey: 'new' })
    f.clock.advanceBy(1000); await microtasks(); expect(f.deliver).toHaveBeenCalledTimes(2)
    expect(f.service.view().events.find(row => row.event.id === 'event')?.modelStatus).toBe('outcome_unknown')
    const restored = setup(f.root); restored.setQuiet(false); await restored.publish('events.publish', f.event)
    restored.clock.advanceBy(1000); await microtasks(); expect(restored.deliver).not.toHaveBeenCalled()
    const expired = setup(); await expired.publish('events.publish', { ...expired.event, expiresAtMs: 1500 })
    expired.clock.advanceBy(1000); await microtasks(); expect(expired.service.view().events[0].modelStatus).toBe('expired')
    expired.setQuiet(false); expired.clock.advanceBy(1000); await microtasks(); expect(expired.deliver).not.toHaveBeenCalled()
  })
  it('requires the exact current book client to record presentation, never broadcasts usable tokens', async () => {
    const f = setup(); await f.publish('events.publish', f.event)
    expect(f.service.view().events[0].viewToken).toBeNull()
    const token = f.service.view('book:1').events[0].viewToken!
    expect(f.service.presented(token, 'book:2')).toBe('not-presented')
    expect(f.service.view().events[0].bookStatus).toBe('queued')
    expect(f.service.presented(token, 'book:1')).toBeUndefined()
    expect(f.service.view().events[0].bookStatus).toBe('presented')
    f.cut(); expect(f.service.presented(token, 'book:1')).toBe('not-presented')
  })
  it('does not apply an old delivery acknowledgement to a newer event version', async () => {
    const f = setup(); f.setQuiet(false); await f.publish('events.publish', f.event)
    f.clock.advanceBy(1000); await microtasks(); const first = f.deliver.mock.calls[0][0]
    await f.publish('events.publish', { ...f.event, version: 2, dedupeKey: 'change:2' })
    expect(first.valid()).toBe(false); f.service.succeeded([first.id])
    expect(f.service.view().events[0]).toMatchObject({ event: { version: 2 }, modelStatus: 'queued' })
    f.clock.advanceBy(1000); await microtasks(); expect(f.deliver).toHaveBeenCalledTimes(2)
  })
  it('seeds only this character from a shared ledger and preserves the original rows', async () => {
    const f = setup()
    await f.publish('events.publish', f.event)
    const published = readFileSync(join(f.root, extensionPortsRuntimePath(f.auth.lease.scope.owner), 'events.jsonl'), 'utf8')
    const root = mkdtempSync(join(tmpdir(), 'lca-mixed-ports-'))
    mkdirSync(join(root, 'extension-ports'))
    const legacy = join(root, 'extension-ports', 'events.jsonl')
    const otherRows = published.replaceAll('"characterId":"c"', '"characterId":"sibling"')
    writeFileSync(legacy, published + otherRows)
    const migrated = setup(root)
    expect(migrated.service.view().events.map(row => row.event.id)).toEqual([f.event.id])
    const scoped = join(root, extensionPortsRuntimePath(f.auth.lease.scope.owner), 'events.jsonl')
    expect(readFileSync(scoped, 'utf8')).toBe(published)
    expect(readFileSync(legacy, 'utf8')).toBe(published + otherRows)
    setup(root)
    expect(readFileSync(scoped, 'utf8')).toBe(published)
  })
  it('preserves a torn log and disables ports without preventing application startup', async () => {
    const root = mkdtempSync(join(tmpdir(), 'lca-extension-ports-')); mkdirSync(join(root, 'extension-ports'))
    const path = join(root, 'extension-ports/events.jsonl'); writeFileSync(path, '{torn')
    const f = setup(root)
    expect(await f.publish('events.publish', f.event)).toEqual({ ok: false, error: 'unavailable' })
    expect(f.service.view().events).toEqual([]); f.service.close(); expect(readFileSync(path, 'utf8')).toBe('{torn')
  })
  it('stops reads and writes after the live log changes unexpectedly', async () => {
    const f = setup(); await f.publish('originals.offer', f.original)
    appendFileSync(join(f.root, extensionPortsRuntimePath(f.auth.lease.scope.owner), 'events.jsonl'), '{torn')
    expect(await f.publish('events.publish', f.event)).toEqual({ ok: false, error: 'unavailable' })
    expect(f.service.view('book:1').originals[0].available).toBe(false)
    expect(f.retireSources).toHaveBeenCalled(); expect(readFileSync(join(f.root, extensionPortsRuntimePath(f.auth.lease.scope.owner), 'events.jsonl'), 'utf8')).toContain('{torn')
  })
})

describe('private originals and input eligibility', () => {
  it('keeps user view out of model input, normal snapshots, tool receipts and the durable log', async () => {
    const f = setup(); await f.publish('originals.offer', f.original)
    const token = f.service.view('book:1').originals[0].viewToken!
    expect(await f.service.readUser(token, 'book:2')).toEqual({ ok: false, error: 'permission-denied' })
    const read = f.service.readUser(token, 'book:1')
    f.service.activate({ ...f.auth, lease: structuredClone(f.auth.lease) })
    expect(await read).toEqual({ ok: true, title: '资料', text: f.body, truncated: false })
    expect(f.extract).not.toHaveBeenCalled(); expect(f.service.records().some(row => row.type === 'original-input')).toBe(false)
    expect(JSON.stringify(f.service.view())).not.toContain(f.body)
    expect(readFileSync(join(f.root, extensionPortsRuntimePath(f.auth.lease.scope.owner), 'events.jsonl'), 'utf8')).not.toContain(f.body)
    const tool = extensionTools(f.service, f.getConversation)[1]
    const fakeContext = { turnId: 'turn', clock: f.clock, signal: new AbortController().signal, store: {} as never }
    expect((await tool.run({ bindingId: 'binding', originalId: 'original' }, fakeContext)).ok).toBe(false)
    const result = await tool.run({ bindingId: 'binding', originalId: 'original' }, { ...fakeContext, userMessageIds: ['authored-user-message'] })
    expect(result.ok).toBe(true); expect(JSON.stringify(result)).not.toContain(f.body); expect(result.original).toBeUndefined()
    expect(f.service.records().find(row => row.type === 'original-input')).toMatchObject({ route: 'isolated', memoryEligible: false })
    expect(f.request.mock.calls[0][0]).toMatchObject({ method: 'originals.read', payload: { grant: { route: 'user', conversation: null, sourceLeaseId: null } } })
  })
  it('does not fall back on isolated failure and admits a fresh main read only under the new route', async () => {
    const f = setup(); await f.publish('originals.offer', f.original)
    f.extract.mockRejectedValueOnce(new Error('private failure must not be surfaced'))
    expect(await f.service.extract('binding', 'original', f.getConversation(), new AbortController().signal)).toEqual({ ok: false, error: 'privacy-unavailable' })
    expect(f.extract).toHaveBeenCalledTimes(1); expect(f.service.records().some(row => row.type === 'original-input')).toBe(false)
    f.setRoute('follow-main')
    expect((await f.service.extract('binding', 'original', f.getConversation(), new AbortController().signal)).ok).toBe(true)
    expect(f.service.records().filter(row => row.type === 'original-input')).toMatchObject([{ route: 'follow-main', memoryEligible: false }])
  })
  it.each(['retire', 'generation', 'revision', 'privacy', 'version'] as const)('discards late extraction after %s changes without renewing source eligibility', async reason => {
    const f = setup(); await f.publish('originals.offer', f.original)
    let finish!: (value: unknown) => void
    f.extract.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const pending = f.service.extract('binding', 'original', f.getConversation(), new AbortController().signal)
    await microtasks()
    if (reason === 'retire') await f.publish('originals.retire', { sources: [f.source] })
    if (reason === 'generation') { f.setLive(false); f.service.lifecycle([]) }
    if (reason === 'revision') f.cut()
    if (reason === 'privacy') f.setRoute('follow-main')
    if (reason === 'version') await f.publish('originals.offer', { ...f.original, source: { ...f.source, version: 2 } })
    finish({ summary: 'late', facts: [] })
    expect((await pending).ok).toBe(false)
    expect(f.service.records().some(row => row.type === 'original-input')).toBe(false)
  })
  it('signs only current successful model ranges; viewing/failure/restart cannot create service proposal evidence', async () => {
    const f = setup(); await f.publish('originals.offer', f.original)
    await f.service.readUser(f.service.view('book').originals[0].viewToken!, 'book')
    expect(f.service.successfulInputs('binding')).toEqual([])
    f.extract.mockRejectedValueOnce(new Error('synthetic isolated route failure'))
    await f.service.extract('binding', 'original', f.getConversation(), new AbortController().signal)
    expect(f.service.successfulInputs('binding')).toEqual([])
    const result = await f.service.extract('binding', 'original', f.getConversation(), new AbortController().signal)
    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error('expected successful extraction')
    expect(f.service.successfulInputs('binding')).toEqual([result.citation])
    expect(f.service.successfulInputs('foreign')).toEqual([])
    expect(JSON.stringify(result.citation)).not.toContain(f.body)
    const restored = setup(f.root); await restored.publish('originals.offer', f.original)
    expect(restored.service.successfulInputs('binding')).toEqual([])
    f.setRoute('follow-main'); expect(f.service.successfulInputs('binding')).toEqual([])
    await f.service.extract('binding', 'original', f.getConversation(), new AbortController().signal)
    f.cut(); expect(f.service.successfulInputs('binding')).toEqual([])
  })
  it('accepts a complete-codepoint prefix below the UTF-16 maximum and expires its actual range', async () => {
    const f = setup(); await f.publish('originals.offer', f.original)
    f.request.mockImplementationOnce(async request => {
      if (request.method !== 'originals.read') throw new Error('wrong method')
      const text = f.body.slice(0, 10)
      return { kind: 'original', chunk: { grantId: request.payload.grant.id, source: f.source, start: 0, end: 10, totalChars: f.body.length, text, sha256: sha(text), truncated: true } }
    })
    const result = await f.service.extract('binding', 'original', f.getConversation(), new AbortController().signal)
    expect(result).toMatchObject({ ok: true, truncated: true, citation: { start: 0, end: 10, sha256: sha(f.body.slice(0, 10)) } })
    expect(f.service.successfulInputs('binding')).toHaveLength(1)
    f.clock.advanceBy(19_000); expect(f.service.successfulInputs('binding')).toEqual([])
  })
  it('rejects tampered chunks, retired handles and a different source hash for a retired version', async () => {
    const f = setup(); await f.publish('originals.offer', f.original)
    const originalRequest = f.request.getMockImplementation()!
    f.request.mockImplementationOnce(async input => { const reply = await originalRequest(input); reply.chunk.text = 'x'.repeat(reply.chunk.text.length); return reply })
    expect((await f.service.extract('binding', 'original', f.getConversation(), new AbortController().signal)).ok).toBe(false)
    expect(f.extract).not.toHaveBeenCalled()
    expect(await f.publish('originals.offer', { ...f.original, id: 'alias', source: { ...f.source, sha256: 'a'.repeat(64) } })).toEqual({ ok: false, error: 'integrity-mismatch' })
    await f.publish('originals.retire', { sources: [f.source] })
    expect(f.service.view('book:1').originals[0]).toMatchObject({ available: false, viewToken: null })
    expect(await f.publish('originals.offer', { ...f.original, source: { ...f.source, sha256: 'a'.repeat(64) } })).toEqual({ ok: false, error: 'source-retired' })
  })
})

it('does not compare issuer leases to a fast-forwarded business clock', async () => {
  const f = setup(); vi.spyOn(f.clock, 'nowMs').mockReturnValue(1000 + 2 * 86400000)
  const now = f.clock.nowMs()
  expect((await f.publish('events.publish', { ...f.event, occurredAtMs: now, expiresAtMs: now + 10000 })).ok).toBe(true)
  f.setQuiet(false); f.clock.advanceBy(1000); await microtasks(); expect(f.deliver).toHaveBeenCalledTimes(1)
  f.clock.advanceBy(1000); await microtasks(); expect(f.cancelDelivery).toHaveBeenCalledWith(f.deliver.mock.calls[0][0].id)
  f.setLive(false)
  expect(await f.publish('events.publish', { ...f.event, id: 'other', dedupeKey: 'other', occurredAtMs: now, expiresAtMs: now + 10000 })).toEqual({ ok: false, error: 'scope-mismatch' })
})

it('expires authority for new derived use while preserving stored reads until explicit retirement', async () => {
  for (const kind of ['original', 'event'] as const) {
    const f = setup(), scope = f.auth.lease.scope
    if (kind === 'original') await f.publish('originals.offer', f.original)
    else await f.publish('events.publish', f.event)
    expect(f.service.sourceCurrent(scope, f.source)).toBe(true)
    f.clock.advanceBy(19000)
    expect(f.service.sourceCurrent(scope, f.source)).toBe(false)
    expect(f.service.sourceCurrent(scope, f.source, false)).toBe(true)
    await f.publish('originals.retire', { sources: [f.source] })
    expect(f.service.sourceCurrent(scope, f.source, false)).toBe(false)
  }
})

it('admits only exact main-issued input or separately authenticated family messages through direct DSH inputs', () => {
  const gate = createInputGate(), message = { id: 'message', content: [{ type: 'text', text: 'hello' }], source: { kind: 'user' } }
  expect(gate.accepts('root', [message], () => false)).toBe(false)
  gate.authorize('root', message)
  expect(gate.accepts('other', [message], () => false)).toBe(false)
  expect(gate.accepts('root', [{ ...message, source: { kind: 'lca-event' } }], () => false)).toBe(false)
  expect(gate.accepts('root', [structuredClone(message)], () => false)).toBe(true)
  expect(gate.accepts('root', [message], () => false)).toBe(false)
  gate.authorize('root', message); gate.clear('root'); expect(gate.accepts('root', [message], () => false)).toBe(false)
  const mixed = [{ ...message, id: 'unreceipted' }, gate.authorize('root', structuredClone(message))]
  expect(gate.filter('root', mixed, () => false)).toBe(true)
  expect(mixed).toEqual([message]); expect(gate.accepts('root', [message], () => false)).toBe(false)
})

it('revokes transitive dependents regardless of grant order', () => {
  const binding = (id: string, ...dependencies: string[]) => ({
    manifest: { id, dependencies: dependencies.map(id => ({ id })) },
  } as ExtensionRuntimeBinding)
  const child = binding('child', 'failed'), leaf = binding('leaf', 'child')
  const grants = new Map([leaf, binding('independent'), child, binding('failed')].map(b => [b.manifest.id, b]))
  expect(dependentInstancesForFault(grants, 'failed')).toEqual([child, leaf])
  expect(grants.size).toBe(4)
})
