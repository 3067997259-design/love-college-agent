import { createHash, randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { deflateSync } from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { openArtifactBudget } from '../../src/main/artifacts/budget'
import { createArtifactHub } from '../../src/main/artifacts/hub'
import { exportPrivateSave, stagePrivateSave, validatePrivateSave } from '../../src/main/backup/archive'
import { applyPendingRestore, queueRestore } from '../../src/main/backup/restore'
import { createManualClock } from '../../src/main/clock'
import { openJournal } from '../../src/main/journal/file'
import { validatePlaceAnimationManifest, resolveWorldAnimationPlayback, type WorldAnimationEnvironment, type WorldSceneAnimationView } from '../../src/shared/world-animations'
import { resolveRendererAnimationPlayback } from '../../src/renderer/src/book/animation/proceduralMath'
import { openSessionStore } from '../../src/main/store/session'
import { openMemoryRepository } from '../../src/main/memory/repository'
import { openEvidenceVault } from '../../src/main/mail/evidence-vault'
import { openDocumentVault } from '../../src/main/documents/vault'
import { projectJournal } from '../../src/main/journal/projection'
import { createLife } from '../../src/main/life/service'
import { lifeTools } from '../../src/main/life/tools'
import { createScheduler } from '../../src/main/scheduler'
import type { SessionStore } from '../../src/main/store/session'
import { builtinWorldPacks, createBuiltinWorldRegistry } from '../../src/main/world/builtin'
import { createContentPacks } from '../../src/main/world/content-packs'
import { extensionPortsRuntimePath, managedArtifactsRuntimePath } from '../../src/main/extensions/history'
import { worldReadingRuntimePath } from '../../src/main/world/reading-history'
import { worldScenesRuntimePath } from '../../src/main/world/scenes-history'
import { contentPackHistoryBlobPath, contentPackHistoryPath, contentPacksRuntimePath, writeContentPackHistoryEntry } from '../../src/main/world/content-pack-history'
import { inspectPackMediaBytes, validateRetainedRasterBytes } from '../../src/main/world/content-pack-media'
import { createMutableWorldRegistry } from '../../src/main/world/registry'
import { createWorldScenes } from '../../src/main/world/scenes'
import { CONTENT_PACK_MAX_DIMENSION, CONTENT_PACK_MAX_FILES, CONTENT_PACK_MAX_RASTER_BYTES, CONTENT_PACK_MAX_VIDEO_BYTES, toContentMediaUrl } from '../../src/shared/content-packs'
import type { WorldItemRecord } from '../../src/shared/world'

vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>()
  return { ...fs, openSync: vi.fn(fs.openSync), readSync: vi.fn(fs.readSync), renameSync: vi.fn(fs.renameSync), readFileSync: vi.fn(fs.readFileSync) }
})

const cleanups: (() => void)[] = []
afterEach(() => {
  vi.resetAllMocks()
  cleanups.splice(0).reverse().forEach((fn) => fn())
})

const owner = { userId: 'test-user', characterId: 'test-character' }
const sha256 = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex')
const ownerKey = sha256(JSON.stringify([owner.userId, owner.characterId]))

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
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

function pngWithScanlines(width: number, height: number, raw: Buffer, interlace = 0): Buffer {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  ihdr[12] = interlace
  return Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', deflateSync(raw)), pngChunk('IEND', Buffer.alloc(0))])
}

function makePng(width = 2, height = 2, fillByte = 0x80): Buffer {
  const stride = 1 + width * 4
  const raw = Buffer.alloc(stride * height)
  for (let y = 0; y < height; y++) {
    raw[y * stride] = 0
    for (let x = 1; x < stride; x++) raw[y * stride + x] = fillByte
  }
  return pngWithScanlines(width, height, raw)
}

function makeVp8lPayload(width = 4, height = 3): Buffer {
  const payload = Buffer.alloc(6)
  payload[0] = 0x2f
  const bits = ((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14)
  payload.writeUInt32LE(bits >>> 0, 1)
  return payload
}

function webpChunk(fourcc: string, payload: Buffer): Buffer {
  const header = Buffer.alloc(8)
  header.write(fourcc, 0, 'ascii')
  header.writeUInt32LE(payload.length, 4)
  const pad = payload.length % 2 === 1 ? Buffer.alloc(1) : Buffer.alloc(0)
  return Buffer.concat([header, payload, pad])
}

function makeVp8lWebp(width = 4, height = 3): Buffer {
  const payload = makeVp8lPayload(width, height)
  const riffSize = 4 + 8 + payload.length
  const out = Buffer.alloc(8 + riffSize)
  out.write('RIFF', 0, 'ascii')
  out.writeUInt32LE(riffSize, 4)
  out.write('WEBP', 8, 'ascii')
  out.write('VP8L', 12, 'ascii')
  out.writeUInt32LE(payload.length, 16)
  payload.copy(out, 20)
  return out
}

function makeVp8xWebp(options: {
  width?: number
  height?: number
  flags?: number
  chunks?: Buffer[]
}): Buffer {
  const width = options.width ?? 4
  const height = options.height ?? 3
  const vp8xPayload = Buffer.alloc(10)
  vp8xPayload[0] = options.flags ?? 0x10
  const wMinus1 = width - 1
  const hMinus1 = height - 1
  vp8xPayload[4] = wMinus1 & 0xff
  vp8xPayload[5] = (wMinus1 >> 8) & 0xff
  vp8xPayload[6] = (wMinus1 >> 16) & 0xff
  vp8xPayload[7] = hMinus1 & 0xff
  vp8xPayload[8] = (hMinus1 >> 8) & 0xff
  vp8xPayload[9] = (hMinus1 >> 16) & 0xff
  const extraChunks = options.chunks ?? [
    webpChunk('ALPH', Buffer.from([0x00, 0x00])),
    webpChunk('VP8L', makeVp8lPayload(width, height)),
  ]
  const body = Buffer.concat([webpChunk('VP8X', vp8xPayload), ...extraChunks])
  const header = Buffer.alloc(12)
  header.write('RIFF', 0, 'ascii')
  header.writeUInt32LE(4 + body.length, 4)
  header.write('WEBP', 8, 'ascii')
  return Buffer.concat([header, body])
}

function makeReal1x1Webp(): Buffer {
  return Buffer.from('UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoBAAEAAwA0JaQAA3AA/vuUAAA=', 'base64')
}

function ebmlEl(idBytes: number[], payload: Buffer): Buffer {
  const sizeBuf = Buffer.alloc(4)
  sizeBuf.writeUInt32BE((0x10000000 | payload.length) >>> 0, 0)
  return Buffer.concat([Buffer.from(idBytes), sizeBuf, payload])
}

function makeWebm(options: { width: number; height: number; includeAudio?: boolean; secondVideo?: { width: number; height: number } }): Buffer {
  const header = ebmlEl([0x1a, 0x45, 0xdf, 0xa3], ebmlEl([0x42, 0x82], Buffer.from('webm', 'ascii')))
  const uint16 = (val: number) => {
    const buf = Buffer.alloc(2)
    buf.writeUInt16BE(val, 0)
    return buf
  }
  const videoTrack = ({ width, height }: { width: number; height: number }) => ebmlEl([0xae], Buffer.concat([
    ebmlEl([0x83], Buffer.from([1])),
    ebmlEl([0xe0], Buffer.concat([
      ebmlEl([0xb0], uint16(width)),
      ebmlEl([0xba], uint16(height)),
    ])),
  ]))
  const audioTrack = options.includeAudio
    ? ebmlEl([0xae], ebmlEl([0x83], Buffer.from([2])))
    : Buffer.alloc(0)
  const videos = options.secondVideo ? [videoTrack(options), videoTrack(options.secondVideo)] : [videoTrack(options)]
  const segment = ebmlEl([0x18, 0x53, 0x80, 0x67], ebmlEl([0x16, 0x54, 0xae, 0x6b], Buffer.concat([...videos, audioTrack])))
  return Buffer.concat([header, segment])
}

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  cleanups.push(() => {
    if (!resolve(dir).startsWith(resolve(tmpdir()))) throw new Error('UNSAFE_TEMP_DIR')
    rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
  })
  return dir
}

interface PackBuildInput {
  packId?: string
  version?: string
  nameZh?: string
  placeNameZh?: string
  placeId?: string
  souvenirId?: string
  souvenirNameZh?: string
  retention?: 'retain-verified-media' | 'text-only'
  allowSaveExport?: boolean
  dependencies?: { id: string; version: string }[]
  withAnimation?: boolean
  omitPlaces?: boolean
  dayFill?: number
  souvenirFill?: number
}

function writeExternalPackDir(targetDir: string, opts: PackBuildInput = {}) {
  const packId = opts.packId ?? 'ext.place.observatory'
  const version = opts.version ?? '1.0.0'
  const placeId = opts.placeId ?? packId
  const souvenirId = opts.souvenirId ?? `${placeId}.lens`
  const assetPrefix = packId.replace(/[^a-z0-9]/g, '-')
  const dayAssetId = `${assetPrefix}-day`
  const eveningAssetId = `${assetPrefix}-evening`
  const nightAssetId = `${assetPrefix}-night`
  const clipAssetId = `${assetPrefix}-dome-clip`
  const dayPng = makePng(2, 2, opts.dayFill ?? 0x40)
  const eveningPng = makePng(2, 2, (opts.dayFill ?? 0x40) + 1)
  const nightWebp = makeReal1x1Webp()
  const souvenirPng = makePng(2, 2, opts.souvenirFill ?? 0x70)
  const shimmerWebm = makeWebm({ width: 8, height: 8, includeAudio: false })

  const daySha = sha256(dayPng)
  const eveningSha = sha256(eveningPng)
  const nightSha = sha256(nightWebp)
  const souvenirSha = sha256(souvenirPng)
  const shimmerSha = sha256(shimmerWebm)

  const manifest = {
    lca: 2,
    id: packId,
    version,
    uses: ['world'],
    name: { zh: opts.nameZh ?? '山坡天文台' },
    description: { zh: '林坡圆顶与星图桌的外部内容包。' },
    hostApi: { major: 1, minimumMinor: 1 },
    ...(opts.dependencies ? { dependencies: opts.dependencies } : {}),
    retention: {
      historicalAssets: opts.retention ?? 'retain-verified-media',
      allowSaveExport: opts.allowSaveExport ?? true,
      license: 'CC-BY-4.0',
    },
    content: {
      places: ['place.json'],
      assets: 'assets.json',
      ...(opts.withAnimation ? { animations: 'animations.json' } : {}),
    },
  }

  const place = opts.omitPlaces
    ? null
    : {
        id: placeId,
        name: { zh: opts.placeNameZh ?? '山坡天文台' },
        note: { zh: '去看星图和圆顶窗' },
        walk: true,
        art: { day: dayAssetId, evening: eveningAssetId, night: nightAssetId },
        souvenirs: [
          { id: souvenirId, name: { zh: opts.souvenirNameZh ?? '星图玻璃片' }, art: souvenirId, sketch: 'leaf' },
        ],
        content: {
          schemaVersion: 1,
          details: [
            { id: `${placeId}.detail.dome`, weight: 5, cooldownVisits: 0, text: { zh: '铜制望远镜合页映着天光。' } },
          ],
          events: [
            {
              id: `${placeId}.event.lens`,
              weight: 5,
              cooldownVisits: 0,
              text: { zh: '在观星台木桌上拾起一枚星图玻璃片。' },
              detailIds: [`${placeId}.detail.dome`],
              dayparts: ['morning', 'day', 'evening', 'night'],
              souvenirId,
            },
          ],
          souvenirs: [
            { id: souvenirId, name: { zh: opts.souvenirNameZh ?? '星图玻璃片' }, appearances: [{ zh: '磨得圆润的淡蓝星图玻璃片。' }] },
          ],
        },
      }

  const assets = {
    assets: [
      { id: dayAssetId, file: 'assets/day.png', mime: 'image/png', bytes: dayPng.length, width: 2, height: 2, sha256: daySha, focus: '50% 50%', align: 'xMidYMid', lighting: 'ambient' },
      { id: eveningAssetId, file: 'assets/evening.png', mime: 'image/png', bytes: eveningPng.length, width: 2, height: 2, sha256: eveningSha, focus: '50% 50%', align: 'xMidYMid', lighting: 'ambient' },
      { id: nightAssetId, file: 'assets/night.webp', mime: 'image/webp', bytes: nightWebp.length, width: 1, height: 1, sha256: nightSha, focus: '50% 50%', align: 'xMidYMid', lighting: 'baked-night' },
    ],
    souvenirs: [
      { id: souvenirId, file: 'assets/souvenir.png', mime: 'image/png', bytes: souvenirPng.length, width: 2, height: 2, sha256: souvenirSha },
    ],
    ...(opts.withAnimation
      ? {
          animationLayers: [
            { id: clipAssetId, file: 'assets/dome.webm', mime: 'video/webm', bytes: shimmerWebm.length, width: 8, height: 8, sha256: shimmerSha },
          ],
        }
      : {}),
  }

  mkdirSync(join(targetDir, 'assets'), { recursive: true })
  writeFileSync(join(targetDir, 'manifest.json'), JSON.stringify(manifest, null, 2))
  if (place) writeFileSync(join(targetDir, 'place.json'), JSON.stringify(place, null, 2))
  writeFileSync(join(targetDir, 'assets.json'), JSON.stringify(assets, null, 2))
  writeFileSync(join(targetDir, 'assets/day.png'), dayPng)
  writeFileSync(join(targetDir, 'assets/evening.png'), eveningPng)
  writeFileSync(join(targetDir, 'assets/night.webp'), nightWebp)
  writeFileSync(join(targetDir, 'assets/souvenir.png'), souvenirPng)
  if (opts.withAnimation) {
    const animations = {
      schemaVersion: 1,
      location: { worldId: 'local', placeId, packId, packVersion: version, layoutId: 'obs-main', layoutVersion: '1.0.0' },
      canvas: { width: 2, height: 2 },
      anchors: [{ id: 'dome', role: 'character', region: { x: 0.08, y: 0.08, width: 0.54, height: 0.54 } }],
      protectedRegions: [{ id: 'character-safe', reason: 'face', region: { x: 0.65, y: 0.1, width: 0.25, height: 0.8 } }],
      layers: [{ id: 'dome-clip-layer', order: 1, anchorId: 'dome', occludes: [] }],
      clips: [{
        id: 'obs-dome-loop',
        daypart: 'day',
        layerId: 'dome-clip-layer',
        anchorId: 'dome',
        staticFallbackAssetId: dayAssetId,
        loop: { mode: 'loop' },
        visibility: {
          surfaces: ['book'],
          maxFpsBook: 24,
          maxFpsMini: 12,
          onOccluded: 'pause',
          onLightsOut: 'pause',
          onSleeping: 'static-fallback',
          onReducedMotion: 'static-fallback',
        },
        spec: {
          kind: 'webm-clip',
          targetRegion: { x: 0.1, y: 0.1, width: 0.5, height: 0.5 },
          durationMs: 1200,
          fps: 12,
          characterContourMask: 'alpha-channel',
          clipAsset: { kind: 'file', id: clipAssetId, mime: 'video/webm', sha256: shimmerSha, width: 8, height: 8 },
        },
        worldEffect: 'none',
      }],
    }
    writeFileSync(join(targetDir, 'animations.json'), JSON.stringify(animations, null, 2))
    writeFileSync(join(targetDir, 'assets/dome.webm'), shimmerWebm)
  }

  return { packId, version, placeId, souvenirId, dayPng, daySha, eveningSha, nightSha, souvenirPng, souvenirSha, shimmerWebm, shimmerSha }
}

