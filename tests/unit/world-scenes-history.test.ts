import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { deflateSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { openArtifactBudget } from '../../src/main/artifacts/budget'
import { createArtifactHub } from '../../src/main/artifacts/hub'
import { createManagedArtifactStore } from '../../src/main/artifacts/managed-store'
import { exportPrivateSave, stagePrivateSave, validatePrivateSave } from '../../src/main/backup/archive'
import { applyPendingRestore, queueRestore } from '../../src/main/backup/restore'
import { createManualClock } from '../../src/main/clock'
import { openDocumentVault } from '../../src/main/documents/vault'
import { openEvidenceVault } from '../../src/main/mail/evidence-vault'
import { openMemoryRepository } from '../../src/main/memory/repository'
import { openSessionStore } from '../../src/main/store/session'
import { createBuiltinWorldRegistry } from '../../src/main/world/builtin'
import { createWorldScenes, type WorldScenesHistoricalVignette } from '../../src/main/world/scenes'
import {
  exportWorldScenesHistory,
  hasWorldScenesHistoryArtifact,
  inspectWorldScenesHistory,
  readWorldScenesHistory,
  readWorldScenesHistoryArtifact,
  scenesHistoryBlobPath,
  scenesHistoryPath,
  worldScenesRuntimePath,
  type ScenesHistoryOwner,
} from '../../src/main/world/scenes-history'
import type { ArtifactDescriptor, ArtifactOffer } from '../../src/shared/artifact-providers'
import type { ExtensionScope } from '../../src/shared/extension-contract'
import { LOCAL_WORLD_ID, type WorldItemRecord, type WorldOutingRecord } from '../../src/shared/world'

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = (c & 1) ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function pngChunk(type: string, data: Uint8Array): Buffer {
  const typeBytes = Buffer.from(type, 'ascii')
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length, 0)
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(Buffer.concat([typeBytes, data])), 0)
  return Buffer.concat([len, typeBytes, data, crc])
}

