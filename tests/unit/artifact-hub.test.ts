import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { managedArtifactsRuntimePath } from '../../src/main/extensions/history'
import { createManualClock } from '../../src/main/clock'
import { createArtifactHub } from '../../src/main/artifacts/hub'
import { openArtifactBudget } from '../../src/main/artifacts/budget'
import { openArtifactFacts } from '../../src/main/artifacts/facts'
import { artifactFactSchema } from '../../src/main/artifacts/ledger'
import { matchesArtifactTaskScope } from '../../src/main/dsh/host'
import { artifactPortRequestSchema, type ArtifactHostRequest, type ArtifactHostReply, type ArtifactOffer, type ArtifactPortRequest, type ArtifactProviderDeclaration, type ArtifactTaskLocator } from '../../src/shared/artifact-providers'
import type { ExtensionLease, ExtensionScope } from '../../src/shared/extension-contract'
import { extensionDigest } from '../../dsh/lca-bridge/v2-files.js'

const sha = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex')
const microtasks = async () => { for (let index = 0; index < 15; index++) await Promise.resolve() }
function setup(previous?: { root: string; resourceRoot: string }, generation = 1, worldId: string | null = 'lca.local') {
  const root = previous?.root ?? mkdtempSync(join(tmpdir(), 'lca-artifact-hub-')), resourceRoot = previous?.resourceRoot ?? mkdtempSync(join(tmpdir(), 'lca-artifact-usage-'))
  const clock = createManualClock(1000), budget = openArtifactBudget({ root: resourceRoot, clock, atomic: body => body() })
  if (!previous) budget.configure({ dailyCalls: 20, dailyMaximum: null })
  let scope: ExtensionScope = { owner: { userId: 'user', characterId: 'taozi', profileId: 'profile', dataRootId: 'data' }, worldId, projectId: null }
  let live = true, sourceValid = true, blocked = false, quiet = false, valid = true
  const conversation = { sessionId: 'session', revision: 'revision', turnId: 'turn' }, bytes = Buffer.from('本地生成的文件\n'), source = { bindingId: 'binding', id: 'source', version: 1, sha256: sha('authorized-source') }
  const lease: ExtensionLease = { id: 'lease-' + generation, bindingId: 'binding', instance: { pluginId: 'acme.artifacts', instanceId: 'instance', generation }, scope, phase: 'active', capabilities: ['artifacts.publish', 'providers.register'], authorities: [], issuedAtMs: 0, expiresAtMs: 1000000 }
  const auth = { lease, current: () => live }
  const declaration: ArtifactProviderDeclaration = { id: 'files', version: 1, name: '本地合成文件供应者', kinds: ['file'], outputMimeTypes: ['text/markdown'], maxOutputBytes: 4096, supportsStatus: true, supportsCancel: true, idempotency: 'operation-id' }
  const offer: ArtifactOffer = { id: 'offer', version: 1, title: '合成报告', mime: 'text/markdown', bytes: bytes.length, sha256: sha(bytes), sources: [source], usage: 'deliverable', worldEffect: 'none', createdAtMs: 1000, expiresAtMs: 100000 }
  let last: ArtifactTaskLocator | undefined
  const request = vi.fn(async (input: ArtifactHostRequest): Promise<ArtifactHostReply> => {
    if (input.method === 'artifacts.read') { const { grant, offset, maximumBytes } = input.payload, chunk = bytes.subarray(offset, offset + maximumBytes); return { kind: 'chunk', chunk: { grantId: grant.id, offerId: grant.offer.id, offset, bytes: chunk.length, totalBytes: bytes.length, sha256: sha(chunk), base64: chunk.toString('base64') } } }
    if (input.method === 'provider.start') { const r = input.payload.request; last = { taskId: r.id, generationId: r.generationId, operationId: r.operationId, requestHash: r.requestHash, upstreamTaskId: 'upstream' }; return { kind: 'provider', result: { kind: 'output', task: last, offer } } }
    if (input.method === 'provider.status') return { kind: 'provider', result: { kind: 'output', task: { ...input.payload, upstreamTaskId: input.payload.upstreamTaskId ?? 'upstream' }, offer } }
    return { kind: 'provider', result: { kind: 'cancelled', task: input.payload } }
  })
  const options = { dataDir: root, clock, budget, scope: () => scope, conversation: () => conversation, blocked: () => blocked, quiet: () => quiet, safeText: (text: string) => text, changed: vi.fn(), sourceAllowed: () => sourceValid, fallbackAllowed: (id: string) => id === 'approved', request }
  const hub = createArtifactHub(options)
  const envelope = (method: ArtifactPortRequest['method'], payload: unknown, operationId: string = randomUUID()) => artifactPortRequestSchema.parse({ protocolVersion: 1, instance: lease.instance, bindingId: lease.bindingId, capabilityLease: lease.id, operationId, conversation: null, method, payload,
    requestHash: extensionDigest({ protocolVersion: 1, pluginId: lease.instance.pluginId, bindingId: lease.bindingId, method, conversation: null, payload }) })
  const publish = (method: ArtifactPortRequest['method'], payload: unknown, operationId?: string) => hub.publish(envelope(method, payload, operationId), auth)
  const register = async () => { expect((await publish('providers.register', declaration)).ok).toBe(true) }
  const select = async () => { const view = hub.view(); return hub.command({ type: 'provider.select', kind: 'file', provider: view.providers[0].binding, expectedRevision: view.selections[0]?.revision ?? 0 }, 'book:1') }
  const input = (text = 'PRIVATE GENERATION INPUT') => hub.issueInput({ scope, conversation, text, sources: [source], usage: 'deliverable', valid: () => valid })
  const settings = { kind: 'file' as const, mime: 'text/markdown' as const, maximumBytes: 4096, timeoutMs: 5000, cache: { namespace: 'document' as const, parametersHash: sha('parameters'), visitId: null }, fallback: { kind: 'none' as const } }
  return { root, resourceRoot, clock, budget, options, auth, declaration, offer, bytes, source, hub, request, register, select, input, settings, publish, envelope, last: () => last,
    setLive: (v: boolean) => { live = v }, retire: () => { sourceValid = false; hub.stateChanged() }, block: () => { blocked = true; hub.stateChanged() }, setQuiet: (v: boolean) => { quiet = v }, cut: () => { valid = false; hub.retireConversation() }, setScope: (v: ExtensionScope) => { scope = v; hub.stateChanged() } }
}

