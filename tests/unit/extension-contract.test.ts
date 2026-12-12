import { describe, expect, expectTypeOf, it } from 'vitest'
import { manifestSchema } from '../../src/main/plugins/manifest'
import { worldContentManifestSchema } from '../../src/shared/world-schema'
import { WORLD_AUTHORITIES } from '../../src/shared/world'
import {
  EXTENSION_CAPABILITIES, EXTENSION_ERRORS, extensionArtifactSchema, extensionCodeManifestSchema, extensionHandshakeSchema,
  extensionLeaseSchema, extensionLifecycleSchema, extensionManifestSchema, extensionOperationReceiptSchema,
} from '../../src/shared/extension-contract'
import type { ExtensionCallEnvelope, ExtensionCodeManifest, ExtensionScope } from '../../src/shared/extension-contract'
import {
  extensionBookCommandSchema, extensionChoiceProofSchema, extensionDecisionSchema, extensionDeliveryReceiptSchema,
  extensionEventSchema, extensionFocusLinkSchema, extensionHostRequestSchema, extensionOriginalChunkSchema, extensionOriginalGrantSchema, extensionOriginalSchema,
  extensionPortReplySchema, extensionPortRequestSchema, extensionScheduleItemSchema, extensionScheduleSnapshotSchema,
} from '../../src/shared/extension-ports'
import type { ExtensionBookCommand, ExtensionEvent, ExtensionFocusLink } from '../../src/shared/extension-ports'
import type { AppCommand, AppSnapshot, PomodoroPlanInput, PomodoroPlanView } from '../../src/shared'

const hash = 'a'.repeat(64)
const content = { lca: 2, id: 'acme.place', version: '1.0.0', uses: ['world'], content: { places: ['place.json'], assets: 'assets.json' } }
const code = {
  lca: 2, id: 'acme.connector', version: '1.0.0', name: '合成连接器', uses: ['events', 'originals', 'decisions', 'schedules'],
  hostApi: { major: 1, minimumMinor: 0 }, dsh: { directory: 'adapter', engine: '0.2.2-rc.1', package: '@acme/connector' },
  service: { protocol: 'mcp', connectionKey: 'connection', permissions: ['read', 'write'] },
  capabilities: { required: ['service.describe', 'service.read', 'events.publish', 'originals.provide', 'decisions.publish', 'decisions.resolve', 'schedules.publish'], optional: [] },
  dependencies: [], exclusiveSlots: [], configSchema: [{ key: 'connection', label: '连接', type: 'string', required: true, secret: false, maxLength: 160 }], dataSchemaVersion: 1,
}
const scope: ExtensionScope = { owner: { userId: 'u', characterId: 'taozi', profileId: 'profile-a', dataRootId: 'data-a' }, projectId: null, worldId: null }
const instance = { pluginId: 'acme.connector', instanceId: 'instance-1', generation: 3 }
const conversation = { sessionId: 'session-1', revision: 'revision-after-cut', turnId: 'turn-7' }
const source = { bindingId: 'binding-1', id: 'source-1', version: 4, sha256: hash }
const event = { id: 'event-1', version: 2, dedupeKey: 'changed:4', origin: 'change', authority: 'external-observation', worldId: null, title: '安排有变化', summary: '有一条待核对的变化。', sources: [source], occurredAtMs: 100, expiresAtMs: 200, urgency: 'normal', batchKey: 'updates' }
const original = { id: 'original-1', source, title: '测试资料', mediaType: 'text/plain', totalChars: 100, expiresAtMs: 300 }
const decision = { id: 'case-1', version: 2, source, title: '是否接受改期', summary: '原时间和新时间不同。', optionsHash: hash, options: [{ key: 'accept', label: '接受', effect: '更新安排' }, { key: 'reject', label: '保留原安排', effect: '拒绝本次变化' }], expectedVersions: [{ id: 'item-1', version: 7 }], expiresAtMs: 200 }
const receipt = { operationId: 'op-1', requestHash: hash, bindingId: 'binding-1', outcome: 'committed', effect: 'confirmed', error: null, atMs: 150, externalReceiptId: 'remote-1', versions: [{ id: 'item-1', version: 8 }] }

