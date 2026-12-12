import { createHash } from 'node:crypto'
import { existsSync, readFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { createManualClock } from '../../src/main/clock'
import { createArtifactHub } from '../../src/main/artifacts/hub'
import { openArtifactBudget } from '../../src/main/artifacts/budget'
import { createManagedArtifactStore } from '../../src/main/artifacts/managed-store'
import { openArtifactFacts } from '../../src/main/artifacts/facts'
import { artifactFactSchema } from '../../src/main/artifacts/ledger'
import { createExtensionPorts } from '../../src/main/extensions/ports'
import { managedArtifactsRuntimePath, exportExtensionHistory, historyPath, inspectExtensionHistory, readExtensionHistory, type HistoryOwner } from '../../src/main/extensions/history'
import type { ArtifactDescriptor, ArtifactOffer } from '../../src/shared/artifact-providers'
import type { ExtensionPortsView } from '../../src/shared/extension-ports'

const digest = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex')
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'lca-history-source-')), bytes = Buffer.from('BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:original-identity\r\nSEQUENCE:7\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n')
  const owner = { userId: 'user', characterId: 'taozi' }, source = { bindingId: 'binding', id: 'source', version: 4, sha256: digest('source') }
  const offer: ArtifactOffer = { id: 'offer', version: 1, title: '原始日历', mime: 'text/calendar', bytes: bytes.length, sha256: digest(bytes), sources: [source], usage: 'deliverable', worldEffect: 'none', createdAtMs: 1000, expiresAtMs: 2000 }
  createManagedArtifactStore(root).write(offer, bytes)
  const descriptor: ArtifactDescriptor = { ref: { id: 'original-file', sha256: offer.sha256 }, title: offer.title, mime: offer.mime, bytes: offer.bytes,
    scope: { owner: { ...owner, profileId: 'old-profile', dataRootId: 'old-root' }, projectId: null, worldId: null }, sources: offer.sources, usage: 'deliverable', worldEffect: 'none', createdAtMs: 1000,
    origin: { kind: 'import', bindingId: 'binding', instance: { pluginId: 'fixture', instanceId: 'instance', generation: 1 }, operationId: 'old-operation' } }
  const view: ExtensionPortsView = { revision: 1, events: [], originals: [], decisions: [], schedules: [], records: [{ bindingId: 'binding', available: true,
    snapshot: { id: 'items', cursor: 'cursor', previousCursor: null, title: '校园记录', asOfMs: 1000, complete: false, health: 'partial', summary: '还有一页未读。', tombstones: [],
      items: [{ id: 'item', version: 1, source, title: '仍无日期的事项', category: '任务', status: { label: '已确认', tone: 'neutral' }, fields: [{ label: '日期', value: '未提供日期' }], originalIds: [] }] } }] }
  const files = exportExtensionHistory(root, owner, view, [{ descriptor, hidden: false }])
  return { owner, files, descriptor, bytes, root, view }
}
function restore(files: Map<string, Buffer>) {
  const root = mkdtempSync(join(tmpdir(), 'lca-history-restored-'))
  for (const [path, bytes] of files) { const target = join(root, path); mkdirSync(dirname(target), { recursive: true }); writeFileSync(target, bytes) }
  return root
}