describe('main-owned artifact provider tasks', () => {
  it('projects a submitting task as unknown when settlement fails and preserves both ledgers', async () => {
    const f = setup()
    await f.register(); await f.select()
    let finish!: (reply: ArtifactHostReply) => void
    f.request.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const start = f.hub.start(f.input(), f.settings)
    const before = f.hub.view(), task = before.tasks[0]
    expect(task.status).toBe('submitting')
    const facts = structuredClone(f.hub.records())
    vi.spyOn(f.budget, 'uncertain').mockImplementation(() => { throw new Error('settlement unavailable') })
    f.block()
    const closed = f.hub.view()
    expect(closed.revision).toBe(before.revision + 1)
    expect(closed.tasks[0]).toEqual({ ...task, status: 'outcome_unknown', waitEnded: 'disabled', error: 'outcome-unknown',
      reservation: { ...task.reservation, state: 'uncertain' } })
    finish({ kind: 'error', error: 'unavailable' })
    await start
    expect(f.hub.view()).toEqual(closed)
    expect(f.hub.records()).toEqual(facts)
    expect(f.budget.get(task.reservation.id)).toEqual(task.reservation)
  })

  it('projects a reserved task as failed if charging and releasing both fail', async () => {
    const f = setup()
    await f.register(); await f.select()
    vi.spyOn(f.budget, 'charge').mockImplementation(() => { throw new Error('charge unavailable') })
    vi.spyOn(f.budget, 'release').mockImplementation(() => { throw new Error('release unavailable') })
    await f.hub.start(f.input(), f.settings)
    const fact = f.hub.records().at(-1)
    if (fact?.kind !== 'task') throw new Error('missing task reservation')
    expect(fact.state.status).toBe('reserved')
    expect(f.hub.view().tasks[0]).toEqual({ ...fact.state, status: 'failed', waitEnded: 'disabled', error: 'unavailable',
      reservation: { ...fact.state.reservation, state: 'released' } })
    expect(f.budget.get(fact.state.reservation.id)?.state).toBe('reserved')
    expect(f.request).not.toHaveBeenCalled()
  })

  it('accepts exact task scopes and parent-to-world delegation only within the same owner and project', () => {
    const parent: ExtensionScope = {
      owner: { userId: 'user', characterId: 'taozi', profileId: 'profile', dataRootId: 'data' },
      worldId: null,
      projectId: 'project',
    }
    const world: ExtensionScope = { ...parent, worldId: 'local' }
    expect(matchesArtifactTaskScope(world, world)).toBe(true)
    expect(matchesArtifactTaskScope(world, parent)).toBe(true)
    expect(matchesArtifactTaskScope({ ...world, owner: { ...world.owner, characterId: 'other' } }, parent)).toBe(false)
    expect(matchesArtifactTaskScope({ ...world, projectId: 'other' }, parent)).toBe(false)
    expect(matchesArtifactTaskScope({ ...world, worldId: 'other' }, world)).toBe(false)
    expect(matchesArtifactTaskScope(parent, world)).toBe(false)
  })

  it('rejects new imports and generation from expired sources while keeping a verified file readable', async () => {
    const f = setup()
    let expired = false
    f.options.sourceAllowed = (_scope?: ExtensionScope, _source?: unknown, purpose?: string) => !expired || purpose === 'stored-read'
    await f.register(); await f.select()
    const first = await f.hub.start(f.input(), f.settings)
    expect(first.artifact).not.toBeNull()
    const token = f.hub.view('book:1').artifacts[0].viewToken!
    const requests = f.request.mock.calls.length
    const previouslyIssued = f.input()
    expired = true
    expect(() => f.input()).toThrow()
    await expect(f.hub.start(previouslyIssued, f.settings)).rejects.toThrow()
    expect((await f.publish('artifacts.offer', { ...f.offer, id: 'expired-source-offer' })).ok).toBe(false)
    expect(f.request).toHaveBeenCalledTimes(requests)
    expect(f.hub.readUser({ viewToken: token, offset: 0 }, 'book:1').ok).toBe(true)
  })
  it('reuses verified bytes only within a sequential user read and rechecks a fresh preview', async () => {
    const f = setup(), bytes = Buffer.alloc(1048576 + 12, 65)
    const offered = { ...f.offer, bytes: bytes.length, sha256: sha(bytes) }
    f.request.mockImplementation(async input => {
      if (input.method !== 'artifacts.read') throw new Error('fixture')
      const { grant, offset, maximumBytes } = input.payload, chunk = bytes.subarray(offset, offset + maximumBytes)
      return { kind: 'chunk', chunk: { grantId: grant.id, offerId: grant.offer.id, offset, bytes: chunk.length, totalBytes: bytes.length, sha256: sha(chunk), base64: chunk.toString('base64') } }
    })
    expect((await f.publish('artifacts.offer', offered)).ok).toBe(true)
    const token = f.hub.view('book:1').artifacts[0].viewToken!
    expect(f.hub.readUser({ viewToken: token, offset: 0 }, 'book:1').ok).toBe(true)
    // This read is an immutable, already verified snapshot. A new preview must
    // revalidate the file, while the current one cannot mix two file versions.
    writeFileSync(join(f.root, managedArtifactsRuntimePath(f.auth.lease.scope.owner), 'blobs', offered.sha256 + '.blob'), Buffer.alloc(bytes.length, 66))
    const tail = f.hub.readUser({ viewToken: token, offset: 1048576 }, 'book:1')
    expect(tail.ok && Buffer.from(tail.base64, 'base64')).toEqual(bytes.subarray(1048576))
    expect(f.hub.readUser({ viewToken: token, offset: 0 }, 'book:1').ok).toBe(false)
  })
  it('creates the task after budget fsync when the application clock advances during admission', async () => {
    const f = setup(); await f.register(); await f.select()
    const reserve = f.budget.reserve
    vi.spyOn(f.budget, 'reserve').mockImplementation((id, cost) => { f.clock.advanceBy(5); return reserve(id, cost) })
    const result = await f.hub.start(f.input(), f.settings)
    expect(result.artifact).not.toBeNull(); expect(f.hub.view().tasks[0].createdAtMs).toBe(1005)
  })
  it('requires explicit selection and a real one-use main permit; verifies output without storing private input', async () => {
    const f = setup(); await f.register()
    expect(f.request).not.toHaveBeenCalled()
    await expect(f.hub.start(f.input(), f.settings)).rejects.toThrow()
    expect(await f.select()).toBeUndefined()
    await expect(f.hub.start({ id: 'forged' }, f.settings)).rejects.toThrow()
    const permit = f.input(), output = await f.hub.start(permit, f.settings)
    expect(output.artifact?.ref.sha256).toBe(sha(f.bytes)); expect(f.hub.view().tasks[0].status).toBe('ready')
    await expect(f.hub.start(permit, f.settings)).rejects.toThrow()
    const facts = readFileSync(join(f.root, managedArtifactsRuntimePath(f.auth.lease.scope.owner), 'facts.jsonl'), 'utf8')
    expect(facts).not.toContain('PRIVATE GENERATION INPUT'); expect(facts).not.toContain('inputGrantId'); expect(facts).not.toContain('base64'); expect(facts).not.toContain('capabilityLease')
    expect(JSON.stringify(f.hub.view())).not.toContain('PRIVATE GENERATION INPUT')
  })
  it('binds book byte tokens to client, source, scope and visibility, retaining verified bytes after uninstall', async () => {
    const f = setup(); expect((await f.publish('artifacts.offer', f.offer)).ok).toBe(true)
    const token = f.hub.view('book:1').artifacts[0].viewToken!
    expect(f.hub.readUser({ viewToken: token, offset: 0 }, 'book:2').ok).toBe(false)
    f.setLive(false); f.hub.disconnected()
    expect(f.hub.archiveWorldArtifacts()).toHaveLength(1)
    const read = f.hub.readUser({ viewToken: token, offset: 0 }, 'book:1'); expect(read.ok && Buffer.from(read.base64, 'base64').equals(f.bytes)).toBe(true)
    expect(await f.hub.command({ type: 'artifact.hide', viewToken: token }, 'book:1')).toBeUndefined()
    expect(f.hub.readUser({ viewToken: token, offset: 0 }, 'book:1').ok).toBe(false)
    const hidden = f.hub.view('book:1').artifacts[0]; expect(hidden.hidden).toBe(true)
    expect(await f.hub.command({ type: 'artifact.show', viewToken: hidden.viewToken! }, 'book:1')).toBeUndefined()
    const shown = f.hub.view('book:1').artifacts[0].viewToken!
    f.retire(); expect(f.hub.readUser({ viewToken: shown, offset: 0 }, 'book:1').ok).toBe(false)
    expect(f.hub.archiveWorldArtifacts()).toEqual([])
    expect(f.hub.view().artifacts[0].available).toBe(false)
    f.setScope({ ...f.auth.lease.scope, owner: { ...f.auth.lease.scope.owner, characterId: 'other' } }); expect(f.hub.view().artifacts).toHaveLength(0)
  })
  it('deduplicates publication operations, enforces provider revisions and never imports corrupted bytes', async () => {
    const f = setup(), registered = await f.publish('providers.register', f.declaration, 'register')
    expect(await f.publish('providers.register', f.declaration, 'register')).toEqual(registered)
    expect(await f.publish('providers.register', { ...f.declaration, name: 'different' }, 'register')).toEqual({ ok: false, error: 'idempotency-conflict' })
    expect(await f.publish('providers.register', { ...f.declaration, name: 'different' })).toEqual({ ok: false, error: 'stale-version' })
    const bad = { ...f.offer, sha256: 'a'.repeat(64) }
    expect(await f.publish('artifacts.offer', bad, 'bad-import')).toEqual({ ok: false, error: 'integrity-mismatch' })
    const reads = f.request.mock.calls.length
    expect(await f.publish('artifacts.offer', bad, 'bad-import')).toEqual({ ok: false, error: 'integrity-mismatch' })
    expect(f.request).toHaveBeenCalledTimes(reads)
    expect(f.hub.view().artifacts).toHaveLength(0)
    expect(f.hub.records().some(row => row.kind === 'import-failure')).toBe(true)
  })
  it('uses exact input/cache/provider/source identity and requires a fresh permit after restart', async () => {
    const f = setup(); await f.register(); await f.select()
    const first = await f.hub.start(f.input(), f.settings), cached = await f.hub.start(f.input(), f.settings)
    expect(cached.cached).toBe(true); expect(cached.artifact).toEqual(first.artifact)
    expect(f.request.mock.calls.filter(([r]) => r.method === 'provider.start')).toHaveLength(1)
    const g = setup(f, 2); await g.register()
    expect(g.hub.view().selections[0].provider?.instance.generation).toBe(2)
    expect((await g.hub.start(g.input(), g.settings)).cached).toBe(true)
    expect(g.request).not.toHaveBeenCalled()
    expect((await g.hub.start(g.input('changed'), g.settings)).cached).toBe(false)
    expect(g.request.mock.calls.filter(([r]) => r.method === 'provider.start')).toHaveLength(1)
  })
  it('records unknown before accepting cancellation and ignores the late original response; only explicit status reconciles', async () => {
    const f = setup(); await f.register(); await f.select()
    let finish!: (reply: ArtifactHostReply) => void
    f.request.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const pending = f.hub.start(f.input(), f.settings); await microtasks()
    const sent = f.hub.view().tasks[0], call = f.request.mock.calls[0][0]
    expect(call.method).toBe('provider.start'); expect(sent.reservation.state).toBe('charged')
    await f.hub.command({ type: 'provider.task.cancel', taskId: sent.id, expectedRevision: sent.revision }, 'book:1')
    const cancelled = f.hub.view().tasks[0]; expect(cancelled.status).toBe('outcome_unknown'); expect(cancelled.reservation.state).toBe('uncertain')
    const request = (call as Extract<ArtifactHostRequest, { method: 'provider.start' }>).payload.request
    finish({ kind: 'provider', result: { kind: 'output', task: { taskId: sent.id, generationId: sent.generationId, operationId: request.operationId, requestHash: request.requestHash, upstreamTaskId: 'upstream' }, offer: f.offer } })
    await pending; expect(f.hub.view().artifacts).toHaveLength(0)
    expect(await f.hub.command({ type: 'provider.task.reconcile', taskId: sent.id, expectedRevision: cancelled.revision }, 'book:1')).toBeUndefined()
    // A command acknowledgement admits a read-only query; the verified output arrives separately.
    expect(f.hub.view().tasks[0].status).toBe('outcome_unknown'); await microtasks()
    expect(f.hub.view().tasks[0].status).toBe('ready'); expect(f.request.mock.calls.filter(([r]) => r.method === 'provider.start')).toHaveLength(1)
  })
  it('serializes two-client controls and preserves charged cancellation without a refund', async () => {
    const f = setup(); await f.register(); await f.select()
    f.request.mockImplementationOnce(async input => { if (input.method !== 'provider.start') throw new Error('fixture'); const r = input.payload.request; return { kind: 'provider', result: { kind: 'pending', task: { taskId: r.id, generationId: r.generationId, operationId: r.operationId, requestHash: r.requestHash, upstreamTaskId: 'pending' } } } })
    await f.hub.start(f.input(), f.settings)
    const task = f.hub.view().tasks[0], command = { type: 'provider.task.cancel' as const, taskId: task.id, expectedRevision: task.revision }
    const results = await Promise.all([f.hub.command(command, 'book:1'), f.hub.command(command, 'book:2')])
    await microtasks()
    expect(results).toContain('stale-version'); expect(f.hub.view().tasks[0].status).toBe('cancelled'); expect(f.hub.view().tasks[0].reservation.state).toBe('charged')
    expect(f.request.mock.calls.filter(([r]) => r.method === 'provider.cancel')).toHaveLength(1)
  })
  it.each(['retire', 'cut', 'disable', 'switch'] as const)('discards a late response after %s and does not retry', async action => {
    const f = setup(); await f.register(); await f.select()
    let finish!: (reply: ArtifactHostReply) => void
    f.request.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const pending = f.hub.start(f.input(), f.settings); await microtasks()
    if (action === 'retire') f.retire()
    if (action === 'cut') f.cut()
    if (action === 'disable') { f.setLive(false); f.hub.disconnected() }
    if (action === 'switch') await f.hub.command({ type: 'provider.select', kind: 'file', provider: null, expectedRevision: 1 }, 'book:1')
    const state = f.hub.view().tasks[0]; expect(state.status).toBe('outcome_unknown')
    const replay = setup(f, 2)
    expect(replay.hub.view().tasks[0]).toEqual(state)
    finish({ kind: 'error', error: 'unavailable' }); await pending
    expect(f.request).toHaveBeenCalledTimes(1); expect(f.hub.view().artifacts).toHaveLength(0)
    expect(f.hub.view().tasks[0].reservation.state).toBe('uncertain')
  })
  it('times out with injected Clock; a restart only allows original-operation status using a fresh lease', async () => {
    const f = setup(); await f.register(); await f.select()
    f.request.mockImplementationOnce(() => new Promise(() => {}))
    const pending = f.hub.start(f.input(), f.settings); await microtasks(); f.clock.advanceBy(5000); await pending
    expect(f.hub.view().tasks[0].status).toBe('outcome_unknown')
    const g = setup(f, 2); await g.register()
    const state = g.hub.view().tasks[0]
    expect(g.request).not.toHaveBeenCalled()
    expect(await g.hub.command({ type: 'provider.task.reconcile', taskId: state.id, expectedRevision: state.revision }, 'book:1')).toBeUndefined()
    await microtasks()
    expect(g.hub.view().tasks[0].status).toBe('ready')
    expect(g.request.mock.calls[0][0].capabilityLease).toBe('lease-2'); expect(g.request.mock.calls[0][0].method).toBe('provider.status')
  })
  it('recovers a pre-attempt task as released, but restoring that task after a charge remains unknown', async () => {
    const f = setup(); await f.register(); await f.select(); await f.hub.start(f.input(), f.settings)
    const original = f.hub.records().find(row => row.kind === 'task')!
    if (original.kind !== 'task') throw new Error('fixture')
    const make = (settled: 'reserved' | 'charged' | 'released') => {
      const root = mkdtempSync(join(tmpdir(), 'lca-artifact-crash-')), resourceRoot = mkdtempSync(join(tmpdir(), 'lca-artifact-crash-budget-'))
      const budget = openArtifactBudget({ root: resourceRoot, clock: f.clock, atomic: body => body() }); budget.configure({ dailyCalls: 1, dailyMaximum: null })
      const reservation = budget.reserve(original.request.id), base = { ...original.request, reservation }, { requestHash: _hash, ...semantic } = base; void _hash
      const request = { ...base, requestHash: extensionDigest({ protocolVersion: 1, pluginId: base.selection.provider!.instance.pluginId, bindingId: base.selection.provider!.bindingId, method: 'provider.start', conversation: base.conversation, payload: semantic }) }
      const ledger = openArtifactFacts(join(root, managedArtifactsRuntimePath(request.scope.owner)), 'facts', artifactFactSchema)
      ledger.append({ ...original, request, state: { ...original.state, reservation }, locator: { ...original.locator, requestHash: request.requestHash } })
      if (settled === 'charged') budget.charge(reservation.id)
      if (settled === 'released') budget.release(reservation.id)
      return { hub: createArtifactHub({ ...f.options, dataDir: root, budget }), budget }
    }
    const before = make('reserved'), after = make('charged'), released = make('released')
    expect(before.hub.view().tasks[0].status).toBe('cancelled'); expect(before.hub.view().tasks[0].reservation.state).toBe('released')
    expect(after.hub.view().tasks[0].status).toBe('outcome_unknown'); expect(after.hub.view().tasks[0].reservation.state).toBe('uncertain')
    expect(released.hub.view().tasks[0].status).toBe('cancelled'); expect(released.hub.view().tasks[0].reservation.state).toBe('released')
  })
  it('validates before reserving and releases quota if the first task append fails', async () => {
    const f = setup(); await f.register(); await f.select()
    const reserve = f.budget.reserve, spy = vi.spyOn(f.budget, 'reserve')
    await expect(f.hub.start(f.input(), { ...f.settings, timeoutMs: -1 })).rejects.toThrow()
    expect(spy).not.toHaveBeenCalled()
    let reservationId = ''
    spy.mockImplementation((id, cost) => {
      const reservation = reserve(id, cost); reservationId = reservation.id
      renameSync(join(f.root, managedArtifactsRuntimePath(f.auth.lease.scope.owner), 'facts.jsonl'), join(f.root, managedArtifactsRuntimePath(f.auth.lease.scope.owner), 'facts-preserved.jsonl'))
      return reservation
    })
    await expect(f.hub.start(f.input(), f.settings)).rejects.toThrow()
    expect(f.request).not.toHaveBeenCalled(); expect(f.budget.get(reservationId)?.state).toBe('released')
    expect(f.hub.view().tasks).toEqual([])
  })
  it('uses the issuer clock for leases and retains validity after an unknown outcome', async () => {
    const f = setup(); f.clock.advanceBy(2 * 86400000)
    await f.register(); await f.select()
    f.request.mockImplementationOnce(() => new Promise(() => {}))
    const pending = f.hub.start(f.input(), f.settings); await microtasks(); f.clock.advanceBy(5000); await pending
    const task = f.hub.view().tasks[0]; expect(task.status).toBe('outcome_unknown')
    f.cut()
    expect(f.hub.command({ type: 'provider.task.reconcile', taskId: task.id, expectedRevision: task.revision }, 'book:1')).toBe('stale-conversation')
    expect(f.request).toHaveBeenCalledTimes(1)
  })
  it('refuses quiet-time generation and arbitrary fallback; bad provider bytes never become ready', async () => {
    const f = setup(); await f.register(); await f.select(); f.setQuiet(true)
    await expect(f.hub.start(f.input(), f.settings)).rejects.toThrow(); f.setQuiet(false)
    await expect(f.hub.start(f.input(), { ...f.settings, fallback: { kind: 'builtin', assetId: 'unapproved' } })).rejects.toThrow()
    f.offer.sha256 = 'a'.repeat(64)
    const output = await f.hub.start(f.input(), f.settings)
    expect(output.artifact).toBeNull(); expect(f.hub.view().tasks[0].status).toBe('outcome_unknown'); expect(f.hub.view().artifacts).toHaveLength(0)
  })
  it('cannot resurrect a superseded task by reselecting its provider and querying it', async () => {
    const f = setup(); await f.register(); await f.select()
    f.request.mockImplementationOnce(async input => { if (input.method !== 'provider.start') throw new Error('fixture'); const r = input.payload.request; return { kind: 'provider', result: { kind: 'pending', task: { taskId: r.id, generationId: r.generationId, operationId: r.operationId, requestHash: r.requestHash, upstreamTaskId: 'pending' } } } })
    await f.hub.start(f.input(), f.settings); f.cut()
    const task = f.hub.view().tasks[0]; expect(task.waitEnded).toBe('superseded')
    expect(f.hub.command({ type: 'provider.task.reconcile', taskId: task.id, expectedRevision: task.revision }, 'book:1')).toBe('stale-conversation')
    expect(f.request.mock.calls.filter(([input]) => input.method === 'provider.status')).toHaveLength(0)
  })
  it('separates exact visit cache entries and makes a new generation for a new visit', async () => {
    const f = setup(); await f.register(); await f.select()
    const settings = { ...f.settings, cache: { namespace: 'world-scene' as const, parametersHash: sha('scene'), visitId: 'visit-one' } }
    const first = await f.hub.start(f.input(), settings), same = await f.hub.start(f.input(), settings)
    const second = await f.hub.start(f.input(), { ...settings, cache: { ...settings.cache, visitId: 'visit-two' } })
    expect(same.cached).toBe(true); expect(second.cached).toBe(false)
    expect(first.artifact!.ref.id).not.toBe(second.artifact!.ref.id)
    expect(first.artifact!.ref.sha256).toBe(second.artifact!.ref.sha256)
    expect(f.hub.view().tasks[0].generationId).not.toBe(f.hub.view().tasks[1].generationId)
    expect(f.request.mock.calls.filter(([input]) => input.method === 'provider.start')).toHaveLength(2)
  })
  it('supports world-scoped host providers when extension scope is null, honors bypassCache, and rejects third-party world publish', async () => {
    const f = setup()
    const validPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
    const validPng2 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
    const worldScope: ExtensionScope = { owner: { userId: 'u-world', characterId: 'taozi', profileId: 'p1', dataRootId: 'd1' }, worldId: 'lca.world.test', projectId: null }
    const root = mkdtempSync(join(tmpdir(), 'lca-hub-world-host-'))
    const budget = openArtifactBudget({ root, clock: f.clock, atomic: body => body() })
    budget.configure({ dailyCalls: 4, dailyMaximum: null })
    let seq = 0
    const worldHub = createArtifactHub({
      ...f.options,
      dataDir: root,
      budget,
      scope: () => null,
      worldAllowed: worldId => worldId === 'lca.world.test',
      worldScope: worldId => worldId === 'lca.world.test' ? worldScope : null,
      fallbackAllowed: (assetId, s) => s?.worldId === 'lca.world.test' && assetId === 'bookstore-day',
    })
    const hostBinding = worldHub.registerHostProvider({
      id: 'lca.image.service',
      version: 1,
      name: 'Image Service',
      kinds: ['image'],
      outputMimeTypes: ['image/png'],
      maxOutputBytes: 1024 * 1024,
      supportsStatus: false,
      supportsCancel: false,
      idempotency: 'none',
    }, async () => {
      seq++
      return { kind: 'ready', mime: 'image/png', title: `scene-${seq}`, bytes: seq === 1 ? validPng : validPng2 }
    })
    const baseSettings = {
      kind: 'image' as const,
      mime: 'image/png' as const,
      maximumBytes: 1024 * 1024,
      timeoutMs: 5000,
      cache: { namespace: 'world-scene' as const, parametersHash: sha('scene-params'), visitId: 'visit-1' },
      fallback: { kind: 'builtin' as const, assetId: 'bookstore-day' },
      providerOverride: hostBinding,
      sceneGate: async (bytes: Buffer, request: import('../../src/shared/artifact-providers').ArtifactTaskRequest) => ({
        bytes, receipt: { policy: 'paper-v1' as const, visitId: 'visit-1', briefHash: sha('scene-params'), imageHash: sha(bytes),
          requestHash: request.requestHash, observer: 'fixture', observationId: 'checked', observedAtMs: f.clock.nowMs() },
      }),
    }
    const unreviewed = worldHub.issueInput({ scope: worldScope, conversation: null, text: 'unverified', sources: [], usage: 'illustration', valid: () => true })
    await expect(worldHub.start(unreviewed, { ...baseSettings, sceneGate: undefined })).rejects.toMatchObject({ code: 'permission-denied' })
    expect(seq).toBe(0)
    const permit1 = worldHub.issueInput({ scope: worldScope, conversation: null, text: '{"visitId":"visit-1"}', sources: [], usage: 'illustration', valid: () => true })
    const res1 = await worldHub.start(permit1, baseSettings)
    expect(res1.cached).toBe(false)
    expect(res1.artifact).not.toBeNull()
    expect(seq).toBe(1)

    const permit2 = worldHub.issueInput({ scope: worldScope, conversation: null, text: '{"visitId":"visit-1"}', sources: [], usage: 'illustration', valid: () => true })
    const res2 = await worldHub.start(permit2, baseSettings)
    expect(res2.cached).toBe(true)
    expect(res2.artifact?.ref.id).toBe(res1.artifact?.ref.id)
    expect(seq).toBe(1)

    const permit3 = worldHub.issueInput({ scope: worldScope, conversation: null, text: '{"visitId":"visit-1"}', sources: [], usage: 'illustration', valid: () => true })
    const res3 = await worldHub.start(permit3, { ...baseSettings, bypassCache: true })
    expect(res3.cached).toBe(false)
    expect(res3.artifact?.ref.id).not.toBe(res1.artifact?.ref.id)
    expect(seq).toBe(2)

    const token1 = worldHub.issueViewToken(res1.artifact!.ref.id, 'book:win1')
    expect(token1).toBeTruthy()
    expect(worldHub.command({ type: 'artifact.hide', viewToken: token1! }, 'book:win1')).toBeUndefined()
    expect(worldHub.artifactInfo(res1.artifact!.ref.id)?.hidden).toBe(true)
    expect(worldHub.readUser({ viewToken: token1!, offset: 0 }, 'book:win1')).toEqual({ ok: false, error: 'permission-denied' })

    const unhideToken = worldHub.issueViewToken(res1.artifact!.ref.id, 'book:win1')
    expect(unhideToken).toBeTruthy()
    expect(worldHub.command({ type: 'artifact.show', viewToken: unhideToken! }, 'book:win1')).toBeUndefined()
    const tokenAfterShow = worldHub.issueViewToken(res1.artifact!.ref.id, 'book:win1')
    expect(worldHub.readUser({ viewToken: tokenAfterShow!, offset: 0 }, 'book:win1')).toMatchObject({ ok: true, totalBytes: validPng.length })

    // Third-party DSH adapter publish stays locked to baseScope (rejected when baseScope is null or worldId !== null)
    const badPublish = await worldHub.publish({
      protocolVersion: 1,
      instance: { pluginId: 'ext.test', instanceId: 'i1', generation: 1 },
      bindingId: 'b1',
      capabilityLease: 'lease-1',
      operationId: 'op-1',
      requestHash: 'b'.repeat(64),
      conversation: null,
      method: 'providers.register',
      payload: f.declaration,
    }, {
      lease: { id: 'lease-1', bindingId: 'b1', phase: 'active', scope: worldScope, capabilities: ['providers.register', 'artifacts.publish'], authorities: [], instance: { pluginId: 'ext.test', instanceId: 'i1', generation: 1 }, issuedAtMs: 0, expiresAtMs: f.clock.nowMs() + 60000 },
      current: () => true,
    })
    expect(badPublish).toEqual({ ok: false, error: 'scope-mismatch' })
  })
})