describe('extension manifest compatibility and declaration boundary', () => {
  it('keeps pure WB01 and v1 manifests independent; new code requires the DSH declaration', () => {
    expect(extensionManifestSchema.parse(content)).toEqual(worldContentManifestSchema.parse(content))
    expectTypeOf(extensionCodeManifestSchema.parse(code)).toEqualTypeOf<ExtensionCodeManifest>()
    const v1 = { apiVersion: 1, id: 'acme.legacy', version: '1.0.0', name: '旧本地包', description: 'legacy', privacy: 'none', permissions: ['local-code'], entry: 'index.cjs', tools: [] }
    expect(manifestSchema.safeParse(v1).success).toBe(true)
    expect(extensionManifestSchema.safeParse(v1).success).toBe(false)
    expect(manifestSchema.safeParse(code).success).toBe(false)
    expect(worldContentManifestSchema.safeParse(code).success).toBe(false)
    for (const extra of [{ entry: 'index.cjs' }, { dsh: code.dsh }, { service: code.service }, { uses: ['world', 'events'] }, { content: { ...content.content, places: ['execute.js'] } }]) {
      expect(extensionManifestSchema.safeParse({ ...content, ...extra }).success, JSON.stringify(extra)).toBe(false)
    }
  })

  it('rejects undeclared capabilities, dependency ambiguity and executable configuration', () => {
    for (const patch of [
      { uses: ['events', 'events'] }, { uses: ['tools'] }, { capabilities: { required: ['events.publish'], optional: ['events.publish'] } },
      { capabilities: { required: ['patchCore'], optional: [] } }, { hostApi: { major: 2, minimumMinor: 0 } },
      { dsh: { ...code.dsh, engine: 'latest' } }, { dsh: { ...code.dsh, directory: '../adapter' } },
      { service: { ...code.service, command: 'python app.py' } }, { service: { ...code.service, url: 'http://private.invalid' } },
      { dependencies: [{ id: code.id, version: '1.0.0' }] }, { dependencies: [{ id: 'acme.base', version: '*' }] },
      { dependencies: [{ id: 'acme.base', version: '1.0.0' }, { id: 'acme.base', version: '2.0.0' }] },
      { configSchema: [...code.configSchema, ...code.configSchema] }, { configSchema: [{ type: 'script', key: 'hook', code: 'require("fs")' }] },
      { configSchema: [{ key: 'connection', label: '连接', type: 'integer', required: true, min: 3, max: 2 }] },
    ]) expect(extensionCodeManifestSchema.safeParse({ ...code, ...patch }).success, JSON.stringify(patch)).toBe(false)
    expect(extensionCodeManifestSchema.safeParse({ ...code, uses: [...code.uses, 'world'], content: content.content }).success).toBe(true)
  })

  it('describes all regular artifact files without allowing aliases or external paths', () => {
    const artifact = { sha256: hash, files: [{ path: 'manifest.json', sha256: hash, bytes: 10 }, { path: 'adapter/package.json', sha256: hash, bytes: 20 }, { path: 'adapter/index.js', sha256: hash, bytes: 30 }] }
    expect(extensionArtifactSchema.parse(artifact)).toEqual(artifact)
    for (const path of ['../elsewhere', 'C:/secret', 'adapter\\index.js', 'adapter/./index.js', '/absolute']) expect(extensionArtifactSchema.safeParse({ ...artifact, files: [{ path, bytes: 1, sha256: hash }] }).success).toBe(false)
    expect(extensionArtifactSchema.safeParse({ ...artifact, files: [...artifact.files, { path: 'MANIFEST.JSON', sha256: hash, bytes: 10 }] }).success).toBe(false)
    expect(extensionArtifactSchema.safeParse({ ...artifact, files: [{ path: 'link', target: '../private', bytes: 0, sha256: hash }] }).success).toBe(false)
  })
})