function createHarness(options?: {
  dataDir?: string
  owner?: { userId: string; characterId: string }
  clockMs?: number
  chosenDir?: () => Promise<string | null>
  isPackBusy?: (packId: string) => boolean
  withLifeAndScenes?: boolean
  withBackupStores?: boolean
  getLifeItems?: () => readonly WorldItemRecord[]
  onBeforeRetirePack?: (packId: string) => void
  onRetirePack?: (packId: string) => void
}) {
  const dataDir = options?.dataDir ?? tempDir('lca-pk02-')
  const harnessOwner = options?.owner ?? owner
  const clock = createManualClock(options?.clockMs ?? Date.parse('2026-11-14T10:00:00+08:00'))
  const builtinRegistry = createBuiltinWorldRegistry()
  const worldRegistry = createMutableWorldRegistry(builtinWorldPacks())

  const storeClosers: (() => void)[] = []
  let store: SessionStore
  if (options?.withBackupStores) {
    const sessionStore = openSessionStore(dataDir, harnessOwner, clock)
    const mem = openMemoryRepository(dataDir, sessionStore)
    const ev = openEvidenceVault(dataDir, harnessOwner)
    const docs = openDocumentVault(dataDir, harnessOwner)
    // Create the day's journal file so exportPrivateSave sees an initial journal page cleanly
    sessionStore.append({ type: 'user/message', id: 'pk02-seed', text: 'seed', requestId: 'pk02-seed', commandHash: 'pk02' })
    storeClosers.push(() => {
      docs.close()
      ev.close()
      mem.close()
      sessionStore.close()
    })
    store = sessionStore
  } else {
    const journal = openJournal(dataDir, harnessOwner, clock)
    store = {
      scope: journal.scope,
      records: journal.records,
      append: journal.append,
      projection: () => projectJournal(journal.records()),
      close: journal.close,
    }
    storeClosers.push(journal.close)
  }
  const scheduler = createScheduler(clock)

  const packsHolder: { current?: ReturnType<typeof createContentPacks> } = {}
  const life = createLife({
    store,
    clock,
    scheduler,
    world: worldRegistry,
    working: () => false,
    changed: () => {},
    emit: () => {},
    retainedSouvenirMedia: (items) => packsHolder.current?.retainedSouvenirMedia(items),
  })
  scheduler.cancel('life.settle')

  let worldScenes: ReturnType<typeof createWorldScenes> | undefined
  if (options?.withLifeAndScenes) {
    const resourceRoot = tempDir('lca-pk02-budget-')
    const budget = openArtifactBudget({ root: resourceRoot, clock, atomic: (fn) => fn() })
    const baseScope = (worldId: string | null = null) => ({
      owner: { ...harnessOwner, profileId: 'profile-1', dataRootId: 'data-1' },
      worldId,
      projectId: null,
    })
    const hub = createArtifactHub({
      dataDir,
      clock,
      budget,
      historyOwner: () => harnessOwner,
      scope: () => baseScope(null),
      conversation: () => ({ sessionId: 'session-1', revision: 'rev-1', turnId: 'turn-1' }),
      blocked: () => false,
      quiet: () => false,
      safeText: (text) => text,
      changed: vi.fn(),
      sourceAllowed: () => true,
      fallbackAllowed: (assetId) => worldRegistry.hasAdoptedAsset(assetId),
      worldAllowed: (worldId) => worldRegistry.hasWorld(worldId),
      worldScope: (worldId) => baseScope(worldId),
      request: vi.fn(async () => ({ kind: 'error' as const, error: 'unsupported-capability' as const })),
    })
    worldScenes = createWorldScenes({
      dataDir,
      clock,
      atomic: (fn) => fn(),
      budget,
      hub,
      life: { facts: () => ({ outings: life.view().outings, items: life.view().items }) },
      registry: worldRegistry,
      worldScope: (worldId) => baseScope(worldId),
      readImageService: async () => null,
      changed: () => {},
    })
  }

  let chosenDir = options?.chosenDir ?? (async () => null)
  const packs = createContentPacks({
    dataDir,
    owner: harnessOwner,
    clock,
    builtinRegistry,
    worldRegistry,
    chooseDirectory: () => chosenDir(),
    getLifeItems: options?.getLifeItems ?? (() => life.view().items),
    getLifeOutings: () => life.view().outings,
    isPackBusy: options?.isPackBusy,
    onBeforeRetirePack: (packId, scope) => {
      options?.onBeforeRetirePack?.(packId)
      life.retirePack(packId, scope)
    },
    onRetirePack: (packId) => {
      options?.onRetirePack?.(packId)
      worldScenes?.retirePack(packId)
    },
  })
  packsHolder.current = packs
  let harnessClosed = false
  const close = () => {
    if (harnessClosed) return
    harnessClosed = true
    packs.close()
    life.close()
    scheduler.dispose()
    for (const closer of storeClosers) closer()
  }
  cleanups.push(close)

  return {
    dataDir,
    clock,
    store,
    scheduler,
    builtinRegistry,
    worldRegistry,
    life,
    worldScenes,
    packs,
    close,
    setChosenDir: (dir: string | null) => {
      chosenDir = async () => dir
    },
  }
}

function stageApproval(h: ReturnType<typeof createHarness>, dir: string) {
  const staged = h.packs.stageFromDirectory(dir)
  if (!staged.ok) throw new Error(`Unexpected staging failure: ${staged.error}`)
  return { type: 'content.pack.approve' as const, stageId: staged.proposal.stageId, archiveDigest: staged.proposal.archiveDigest }
}

const packRoot = (h: ReturnType<typeof createHarness>) => join(h.dataDir, contentPacksRuntimePath(owner))
const versionPath = (h: ReturnType<typeof createHarness>, pack: { packId: string; version: string }) =>
  join(packRoot(h), 'packages', pack.packId, 'versions', pack.version)