it.each([false, true])('reconciles a world override without a saved selection (restart=%s)', async restart => {
  const f = setup()
  await f.register()
  f.request.mockImplementationOnce(async input => {
    if (input.method !== 'provider.start') throw new Error('unexpected method')
    const { id, generationId, operationId, requestHash } = input.payload.request
    return { kind: 'provider', result: { kind: 'pending', task: { taskId: id, generationId, operationId, requestHash, upstreamTaskId: 'upstream' } } }
  })
  await f.hub.start(f.input(), { ...f.settings, providerOverride: f.hub.view().providers[0].binding })
  expect(f.hub.view().tasks[0].status).toBe('pending')
  const current = restart ? setup(f, 2) : f
  if (restart) await current.register()
  const task = current.hub.view().tasks[0]
  expect(current.hub.command({ type: 'provider.task.reconcile', taskId: task.id, expectedRevision: task.revision }, 'book:1')).toBeUndefined()
  await microtasks()
  expect(current.hub.view().tasks[0].status).toBe('ready')
})

it('releases only the orphan named in the owner reserve intent', () => {
  const f = setup()
  const first = f.budget.reserve('interrupted'), other = f.budget.reserve('other-owner')
  const intent = join(f.root, managedArtifactsRuntimePath(f.auth.lease.scope.owner), 'pending-reserve.json')
  writeFileSync(intent, JSON.stringify({ taskId: first.taskId }))
  setup(f)
  expect(existsSync(intent)).toBe(false)
  expect(f.budget.get(first.id)?.state).toBe('released')
  expect(f.budget.get(other.id)?.state).toBe('reserved')
})