describe('identity, lifecycle and outcome contracts', () => {
  it('accepts only the client-scoped event presentation token, never claimed receipt facts', () => {
    const input = { type: 'extension.event.presented', viewToken: 'host-token-1' }
    expect(extensionBookCommandSchema.parse(input)).toEqual(input)
    for (const patch of [{ clientId: 'other' }, { eventId: 'claimed' }, { presentedAtMs: 100 }, { confirmed_by_user: true }, { viewToken: '' }]) {
      expect(extensionBookCommandSchema.safeParse({ ...input, ...patch }).success).toBe(false)
    }
    expectTypeOf<NonNullable<AppSnapshot['extensionPorts']>['events'][number]['event']>().toEqualTypeOf<ExtensionEvent>()
  })
  it('keeps host scope out of caller envelopes and separates generation from conversation revision', () => {
    const request = { protocolVersion: 1, instance, bindingId: 'binding-1', capabilityLease: 'lease-1', operationId: 'op-1', requestHash: hash, conversation, method: 'events.publish', payload: event }
    expectTypeOf(extensionPortRequestSchema.parse(request)).toExtend<ExtensionCallEnvelope<unknown>>()
    expect(extensionPortRequestSchema.parse(request).conversation?.revision).toBe('revision-after-cut')
    for (const patch of [{ scope }, { owner: scope.owner }, { generation: 4 }, { confirmed_by_user: true }, { method: 'patchCore' }, { instance: { ...instance, generation: 'revision-after-cut' } }, { conversation: { ...conversation, revision: 3 } }]) {
      expect(extensionPortRequestSchema.safeParse({ ...request, ...patch }).success, JSON.stringify(patch)).toBe(false)
    }
    // Well-formed forged IDs still parse. The host must match its transport binding at three checkpoints.
    expect(extensionPortRequestSchema.safeParse({ ...request, bindingId: 'someone-else' }).success).toBe(true)
  })

  it('restricts prepare/reconciliation leases to read-only service access', () => {
    const lease = { id: 'lease-1', bindingId: 'binding-1', instance, scope, phase: 'prepare', capabilities: ['service.describe', 'service.read'], authorities: [], issuedAtMs: 100, expiresAtMs: 200 }
    expect(extensionLeaseSchema.safeParse(lease).success).toBe(true)
    for (const phase of ['prepare', 'reconcile']) for (const capability of EXTENSION_CAPABILITIES.filter((value) => !['service.describe', 'service.read'].includes(value))) {
      expect(extensionLeaseSchema.safeParse({ ...lease, phase, capabilities: [capability] }).success).toBe(false)
    }
    expect(extensionLeaseSchema.safeParse({ ...lease, expiresAtMs: 100 }).success).toBe(false)
    expect(extensionLeaseSchema.safeParse({ ...lease, phase: 'active', authorities: [...WORLD_AUTHORITIES] }).success).toBe(true)
    expect(extensionHandshakeSchema.safeParse({ protocolVersion: 1, packageId: code.id, packageVersion: code.version, supportedCapabilities: ['events.publish'], startScan: true }).success).toBe(false)
  })

  it('cannot describe an active revoked instance or claim disposed resources that remain live', () => {
    const state = { instance, revision: 1, fingerprint: hash, enabledIntent: true, phase: 'active', admitsCalls: true, error: null, stop: 'not-requested', affectedSessions: 0, resources: { tools: 1, subscriptions: 1, schedules: 1, calls: 0 } }
    expect(extensionLifecycleSchema.safeParse(state).success).toBe(true)
    for (const patch of [{ phase: 'paused' }, { enabledIntent: false }, { stop: 'disposed' }, { stop: 'restart-required' }, { phase: 'stopping' }, { phase: 'inactive', admitsCalls: false }]) expect(extensionLifecycleSchema.safeParse({ ...state, ...patch }).success).toBe(false)
    expect(extensionLifecycleSchema.safeParse({ ...state, phase: 'stopping', admitsCalls: false, stop: 'restart-required', affectedSessions: 3 }).success).toBe(true)
  })

  it('keeps unknown external effects distinct from cancelled and accepts only fixed errors', () => {
    expect(extensionOperationReceiptSchema.parse(receipt)).toEqual(receipt)
    expect(extensionOperationReceiptSchema.safeParse({ ...receipt, outcome: 'outcome_unknown', effect: 'possible', error: 'outcome-unknown' }).success).toBe(true)
    for (const patch of [{ outcome: 'cancelled', effect: 'possible' }, { outcome: 'outcome_unknown', effect: 'none', error: 'outcome-unknown' }, { outcome: 'committed', error: 'timeout' }, { outcome: 'rejected', error: null }, { requestHash: 'hash later' }, { rawResponse: 'private' }]) expect(extensionOperationReceiptSchema.safeParse({ ...receipt, ...patch }).success).toBe(false)
    for (const error of EXTENSION_ERRORS) expect(extensionPortReplySchema.safeParse({ ok: false, error }).success).toBe(true)
    expect(extensionPortReplySchema.safeParse({ ok: false, error: 'exception', stack: 'private-path' }).success).toBe(false)
  })
})