describe('P2 content pack publishing and media regressions', () => {
  it('rejects invalid dimensions on each WebM video track and rejects multiple valid video tracks', () => {
    const valid = { width: 8, height: 8 }
    for (const invalid of [{ width: 0, height: 8 }, { width: 8, height: CONTENT_PACK_MAX_DIMENSION + 1 }]) {
      expect(inspectPackMediaBytes(makeWebm({ ...invalid, secondVideo: valid }), 'video/webm'))
        .toEqual({ ok: false, code: 'asset-dimension-invalid' })
      expect(inspectPackMediaBytes(makeWebm({ ...valid, secondVideo: invalid }), 'video/webm'))
        .toEqual({ ok: false, code: 'asset-dimension-invalid' })
    }
    expect(inspectPackMediaBytes(makeWebm({ ...valid, secondVideo: valid }), 'video/webm'))
      .toEqual({ ok: false, code: 'unsupported-asset-mime' })
  })

  it('checks Adam7 pass lengths and filter bytes in both PNG layouts', () => {
    // An 8×8 RGBA image exercises all seven passes. The final pass has four 33-byte rows.
    const adam7 = Buffer.alloc(5 + 5 + 9 + 18 + 34 + 68 + 132)
    expect(inspectPackMediaBytes(pngWithScanlines(8, 8, adam7, 1), 'image/png').ok).toBe(true)
    expect(inspectPackMediaBytes(pngWithScanlines(1, 1, Buffer.alloc(5), 1), 'image/png').ok).toBe(true)
    const badFilter = Buffer.from(adam7)
    badFilter[badFilter.length - 33] = 5
    for (const png of [
      pngWithScanlines(8, 8, adam7.subarray(1), 1),
      pngWithScanlines(8, 8, Buffer.concat([adam7, Buffer.alloc(1)]), 1),
      pngWithScanlines(8, 8, badFilter, 1),
      pngWithScanlines(1, 1, Buffer.from([5, 0, 0, 0, 0])),
    ]) expect(inspectPackMediaBytes(png, 'image/png')).toEqual({ ok: false, code: 'unsupported-asset-mime' })
  })

  it('rejects truncated or invalid VP8 and VP8L frames in either WebP container', () => {
    const vp8 = makeReal1x1Webp().subarray(20)
    const vp8l = makeVp8lPayload()
    for (const [tag, frame, width, height] of [
      ['VP8 ', vp8.subarray(0, 10), 1, 1],
      ['VP8 ', Buffer.concat([Buffer.from([vp8[0] | 1]), vp8.subarray(1)]), 1, 1],
      ['VP8 ', Buffer.concat([Buffer.alloc(3), vp8.subarray(3)]), 1, 1],
      ['VP8L', vp8l.subarray(0, 5), 4, 3],
      ['VP8L', Buffer.concat([vp8l.subarray(0, 4), Buffer.from([0x20, 0])]), 4, 3],
    ] as const) {
      const chunk = webpChunk(tag, frame)
      const plain = Buffer.concat([makeReal1x1Webp().subarray(0, 12), chunk])
      plain.writeUInt32LE(plain.length - 8, 4)
      for (const input of [plain, makeVp8xWebp({ width, height, chunks: [chunk] })]) {
        expect(inspectPackMediaBytes(input, 'image/webp')).toEqual({ ok: false, code: 'unsupported-asset-mime' })
      }
    }
  })

  it('rejects a built-in asset ID collision during external pack preflight', () => {
    const h = createHarness()
    const dir = tempDir('lca-p2-collision-')
    writeExternalPackDir(dir)
    const id = h.builtinRegistry.builtinAssetIdsForPack('lca.place.coast')[0]
    const assetsPath = join(dir, 'assets.json')
    const assets = JSON.parse(readFileSync(assetsPath, 'utf8'))
    assets.assets[0].id = id
    writeFileSync(assetsPath, JSON.stringify(assets))
    const placePath = join(dir, 'place.json')
    const place = JSON.parse(readFileSync(placePath, 'utf8'))
    place.art.day = id
    writeFileSync(placePath, JSON.stringify(place))
    expect(h.packs.stageFromDirectory(dir)).toEqual({ ok: false, error: 'duplicate-asset' })
  })

  it('bounds wide and deep trees even when they contain only empty directories', () => {
    const h = createHarness()
    const wide = tempDir('lca-p2-wide-')
    for (let i = 0; i <= 1024; i++) mkdirSync(join(wide, `empty-${i}`))
    const deep = tempDir('lca-p2-deep-')
    mkdirSync(join(deep, ...Array<string>(13).fill('d')), { recursive: true })
    for (const dir of [wide, deep]) expect(h.packs.stageFromDirectory(dir)).toEqual({ ok: false, error: 'pack-too-large' })
  })

  it('rejects a replaced file handle and detects growth past the opened size', async () => {
    const h = createHarness()
    const dir = tempDir('lca-p2-pinned-')
    writeExternalPackDir(dir)
    const dayPath = join(dir, 'assets', 'day.png')
    const fs = await vi.importActual<typeof import('node:fs')>('node:fs')
    vi.mocked(openSync).mockImplementationOnce(() => fs.openSync(join(dir, 'assets', 'evening.png'), 'r'))
    expect(h.packs.stageFromDirectory(dir)).toEqual({ ok: false, error: 'symlink-or-link-escape' })

    vi.mocked(readSync).mockImplementationOnce((...args) => {
      appendFileSync(dayPath, Buffer.from([0xff]))
      return fs.readSync(...args)
    })
    expect(h.packs.stageFromDirectory(dir)).toEqual({ ok: false, error: 'artifact-integrity-mismatch' })
  })

  it('keeps the healthy active version when an older cached version fails verification', () => {
    const h = createHarness()
    const v1Dir = tempDir('lca-p2-switch-v1-')
    const v2Dir = tempDir('lca-p2-switch-v2-')
    const v1 = writeExternalPackDir(v1Dir, { dayFill: 20 })
    const v2 = writeExternalPackDir(v2Dir, { version: '2.0.0', dayFill: 50 })
    for (const dir of [v1Dir, v2Dir]) expect(h.packs.dispatch(stageApproval(h, dir))).toBeUndefined()
    unlinkSync(join(versionPath(h, v1), 'assets', 'day.png'))
    const catalog = join(packRoot(h), 'catalog.json')
    const old = readFileSync(catalog)
    expect(h.packs.dispatch({ type: 'content.pack.enable', packId: v1.packId, version: v1.version })).toBe('artifact-integrity-mismatch')
    expect(h.packs.view().lastReceipt).toMatchObject({ action: 'enable', status: 'rejected', error: 'artifact-integrity-mismatch' })
    expect(h.packs.view().items[0]).toMatchObject({ status: 'active', activeVersion: v2.version })
    expect(h.worldRegistry.getPlace(v2.placeId)?.source.packVersion).toBe(v2.version)
    expect(h.packs.readMedia(v2.daySha)?.bytes).toEqual(v2.dayPng)
    expect(readFileSync(catalog)).toEqual(old)
  })

  it('reuses an identical version and restores the old directory if a repair rename fails', async () => {
    const h = createHarness()
    const dir = tempDir('lca-p2-reuse-')
    const built = writeExternalPackDir(dir)
    expect(h.packs.dispatch(stageApproval(h, dir))).toBeUndefined()
    const installed = versionPath(h, built)
    const day = join(installed, 'assets', 'day.png')
    const original = lstatSync(day, { bigint: true })
    expect(h.packs.dispatch(stageApproval(h, dir))).toBeUndefined()
    expect(lstatSync(day, { bigint: true }).ino).toBe(original.ino)

    const repair = stageApproval(h, dir)
    writeFileSync(day, 'damaged')
    const fs = await vi.importActual<typeof import('node:fs')>('node:fs')
    vi.mocked(renameSync).mockImplementation((from, to) => {
      if (to === installed && !String(from).endsWith('-previous')) throw Object.assign(new Error('swap failed'), { code: 'EACCES' })
      fs.renameSync(from, to)
    })
    expect(h.packs.dispatch(repair)).toBe('permission-denied')
    expect(readFileSync(day, 'utf8')).toBe('damaged')
    expect(readdirSync(dirname(installed))).toEqual([built.version])
    vi.mocked(renameSync).mockReset()
    expect(h.packs.dispatch(repair)).toBeUndefined()
    expect(readFileSync(day)).toEqual(built.dayPng)
  })

  it('retires removed places only after the replacement payload and catalog commit', async () => {
    const onBeforeRetirePack = vi.fn()
    const onRetirePack = vi.fn()
    const items: WorldItemRecord[] = []
    const h = createHarness({ onBeforeRetirePack, onRetirePack, getLifeItems: () => [...items] })
    const v1Dir = tempDir('lca-p2-retire-v1-')
    const v2Dir = tempDir('lca-p2-retire-v2-')
    const v1 = writeExternalPackDir(v1Dir)
    const v2 = writeExternalPackDir(v2Dir, { version: '2.0.0', placeId: `${v1.packId}.new`, souvenirFill: 80 })
    expect(h.packs.dispatch(stageApproval(h, v1Dir))).toBeUndefined()
    const approve = stageApproval(h, v2Dir)
    const catalog = join(packRoot(h), 'catalog.json')
    const fs = await vi.importActual<typeof import('node:fs')>('node:fs')
    vi.mocked(renameSync).mockImplementation((from, to) => {
      if (to === catalog) throw Object.assign(new Error('catalog write failed'), { code: 'EACCES' })
      fs.renameSync(from, to)
    })
    expect(h.packs.dispatch(approve)).toBe('permission-denied')
    expect(onBeforeRetirePack).not.toHaveBeenCalled()
    expect(onRetirePack).not.toHaveBeenCalled()
    expect(existsSync(versionPath(h, v2))).toBe(false)
    expect(h.worldRegistry.getPlace(v1.placeId)).toBeDefined()
    vi.mocked(renameSync).mockReset()
    onBeforeRetirePack.mockImplementation(() => {
      expect(readFileSync(join(versionPath(h, v2), 'assets', 'day.png'))).toEqual(v2.dayPng)
      expect(JSON.parse(readFileSync(catalog, 'utf8')).packs[0].activeVersion).toBe(v2.version)
      expect(h.worldRegistry.getPlace(v1.placeId)).toBeDefined()
      items.push({
        id: 'retired-item', outingId: 'retired-outing', dayKey: '2026-11-14', place: v1.placeId, kind: v1.souvenirId,
        acquiredAtMs: h.clock.nowMs(), display: 'desk', worldId: 'local', authority: 'local-rule',
        source: { kind: 'pack', packId: v1.packId, packVersion: v1.version },
      })
    })
    expect(h.packs.dispatch(approve)).toBeUndefined()
    expect(onBeforeRetirePack).toHaveBeenCalledOnce()
    expect(onRetirePack).toHaveBeenCalledOnce()
    expect(h.worldRegistry.getPlace(v1.placeId)).toBeUndefined()
    expect(h.packs.retainedSouvenirMedia(items)?.['retired-item']).toBe(toContentMediaUrl(v1.souvenirSha))
  })

  it.each(['pack count', 'version count', 'serialized size'] as const)('rejects prospective catalogs exceeding the %s limit', (limit) => {
    const seed = createHarness()
    const seedDir = tempDir('lca-p2-cap-seed-')
    const built = writeExternalPackDir(seedDir)
    expect(seed.packs.dispatch(stageApproval(seed, seedDir))).toBeUndefined()
    seed.close()
    const catalogPath = join(packRoot(seed), 'catalog.json')
    const catalog = JSON.parse(readFileSync(catalogPath, 'utf8'))
    const record = catalog.packs[0]
    const cached = record.cachedVersions[0]
    const disabled = { ...record, activeVersion: null, status: 'installed-disabled', enabledIntent: false }
    if (limit === 'pack count') {
      for (let i = 0; i < 63; i++) catalog.packs.push({ ...disabled, id: `fixture.pack${i}` })
    } else if (limit === 'version count') {
      for (let i = 0; i < 31; i++) record.cachedVersions.push({ ...cached, version: `0.0.${i}` })
    } else {
      const files = Array.from({ length: CONTENT_PACK_MAX_FILES }, () => ({ ...cached.files[0], path: 'a'.repeat(160) }))
      const fullVersion = { ...cached, files }
      const largePack = { ...disabled, id: 'fixture.large', cachedVersions: Array(32).fill(fullVersion) }
      const filler = { ...cached, placeLabels: {} as Record<string, string> }
      const remainder = { ...disabled, id: 'fixture.remainder', cachedVersions: [filler] }
      catalog.packs.push(largePack, remainder)
      const ceiling = 4 * 1024 * 1024
      const versionBytes = Buffer.byteLength(JSON.stringify(fullVersion)) + 1
      let usedBytes = Buffer.byteLength(JSON.stringify(catalog))
      while (usedBytes + versionBytes < ceiling - 32 && remainder.cachedVersions.length < 32) {
        remainder.cachedVersions.push(fullVersion)
        usedBytes += versionBytes
      }
      for (let i = 0; usedBytes < ceiling - 32; i++) {
        const key = `filler${i}`
        const overhead = key.length + 5 + Number(i > 0)
        const length = Math.min(160, ceiling - usedBytes - overhead)
        filler.placeLabels[key] = 'x'.repeat(length)
        usedBytes += overhead + length
      }
      expect(Buffer.byteLength(JSON.stringify(catalog))).toBeGreaterThan(ceiling - 33)
    }
    const original = Buffer.from(JSON.stringify(catalog))
    writeFileSync(catalogPath, original)
    const h = createHarness({ dataDir: seed.dataDir })
    const proposalDir = tempDir('lca-p2-cap-proposal-')
    const next = writeExternalPackDir(proposalDir, { packId: limit === 'version count' ? built.packId : 'fixture.next', version: '2.0.0' })
    const command = stageApproval(h, proposalDir)
    const previousItems = h.packs.view().items
    expect(h.packs.dispatch(command)).toBe('pack-too-large')
    expect(h.packs.view().items).toEqual(previousItems)
    expect(h.packs.view().lastReceipt).toMatchObject({ status: 'rejected', error: 'pack-too-large' })
    expect(h.worldRegistry.getPlace(built.placeId)?.source.packVersion).toBe(built.version)
    expect(existsSync(versionPath(h, next))).toBe(false)
    expect(readFileSync(catalogPath).equals(original)).toBe(true)
  })

  it('caches verified active media and rechecks file identity and active authorization', () => {
    const h = createHarness()
    const dir = tempDir('lca-p2-active-cache-')
    const built = writeExternalPackDir(dir)
    expect(h.packs.dispatch(stageApproval(h, dir))).toBeUndefined()
    const path = join(versionPath(h, built), 'assets', 'day.png')
    const opens = () => vi.mocked(openSync).mock.calls.filter(([file]) => file === path).length
    vi.mocked(openSync).mockClear()
    const first = h.packs.readMedia(built.daySha)!
    first.bytes.fill(0xff)
    expect(h.packs.readMedia(built.daySha)?.bytes).toEqual(built.dayPng)
    expect(opens()).toBe(1)

    writeFileSync(path, Buffer.alloc(built.dayPng.length))
    expect(h.packs.readMedia(built.daySha)).toBeNull()
    expect(opens()).toBe(2)
    writeFileSync(path, built.dayPng)
    expect(h.packs.readMedia(built.daySha)?.bytes).toEqual(built.dayPng)
    expect(h.packs.dispatch({ type: 'content.pack.disable', packId: built.packId })).toBeUndefined()
    expect(h.packs.readMedia(built.daySha)).toBeNull()
    expect(h.packs.dispatch({ type: 'content.pack.enable', packId: built.packId })).toBeUndefined()
    vi.mocked(openSync).mockClear()
    expect(h.packs.readMedia(built.daySha)?.bytes).toEqual(built.dayPng)
    expect(opens()).toBe(1)
    h.close()
    expect(h.packs.readMedia(built.daySha)).toBeNull()
  })

  // Eleven on-disk pack publications can exceed the default timeout on a busy CI runner.
  it('evicts the least recently accessed media when the cache exceeds 32 entries', () => {
    const h = createHarness()
    const entries: { sha: string; path: string }[] = []
    for (let i = 0; i < 11; i++) {
      const dir = tempDir('lca-p2-media-lru-')
      const built = writeExternalPackDir(dir, { packId: `fixture.lru${i}`, dayFill: 2 * i, souvenirFill: 180 + i })
      expect(h.packs.dispatch(stageApproval(h, dir))).toBeUndefined()
      const root = join(versionPath(h, built), 'assets')
      entries.push({ sha: built.daySha, path: join(root, 'day.png') },
        { sha: built.eveningSha, path: join(root, 'evening.png') },
        { sha: built.souvenirSha, path: join(root, 'souvenir.png') })
    }
    for (const { sha } of entries.slice(0, 32)) expect(h.packs.readMedia(sha)).not.toBeNull()
    expect(h.packs.readMedia(entries[0].sha)).not.toBeNull()
    expect(h.packs.readMedia(entries[32].sha)).not.toBeNull()
    vi.mocked(openSync).mockClear()
    expect(h.packs.readMedia(entries[0].sha)).not.toBeNull()
    expect(h.packs.readMedia(entries[1].sha)).not.toBeNull()
    expect(vi.mocked(openSync).mock.calls.map(([path]) => path)).toEqual([entries[1].path])
  }, 15_000)

  it('shares retained availability across snapshots and rechecks changed history and blobs', () => {
    const h = createHarness()
    const dir = tempDir('lca-p2-retained-cache-')
    const built = writeExternalPackDir(dir)
    const history = join(h.dataDir, contentPackHistoryPath(owner))
    const blob = join(h.dataDir, contentPackHistoryBlobPath(built.souvenirSha))
    writeContentPackHistoryEntry(h.dataDir, owner, {
      packId: built.packId, lastKnownVersion: built.version, placeIds: [built.placeId], placeLabels: {},
      souvenirIds: [built.souvenirId], retention: { historicalAssets: 'retain-verified-media', allowSaveExport: true, license: 'CC-BY-4.0' },
      retainedAssets: { [built.souvenirSha]: { mime: 'image/png', bytes: built.souvenirPng.length, souvenirIds: [built.souvenirId] } },
      updatedAtMs: h.clock.nowMs(),
    }, new Map([[built.souvenirSha, built.souvenirPng]]))
    const item: WorldItemRecord = {
      id: 'item-one', outingId: 'outing-one', dayKey: '2026-11-14', place: built.placeId, kind: built.souvenirId,
      acquiredAtMs: h.clock.nowMs(), display: 'desk', worldId: 'local', authority: 'local-rule',
      source: { kind: 'pack', packId: built.packId, packVersion: built.version },
    }
    vi.mocked(readFileSync).mockClear()
    vi.mocked(openSync).mockClear()
    const lifeView = { ...h.life.view(), items: [item, { ...item, id: 'item-two' }] }
    const missingPack = () => h.packs.view(lifeView).missingPacks[0]
    for (let i = 0; i < 3; i++) {
      expect(h.packs.retainedSouvenirMedia(lifeView.items)?.[item.id]).toBe(toContentMediaUrl(built.souvenirSha))
      expect(missingPack()).toMatchObject({ retainedMediaCount: 1, souvenirCount: 2 })
    }
    expect(vi.mocked(readFileSync).mock.calls.filter(([path]) => path === history)).toHaveLength(1)
    const blobOpens = () => vi.mocked(openSync).mock.calls.filter(([path]) => path === blob)
    expect(blobOpens()).toHaveLength(1)
    expect(h.packs.readMedia(built.souvenirSha)?.bytes).toEqual(built.souvenirPng)
    expect(h.packs.readMedia(built.souvenirSha)?.bytes).toEqual(built.souvenirPng)
    expect(blobOpens()).toHaveLength(2)

    writeFileSync(blob, Buffer.alloc(built.souvenirPng.length))
    // Two same-size writes can share a timestamp on a Windows runner. Force
    // the positive cache to observe the corruption, without sleeping.
    utimesSync(blob, 1_700_000_000, 1_700_000_000)
    expect(missingPack()).toMatchObject({ retainedMediaCount: 0 })
    expect(h.packs.retainedSouvenirMedia(lifeView.items)).toBeUndefined()
    expect(h.packs.readMedia(built.souvenirSha)).toBeNull()
    writeFileSync(blob, built.souvenirPng)
    // Simulate a temporary sharing violation on the repaired file. The next
    // snapshot must retry against exactly the same stat key.
    vi.mocked(openSync).mockImplementationOnce(() => { throw new Error('temporary sharing violation') })
    expect(missingPack()).toMatchObject({ retainedMediaCount: 0 })
    expect(missingPack()).toMatchObject({ retainedMediaCount: 1 })
    expect(h.packs.readMedia(built.souvenirSha)?.bytes).toEqual(built.souvenirPng)

    writeFileSync(history, JSON.stringify({ version: 1, owner, packs: [] }))
    expect(h.packs.readMedia(built.souvenirSha)).toBeNull()
    expect(h.packs.retainedSouvenirMedia(lifeView.items)).toBeUndefined()
    expect(missingPack()).toMatchObject({ retainedMediaCount: 0 })
  })
})