it('finishes a publication-only import once across replay and concurrent retry', async () => {
  const f = setup()
  const { capabilityLease, ...request } = f.envelope('artifacts.offer', f.offer, 'interrupted')
  expect(capabilityLease).toBe(f.auth.lease.id)
  openArtifactFacts(join(f.root, managedArtifactsRuntimePath(f.auth.lease.scope.owner)), 'facts', artifactFactSchema)
    .append({ kind: 'publication', scope: f.auth.lease.scope, request, atMs: f.clock.nowMs() })
  const g = setup(f)
  const publish = () => g.publish('artifacts.offer', g.offer, 'interrupted')
  const first = publish()
  expect(await publish()).toMatchObject({ ok: false, error: 'busy' })
  expect((await first).ok).toBe(true)
  expect((await publish()).ok).toBe(true)
  expect(g.hub.view().artifacts).toHaveLength(1)
  expect(g.request).toHaveBeenCalledTimes(1)
  expect(g.hub.records().filter(row => row.kind === 'publication')).toHaveLength(1)
})

it('archives offline book artifacts until their source is retired', async () => {
  const f = setup(undefined, 1, null)
  expect((await f.publish('artifacts.offer', f.offer)).ok).toBe(true)
  f.hub.disconnected()
  expect(f.hub.archiveArtifacts()).toHaveLength(1)
  f.retire()
  expect(f.hub.archiveArtifacts()).toEqual([])
})