describe('event and original contracts', () => {
  it('separates queued events, actual book presentation and successful model input', () => {
    expectTypeOf(extensionEventSchema.parse(event)).toEqualTypeOf<ExtensionEvent>()
    expect(extensionEventSchema.safeParse({ ...event, expiresAtMs: 100 }).success).toBe(false)
    expect(extensionEventSchema.safeParse({ ...event, wakeImmediately: true }).success).toBe(false)
    const delivery = { id: 'delivery-1', eventId: event.id, eventVersion: 2, channel: 'book', status: 'queued', atMs: 110, conversation: null, presentationId: null }
    expect(extensionDeliveryReceiptSchema.safeParse(delivery).success).toBe(true)
    expect(extensionDeliveryReceiptSchema.safeParse({ ...delivery, status: 'presented' }).success).toBe(false)
    expect(extensionDeliveryReceiptSchema.safeParse({ ...delivery, status: 'presented', presentationId: 'actual-render' }).success).toBe(true)
    expect(extensionDeliveryReceiptSchema.safeParse({ ...delivery, status: 'input-succeeded', presentationId: 'actual-render' }).success).toBe(false)
    expect(extensionDeliveryReceiptSchema.safeParse({ ...delivery, channel: 'model', status: 'input-succeeded', conversation }).success).toBe(true)
  })

  it('does not put originals or read grants into references and ordinary replies', () => {
    expect(extensionOriginalSchema.parse(original)).toEqual(original)
    for (const patch of [{ text: 'private' }, { path: 'C:/secret' }, { source: { ...source, body: 'private' } }]) expect(extensionOriginalSchema.safeParse({ ...original, ...patch }).success).toBe(false)
    expect(extensionPortReplySchema.safeParse({ ok: true, operation: receipt, text: 'private' }).success).toBe(false)
    const grant = { id: 'grant-1', original, instance, scope, route: 'user', purpose: 'view', conversation: null, sourceLeaseId: null, maxChars: 100, expiresAtMs: 200 }
    expect(extensionOriginalGrantSchema.safeParse(grant).success).toBe(true)
    for (const patch of [{ purpose: 'extract' }, { conversation }, { route: 'follow-main' }, { expiresAtMs: 301 }, { maxChars: 32001 }]) expect(extensionOriginalGrantSchema.safeParse({ ...grant, ...patch }).success).toBe(false)
    for (const route of ['isolated', 'follow-main']) expect(extensionOriginalGrantSchema.safeParse({ ...grant, route, purpose: 'extract', conversation, sourceLeaseId: 'current-source-lease' }).success).toBe(true)
  })

  it('bounds UTF-16 ranges and requires explicit truncation rather than implying a full original', () => {
    const chunk = { grantId: 'grant-1', source, start: 0, end: 3, totalChars: 3, text: 'A😀', sha256: hash, truncated: false }
    expect(extensionOriginalChunkSchema.parse(chunk)).toEqual(chunk)
    expect(extensionOriginalChunkSchema.safeParse({ ...chunk, totalChars: 5, truncated: true }).success).toBe(true)
    for (const patch of [{ totalChars: 5 }, { end: 2 }, { start: -1 }, { end: 4 }, { truncated: true }, { text: 'x'.repeat(32001), end: 32001, totalChars: 32001 }]) expect(extensionOriginalChunkSchema.safeParse({ ...chunk, ...patch }).success).toBe(false)
  })
})