function makeCleanPng(rgb: readonly [number, number, number]): Buffer {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(1, 0)
  ihdr.writeUInt32BE(1, 4)
  ihdr[8] = 8
  ihdr[9] = 2
  const idat = deflateSync(Buffer.from([0, rgb[0], rgb[1], rgb[2]]))
  return Buffer.concat([signature, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', Buffer.alloc(0))])
}

const sha = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex')

function restoreIntoTemp(files: Map<string, Buffer>): string {
  const root = mkdtempSync(join(tmpdir(), 'lca-scenes-history-restored-'))
  for (const [relPath, content] of files) {
    const dest = join(root, relPath)
    mkdirSync(dirname(dest), { recursive: true })
    writeFileSync(dest, content)
  }
  return root
}

function makeFixture() {
  const root = mkdtempSync(join(tmpdir(), 'lca-scenes-history-src-'))
  const owner: ScenesHistoryOwner = { userId: 'local-user', characterId: 'default-character' }
  const pngBytes = makeCleanPng([24, 96, 180])
  const sha256 = sha(pngBytes)
  const source = { bindingId: 'lca-host', id: 'lca.host.image', version: 1, sha256: sha('src') }
  const offer: ArtifactOffer = {
    id: 'artifact-scene-1',
    version: 1,
    title: '旧书店白天场景小图',
    mime: 'image/png',
    bytes: pngBytes.length,
    sha256,
    sources: [source],
    usage: 'illustration',
    worldEffect: 'none',
    createdAtMs: 1_700_000_000_000,
    expiresAtMs: 1_700_000_600_000,
  }
  createManagedArtifactStore(root).write(offer, pngBytes)

  const worldScope: ExtensionScope = {
    owner: { ...owner, profileId: 'old-profile', dataRootId: 'old-root' },
    projectId: null,
    worldId: LOCAL_WORLD_ID,
  }
  const descriptor: ArtifactDescriptor = {
    ref: { id: 'artifact-scene-1', sha256 },
    title: offer.title,
    mime: 'image/png',
    bytes: pngBytes.length,
    scope: worldScope,
    sources: [source],
    usage: 'illustration',
    worldEffect: 'none',
    createdAtMs: offer.createdAtMs,
    origin: {
      kind: 'provider', taskId: 'task-1', generationId: 'gen-1', requestHash: sha('request'),
      provider: { id: 'lca.host.image', version: 1, bindingId: 'lca-host',
        instance: { pluginId: 'lca.host.image', instanceId: 'host-1', generation: 1 } },
      sceneReceipt: { policy: 'paper-v1', visitId: 'outing-bookstore-1', imageHash: sha256, requestHash: sha('request'),
        briefHash: sha('brief'), observer: 'fixture', observationId: 'verified-1', observedAtMs: offer.createdAtMs },
    },
  }
  const vignette: WorldScenesHistoricalVignette = {
    owner,
    visitId: 'outing-bookstore-1',
    worldId: LOCAL_WORLD_ID,
    placeId: 'lca.place.bookstore',
    dayKey: '2023-11-15',
    daypart: 'day',
    status: 'ready',
    generationId: 'gen-1',
    taskId: 'task-1',
    artifact: descriptor.ref,
    fallbackAssetKey: 'bookstore-window-day',
    sourceLabel: 'OpenAI 生图接口',
    hidden: false,
    error: null,
    atMs: 1_700_000_500_000,
  }
  const files = exportWorldScenesHistory(root, owner, [vignette], [{ descriptor, hidden: false }])
  return { root, owner, pngBytes, descriptor, vignette, files }
}

describe('world scenes .lca-save history (IM04)', () => {
  it('round-trips read-only scene vignettes & PNG blobs, blocks mutation, re-exports cleanly, and degrades missing blobs', () => {
    const f = makeFixture()
    expect(inspectWorldScenesHistory(f.files, f.owner).vignettes).toHaveLength(1)

    const restoredRoot = restoreIntoTemp(f.files)
    const clock = createManualClock(1_700_000_800_000)
    const budget = openArtifactBudget({ root: join(restoredRoot, 'budget'), clock, atomic: fn => fn() })
    const registry = createBuiltinWorldRegistry()
    const history = readWorldScenesHistory(restoredRoot, f.owner)
    const scope: ExtensionScope = { owner: { ...f.owner, profileId: 'new', dataRootId: 'new' }, projectId: null, worldId: null }
    const hub = createArtifactHub({
      dataDir: restoredRoot,
      clock,
      budget,
      historyOwner: () => f.owner,
      scope: () => scope,
      worldAllowed: id => registry.hasWorld(id),
      worldScope: id => ({ ...scope, worldId: id }),
      conversation: () => ({ sessionId: 's', revision: 'r', turnId: 'idle' }),
      hasHistoricalBytes: descriptor => hasWorldScenesHistoryArtifact(restoredRoot, descriptor),
      readHistoricalBytes: descriptor => readWorldScenesHistoryArtifact(restoredRoot, descriptor),
      blocked: () => false,
      quiet: () => false,
      safeText: t => t,
      changed: () => {},
      sourceAllowed: () => false,
      fallbackAllowed: assetId => registry.hasAdoptedAsset(assetId),
      request: async () => ({ kind: 'error' as const, error: 'unavailable' as const }),
    })
    hub.loadHistoricalArtifacts(history.artifacts)

    const outings: WorldOutingRecord[] = [{
      id: 'outing-bookstore-1',
      place: 'lca.place.bookstore',
      worldId: LOCAL_WORLD_ID,
      authority: 'local-rule',
      source: { kind: 'pack', packId: 'lca.place.bookstore', packVersion: '1.2.0' },
      startsAtMs: 1_700_000_000_000,
      returnsAtMs: 1_700_000_600_000,
      acquiredAtMs: 1_700_000_310_000,
      item: null,
      status: 'returned',
      settledAtMs: 1_700_000_600_000,
      offline: false,
      visit: {
        schemaVersion: 1,
        decisionId: null,
        departedAtMs: 1_700_000_000_000,
        selection: {
          ruleVersion: '1.0.0',
          seed: 'c'.repeat(64),
          visitIndex: 1,
          daypart: 'day',
          recent: [],
          detailCooldownFallback: false,
          eventCooldownFallback: false,
        },
        plannedEvent: null,
        details: [],
        events: [],
      },
    }]
    const items: WorldItemRecord[] = []
    const scenes = createWorldScenes({
      dataDir: restoredRoot,
      clock,
      atomic: fn => fn(),
      budget,
      hub,
      life: { facts: () => ({ outings, items }) },
      registry,
      worldScope: id => ({ ...scope, worldId: id }),
      readImageService: async () => null,
      changed: () => {},
    })
    scenes.loadHistoricalRecords(history.vignettes)

    try {
      const view = scenes.view('book:1')
      expect(view.items).toHaveLength(1)
      const item = view.items[0]
      expect(item.historical).toBe(true)
      expect(item.canRegenerate).toBe(false)
      expect(item.status).toBe('ready')
      expect(item.viewToken).toBeTruthy()

      const read = hub.readUser({ viewToken: item.viewToken, offset: 0 }, 'book:1')
      expect(read.ok && Buffer.from(read.base64, 'base64').equals(f.pngBytes)).toBe(true)

      expect(scenes.command({ type: 'world.scenes.regenerate', visitId: item.visitId }, 'book:1')).toBe('permission-denied')
      expect(hub.command({ type: 'artifact.hide', viewToken: item.viewToken! }, 'book:1')).toBe('permission-denied')

      const reexported = exportWorldScenesHistory(restoredRoot, f.owner, scenes.exportHistoricalRecords(), hub.archiveWorldArtifacts())
      expect([...reexported.keys()].sort()).toEqual([...f.files.keys()].sort())
      expect(inspectWorldScenesHistory(reexported, f.owner).vignettes).toHaveLength(1)

      // Deleting restored historical blob cleanly degrades the historical entry to static-fallback
      unlinkSync(join(restoredRoot, scenesHistoryBlobPath(f.descriptor.ref.sha256)))
      const degraded = scenes.view('book:1').items[0]
      expect(degraded.status).toBe('static-fallback')
      expect(degraded.fallbackAssetKey).toBe('bookstore-window-day')
      expect(degraded.viewToken).toBeNull()
    } finally {
      scenes.close()
      hub.close()
    }
  })

  it('rejects tampered PNGs, cross-owner scope, wrong MIME/usage descriptors, and unreferenced blobs', () => {
    const f = makeFixture()
    expect(() => inspectWorldScenesHistory(f.files, { ...f.owner, userId: 'other-user' })).toThrow()

    const metaPath = scenesHistoryPath(f.owner)
    const parsed = JSON.parse(f.files.get(metaPath)!.toString('utf8'))

    const mismatched = structuredClone(parsed)
    mismatched.artifacts[0].descriptor.origin.sceneReceipt.imageHash = '0'.repeat(64)
    expect(() => inspectWorldScenesHistory(new Map(f.files).set(metaPath, Buffer.from(JSON.stringify(mismatched))), f.owner))
      .toThrow('WORLD_SCENES_RECEIPT_MISMATCH')
    const otherVisit = structuredClone(parsed)
    otherVisit.vignettes[0].visitId = 'different-visit'
    expect(() => inspectWorldScenesHistory(new Map(f.files).set(metaPath, Buffer.from(JSON.stringify(otherVisit))), f.owner))
      .toThrow('WORLD_SCENES_VISIT_MISMATCH')
    const old = structuredClone(f.descriptor)
    if (old.origin.kind === 'provider') delete old.origin.sceneReceipt
    const unverified = exportWorldScenesHistory(f.root, f.owner, [f.vignette], [{ descriptor: old, hidden: false }])
    const fallback = inspectWorldScenesHistory(unverified, f.owner)
    expect(fallback.artifacts).toHaveLength(0)
    expect(fallback.vignettes[0]).toMatchObject({ status: 'static-fallback', artifact: null })

    const wrongOwner = new Map(f.files)
    wrongOwner.set(metaPath, Buffer.from(JSON.stringify({ ...parsed, owner: { ...f.owner, characterId: 'other' } })))
    expect(() => inspectWorldScenesHistory(wrongOwner, f.owner)).toThrow()

    const badDescriptor = structuredClone(parsed)
    badDescriptor.artifacts[0].descriptor.mime = 'text/plain'
    const badMime = new Map(f.files)
    badMime.set(metaPath, Buffer.from(JSON.stringify(badDescriptor)))
    expect(() => inspectWorldScenesHistory(badMime, f.owner)).toThrow()

    const badUsageDescriptor = structuredClone(parsed)
    badUsageDescriptor.artifacts[0].descriptor.usage = 'deliverable'
    const badUsage = new Map(f.files)
    badUsage.set(metaPath, Buffer.from(JSON.stringify(badUsageDescriptor)))
    expect(() => inspectWorldScenesHistory(badUsage, f.owner)).toThrow()

    const tamperedPng = new Map(f.files)
    tamperedPng.set(scenesHistoryBlobPath(f.descriptor.ref.sha256), Buffer.from('not-a-valid-png-bytes'))
    expect(() => inspectWorldScenesHistory(tamperedPng, f.owner)).toThrow()

    const extraBlob = new Map(f.files)
    extraBlob.set(scenesHistoryBlobPath('a'.repeat(64)), makeCleanPng([1, 2, 3]))
    expect(() => inspectWorldScenesHistory(extraBlob, f.owner)).toThrow('WORLD_SCENES_HISTORY_EXTRA')

    expect(exportWorldScenesHistory(mkdtempSync(join(tmpdir(), 'lca-scenes-empty-')), f.owner, [], []).size).toBe(0)
  })

  it('retires post-save world-scenes directory reversibly during private save restore', async () => {
    const root = mkdtempSync(join(tmpdir(), 'lca-scenes-backup-'))
    const clock = createManualClock(1_700_000_700_000)
    const owner = { userId: 'local-user', characterId: 'default-character' }
    const store = openSessionStore(root, owner, clock)
    const memory = openMemoryRepository(root, store)
    const evidence = openEvidenceVault(root, owner)
    const documents = openDocumentVault(root, owner)

    const f = makeFixture()
    let staged: Awaited<ReturnType<typeof stagePrivateSave>>
    let safetyId: string
    try {
      const saved = await exportPrivateSave({
        root,
        store,
        clock,
        source: 'fake',
        fileFilteringEnabled: false,
        scenesHistory: () => f.files,
      })
      const validated = await validatePrivateSave(saved.bytes, owner, 'fake')
      expect(inspectWorldScenesHistory(validated.files, owner).vignettes).toHaveLength(1)

      staged = await stagePrivateSave(root, saved.bytes, owner, 'fake')
      mkdirSync(join(root, worldScenesRuntimePath(owner)), { recursive: true })
      writeFileSync(join(root, worldScenesRuntimePath(owner), 'post-save-canary.txt'), 'POST_SAVE_SCENES', 'utf8')
      const safety = await exportPrivateSave({ root, store, clock, source: 'fake', fileFilteringEnabled: false })
      safetyId = safety.manifest.archiveId
    } finally {
      memory.close()
      evidence.close()
      documents.close()
      store.close()
    }

    queueRestore(root, staged!.restoreId, safetyId!)
    clock.advanceBy(60_000)
    const receipt = await applyPendingRestore(root, owner, 'fake', clock)
    expect(receipt?.status).toBe('restored')
    expect(existsSync(join(root, worldScenesRuntimePath(owner), 'post-save-canary.txt'))).toBe(false)
    expect(existsSync(join(staged!.stage, 'rollback', worldScenesRuntimePath(owner), 'post-save-canary.txt'))).toBe(true)
    const restoredHistory = readWorldScenesHistory(root, owner)
    expect(restoredHistory.vignettes).toHaveLength(1)
    expect(readWorldScenesHistoryArtifact(root, f.descriptor).equals(f.pngBytes)).toBe(true)
  })
})

it('exports more than 256 visits and descriptors within an exact byte budget', () => {
  const f = makeFixture()
  const artifacts = Array.from({ length: 257 }, (_, i) => {
    const descriptor = structuredClone(f.descriptor)
    descriptor.ref.id = 'id-' + i
    if (descriptor.origin.kind === 'provider') descriptor.origin.sceneReceipt!.visitId = 'visit-' + descriptor.ref.id
    return { descriptor, hidden: false }
  })
  const visits = artifacts.map(({ descriptor }) => ({ ...f.vignette, visitId: 'visit-' + descriptor.ref.id, artifact: descriptor.ref }))
  const save = (limit?: number) => exportWorldScenesHistory(f.root, f.owner, visits, artifacts, limit)
  const files = save()
  expect(inspectWorldScenesHistory(files, f.owner).vignettes).toHaveLength(257)
  const size = [...files.values()].reduce((sum, file) => sum + file.length, 0)
  expect(() => save(size - 1)).toThrowError(expect.objectContaining({ code: 'file-too-large' }))
  expect(save(size).size).toBe(2)
})