describe('world-scene late reconciliation after timeout or restart (#99)', () => {
  function setupWorldScene(previous?: { root: string; resourceRoot: string }, generation = 1, recoverSceneGate?: Parameters<typeof createArtifactHub>[0]['recoverSceneGate']) {
    const root = previous?.root ?? mkdtempSync(join(tmpdir(), 'lca-scene-hub-'))
    const resourceRoot = previous?.resourceRoot ?? mkdtempSync(join(tmpdir(), 'lca-scene-usage-'))
    const clock = createManualClock(1000)
    const budget = openArtifactBudget({ root: resourceRoot, clock, atomic: body => body() })
    if (!previous) budget.configure({ dailyCalls: 20, dailyMaximum: null })
    const scope: ExtensionScope = { owner: { userId: 'user', characterId: 'taozi', profileId: 'profile', dataRootId: 'data' }, worldId: 'lca.local', projectId: null }
    const conversation = { sessionId: 'session', revision: 'revision', turnId: 'turn' }
    const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
    const source = { bindingId: 'binding', id: 'scene-source', version: 1, sha256: sha('scene-source') }
    const lease: ExtensionLease = {
      id: 'lease-' + generation,
      bindingId: 'binding',
      instance: { pluginId: 'acme.scenes', instanceId: 'instance', generation },
      scope,
      phase: 'active',
      capabilities: ['artifacts.publish', 'providers.register'],
      authorities: [],
      issuedAtMs: 0,
      expiresAtMs: 1000000,
    }
    const auth = { lease, current: () => true }
    const declaration: ArtifactProviderDeclaration = {
      id: 'scene-artist',
      version: 1,
      name: '场景绘制者',
      kinds: ['image'],
      outputMimeTypes: ['image/png'],
      maxOutputBytes: 4096,
      supportsStatus: true,
      supportsCancel: true,
      idempotency: 'operation-id',
    }
    const offer: ArtifactOffer = {
      id: 'scene-offer',
      version: 1,
      title: '世界场景插图',
      mime: 'image/png',
      bytes: bytes.length,
      sha256: sha(bytes),
      sources: [source],
      usage: 'illustration',
      worldEffect: 'none',
      createdAtMs: 1000,
      expiresAtMs: 100000,
    }
    const request = vi.fn(async (input: ArtifactHostRequest): Promise<ArtifactHostReply> => {
      if (input.method === 'artifacts.read') {
        const { grant, offset, maximumBytes } = input.payload
        const chunk = bytes.subarray(offset, offset + maximumBytes)
        return { kind: 'chunk', chunk: { grantId: grant.id, offerId: grant.offer.id, offset, bytes: chunk.length, totalBytes: bytes.length, sha256: sha(chunk), base64: chunk.toString('base64') } }
      }
      if (input.method === 'provider.status') {
        return { kind: 'provider', result: { kind: 'output', task: { ...input.payload, upstreamTaskId: input.payload.upstreamTaskId ?? 'upstream-scene' }, offer } }
      }
      if (input.method === 'provider.cancel') {
        return { kind: 'provider', result: { kind: 'cancelled', task: input.payload } }
      }
      return { kind: 'error', error: 'unavailable' }
    })
    const hub = createArtifactHub({
      dataDir: root,
      clock,
      budget,
      scope: () => scope,
      conversation: () => conversation,
      blocked: () => false,
      quiet: () => false,
      safeText: (text: string) => text,
      changed: vi.fn(),
      sourceAllowed: () => true,
      fallbackAllowed: () => true,
      ...(recoverSceneGate ? { recoverSceneGate } : {}),
      request,
    })
    const envelope = (method: ArtifactPortRequest['method'], payload: unknown, operationId: string = randomUUID()) => artifactPortRequestSchema.parse({
      protocolVersion: 1,
      instance: lease.instance,
      bindingId: lease.bindingId,
      capabilityLease: lease.id,
      operationId,
      conversation: null,
      method,
      payload,
      requestHash: extensionDigest({ protocolVersion: 1, pluginId: lease.instance.pluginId, bindingId: lease.bindingId, method, conversation: null, payload }),
    })
    const publish = (method: ArtifactPortRequest['method'], payload: unknown) => hub.publish(envelope(method, payload), auth)
    const registerAndSelect = async () => {
      expect((await publish('providers.register', declaration)).ok).toBe(true)
      const view = hub.view()
      if (!view.selections.some(s => s.kind === 'image')) {
        expect(hub.command({ type: 'provider.select', kind: 'image', provider: view.providers[0].binding, expectedRevision: 0 }, 'book:1')).toBeUndefined()
      }
    }
    const validGate = (briefHash = sha('scene-brief')) => async (candidate: Buffer, req: Parameters<NonNullable<Parameters<typeof hub.start>[1]['sceneGate']>>[1]) => ({
      bytes: candidate,
      receipt: {
        policy: 'paper-v1' as const,
        visitId: req.cache!.visitId!,
        briefHash,
        imageHash: sha(candidate),
        requestHash: req.requestHash,
        observer: 'taozi',
        observationId: 'obs-scene-1',
        observedAtMs: clock.nowMs(),
      },
    })
    const startTimedOutScene = async (gate = validGate()) => {
      let release!: (reply: ArtifactHostReply) => void
      request.mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
      const permit = hub.issueInput({ scope, conversation, text: '海堤微风场景', sources: [source], usage: 'illustration', valid: () => true })
      const running = hub.start(permit, {
        kind: 'image',
        mime: 'image/png',
        maximumBytes: 4096,
        timeoutMs: 5000,
        cache: { namespace: 'world-scene', parametersHash: sha('scene-brief'), visitId: 'visit-coast-1' },
        fallback: { kind: 'none' },
        sceneGate: gate,
      })
      clock.advanceBy(6000)
      release({ kind: 'error', error: 'timeout' })
      await running
      const task = hub.view().tasks[0]
      expect(task.status).toBe('outcome_unknown')
      expect(task.waitEnded).toBe('timeout')
      return task
    }
    return { root, resourceRoot, clock, hub, request, registerAndSelect, validGate, startTimedOutScene }
  }

  it('keeps sceneGate across in-process timeout and verifies late status delivery past original request deadline', async () => {
    const f = setupWorldScene()
    await f.registerAndSelect()
    const timedOut = await f.startTimedOutScene()
    expect(f.clock.nowMs()).toBeGreaterThanOrEqual(timedOut.createdAtMs + 5000)

    expect(f.hub.command({ type: 'provider.task.reconcile', taskId: timedOut.id, expectedRevision: timedOut.revision }, 'book:1')).toBeUndefined()
    await microtasks()

    const settled = f.hub.view().tasks[0]
    expect(settled.status).toBe('ready')
    expect(settled.output).not.toBeNull()
    expect(f.hub.view().artifacts).toHaveLength(1)
  })

  it('reconstructs sceneGate via recoverSceneGate after restart and reconciles delivered scene output', async () => {
    const f = setupWorldScene()
    await f.registerAndSelect()
    const timedOut = await f.startTimedOutScene()

    const restarted = setupWorldScene(f, 2, (req) => async (candidate) => ({
      bytes: candidate,
      receipt: {
        policy: 'paper-v1',
        visitId: req.cache!.visitId!,
        briefHash: req.cache!.parametersHash,
        imageHash: sha(candidate),
        requestHash: req.requestHash,
        observer: 'taozi',
        observationId: 'obs-reconcile-1',
        observedAtMs: restarted.clock.nowMs(),
      },
    }))
    restarted.clock.advanceBy(8000)
    await restarted.registerAndSelect()
    const persisted = restarted.hub.view().tasks[0]
    expect(persisted.id).toBe(timedOut.id)
    expect(persisted.status).toBe('outcome_unknown')

    expect(restarted.hub.command({ type: 'provider.task.reconcile', taskId: persisted.id, expectedRevision: persisted.revision }, 'book:1')).toBeUndefined()
    await microtasks()

    const settled = restarted.hub.view().tasks[0]
    expect(settled.status).toBe('ready')
    expect(settled.output).not.toBeNull()
  })

  it('still fails closed when late scene receipt mismatches briefHash or scene version', async () => {
    const f = setupWorldScene()
    await f.registerAndSelect()
    const timedOut = await f.startTimedOutScene(f.validGate(sha('wrong-scene-brief')))

    expect(f.hub.command({ type: 'provider.task.reconcile', taskId: timedOut.id, expectedRevision: timedOut.revision }, 'book:1')).toBeUndefined()
    await microtasks()

    const settled = f.hub.view().tasks[0]
    expect(settled.status).toBe('failed')
    expect(settled.error).toBe('invalid')
    expect(f.hub.view().artifacts).toHaveLength(0)
  })
})