describe('limited private-save extension history', () => {
  it('migrates only verified blobs and facts for this character and leaves the shared store intact', () => {
    const f = fixture(), legacy = join(f.root, 'managed-artifacts'), facts = openArtifactFacts(legacy, 'facts', artifactFactSchema)
    const other = { ...f.descriptor, scope: { ...f.descriptor.scope, owner: { ...f.descriptor.scope.owner, characterId: 'sibling' } } }
    facts.append({ kind: 'artifact', descriptor: f.descriptor })
    facts.append({ kind: 'artifact', descriptor: other })
    facts.append({ kind: 'visibility', scope: other.scope, id: other.ref.id, hidden: true, atMs: 1000 })
    const original = readFileSync(join(legacy, 'facts.jsonl'))
    const clock = createManualClock(1500)
    const budget = openArtifactBudget({ root: join(f.root, 'budget'), clock, atomic: body => body() })
    const options = { dataDir: f.root, clock, budget, scope: () => f.descriptor.scope, conversation: () => ({ sessionId: 's', revision: 'r', turnId: 't' }),
      quiet: () => true, blocked: () => false, changed: () => {}, safeText: (s: string) => s, sourceAllowed: () => true,
      fallbackAllowed: () => false, request: vi.fn() }
    for (let restart = 0; restart < 2; restart++) {
      const hub = createArtifactHub(options)
      expect(hub.records()).toEqual([{ kind: 'artifact', descriptor: f.descriptor }])
      expect(readFileSync(join(f.root, managedArtifactsRuntimePath(f.owner), 'blobs', f.descriptor.ref.sha256 + '.blob'))).toEqual(f.bytes)
      expect(readFileSync(join(legacy, 'facts.jsonl'))).toEqual(original)
      hub.close()
    }
    writeFileSync(join(legacy, 'facts.jsonl'), 'torn')
    const sibling = createArtifactHub({ ...options, scope: () => other.scope })
    expect(sibling.records()).toEqual([])
    expect(existsSync(join(f.root, managedArtifactsRuntimePath(other.scope.owner), 'facts.jsonl'))).toBe(false)
    expect(readFileSync(join(legacy, 'facts.jsonl'), 'utf8')).toBe('torn')
    sibling.close()
  })
  it('keeps a collection called schedule distinct from the schedule snapshot on export', () => {
    const f = fixture()
    f.view.records![0].snapshot.id = 'schedule'
    f.view.schedules.push({ bindingId: 'binding', focusTokens: {}, snapshot: { cursor: 'schedule-cursor', previousCursor: null,
      asOfMs: 1000, complete: true, sourceHealth: 'ready', window: { startsAtMs: 1000, endsAtMs: 2000 }, items: [], tombstones: [] } })
    const files = exportExtensionHistory(f.root, f.owner, f.view, [])
    const history = inspectExtensionHistory(files, f.owner)
    expect(history.collections).toHaveLength(2)
    expect(history.collections.map(row => row.title).sort()).toEqual(['日程历史', '校园记录'].sort())
    expect(new Set(history.collections.map(row => row.id)).size).toBe(2)
  })
  it.each([false, true])('round-trips immutable files without a plugin or lease, with pre-restore ledger %s', (withOldLedger) => {
    const f = fixture(), root = restore(f.files), clock = createManualClock(2000)
    let owner: HistoryOwner = f.owner
    const request = vi.fn(async () => ({ kind: 'error' as const, error: 'unavailable' as const }))
    const ports = createExtensionPorts({ dataDir: root, clock, historyOwner: () => owner, scope: () => null, conversation: () => ({ sessionId: 'new', revision: 'new', turnId: 'idle' }),
      quiet: () => true, blocked: () => false, deliveryBusy: () => false, changed: () => {}, safeText: value => value, retireSources: () => {}, request,
      deliver: async () => false, cancelDelivery: () => {}, privacy: () => ({ route: 'isolated', model: null }) })
    const budget = openArtifactBudget({ root: join(root, 'budget'), clock, atomic: body => body() })
    if (withOldLedger) openArtifactFacts(join(root, 'managed-artifacts'), 'facts', artifactFactSchema).append({ kind: 'artifact', descriptor: f.descriptor })
    const hub = createArtifactHub({ dataDir: root, clock, budget, historyOwner: () => owner, scope: () => withOldLedger ? f.descriptor.scope : null, conversation: () => ({ sessionId: 'new', revision: 'new', turnId: 'idle' }),
      quiet: () => true, blocked: () => false, changed: () => {}, safeText: value => value, sourceAllowed: () => false, fallbackAllowed: () => false, request })
    try {
      expect(ports.view().records).toHaveLength(1)
      expect(ports.view().records![0]).toMatchObject({ available: false, snapshot: { complete: false, health: 'stale', items: [{ title: '仍无日期的事项' }] } })
      expect(ports.view().decisions).toEqual([]); expect(ports.view().events).toEqual([]); expect(ports.successfulInputs('binding')).toEqual([])
      const saved = hub.view('book:1').artifacts[0]
      expect(saved.historical).toBe(true)
      expect(hub.records().filter(row => row.kind === 'artifact')).toHaveLength(withOldLedger ? 1 : 0)
      expect(saved.descriptor).toEqual(f.descriptor)
      const read = hub.readUser({ viewToken: saved.viewToken, offset: 0 }, 'book:1')
      expect(read.ok && Buffer.from(read.base64, 'base64').equals(f.bytes)).toBe(true)
      expect(request).not.toHaveBeenCalled()
      const again = exportExtensionHistory(root, owner, ports.view(), hub.archiveArtifacts())
      expect([...again.keys()].sort()).toEqual([...f.files.keys()].sort())
      owner = { ...owner, characterId: 'other' }
      expect(ports.view().records).toEqual([]); expect(hub.view('book:1').artifacts).toEqual([])
      expect(hub.readUser({ viewToken: saved.viewToken, offset: 0 }, 'book:1')).toMatchObject({ ok: false, error: 'permission-denied' })
    } finally { ports.close(); hub.close() }
  })
  it('rejects a changed owner, extra authority, altered bytes and unreferenced archive files', () => {
    const f = fixture(), metadata = JSON.parse(f.files.get(historyPath(f.owner))!.toString())
    expect(() => inspectExtensionHistory(f.files, { ...f.owner, userId: 'other' })).toThrow()
    for (const value of [{ ...metadata, grants: ['old-grant'] }, { ...metadata, owner: { ...f.owner, characterId: 'other' } }]) {
      const files = new Map(f.files); files.set(historyPath(f.owner), Buffer.from(JSON.stringify(value)))
      expect(() => inspectExtensionHistory(files, f.owner)).toThrow()
    }
    const altered = new Map(f.files); altered.set('extension-history/blobs/' + f.descriptor.ref.sha256 + '.blob', Buffer.from('changed'))
    expect(() => inspectExtensionHistory(altered, f.owner)).toThrow()
    const extra = new Map(f.files); extra.set('extension-history/blobs/' + 'b'.repeat(64) + '.blob', Buffer.from('unreferenced'))
    expect(() => inspectExtensionHistory(extra, f.owner)).toThrow()
    expect(readExtensionHistory(mkdtempSync(join(tmpdir(), 'lca-no-history-')), f.owner).collections).toEqual([])
  })
})

it('exports 513 descriptors sharing one blob and checks the remaining bytes', () => {
  const f = fixture()
  const artifacts = Array.from({ length: 513 }, (_, i) => ({ descriptor: { ...f.descriptor, ref: { ...f.descriptor.ref, id: 'id-' + i } }, hidden: false }))
  const save = (limit?: number) => exportExtensionHistory(f.root, f.owner, f.view, artifacts, limit)
  const files = save()
  expect(inspectExtensionHistory(files, f.owner).artifacts).toHaveLength(513)
  const size = [...files.values()].reduce((sum, file) => sum + file.length, 0)
  expect(() => save(size - 1)).toThrowError(expect.objectContaining({ code: 'file-too-large' }))
  expect(save(size).size).toBe(2)
})