describe('host choice and schedule contracts', () => {
  it('requires exact case/option versions and a separate host presentation and choice proof', () => {
    expect(extensionDecisionSchema.parse(decision)).toEqual(decision)
    for (const patch of [{ optionsHash: undefined }, { options: [decision.options[0], decision.options[0]] }, { expectedVersions: [] }, { confirmed_by_user: true }, { script: 'confirm()' }]) expect(extensionDecisionSchema.safeParse({ ...decision, ...patch }).success).toBe(false)
    const presentation = { id: 'presentation-1', bindingId: source.bindingId, decisionId: decision.id, version: decision.version, optionsHash: hash, clientId: 'book-1', viewToken: 'view-1', conversation, presentedAtMs: 150 }
    const proof = { id: 'proof-1', presentation, optionKey: 'accept', operationId: 'op-1', requestHash: hash, chosenAtMs: 160, expiresAtMs: 190 }
    expect(extensionChoiceProofSchema.parse(proof)).toEqual(proof)
    expect(extensionChoiceProofSchema.safeParse({ ...proof, chosenAtMs: 140 }).success).toBe(false)
    expect(extensionChoiceProofSchema.safeParse({ ...proof, presentation: { ...presentation, conversation: undefined } }).success).toBe(false)
    const resolve = { protocolVersion: 1, instance, bindingId: source.bindingId, capabilityLease: 'lease-1', operationId: proof.operationId, requestHash: hash, conversation, method: 'decisions.resolve', payload: { decision, proof } }
    expect(extensionHostRequestSchema.safeParse(resolve).success).toBe(true)
    for (const patch of [{ conversation: null }, { conversation: { ...conversation, revision: 'retired-revision' } }, { bindingId: 'another-binding' }, { operationId: 'another-operation' }, { payload: { decision: { ...decision, version: 3 }, proof } }, { payload: { decision, proof: { ...proof, optionKey: 'invented' } } }]) expect(extensionHostRequestSchema.safeParse({ ...resolve, ...patch }).success).toBe(false)
    expectTypeOf<ExtensionBookCommand>().toExtend<Omit<AppCommand, 'protocolVersion' | 'requestId' | 'epoch'>>()
    expectTypeOf<AppSnapshot['extensionPorts']>().not.toBeNever()
    expect(extensionBookCommandSchema.safeParse({ type: 'extension.decision.choose', viewToken: 'view-1', optionKey: 'accept' }).success).toBe(true)
    expect(extensionBookCommandSchema.safeParse({ type: 'extension.decision.choose', viewToken: 'view-1', optionKey: 'accept', scope, proof }).success).toBe(false)
  })

  it('retains unknown time, proposal/accepted separation and identity without implying task completion', () => {
    const item = { id: 'item-1', version: 7, source, title: '阅读资料', kind: 'deadline', state: 'confirmed', time: { kind: 'unknown', timeZone: 'Asia/Shanghai' }, location: null, replaces: null, planId: null, blockId: null }
    expect(extensionScheduleItemSchema.parse(item)).toEqual(item)
    expect(extensionScheduleItemSchema.safeParse({ ...item, title: '完整标题'.repeat(100) }).success).toBe(true)
    expect(extensionScheduleItemSchema.safeParse({ ...item, time: { ...item.time, timeZone: 'Invented/Zone' } }).success).toBe(false)
    expect(extensionScheduleItemSchema.safeParse({ ...item, kind: 'block' }).success).toBe(false)
    const block = { ...item, kind: 'block', planId: 'plan-1', blockId: 'block-1', time: { kind: 'interval', startsAtMs: 100, endsAtMs: 200, timeZone: 'Asia/Shanghai' } }
    expect(extensionScheduleItemSchema.safeParse(block).success).toBe(true)
    expect(extensionScheduleItemSchema.safeParse({ ...block, time: { ...block.time, endsAtMs: 100 } }).success).toBe(false)
    expect(extensionScheduleItemSchema.safeParse({ ...block, onPomodoroEnd: 'complete' }).success).toBe(false)
    const snapshot = { cursor: 'cursor-2', asOfMs: 150, sourceHealth: 'ready', window: { startsAtMs: 0, endsAtMs: 1000 }, previousCursor: null, complete: true, items: [item], tombstones: [] }
    expect(extensionScheduleSnapshotSchema.safeParse(snapshot).success).toBe(true)
    expect(extensionScheduleSnapshotSchema.safeParse({ ...snapshot, complete: false }).success).toBe(false)
    expect(extensionScheduleSnapshotSchema.safeParse({ ...snapshot, complete: false, previousCursor: 'cursor-1' }).success).toBe(true)
    expect(extensionScheduleSnapshotSchema.safeParse({ ...snapshot, tombstones: [{ id: item.id, version: 8 }] }).success).toBe(false)
  })
  it('preserves full titles on main-bound focus links without making plan inputs an authorization path', () => {
    const link = { bindingId: 'binding', itemId: 'item', version: 3, planId: 'plan', blockId: 'block', title: '😀'.repeat(16000) }
    expect(extensionFocusLinkSchema.parse(link)).toEqual(link)
    expect(extensionFocusLinkSchema.safeParse({ ...link, title: '题'.repeat(32001) }).success).toBe(false)
    expect(extensionFocusLinkSchema.safeParse({ ...link, title: 'title\nsecond line' }).success).toBe(false)
    expect(extensionFocusLinkSchema.safeParse({ ...link, onPomodoroEnd: 'complete' }).success).toBe(false)
    expectTypeOf<PomodoroPlanView['external']>().toEqualTypeOf<ExtensionFocusLink | undefined>()
    expectTypeOf<'external' extends keyof PomodoroPlanInput ? true : false>().toEqualTypeOf<false>()
    expect(extensionBookCommandSchema.safeParse({ type: 'extension.schedule.focus', viewToken: 'opaque-token', external: link }).success).toBe(false)
  })
})
