import { describe, expect, it } from 'vitest'
import { ARTIFACT_CHUNK_BYTES, ARTIFACT_MAX_BYTES, artifactBudgetPolicySchema, artifactCacheKeySchema, artifactChunkSchema, artifactDescriptorSchema, artifactHostReplySchema, artifactHostRequestSchema, artifactOfferSchema, artifactProviderCommandSchema, artifactProviderDeclarationSchema, artifactProvidersViewSchema, artifactProviderSelectionSchema, artifactTaskRequestSchema, artifactTaskStateSchema } from '../../src/shared/artifact-providers'

const hash = 'a'.repeat(64), instance = { pluginId: 'acme.images', instanceId: 'instance', generation: 1 }
const scope = { owner: { userId: 'user', characterId: 'character', profileId: 'profile', dataRootId: 'data-root' }, worldId: 'lca.local', projectId: null }
const provider = { id: 'illustration', version: 1, bindingId: 'binding', instance }
const stableProvider = { id: provider.id, version: provider.version, bindingId: provider.bindingId }
const source = { bindingId: 'binding', id: 'source', version: 1, sha256: hash }
const offer = { id: 'offered-image', version: 1, title: '场景小图', mime: 'image/png', bytes: 4, sha256: hash, sources: [source], usage: 'illustration', worldEffect: 'none', createdAtMs: 1000, expiresAtMs: 10000 }
const reservation = { id: 'reservation', ledgerId: 'ledger', taskId: 'task', dayKey: '2026-11-10', calls: 1, maximum: null, state: 'reserved', atMs: 1000 }
const selection = { revision: 1, kind: 'image', provider }
const cache = { namespace: 'world-scene', scope, provider: stableProvider, inputHash: hash, parametersHash: hash, visitId: 'visit' }
const request = { id: 'task', generationId: 'generation', operationId: 'operation', requestHash: hash, scope, conversation: null, selection, inputHash: hash, sources: [source], usage: 'illustration', worldEffect: 'none',
  output: { mime: 'image/png', maximumBytes: 1024 }, reservation, createdAtMs: 1000, deadlineAtMs: 10000, cache, fallback: { kind: 'builtin', assetId: 'approved-place' } }
const envelope = { protocolVersion: 1, instance, bindingId: 'binding', capabilityLease: 'lease', operationId: 'operation', requestHash: hash, conversation: null }
const state = { id: 'task', generationId: 'generation', revision: 1, provider, status: 'reserved', attemptedAtMs: null, createdAtMs: 1000, updatedAtMs: 1000,
  reservation, output: null, waitEnded: 'none', error: null, fallback: { kind: 'none' } }