describe('PK02 content pack media validation, lifecycle, retirement, and save recovery', () => {
  it('1. inspects valid/invalid PNG, WebP, silent/audio WebM, GIF, bounds, and retained raster integrity', () => {
    const png = makePng(4, 3)
    expect(inspectPackMediaBytes(png, 'image/png')).toEqual({ ok: true, mime: 'image/png', width: 4, height: 3 })

    const badCrc = Buffer.from(png)
    badCrc[badCrc.length - 1] ^= 0xff
    expect(inspectPackMediaBytes(badCrc, 'image/png')).toEqual({ ok: false, code: 'unsupported-asset-mime' })
    expect(inspectPackMediaBytes(Buffer.alloc(CONTENT_PACK_MAX_RASTER_BYTES + 1), 'image/png')).toEqual({ ok: false, code: 'asset-too-large' })
    expect(inspectPackMediaBytes(makePng(CONTENT_PACK_MAX_DIMENSION + 1, 1), 'image/png')).toEqual({ ok: false, code: 'asset-dimension-invalid' })

    const webp = makeVp8lWebp(5, 7)
    expect(inspectPackMediaBytes(webp, 'image/webp')).toEqual({ ok: true, mime: 'image/webp', width: 5, height: 7 })
    expect(inspectPackMediaBytes(makeReal1x1Webp(), 'image/webp')).toEqual({ ok: true, mime: 'image/webp', width: 1, height: 1 })
    expect(inspectPackMediaBytes(makeVp8lWebp(CONTENT_PACK_MAX_DIMENSION + 1, 2), 'image/webp')).toEqual({ ok: false, code: 'asset-dimension-invalid' })
    expect(inspectPackMediaBytes(makeVp8xWebp({ width: 5, height: 7 }), 'image/webp')).toEqual({ ok: true, mime: 'image/webp', width: 5, height: 7 })
    expect(
      inspectPackMediaBytes(
        makeVp8xWebp({ flags: 0x02, chunks: [webpChunk('VP8L', makeVp8lPayload(4, 3))] }),
        'image/webp',
      ),
    ).toEqual({ ok: false, code: 'unsupported-asset-mime' })
    expect(
      inspectPackMediaBytes(
        makeVp8xWebp({ flags: 0x10, chunks: [webpChunk('ALPH', Buffer.from([0x00, 0x00]))] }),
        'image/webp',
      ),
    ).toEqual({ ok: false, code: 'unsupported-asset-mime' })
    expect(inspectPackMediaBytes(Buffer.concat([webp, Buffer.from([0x00])]), 'image/webp')).toEqual({ ok: false, code: 'unsupported-asset-mime' })

    const silentWebm = makeWebm({ width: 16, height: 12, includeAudio: false })
    expect(inspectPackMediaBytes(silentWebm, 'video/webm')).toEqual({ ok: true, mime: 'video/webm', width: 16, height: 12, hasAudio: false })

    const audioWebm = makeWebm({ width: 16, height: 12, includeAudio: true })
    expect(inspectPackMediaBytes(audioWebm, 'video/webm')).toEqual({ ok: true, mime: 'video/webm', width: 16, height: 12, hasAudio: true })
    expect(inspectPackMediaBytes(Buffer.alloc(CONTENT_PACK_MAX_VIDEO_BYTES + 1), 'video/webm')).toEqual({ ok: false, code: 'asset-too-large' })

    expect(inspectPackMediaBytes(Buffer.from('GIF89a\x01\x00\x01\x00\x00\x00\x00;', 'binary'), 'image/png')).toEqual({ ok: false, code: 'unsupported-asset-mime' })

    expect(() => validateRetainedRasterBytes(png, sha256(png), 'image/png', png.length)).not.toThrow()
    expect(() => validateRetainedRasterBytes(png, sha256(png), 'image/png', png.length + 1)).toThrow('CONTENT_PACK_HISTORY_BYTES')
    expect(() => validateRetainedRasterBytes(png, '0'.repeat(64), 'image/png', png.length)).toThrow('CONTENT_PACK_HISTORY_HASH')
    expect(() => validateRetainedRasterBytes(badCrc, sha256(badCrc), 'image/png', badCrc.length)).toThrow('CONTENT_PACK_HISTORY_MEDIA')
  })

  it('2. installs via async pick -> proposal -> approve -> MutableWorldRegistry + readMedia without path leak', async () => {
    const h = createHarness()
    const sourceRoot = tempDir('lca-secret-pack-')
    const secretDir = join(sourceRoot, 'SECRET_LOCAL_PACK_PATH_DO_NOT_LEAK')
    const built = writeExternalPackDir(secretDir, { withAnimation: true })
    validatePlaceAnimationManifest(JSON.parse(readFileSync(join(secretDir, 'animations.json'), 'utf8')))

    h.setChosenDir(secretDir)
    expect(h.packs.dispatch({ type: 'content.pack.install' })).toBeUndefined()
    expect(h.packs.busy()).toBe(true)
    await h.packs.whenIdle()
    expect(h.packs.busy()).toBe(false)

    const stagedView = h.packs.view(h.life.view())
    expect(stagedView.lastReceipt).toBeNull()
    expect(stagedView.pendingProposal).toMatchObject({
      packId: built.packId,
      version: '1.0.0',
      action: 'install',
      placeIds: [built.placeId],
    })
    expect(JSON.stringify(stagedView)).not.toContain('SECRET_LOCAL_PACK_PATH_DO_NOT_LEAK')

    const err = h.packs.dispatch({
      type: 'content.pack.approve',
      stageId: stagedView.pendingProposal!.stageId,
      archiveDigest: stagedView.pendingProposal!.archiveDigest,
    })
    expect(err).toBeUndefined()

    const activeView = h.packs.view(h.life.view())
    expect(activeView.pendingProposal).toBeNull()
    expect(activeView.items.find((p) => p.id === built.packId)).toMatchObject({
      status: 'active',
      activeVersion: '1.0.0',
    })
    expect(h.worldRegistry.getPlace(built.placeId)?.name.zh).toBe('山坡天文台')
    expect(h.worldRegistry.artForPlace(built.placeId, 'day')?.mediaUrl).toBe(toContentMediaUrl(built.daySha))
    expect(h.packs.readMedia(built.daySha)?.bytes.equals(built.dayPng)).toBe(true)
    expect(h.packs.readMedia(built.souvenirSha)?.bytes.equals(built.souvenirPng)).toBe(true)
    expect(h.packs.readMedia(built.shimmerSha)?.bytes.equals(built.shimmerWebm)).toBe(true)
  })

  it('3. rejects TOCTOU tampering on archiveDigest mismatch or staged payload modification before approve', () => {
    const h = createHarness()
    const sourceDir = tempDir('lca-toctou-')
    writeExternalPackDir(sourceDir)

    const staged = h.packs.stageFromDirectory(sourceDir)
    expect(staged.ok).toBe(true)
    if (!staged.ok) return

    const wrongDigestErr = h.packs.dispatch({
      type: 'content.pack.approve',
      stageId: staged.proposal.stageId,
      archiveDigest: '0'.repeat(64),
    })
    expect(wrongDigestErr).toBe('artifact-integrity-mismatch')
    expect(h.worldRegistry.getPlace('ext.place.observatory')).toBeUndefined()

    // Modify staged bytes on disk before approval to trigger TOCTOU re-hash failure.
    const stagedPlacePath = join(h.dataDir, 'content-packs', ownerKey, '.staging', staged.proposal.stageId, 'place.json')
    const stagedPlace = JSON.parse(readFileSync(stagedPlacePath, 'utf8')) as { note: { zh: string } }
    stagedPlace.note.zh = '被篡改的文案'
    writeFileSync(stagedPlacePath, JSON.stringify(stagedPlace))
    const tamperedErr = h.packs.dispatch({
      type: 'content.pack.approve',
      stageId: staged.proposal.stageId,
      archiveDigest: staged.proposal.archiveDigest,
    })
    expect(tamperedErr).toBe('artifact-integrity-mismatch')
    expect(h.packs.view().items).toHaveLength(0)
  })

  it.each(['pack root', 'versions directory', 'version destination'] as const)('rejects a junction at the %s without modifying it or its target', (location) => {
    const h = createHarness()
    const sourceDir = tempDir('lca-junction-source-')
    const { packId, version } = writeExternalPackDir(sourceDir)
    const staged = h.packs.stageFromDirectory(sourceDir)
    if (!staged.ok) throw new Error(staged.error)

    const packRoot = join(h.dataDir, contentPacksRuntimePath(owner), 'packages', packId)
    const versionsDir = join(packRoot, 'versions')
    const destination = join(versionsDir, version)
    const junction = {
      'pack root': packRoot,
      'versions directory': versionsDir,
      'version destination': destination,
    }[location]
    const externalRoot = tempDir('lca-junction-target-')
    const sentinel = join(location === 'versions directory' ? join(externalRoot, version) : externalRoot, 'keep.txt')
    mkdirSync(dirname(sentinel), { recursive: true })
    writeFileSync(sentinel, 'unchanged')
    mkdirSync(dirname(junction), { recursive: true })
    symlinkSync(externalRoot, junction, 'junction')
    try {
      expect(h.packs.dispatch({
        type: 'content.pack.approve',
        stageId: staged.proposal.stageId,
        archiveDigest: staged.proposal.archiveDigest,
      })).toBe('unavailable')
      expect(h.packs.view().lastReceipt).toMatchObject({ status: 'rejected', error: 'unavailable' })
      expect(h.packs.activePackIds()).not.toContain(packId)
      expect(readFileSync(sentinel, 'utf8')).toBe('unchanged')
      expect(lstatSync(junction).isSymbolicLink()).toBe(true)
      if (location === 'pack root') expect(existsSync(join(externalRoot, 'versions'))).toBe(false)
    } finally {
      if (lstatSync(junction, { throwIfNoEntry: false })?.isSymbolicLink()) unlinkSync(junction)
    }
  })

  it('4. blocks hardlinks/symlinks, JS code files, GIFs, audio WebMs, and reserved lca.* pack IDs', () => {
    const h = createHarness()

    const codeDir = tempDir('lca-sec-code-')
    writeExternalPackDir(codeDir)
    writeFileSync(join(codeDir, 'assets', 'inject.cjs'), 'module.exports = 1')
    expect(h.packs.stageFromDirectory(codeDir)).toEqual({ ok: false, error: 'code-content' })

    const gifDir = tempDir('lca-sec-gif-')
    writeExternalPackDir(gifDir)
    writeFileSync(join(gifDir, 'assets', 'bad.gif'), Buffer.from('GIF89a'))
    expect(h.packs.stageFromDirectory(gifDir)).toEqual({ ok: false, error: 'prohibited-gif-format' })

    const reservedDir = tempDir('lca-sec-lca-')
    writeExternalPackDir(reservedDir, { packId: 'lca.place.fake', placeId: 'lca.place.fake' })
    expect(h.packs.stageFromDirectory(reservedDir)).toEqual({ ok: false, error: 'reserved-pack-namespace' })

    const hardlinkDir = tempDir('lca-sec-link-')
    writeExternalPackDir(hardlinkDir)
    const outsideTarget = join(tempDir('lca-sec-outside-'), 'linked.png')
    writeFileSync(outsideTarget, makePng(2, 2))
    linkSync(outsideTarget, join(hardlinkDir, 'assets', 'linked.png'))
    expect(h.packs.stageFromDirectory(hardlinkDir)).toEqual({ ok: false, error: 'symlink-or-link-escape' })

    const symDir = tempDir('lca-sec-sym-')
    writeExternalPackDir(symDir)
    let symlinkCreated: boolean
    try {
      symlinkSync(outsideTarget, join(symDir, 'assets', 'sym.png'))
      symlinkCreated = true
    } catch {
      symlinkCreated = false
    }
    if (symlinkCreated) {
      expect(h.packs.stageFromDirectory(symDir)).toEqual({ ok: false, error: 'symlink-or-link-escape' })
    }

    const audioWebmDir = tempDir('lca-sec-audio-')
    const built = writeExternalPackDir(audioWebmDir, { withAnimation: true })
    const badWebm = makeWebm({ width: 8, height: 8, includeAudio: true })
    const badWebmSha = sha256(badWebm)
    const assetsJson = JSON.parse(readFileSync(join(audioWebmDir, 'assets.json'), 'utf8'))
    assetsJson.animationLayers[0].sha256 = badWebmSha
    assetsJson.animationLayers[0].bytes = badWebm.length
    const animJson = JSON.parse(readFileSync(join(audioWebmDir, 'animations.json'), 'utf8'))
    animJson.clips[0].spec.clipAsset.sha256 = badWebmSha
    writeFileSync(join(audioWebmDir, 'assets.json'), JSON.stringify(assetsJson))
    writeFileSync(join(audioWebmDir, 'animations.json'), JSON.stringify(animJson))
    writeFileSync(join(audioWebmDir, 'assets', 'dome.webm'), badWebm)
    expect(built.packId).toBe('ext.place.observatory')
    expect(h.packs.stageFromDirectory(audioWebmDir)).toEqual({ ok: false, error: 'unsupported-asset-mime' })
  })

  it('5. supports upgrade, cached version switching, same-version conflict rejection, and downgrade rejection', () => {
    const h = createHarness()

    const v1Dir = tempDir('lca-ver-1-')
    const v1 = writeExternalPackDir(v1Dir, { version: '1.0.0', placeNameZh: '天文台一期', dayFill: 0x20 })
    const s1 = h.packs.stageFromDirectory(v1Dir)
    expect(s1.ok).toBe(true)
    if (!s1.ok) return
    expect(h.packs.dispatch({ type: 'content.pack.approve', stageId: s1.proposal.stageId, archiveDigest: s1.proposal.archiveDigest })).toBeUndefined()

    const v2Dir = tempDir('lca-ver-2-')
    const v2 = writeExternalPackDir(v2Dir, { version: '1.1.0', placeNameZh: '天文台二期', dayFill: 0x60 })
    const s2 = h.packs.stageFromDirectory(v2Dir)
    expect(s2.ok).toBe(true)
    if (!s2.ok) return
    expect(s2.proposal.action).toBe('upgrade')
    expect(s2.proposal.previousVersion).toBe('1.0.0')
    expect(h.packs.dispatch({ type: 'content.pack.approve', stageId: s2.proposal.stageId, archiveDigest: s2.proposal.archiveDigest })).toBeUndefined()
    expect(h.worldRegistry.getPlace(v1.placeId)?.name.zh).toBe('天文台二期')

    // Switch back to cached 1.0.0 via enable
    expect(h.packs.dispatch({ type: 'content.pack.enable', packId: v1.packId, version: '1.0.0' })).toBeUndefined()
    expect(h.worldRegistry.getPlace(v1.placeId)?.name.zh).toBe('天文台一期')
    expect(h.packs.view().items[0]).toMatchObject({ activeVersion: '1.0.0' })
    expect(h.packs.readMedia(v1.daySha)?.bytes.equals(v1.dayPng)).toBe(true)
    expect(h.packs.readMedia(v2.daySha)).toBeNull()

    // Same version with different digest -> version-conflict
    const conflictDir = tempDir('lca-ver-conflict-')
    writeExternalPackDir(conflictDir, { version: '1.1.0', placeNameZh: '被篡改同版本', dayFill: 0x77 })
    expect(h.packs.stageFromDirectory(conflictDir)).toEqual({ ok: false, error: 'version-conflict' })

    // Lower fresh version -> downgrade-rejected
    const downgradeDir = tempDir('lca-ver-down-')
    writeExternalPackDir(downgradeDir, { version: '0.9.0', placeNameZh: '旧版', dayFill: 0x11 })
    expect(h.packs.stageFromDirectory(downgradeDir)).toEqual({ ok: false, error: 'downgrade-rejected' })

    // Uncached lower version via content.pack.enable -> downgrade-rejected
    expect(h.packs.dispatch({ type: 'content.pack.enable', packId: v1.packId, version: '0.9.0' })).toBe('downgrade-rejected')

    // Rolling back cached 1.1.0 -> 1.0.0 when an active dependent requires ^1.1.0 -> dependency-version-mismatch
    expect(h.packs.dispatch({ type: 'content.pack.enable', packId: v1.packId, version: '1.1.0' })).toBeUndefined()
    const dependentDir = tempDir('lca-ver-dep-')
    writeExternalPackDir(dependentDir, {
      packId: 'ext.place.observatory.wing',
      placeId: 'ext.place.observatory.wing',
      version: '1.0.0',
      placeNameZh: '观测翼',
      dependencies: [{ id: v1.packId, version: '^1.1.0' }],
      dayFill: 0x33,
    })
    const sDep = h.packs.stageFromDirectory(dependentDir)
    expect(sDep.ok).toBe(true)
    if (!sDep.ok) return
    expect(h.packs.dispatch({ type: 'content.pack.approve', stageId: sDep.proposal.stageId, archiveDigest: sDep.proposal.archiveDigest })).toBeUndefined()
    expect(h.packs.dispatch({ type: 'content.pack.enable', packId: v1.packId, version: '1.0.0' })).toBe('dependency-version-mismatch')
    expect(h.worldRegistry.getPlace(v1.placeId)?.name.zh).toBe('天文台二期')
  })

  it('6. enforces missing dependency, version range mismatch, dependency cycles, and active dependent blocks', () => {
    const h = createHarness()

    const childDir = tempDir('lca-dep-child-')
    writeExternalPackDir(childDir, {
      packId: 'ext.place.child',
      placeId: 'ext.place.child',
      dependencies: [{ id: 'ext.place.base', version: '^1.0.0' }],
    })
    expect(h.packs.stageFromDirectory(childDir)).toEqual({ ok: false, error: 'dependency-missing' })

    // Install & approve base 1.0.0
    const baseDir = tempDir('lca-dep-base-')
    writeExternalPackDir(baseDir, { packId: 'ext.place.base', placeId: 'ext.place.base', version: '1.0.0' })
    const sBase = h.packs.stageFromDirectory(baseDir)
    expect(sBase.ok).toBe(true)
    if (!sBase.ok) return
    expect(h.packs.dispatch({ type: 'content.pack.approve', stageId: sBase.proposal.stageId, archiveDigest: sBase.proposal.archiveDigest })).toBeUndefined()

    // Version range mismatch
    const badRangeChild = tempDir('lca-dep-range-')
    writeExternalPackDir(badRangeChild, {
      packId: 'ext.place.range',
      placeId: 'ext.place.range',
      dependencies: [{ id: 'ext.place.base', version: '^2.0.0' }],
    })
    expect(h.packs.stageFromDirectory(badRangeChild)).toEqual({ ok: false, error: 'dependency-version-mismatch' })

    // Valid child installs and activates
    const sChild = h.packs.stageFromDirectory(childDir)
    expect(sChild.ok).toBe(true)
    if (!sChild.ok) return
    expect(h.packs.dispatch({ type: 'content.pack.approve', stageId: sChild.proposal.stageId, archiveDigest: sChild.proposal.archiveDigest })).toBeUndefined()

    // Direct dependency cycle against currently active graph (ext.place.base updated to depend on ext.place.child)
    const cycleBase = tempDir('lca-dep-cycle-')
    writeExternalPackDir(cycleBase, {
      packId: 'ext.place.base',
      placeId: 'ext.place.base',
      version: '1.1.0',
      dependencies: [{ id: 'ext.place.child', version: '^1.0.0' }],
    })
    expect(h.packs.stageFromDirectory(cycleBase)).toEqual({ ok: false, error: 'dependency-cycle' })

    // Cannot disable or remove base while active child depends on it
    expect(h.packs.dispatch({ type: 'content.pack.disable', packId: 'ext.place.base' })).toBe('dependency-missing')
    expect(h.packs.dispatch({ type: 'content.pack.remove', packId: 'ext.place.base' })).toBe('dependency-missing')

    // Disable child first -> now base can be disabled cleanly
    expect(h.packs.dispatch({ type: 'content.pack.disable', packId: 'ext.place.child' })).toBeUndefined()
    expect(h.packs.dispatch({ type: 'content.pack.disable', packId: 'ext.place.base' })).toBeUndefined()
  })

  it('keeps an external pack active after restart when it depends on the built-in bookstore', () => {
    const h = createHarness()
    const sourceDir = tempDir('lca-builtin-dependency-')
    const { packId, placeId, version } = writeExternalPackDir(sourceDir, {
      dependencies: [{ id: 'lca.place.bookstore', version: '^1.2.0' }],
    })
    const staged = h.packs.stageFromDirectory(sourceDir)
    if (!staged.ok) throw new Error(staged.error)
    expect(h.packs.dispatch({
      type: 'content.pack.approve',
      stageId: staged.proposal.stageId,
      archiveDigest: staged.proposal.archiveDigest,
    })).toBeUndefined()
    expect(h.packs.activePackIds()).toContain(packId)
    h.close()

    const reopened = createHarness({ dataDir: h.dataDir })
    expect(reopened.packs.view().items.find((pack) => pack.id === packId)).toMatchObject({
      status: 'active',
      activeVersion: version,
      lastError: null,
    })
    expect(reopened.worldRegistry.getPlace(placeId)?.source.packId).toBe(packId)
  })

  it('7. rejects mutations while pack is busy and settles outings, scenes, and life_outing schema upon retirement', async () => {
    let busy = true
    const h = createHarness({
      isPackBusy: (packId) => busy && packId === 'ext.place.observatory',
      withLifeAndScenes: true,
    })
    const dir = tempDir('lca-retire-')
    const built = writeExternalPackDir(dir)
    const staged = h.packs.stageFromDirectory(dir)
    expect(staged.ok).toBe(true)
    if (!staged.ok) return

    // First-time install approval must also honor isPackBusy before any existing catalog entry exists
    expect(h.packs.dispatch({ type: 'content.pack.approve', stageId: staged.proposal.stageId, archiveDigest: staged.proposal.archiveDigest })).toBe('active-pack-busy')

    busy = false
    expect(h.packs.dispatch({ type: 'content.pack.approve', stageId: staged.proposal.stageId, archiveDigest: staged.proposal.archiveDigest })).toBeUndefined()

    const tools = lifeTools(h.life)
    const outingTool = tools.find((t) => t.templateId === 'life.outing')!
    expect((outingTool.definition.parameters.properties as { place: { enum: string[] } }).place.enum).toContain(built.placeId)

    const ctx = { clock: h.clock, store: h.store, turnId: 'turn-1', signal: new AbortController().signal }
    expect((await outingTool.run({ action: 'propose', place: built.placeId }, ctx)).ok).toBe(true)
    expect((await outingTool.run({ action: 'depart' }, ctx)).ok).toBe(true)
    expect(h.life.view().locationId).toBe(built.placeId)

    // Advance past acquiredAtMs while still before returnsAtMs (outing remains away)
    const firstOuting = h.life.view().outings[0]
    expect(firstOuting.status).toBe('away')
    h.clock.advanceBy(firstOuting.acquiredAtMs - h.clock.nowMs() + 1000)
    expect(h.clock.nowMs()).toBeGreaterThanOrEqual(firstOuting.acquiredAtMs)
    expect(h.clock.nowMs()).toBeLessThan(firstOuting.returnsAtMs)

    busy = true
    expect(h.packs.dispatch({ type: 'content.pack.disable', packId: built.packId })).toBe('active-pack-busy')
    expect(h.packs.dispatch({ type: 'content.pack.remove', packId: built.packId })).toBe('active-pack-busy')

    busy = false
    const retireSpy = vi.spyOn(h.worldScenes!, 'retirePack')
    expect(h.packs.dispatch({ type: 'content.pack.disable', packId: built.packId })).toBeUndefined()

    expect(retireSpy).toHaveBeenCalledWith(built.packId)
    expect(h.life.view().locationId).toBe('room')
    expect(h.life.view().outings[0]).toMatchObject({ place: built.placeId, status: 'cut_short' })
    const disableItem = h.life.view().items.find((i) => i.kind === built.souvenirId)
    expect(disableItem?.tombstone).toMatchObject({
      name: '星图玻璃片',
      placeLabel: '山坡天文台',
      sketchFallback: 'leaf',
    })
    expect(h.packs.readMedia(built.souvenirSha)?.bytes.equals(built.souvenirPng)).toBe(true)
    expect(h.life.view().retainedSouvenirMedia?.[disableItem!.id]).toBe(toContentMediaUrl(built.souvenirSha))
    expect((outingTool.definition.parameters.properties as { place: { enum: string[] } }).place.enum).not.toContain(built.placeId)
    expect(h.worldRegistry.getPlace(built.placeId)).toBeUndefined()

    // Re-enable next day, depart again past acquiredAtMs, and retire via remove
    h.clock.advanceBy(24 * 3600000)
    expect(h.packs.dispatch({ type: 'content.pack.enable', packId: built.packId })).toBeUndefined()
    expect((await outingTool.run({ action: 'propose', place: built.placeId }, ctx)).ok).toBe(true)
    expect((await outingTool.run({ action: 'depart' }, ctx)).ok).toBe(true)
    const secondOuting = h.life.view().outings.at(-1)!
    expect(secondOuting.status).toBe('away')
    h.clock.advanceBy(secondOuting.acquiredAtMs - h.clock.nowMs() + 1000)
    expect(h.clock.nowMs()).toBeGreaterThanOrEqual(secondOuting.acquiredAtMs)
    expect(h.clock.nowMs()).toBeLessThan(secondOuting.returnsAtMs)

    expect(h.packs.dispatch({ type: 'content.pack.remove', packId: built.packId })).toBeUndefined()
    expect(h.life.view().locationId).toBe('room')
    expect(h.life.view().outings.at(-1)).toMatchObject({ place: built.placeId, status: 'cut_short' })
    const removeItems = h.life.view().items.filter((i) => i.kind === built.souvenirId)
    expect(removeItems.length).toBeGreaterThanOrEqual(1)
    expect(removeItems.at(-1)?.tombstone).toMatchObject({
      name: '星图玻璃片',
      placeLabel: '山坡天文台',
      sketchFallback: 'leaf',
    })
    expect(h.packs.readMedia(built.souvenirSha)?.bytes.equals(built.souvenirPng)).toBe(true)
    expect(h.life.view().retainedSouvenirMedia?.[removeItems.at(-1)!.id]).toBe(toContentMediaUrl(built.souvenirSha))
    expect((outingTool.definition.parameters.properties as { place: { enum: string[] } }).place.enum).not.toContain(built.placeId)
    expect(h.worldRegistry.getPlace(built.placeId)).toBeUndefined()
  })

  it('8. marks corrupted cached files failed on startup, retains only verified souvenirs on failed remove, and quarantines corrupt catalog.json', async () => {
    const sharedDataDir = tempDir('lca-corrupt-')
    const clockMs = Date.parse('2026-11-14T11:00:00+08:00')
    const h1 = createHarness({ dataDir: sharedDataDir, clockMs, withBackupStores: true })

    const dirA = tempDir('lca-corrupt-src-a-')
    const packA = writeExternalPackDir(dirA, {
      packId: 'ext.place.obs.a',
      placeId: 'ext.place.obs.a',
      souvenirFill: 0x71,
    })
    const dirB = tempDir('lca-corrupt-src-b-')
    const packB = writeExternalPackDir(dirB, {
      packId: 'ext.place.obs.b',
      placeId: 'ext.place.obs.b',
      placeNameZh: '第二观星台',
      souvenirNameZh: '旧铜刻度盘',
      souvenirFill: 0x82,
    })
    for (const dir of [dirA, dirB]) {
      const staged = h1.packs.stageFromDirectory(dir)
      expect(staged.ok).toBe(true)
      if (!staged.ok) return
      expect(h1.packs.dispatch({ type: 'content.pack.approve', stageId: staged.proposal.stageId, archiveDigest: staged.proposal.archiveDigest })).toBeUndefined()
    }

    const outingTool = lifeTools(h1.life).find((t) => t.templateId === 'life.outing')!
    const ctx = { clock: h1.clock, store: h1.store, turnId: 'turn-corrupt', signal: new AbortController().signal }
    expect((await outingTool.run({ action: 'propose', place: packA.placeId }, ctx)).ok).toBe(true)
    expect((await outingTool.run({ action: 'depart' }, ctx)).ok).toBe(true)
    h1.clock.advanceBy(65 * 60000)
    h1.life.reconcile()

    h1.clock.advanceBy(24 * 3600000)
    expect((await outingTool.run({ action: 'propose', place: packB.placeId }, ctx)).ok).toBe(true)
    expect((await outingTool.run({ action: 'depart' }, ctx)).ok).toBe(true)
    h1.clock.advanceBy(65 * 60000)
    h1.life.reconcile()
    expect(h1.life.view().items.map((i) => i.kind)).toEqual(expect.arrayContaining([packA.souvenirId, packB.souvenirId]))

    const restartClockMs = h1.clock.nowMs() + 5000
    h1.close()

    // Pack A: tamper day.png while keeping souvenir.png intact
    const cachedDayA = join(sharedDataDir, 'content-packs', ownerKey, 'packages', packA.packId, 'versions', '1.0.0', 'assets', 'day.png')
    writeFileSync(cachedDayA, makePng(2, 2, 0xaa))
    // Pack B: tamper souvenir.png directly
    const cachedSouvenirB = join(sharedDataDir, 'content-packs', ownerKey, 'packages', packB.packId, 'versions', '1.0.0', 'assets', 'souvenir.png')
    writeFileSync(cachedSouvenirB, makePng(2, 2, 0xbb))

    // Restart service over same dataDir
    const h2 = createHarness({ dataDir: sharedDataDir, clockMs: restartClockMs, withBackupStores: true })
    const restartedView = h2.packs.view(h2.life.view())
    for (const packId of [packA.packId, packB.packId]) {
      const entry = restartedView.items.find((p) => p.id === packId)
      expect(entry).toMatchObject({
        status: 'failed',
        activeVersion: null,
        lastError: 'artifact-integrity-mismatch',
      })
      expect(h2.packs.activePackIds()).not.toContain(packId)
    }
    expect(h2.worldRegistry.getPlace(packA.placeId)).toBeUndefined()
    expect(h2.worldRegistry.getPlace(packB.placeId)).toBeUndefined()

    // Remove failed pack A: intact souvenir image IS retained
    expect(h2.packs.dispatch({ type: 'content.pack.remove', packId: packA.packId })).toBeUndefined()
    expect(h2.packs.hasPack(packA.packId)).toBe(false)
    expect(h2.packs.readMedia(packA.souvenirSha)?.bytes.equals(packA.souvenirPng)).toBe(true)
    expect(h2.packs.view(h2.life.view()).missingPacks.find((m) => m.packId === packA.packId)).toMatchObject({
      historicalFallback: 'retained-media',
      retainedMediaCount: 1,
    })

    // Remove failed pack B: tampered souvenir image is NOT retained
    expect(h2.packs.dispatch({ type: 'content.pack.remove', packId: packB.packId })).toBeUndefined()
    expect(h2.packs.hasPack(packB.packId)).toBe(false)
    expect(h2.packs.readMedia(packB.souvenirSha)).toBeNull()
    expect(h2.packs.view(h2.life.view()).missingPacks.find((m) => m.packId === packB.packId)).toMatchObject({
      historicalFallback: 'text-tombstone',
      retainedMediaCount: 0,
    })

    // Corrupt catalog.json and restart: no throw, quarantined catalog.corrupt-*.json, receipt error surfaced, missingPacks intact
    h2.close()
    const ownerPackRoot = join(sharedDataDir, 'content-packs', ownerKey)
    writeFileSync(join(ownerPackRoot, 'catalog.json'), '{corrupt')

    const h3 = createHarness({ dataDir: sharedDataDir, clockMs: restartClockMs + 5000, withBackupStores: true })
    const quarantined = readdirSync(ownerPackRoot).filter((name) => /^catalog\.corrupt-.*\.json$/.test(name))
    expect(quarantined.length).toBeGreaterThanOrEqual(1)
    const h3View = h3.packs.view(h3.life.view())
    expect(h3View.lastReceipt?.error).toBe('artifact-integrity-mismatch')
    expect(h3View.missingPacks.map((m) => m.packId).sort()).toEqual([packA.packId, packB.packId].sort())
    expect(h3.packs.readMedia(packA.souvenirSha)?.bytes.equals(packA.souvenirPng)).toBe(true)
  })

  // Includes two pack installs, real file I/O, save export and a fresh restore.
  // Use the integration budget on slower Windows disks for this case only.
  it('9. preserves retain-verified-media vs text-only tombstones and round-trips through .lca-save export/restore', { timeout: 30_000 }, async () => {
    const h = createHarness({ clockMs: Date.parse('2026-11-14T09:00:00+08:00'), withBackupStores: true })
    const keepDir = tempDir('lca-ret-keep-')
    const textDir = tempDir('lca-ret-text-')
    const keep = writeExternalPackDir(keepDir, {
      packId: 'ext.place.keep',
      placeId: 'ext.place.keep',
      placeNameZh: '绿荫花房',
      souvenirNameZh: '玻璃花牌',
      retention: 'retain-verified-media',
      allowSaveExport: true,
      souvenirFill: 0x55,
    })
    const textOnly = writeExternalPackDir(textDir, {
      packId: 'ext.place.textonly',
      placeId: 'ext.place.textonly',
      placeNameZh: '老钟楼',
      souvenirNameZh: '黄铜齿轮',
      retention: 'text-only',
      allowSaveExport: false,
      souvenirFill: 0x66,
    })

    for (const src of [keepDir, textDir]) {
      const staged = h.packs.stageFromDirectory(src)
      expect(staged.ok).toBe(true)
      if (!staged.ok) return
      expect(h.packs.dispatch({ type: 'content.pack.approve', stageId: staged.proposal.stageId, archiveDigest: staged.proposal.archiveDigest })).toBeUndefined()
    }

    const outingTool = lifeTools(h.life).find((t) => t.templateId === 'life.outing')!
    const ctx = { clock: h.clock, store: h.store, turnId: 'turn-ret', signal: new AbortController().signal }

    // Visit keep -> settle & collect souvenir
    expect((await outingTool.run({ action: 'propose', place: keep.placeId }, ctx)).ok).toBe(true)
    expect((await outingTool.run({ action: 'depart' }, ctx)).ok).toBe(true)
    h.clock.advanceBy(65 * 60000)
    h.life.reconcile()

    // Visit textOnly -> settle & collect souvenir
    h.clock.advanceBy(24 * 3600000)
    expect((await outingTool.run({ action: 'propose', place: textOnly.placeId }, ctx)).ok).toBe(true)
    expect((await outingTool.run({ action: 'depart' }, ctx)).ok).toBe(true)
    h.clock.advanceBy(65 * 60000)
    h.life.reconcile()

    expect(h.life.view().items.map((i) => i.kind)).toEqual(expect.arrayContaining([keep.souvenirId, textOnly.souvenirId]))

    // Remove both packs
    expect(h.packs.dispatch({ type: 'content.pack.remove', packId: keep.packId })).toBeUndefined()
    expect(h.packs.dispatch({ type: 'content.pack.remove', packId: textOnly.packId })).toBeUndefined()

    const lifeView = h.life.view()
    const keepItem = lifeView.items.find((i) => i.kind === keep.souvenirId)!
    const textItem = lifeView.items.find((i) => i.kind === textOnly.souvenirId)!
    expect(keepItem.tombstone).toMatchObject({ placeLabel: '绿荫花房', name: '玻璃花牌' })
    expect(textItem.tombstone).toMatchObject({ placeLabel: '老钟楼', name: '黄铜齿轮' })

    const retainedMap = h.packs.retainedSouvenirMedia(lifeView.items)
    expect(retainedMap?.[keepItem.id]).toBe(toContentMediaUrl(keep.souvenirSha))
    expect(retainedMap?.[textItem.id]).toBeUndefined()
    expect(h.packs.readMedia(keep.souvenirSha)?.bytes.equals(keep.souvenirPng)).toBe(true)
    expect(h.packs.readMedia(textOnly.souvenirSha)).toBeNull()

    const viewAfterRemove = h.packs.view(lifeView)
    expect(viewAfterRemove.missingPacks.find((m) => m.packId === keep.packId)).toMatchObject({
      historicalFallback: 'retained-media',
      retainedMediaCount: 1,
      outingCount: 1,
      souvenirCount: 1,
    })
    expect(viewAfterRemove.missingPacks.find((m) => m.packId === textOnly.packId)).toMatchObject({
      historicalFallback: 'text-tombstone',
      retainedMediaCount: 0,
      outingCount: 1,
      souvenirCount: 1,
    })

    // Export .lca-save & inspect
    const exported = await exportPrivateSave({
      root: h.dataDir,
      store: h.store,
      clock: h.clock,
      source: 'fake',
      fileFilteringEnabled: false,
      contentPackHistory: () => h.packs.exportHistory(),
    })
    const validated = await validatePrivateSave(exported.bytes, owner, 'fake')
    const archivePaths = [...validated.files.keys()]
    expect(archivePaths.some((p) => /^content-pack-history\/[a-f0-9]{64}\.json$/.test(p))).toBe(true)
    expect(archivePaths.some((p) => p.endsWith(`/blobs/${keep.souvenirSha}.blob`))).toBe(true)
    expect(archivePaths.some((p) => p.includes(textOnly.souvenirSha))).toBe(false)

    // Restore into fresh data directory and verify recovered retained media & tombstones
    const restoreRoot = tempDir('lca-restore-target-')
    const restoreClock = createManualClock(h.clock.nowMs() + 1000)
    const stagedRestore = await stagePrivateSave(restoreRoot, exported.bytes, owner, 'fake')
    queueRestore(restoreRoot, stagedRestore.restoreId, randomUUID())
    const receipt = await applyPendingRestore(restoreRoot, owner, 'fake', restoreClock)
    expect(receipt?.status).toBe('restored')

    const hRestored = createHarness({ dataDir: restoreRoot, clockMs: restoreClock.nowMs() + 1000, withBackupStores: true })
    const restoredLife = hRestored.life.view()
    const restoredRetained = hRestored.packs.retainedSouvenirMedia(restoredLife.items)
    const restoredKeepItem = restoredLife.items.find((i) => i.kind === keep.souvenirId)!
    expect(restoredRetained?.[restoredKeepItem.id]).toBe(toContentMediaUrl(keep.souvenirSha))
    expect(hRestored.packs.readMedia(keep.souvenirSha)?.bytes.equals(keep.souvenirPng)).toBe(true)
    expect(hRestored.packs.view(restoredLife).missingPacks.map((m) => m.packId).sort()).toEqual([keep.packId, textOnly.packId])

    // Re-install textOnly into restored dataDir -> exits missingPacks & restores live media serving
    const reinstalled = hRestored.packs.stageFromDirectory(textDir)
    expect(reinstalled.ok).toBe(true)
    if (!reinstalled.ok) return
    expect(
      hRestored.packs.dispatch({
        type: 'content.pack.approve',
        stageId: reinstalled.proposal.stageId,
        archiveDigest: reinstalled.proposal.archiveDigest,
      }),
    ).toBeUndefined()
    expect(hRestored.packs.view(hRestored.life.view()).missingPacks.map((m) => m.packId)).toEqual([keep.packId])
    expect(hRestored.packs.readMedia(textOnly.souvenirSha)?.bytes.equals(textOnly.souvenirPng)).toBe(true)
  })

  it.each([
    { originalExport: false, currentExport: true, sameHash: false },
    { originalExport: true, currentExport: false, sameHash: false },
    { originalExport: false, currentExport: true, sameHash: true },
    { originalExport: true, currentExport: false, sameHash: true },
  ])('applies souvenir export permissions across upgrades ($originalExport → $currentExport, same hash $sameHash)', async ({
    originalExport, currentExport, sameHash,
  }) => {
    const h = createHarness({ clockMs: Date.parse('2026-11-14T09:00:00+08:00'), withBackupStores: true })
    const v1Dir = tempDir('lca-ret-export-v1-')
    const v2Dir = tempDir('lca-ret-export-v2-')
    const v1 = writeExternalPackDir(v1Dir, {
      version: '1.0.0', retention: 'retain-verified-media', allowSaveExport: originalExport, souvenirFill: 0x55,
    })
    const v2 = writeExternalPackDir(v2Dir, {
      version: '1.1.0', retention: 'retain-verified-media', allowSaveExport: currentExport,
      souvenirId: `${v1.placeId}.replacement`, souvenirFill: sameHash ? 0x55 : 0x66,
    })
    const install = (dir: string) => {
      const staged = h.packs.stageFromDirectory(dir)
      if (!staged.ok) throw new Error(staged.error)
      expect(h.packs.dispatch({
        type: 'content.pack.approve', stageId: staged.proposal.stageId, archiveDigest: staged.proposal.archiveDigest,
      })).toBeUndefined()
    }
    const outingTool = lifeTools(h.life).find((tool) => tool.templateId === 'life.outing')!
    const ctx = { clock: h.clock, store: h.store, turnId: 'turn-ret-export', signal: new AbortController().signal }
    const acquire = async (place: string, souvenir: string) => {
      expect((await outingTool.run({ action: 'propose', place }, ctx)).ok).toBe(true)
      expect((await outingTool.run({ action: 'depart' }, ctx)).ok).toBe(true)
      h.clock.advanceBy(65 * 60000)
      h.life.reconcile()
      const item = h.life.view().items.find((row) => row.kind === souvenir)
      if (!item) throw new Error('Expected acquired souvenir')
      return item
    }

    install(v1Dir)
    const oldItem = await acquire(v1.placeId, v1.souvenirId)
    install(v2Dir)
    const oldBlob = contentPackHistoryBlobPath(v1.souvenirSha)
    const currentBlob = contentPackHistoryBlobPath(v2.souvenirSha)
    expect(h.packs.retainedSouvenirMedia(h.life.view().items)?.[oldItem.id]).toBe(toContentMediaUrl(v1.souvenirSha))
    expect(h.packs.readMedia(v1.souvenirSha)?.bytes.equals(v1.souvenirPng)).toBe(true)
    expect(h.packs.exportHistory().has(oldBlob)).toBe(sameHash ? currentExport : originalExport)

    h.clock.advanceBy(24 * 3600000)
    await acquire(v2.placeId, v2.souvenirId)
    const exported = await exportPrivateSave({
      root: h.dataDir, store: h.store, clock: h.clock, source: 'fake', fileFilteringEnabled: false,
      contentPackHistory: () => h.packs.exportHistory(),
    })
    const validated = await validatePrivateSave(exported.bytes, owner, 'fake')
    expect(validated.files.has(oldBlob)).toBe(sameHash ? currentExport : originalExport)
    expect(validated.files.has(currentBlob)).toBe(currentExport)
  })

  it('10. resolveRendererAnimationPlayback matches resolveWorldAnimationPlayback across all 9 playback reasons', () => {
    const makeAnimation = (overrides?: Partial<WorldSceneAnimationView['layers'][number]['visibility']>): WorldSceneAnimationView => ({
      placeId: 'ext.place.observatory',
      worldId: 'ext.place.observatory',
      daypart: 'day',
      staticAssetKey: 'ext-day',
      canvas: { width: 640, height: 420 },
      protectedRegions: [],
      worldEffect: 'none',
      layers: [
        {
          id: 'clip-1',
          order: 1,
          anchorId: 'anchor-1',
          occludes: [],
          staticFallbackAssetKey: 'ext-day',
          loop: { mode: 'loop' },
          visibility: {
            surfaces: ['book', 'mini'],
            maxFpsBook: 24,
            maxFpsMini: 12,
            onOccluded: 'pause',
            onLightsOut: 'pause',
            onSleeping: 'pause',
            onReducedMotion: 'static-fallback',
            ...overrides,
          },
          spec: {
            kind: 'light-drift',
            region: { x: 0.1, y: 0.1, width: 0.4, height: 0.4 },
            drift: { dx: 0.04, dy: 0.03 },
            periodMs: 4000,
            spotCount: 4,
            spotRadius: 0.05,
            softness: 0.5,
            opacityRange: { min: 0.1, max: 0.3 },
            tintHex: '#fff6d8',
            blendMode: 'screen',
            seed: 1,
            excludeProtectedRegions: true,
          },
        },
      ],
    })
    const baseEnv: WorldAnimationEnvironment = {
      surface: 'book',
      activeWindowMode: 'book',
      reducedMotion: false,
      lightsOut: false,
      sleeping: false,
      documentVisible: true,
      occluded: false,
      missingLayerIds: [],
    }

    const cases: Array<[WorldSceneAnimationView | null | undefined, WorldAnimationEnvironment, string]> = [
      [null, baseEnv, 'no-animation'],
      [makeAnimation(), { ...baseEnv, reducedMotion: true }, 'reduced-motion'],
      [makeAnimation({ surfaces: ['mini'] }), baseEnv, 'surface-disabled'],
      [makeAnimation(), { ...baseEnv, missingLayerIds: ['clip-1'] }, 'missing-layer-asset'],
      [makeAnimation({ onLightsOut: 'pause' }), { ...baseEnv, lightsOut: true }, 'lights-out'],
      [makeAnimation({ onLightsOut: 'static-fallback' }), { ...baseEnv, lightsOut: true }, 'lights-out'],
      [makeAnimation({ onSleeping: 'pause' }), { ...baseEnv, sleeping: true }, 'sleeping'],
      [makeAnimation({ onSleeping: 'static-fallback' }), { ...baseEnv, sleeping: true }, 'sleeping'],
      [makeAnimation({ onOccluded: 'pause' }), { ...baseEnv, occluded: true }, 'surface-occluded'],
      [makeAnimation({ onOccluded: 'static-fallback' }), { ...baseEnv, activeWindowMode: 'mini' }, 'surface-occluded'],
      [makeAnimation(), { ...baseEnv, documentVisible: false }, 'document-hidden'],
      [makeAnimation(), baseEnv, 'active'],
      [makeAnimation(), { ...baseEnv, surface: 'mini', activeWindowMode: 'mini' }, 'active'],
    ]

    for (const [anim, env, expectedReason] of cases) {
      const actual = resolveRendererAnimationPlayback(anim, env)
      const expected = resolveWorldAnimationPlayback(anim, env)
      expect(actual).toEqual(expected)
      expect(actual.reason).toBe(expectedReason)
    }
  })

  it('11. maps EACCES install errors cleanly without unhandled rejections and isolates multi-owner .lca-save restores', async () => {
    // 1) chooseDirectory EACCES -> lastReceipt permission-denied with clean whenIdle()
    let unhandled: unknown
    const onUnhandled = (reason: unknown) => {
      unhandled = reason
    }
    process.on('unhandledRejection', onUnhandled)
    try {
      const hPerm = createHarness({
        chosenDir: async () => {
          throw Object.assign(new Error('Permission denied'), { code: 'EACCES' })
        },
      })
      expect(hPerm.packs.dispatch({ type: 'content.pack.install' })).toBeUndefined()
      await hPerm.packs.whenIdle()
      expect(unhandled).toBeUndefined()
      expect(hPerm.packs.view().lastReceipt).toMatchObject({
        action: 'install',
        status: 'rejected',
        error: 'permission-denied',
      })
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }

    // 2) Multi-owner cold .lca-save restore keeps Owner B's contentPacksRuntimePath intact while restoring Owner A
    const ownerA = { userId: 'owner-a', characterId: 'char-a' }
    const ownerB = { ...ownerA, characterId: 'char-b' }

    const sourceRootA = tempDir('lca-owner-a-src-')
    const hA = createHarness({ dataDir: sourceRootA, owner: ownerA, withBackupStores: true })
    const packADir = tempDir('lca-owner-a-pack-')
    const packA = writeExternalPackDir(packADir, {
      packId: 'ext.place.owner.a',
      placeId: 'ext.place.owner.a',
      placeNameZh: '甲角色庭院',
      souvenirNameZh: '木雕徽章',
      retention: 'retain-verified-media',
      allowSaveExport: true,
      souvenirFill: 0x45,
    })
    const sA = hA.packs.stageFromDirectory(packADir)
    expect(sA.ok).toBe(true)
    if (!sA.ok) return
    expect(hA.packs.dispatch({ type: 'content.pack.approve', stageId: sA.proposal.stageId, archiveDigest: sA.proposal.archiveDigest })).toBeUndefined()
    const outingToolA = lifeTools(hA.life).find((t) => t.templateId === 'life.outing')!
    const ctxA = { clock: hA.clock, store: hA.store, turnId: 'turn-a', signal: new AbortController().signal }
    expect((await outingToolA.run({ action: 'propose', place: packA.placeId }, ctxA)).ok).toBe(true)
    expect((await outingToolA.run({ action: 'depart' }, ctxA)).ok).toBe(true)
    hA.clock.advanceBy(65 * 60000)
    hA.life.reconcile()
    expect(hA.packs.dispatch({ type: 'content.pack.remove', packId: packA.packId })).toBeUndefined()

    const exportedA = await exportPrivateSave({
      root: hA.dataDir,
      store: hA.store,
      clock: hA.clock,
      source: 'fake',
      fileFilteringEnabled: false,
      contentPackHistory: () => hA.packs.exportHistory(),
    })
    const sourceClockMs = hA.clock.nowMs()
    hA.close()

    const sharedRestoreRoot = tempDir('lca-multi-owner-restore-')
    const hB = createHarness({ dataDir: sharedRestoreRoot, owner: ownerB, clockMs: sourceClockMs })
    const packBDir = tempDir('lca-owner-b-pack-')
    const packB = writeExternalPackDir(packBDir, {
      packId: 'ext.place.owner.b',
      placeId: 'ext.place.owner.b',
      placeNameZh: '乙角色咖啡屋',
      dayFill: 0x56,
    })
    const sB = hB.packs.stageFromDirectory(packBDir)
    expect(sB.ok).toBe(true)
    if (!sB.ok) return
    expect(hB.packs.dispatch({ type: 'content.pack.approve', stageId: sB.proposal.stageId, archiveDigest: sB.proposal.archiveDigest })).toBeUndefined()
    hB.close()

    const ownerAPackDir = join(sharedRestoreRoot, contentPacksRuntimePath(ownerA))
    const ownerBPackDir = join(sharedRestoreRoot, contentPacksRuntimePath(ownerB))
    mkdirSync(ownerAPackDir, { recursive: true })
    writeFileSync(join(ownerAPackDir, 'stale.txt'), 'old-owner-a-runtime')
    expect(existsSync(join(ownerBPackDir, 'catalog.json'))).toBe(true)

    const restoreClock = createManualClock(sourceClockMs + 1000)
    const stagedA = await stagePrivateSave(sharedRestoreRoot, exportedA.bytes, ownerA, 'fake')
    const runtimePaths = [extensionPortsRuntimePath, managedArtifactsRuntimePath, worldReadingRuntimePath, worldScenesRuntimePath, contentPacksRuntimePath]
    for (const path of runtimePaths) {
      for (const owner of [ownerA, ownerB]) {
        mkdirSync(join(sharedRestoreRoot, path(owner)), { recursive: true })
        writeFileSync(join(sharedRestoreRoot, path(owner), 'before'), owner.characterId)
      }
      const extra = join(stagedA.stage, 'payload', path(ownerA))
      mkdirSync(extra, { recursive: true })
      writeFileSync(join(extra, 'unlisted'), 'staging-only')
    }
    for (const name of ['dsh-sessions.json', 'documents.sqlite-wal']) writeFileSync(join(stagedA.stage, 'payload', name), 'staging-only')
    const journalPath = stagedA.manifest.files.find(file => file.path.startsWith('journals/'))!.path
    writeFileSync(join(stagedA.stage, 'payload', dirname(journalPath), 'unlisted'), 'staging-only')
    queueRestore(sharedRestoreRoot, stagedA.restoreId, randomUUID())
    const receipt = await applyPendingRestore(sharedRestoreRoot, ownerA, 'fake', restoreClock)
    expect(receipt?.status).toBe('restored')

    for (const name of ['dsh-sessions.json', 'documents.sqlite-wal']) {
      expect(existsSync(join(sharedRestoreRoot, name))).toBe(false)
      expect(readFileSync(join(stagedA.stage, 'payload', name), 'utf8')).toBe('staging-only')
    }
    expect(existsSync(join(sharedRestoreRoot, journalPath))).toBe(true)
    expect(existsSync(join(sharedRestoreRoot, dirname(journalPath), 'unlisted'))).toBe(false)
    for (const path of runtimePaths) {
      expect(existsSync(join(sharedRestoreRoot, path(ownerA)))).toBe(false)
      expect(readFileSync(join(stagedA.stage, 'rollback', path(ownerA), 'before'), 'utf8')).toBe(ownerA.characterId)
      expect(readFileSync(join(sharedRestoreRoot, path(ownerB), 'before'), 'utf8')).toBe(ownerB.characterId)
      expect(existsSync(join(stagedA.stage, 'payload', path(ownerA), 'unlisted'))).toBe(true)
    }
    // Owner A's own runtime pack dir was replaced/cleaned while Owner B's remains intact
    expect(existsSync(join(ownerAPackDir, 'stale.txt'))).toBe(false)
    expect(existsSync(join(ownerBPackDir, 'catalog.json'))).toBe(true)

    const hARestored = createHarness({ dataDir: sharedRestoreRoot, owner: ownerA, clockMs: restoreClock.nowMs() + 1000, withBackupStores: true })
    expect(hARestored.packs.readMedia(packA.souvenirSha)?.bytes.equals(packA.souvenirPng)).toBe(true)
    expect(hARestored.packs.view(hARestored.life.view()).missingPacks.map((m) => m.packId)).toContain(packA.packId)

    const hBStillIntact = createHarness({ dataDir: sharedRestoreRoot, owner: ownerB, clockMs: restoreClock.nowMs() + 1000 })
    expect(hBStillIntact.worldRegistry.getPlace(packB.placeId)?.name.zh).toBe('乙角色咖啡屋')
  }, 20_000)
})