describe('controlled artifacts and provider contract (not runtime acceptance)', () => {
  it('keeps the safe projection bounded and refuses renderer prompts, paths and claimed budget authority', () => {
    const view = { revision: 0, providers: [], selections: [], policy: { dailyCalls: 0, dailyMaximum: null }, tasks: [], artifacts: [] }
    expect(artifactProvidersViewSchema.safeParse(view).success).toBe(true)
    expect(artifactProvidersViewSchema.safeParse({ ...view, tasks: Array.from({ length: 65 }, () => state) }).success).toBe(false)
    expect(artifactProvidersViewSchema.safeParse({ ...view, rawInput: 'private' }).success).toBe(false)
    const select = { type: 'provider.select', kind: 'image', provider, expectedRevision: 0 }
    expect(artifactProviderCommandSchema.safeParse(select).success).toBe(true)
    for (const extra of [{ path: 'result.png' }, { prompt: 'new model instruction' }, { approved: true }, { reservation }]) expect(artifactProviderCommandSchema.safeParse({ ...select, ...extra }).success).toBe(false)
  })
  it('accepts bounded metadata and rejects paths, URLs, executable formats and invalid provenance', () => {
    expect(artifactOfferSchema.safeParse(offer).success).toBe(true)
    const descriptor = { ref: { id: 'artifact', sha256: hash }, title: offer.title, mime: offer.mime, bytes: 4, scope, sources: [source], usage: 'illustration', worldEffect: 'none', createdAtMs: 1000,
      origin: { kind: 'provider', provider, taskId: 'task', generationId: 'generation', requestHash: hash } }
    expect(artifactDescriptorSchema.safeParse(descriptor).success).toBe(true)
    for (const bad of [{ path: 'C:/outside/result.png' }, { url: 'https://example.invalid/signed' }, { mime: 'image/svg+xml' }, { mime: 'text/html' }, { bytes: ARTIFACT_MAX_BYTES + 1 }, { worldEffect: 'grant-item' }, { sources: [source, source] }, { expiresAtMs: 1000 }]) expect(artifactOfferSchema.safeParse({ ...offer, ...bad }).success).toBe(false)
    expect(artifactDescriptorSchema.safeParse({ ...descriptor, origin: { ...descriptor.origin, apiKey: 'must-not-cross' } }).success).toBe(false)
    expect(artifactDescriptorSchema.safeParse({ ...descriptor, ref: { id: '../other', sha256: hash } }).success).toBe(false)
  })
  it('separates declarations, explicit host selection and completed output', () => {
    const declared = { id: 'p', version: 1, name: '合成图片供应者', kinds: ['image'], outputMimeTypes: ['image/png'], maxOutputBytes: 1024, supportsStatus: true, supportsCancel: false, idempotency: 'operation-id' }
    expect(artifactProviderDeclarationSchema.safeParse(declared).success).toBe(true)
    expect(artifactProviderSelectionSchema.safeParse({ ...selection, provider: null }).success).toBe(true)
    for (const bad of [{ ready: true }, { selected: true }, { apiKey: 'secret' }, { endpoint: 'https://example.invalid' }, { kinds: ['file'] }]) expect(artifactProviderDeclarationSchema.safeParse({ ...declared, ...bad }).success).toBe(false)
    expect(artifactTaskRequestSchema.safeParse({ ...request, selection: { ...selection, provider: null } }).success).toBe(false)
    expect(artifactTaskStateSchema.safeParse({ ...state, status: 'ready' }).success).toBe(false)
  })
  it('binds the budget and exact request to current provider, scope, input and visit', () => {
    expect(artifactTaskRequestSchema.safeParse(request).success).toBe(true)
    for (const bad of [{ reservation: { ...reservation, taskId: 'another' } }, { reservation: { ...reservation, state: 'released' } }, { output: { mime: 'audio/wav', maximumBytes: 1024 } }, { deadlineAtMs: 1000 },
      { cache: { ...cache, inputHash: 'b'.repeat(64) } }, { cache: { ...cache, provider: { ...stableProvider, bindingId: 'another' } } }, { cache: { ...cache, scope: { ...scope, projectId: 'another' } } }, { worldEffect: 'work-receipt' }]) expect(artifactTaskRequestSchema.safeParse({ ...request, ...bad }).success).toBe(false)
    expect(artifactCacheKeySchema.safeParse({ ...cache, visitId: null }).success).toBe(false)
    expect(artifactCacheKeySchema.safeParse({ ...cache, scope: { ...scope, worldId: null } }).success).toBe(false)
    expect(artifactTaskRequestSchema.safeParse({ ...request, selection: { ...selection, provider: { ...provider, instance: { ...instance, generation: 2 } } } }).success).toBe(true)
  })
  it('never substitutes a fallback picture for a real deliverable or actual generation', () => {
    expect(artifactTaskRequestSchema.safeParse({ ...request, usage: 'deliverable' }).success).toBe(false)
    expect(artifactTaskRequestSchema.safeParse({ ...request, usage: 'deliverable', fallback: { kind: 'none' } }).success).toBe(true)
    expect(artifactTaskStateSchema.safeParse({ ...state, status: 'failed', error: 'unavailable', reservation: { ...reservation, state: 'released' }, fallback: request.fallback }).success).toBe(true)
    expect(artifactTaskStateSchema.safeParse({ ...state, status: 'ready', fallback: request.fallback }).success).toBe(false)
  })
  it('separates not-dispatched cancellation from unknown upstream effect and never implies refunds', () => {
    expect(artifactBudgetPolicySchema.safeParse({ dailyCalls: 0, dailyMaximum: null }).success).toBe(true)
    expect(artifactBudgetPolicySchema.safeParse({ dailyCalls: 0, dailyMaximum: null, unlimited: true }).success).toBe(true)
    expect(artifactBudgetPolicySchema.safeParse({ dailyCalls: 5, dailyMaximum: null, unlimited: true }).success).toBe(false)
    expect(artifactBudgetPolicySchema.safeParse({ dailyCalls: 0, dailyMaximum: { currency: 'USD', micros: 1000 }, unlimited: true }).success).toBe(false)
    expect(artifactBudgetPolicySchema.safeParse({ dailyCalls: -1, dailyMaximum: null }).success).toBe(false)
    expect(artifactTaskStateSchema.safeParse(state).success).toBe(true)
    expect(artifactTaskStateSchema.safeParse({ ...state, status: 'cancelled', waitEnded: 'cancelled', error: 'cancelled', reservation: { ...reservation, state: 'released' } }).success).toBe(true)
    const unknown = { ...state, attemptedAtMs: 1000, status: 'outcome_unknown', waitEnded: 'timeout', error: 'outcome-unknown', reservation: { ...reservation, state: 'uncertain' } }
    expect(artifactTaskStateSchema.safeParse(unknown).success).toBe(true)
    expect(artifactTaskStateSchema.safeParse({ ...unknown, reservation: { ...reservation, state: 'released' } }).success).toBe(false)
    expect(artifactTaskStateSchema.safeParse({ ...unknown, attemptedAtMs: null }).success).toBe(false)
    expect(artifactTaskStateSchema.safeParse({ ...unknown, status: 'cancelled', error: 'cancelled', reservation: { ...reservation, state: 'charged' } }).success).toBe(true)
    expect(artifactTaskStateSchema.safeParse({ ...state, attemptedAtMs: 2000, updatedAtMs: 1000 }).success).toBe(false)
  })
  it('binds private start and byte grants without accepting arbitrary read or write locations', () => {
    const start = { ...envelope, method: 'provider.start', payload: { request, input: { kind: 'text', text: '获准的场景描述', inputGrantId: 'grant' } } }
    expect(artifactHostRequestSchema.safeParse(start).success).toBe(true)
    for (const bad of [{ bindingId: 'other' }, { instance: { ...instance, generation: 2 } }, { operationId: 'other' }, { requestHash: 'b'.repeat(64) }, { conversation: { sessionId: 's', revision: 'r', turnId: 't' } }]) expect(artifactHostRequestSchema.safeParse({ ...start, ...bad }).success).toBe(false)
    const read = { ...envelope, method: 'artifacts.read', payload: { grant: { id: 'read', offer, scope, bindingId: 'binding', instance, maximumBytes: 4, expiresAtMs: 9000 }, offset: 0, maximumBytes: 4 } }
    expect(artifactHostRequestSchema.safeParse(read).success).toBe(true)
    expect(artifactHostRequestSchema.safeParse({ ...read, payload: { ...read.payload, path: '/etc/passwd' } }).success).toBe(false)
    expect(artifactHostRequestSchema.safeParse({ ...read, payload: { ...read.payload, offset: 4 } }).success).toBe(false)
    expect(artifactHostRequestSchema.safeParse({ ...read, payload: { ...read.payload, maximumBytes: 5 } }).success).toBe(false)
  })
  it('bounds chunks and private replies without counting an offered output as verified', () => {
    const chunk = { grantId: 'read', offerId: 'offered-image', sha256: hash, offset: 0, bytes: 4, totalBytes: 4, base64: 'dGVzdA==' }
    expect(artifactChunkSchema.safeParse(chunk).success).toBe(true)
    for (const bad of [{ bytes: 3 }, { bytes: ARTIFACT_CHUNK_BYTES + 1 }, { offset: 1 }, { base64: '%%%!' }, { base64: 'dGVzdA==\n' }, { path: 'output.png' }]) expect(artifactChunkSchema.safeParse({ ...chunk, ...bad }).success).toBe(false)
    const task = { taskId: 'task', generationId: 'generation', operationId: 'operation', requestHash: hash, upstreamTaskId: 'upstream' }
    expect(artifactHostReplySchema.safeParse({ kind: 'provider', result: { kind: 'output', task, offer } }).success).toBe(true)
    expect(artifactHostReplySchema.safeParse({ kind: 'provider', result: { kind: 'output', task, offer, completed: true } }).success).toBe(false)
    expect(artifactHostReplySchema.safeParse({ kind: 'provider', result: { kind: 'cancelled', task, refund: true } }).success).toBe(false)
  })
})
