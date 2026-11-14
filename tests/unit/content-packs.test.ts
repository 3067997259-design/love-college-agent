import { createHash, randomUUID } from 'node:crypto'
import { linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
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
import { inspectPackMediaBytes, validateRetainedRasterBytes } from '../../src/main/world/content-pack-media'
import { createMutableWorldRegistry } from '../../src/main/world/registry'
import { createWorldScenes } from '../../src/main/world/scenes'
import { CONTENT_PACK_MAX_DIMENSION, CONTENT_PACK_MAX_RASTER_BYTES, CONTENT_PACK_MAX_VIDEO_BYTES, toContentMediaUrl } from '../../src/shared/content-packs'

const cleanups: (() => void)[] = []
afterEach(() => {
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

function makePng(width = 2, height = 2, fillByte = 0x80): Buffer {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  const stride = 1 + width * 4
  const raw = Buffer.alloc(stride * height)
  for (let y = 0; y < height; y++) {
    raw[y * stride] = 0
    for (let x = 1; x < stride; x++) raw[y * stride + x] = fillByte
  }
  return Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', deflateSync(raw)), pngChunk('IEND', Buffer.alloc(0))])
}

function makeVp8lWebp(width = 4, height = 3): Buffer {
  const payload = Buffer.alloc(6)
  payload[0] = 0x2f
  const bits = ((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14)
  payload.writeUInt32LE(bits >>> 0, 1)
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

function makeReal1x1Webp(): Buffer {
  return Buffer.from('UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoBAAEAAwA0JaQAA3AA/vuUAAA=', 'base64')
}

function ebmlEl(idBytes: number[], payload: Buffer): Buffer {
  const sizeBuf = Buffer.alloc(4)
  sizeBuf.writeUInt32BE((0x10000000 | payload.length) >>> 0, 0)
  return Buffer.concat([Buffer.from(idBytes), sizeBuf, payload])
}

function makeWebm(options: { width: number; height: number; includeAudio?: boolean }): Buffer {
  const header = ebmlEl([0x1a, 0x45, 0xdf, 0xa3], ebmlEl([0x42, 0x82], Buffer.from('webm', 'ascii')))
  const uint16 = (val: number) => {
    const buf = Buffer.alloc(2)
    buf.writeUInt16BE(val, 0)
    return buf
  }
  const videoTrack = ebmlEl([0xae], Buffer.concat([
    ebmlEl([0x83], Buffer.from([1])),
    ebmlEl([0xe0], Buffer.concat([
      ebmlEl([0xb0], uint16(options.width)),
      ebmlEl([0xba], uint16(options.height)),
    ])),
  ]))
  const audioTrack = options.includeAudio
    ? ebmlEl([0xae], ebmlEl([0x83], Buffer.from([2])))
    : Buffer.alloc(0)
  const segment = ebmlEl([0x18, 0x53, 0x80, 0x67], ebmlEl([0x16, 0x54, 0xae, 0x6b], Buffer.concat([videoTrack, audioTrack])))
  return Buffer.concat([header, segment])
}

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  cleanups.push(() => {
    if (!resolve(dir).startsWith(resolve(tmpdir()))) throw new Error('UNSAFE_TEMP_DIR')
    rmSync(dir, { recursive: true, force: true })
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
  clockMs?: number
  chosenDir?: () => Promise<string | null>
  isPackBusy?: (packId: string) => boolean
  withLifeAndScenes?: boolean
  withBackupStores?: boolean
}) {
  const dataDir = options?.dataDir ?? tempDir('lca-pk02-')
  const clock = createManualClock(options?.clockMs ?? Date.parse('2026-11-14T10:00:00+08:00'))
  const builtinRegistry = createBuiltinWorldRegistry()
  const worldRegistry = createMutableWorldRegistry(builtinWorldPacks())

  let store: SessionStore
  if (options?.withBackupStores) {
    const sessionStore = openSessionStore(dataDir, owner, clock)
    const mem = openMemoryRepository(dataDir, sessionStore)
    const ev = openEvidenceVault(dataDir, owner)
    const docs = openDocumentVault(dataDir, owner)
    // Create the day's journal file so exportPrivateSave sees an initial journal page cleanly
    sessionStore.append({ type: 'user/message', id: 'pk02-seed', text: 'seed', requestId: 'pk02-seed', commandHash: 'pk02' })
    cleanups.push(() => {
      docs.close()
      ev.close()
      mem.close()
      sessionStore.close()
    })
    store = sessionStore
  } else {
    const journal = openJournal(dataDir, owner, clock)
    store = {
      scope: journal.scope,
      records: journal.records,
      append: journal.append,
      projection: () => projectJournal(journal.records()),
      close: journal.close,
    }
    cleanups.push(journal.close)
  }
  const scheduler = createScheduler(clock)
  cleanups.push(scheduler.dispose)

  const life = createLife({
    store,
    clock,
    scheduler,
    world: worldRegistry,
    working: () => false,
    changed: () => {},
    emit: () => {},
  })
  scheduler.cancel('life.settle')

  let worldScenes: ReturnType<typeof createWorldScenes> | undefined
  if (options?.withLifeAndScenes) {
    const resourceRoot = tempDir('lca-pk02-budget-')
    const budget = openArtifactBudget({ root: resourceRoot, clock, atomic: (fn) => fn() })
    const baseScope = (worldId: string | null = null) => ({
      owner: { ...owner, profileId: 'profile-1', dataRootId: 'data-1' },
      worldId,
      projectId: null,
    })
    const hub = createArtifactHub({
      dataDir,
      clock,
      budget,
      historyOwner: () => owner,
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
    owner,
    clock,
    builtinRegistry,
    worldRegistry,
    chooseDirectory: () => chosenDir(),
    getLifeItems: () => life.view().items,
    getLifeOutings: () => life.view().outings,
    isPackBusy: options?.isPackBusy,
    onRetirePack: (packId) => {
      life.retirePack(packId)
      worldScenes?.retirePack(packId)
    },
  })
  cleanups.push(packs.close)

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
    setChosenDir: (dir: string | null) => {
      chosenDir = async () => dir
    },
  }
}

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

  it('7. rejects mutations while pack is busy and settles outings, scenes, and life_outing schema upon retirement', async () => {
    let busy = false
    const h = createHarness({
      isPackBusy: (packId) => busy && packId === 'ext.place.observatory',
      withLifeAndScenes: true,
    })
    const dir = tempDir('lca-retire-')
    const built = writeExternalPackDir(dir)
    const staged = h.packs.stageFromDirectory(dir)
    expect(staged.ok).toBe(true)
    if (!staged.ok) return
    expect(h.packs.dispatch({ type: 'content.pack.approve', stageId: staged.proposal.stageId, archiveDigest: staged.proposal.archiveDigest })).toBeUndefined()

    const tools = lifeTools(h.life)
    const outingTool = tools.find((t) => t.templateId === 'life.outing')!
    expect((outingTool.definition.parameters.properties as { place: { enum: string[] } }).place.enum).toContain(built.placeId)

    const ctx = { clock: h.clock, store: h.store, turnId: 'turn-1', signal: new AbortController().signal }
    expect((await outingTool.run({ action: 'propose', place: built.placeId }, ctx)).ok).toBe(true)
    expect((await outingTool.run({ action: 'depart' }, ctx)).ok).toBe(true)
    expect(h.life.view().locationId).toBe(built.placeId)

    busy = true
    expect(h.packs.dispatch({ type: 'content.pack.disable', packId: built.packId })).toBe('active-pack-busy')
    expect(h.packs.dispatch({ type: 'content.pack.remove', packId: built.packId })).toBe('active-pack-busy')

    busy = false
    const retireSpy = vi.spyOn(h.worldScenes!, 'retirePack')
    expect(h.packs.dispatch({ type: 'content.pack.remove', packId: built.packId })).toBeUndefined()

    expect(retireSpy).toHaveBeenCalledWith(built.packId)
    expect(h.life.view().locationId).toBe('room')
    expect(h.life.view().outings[0]).toMatchObject({ place: built.placeId, status: 'cut_short' })
    expect((outingTool.definition.parameters.properties as { place: { enum: string[] } }).place.enum).not.toContain(built.placeId)
    expect(h.worldRegistry.getPlace(built.placeId)).toBeUndefined()
  })

  it('8. marks corrupted cached files failed on startup without crashing and preserves history on remove', () => {
    const sharedDataDir = tempDir('lca-corrupt-')
    const clockMs = Date.parse('2026-11-14T11:00:00+08:00')
    const h1 = createHarness({ dataDir: sharedDataDir, clockMs })
    const dir = tempDir('lca-corrupt-src-')
    const built = writeExternalPackDir(dir)
    const staged = h1.packs.stageFromDirectory(dir)
    expect(staged.ok).toBe(true)
    if (!staged.ok) return
    expect(h1.packs.dispatch({ type: 'content.pack.approve', stageId: staged.proposal.stageId, archiveDigest: staged.proposal.archiveDigest })).toBeUndefined()

    // Corrupt active cached image on disk behind service's back
    const cachedDay = join(sharedDataDir, 'content-packs', ownerKey, 'packages', built.packId, 'versions', '1.0.0', 'assets', 'day.png')
    writeFileSync(cachedDay, makePng(2, 2, 0xaa))

    // Restart service over same dataDir
    const h2 = createHarness({ dataDir: sharedDataDir, clockMs: clockMs + 5000 })
    const restartedView = h2.packs.view(h2.life.view())
    const entry = restartedView.items.find((p) => p.id === built.packId)
    expect(entry).toMatchObject({
      status: 'failed',
      activeVersion: null,
      lastError: 'artifact-integrity-mismatch',
    })
    expect(h2.packs.activePackIds()).not.toContain(built.packId)
    expect(h2.worldRegistry.getPlace(built.placeId)).toBeUndefined()

    // Remove the failed pack: cleanly removes package and preserves missing history without crashing
    expect(h2.packs.dispatch({ type: 'content.pack.remove', packId: built.packId })).toBeUndefined()
    expect(h2.packs.hasPack(built.packId)).toBe(false)
  })

  it('9. preserves retain-verified-media vs text-only tombstones and round-trips through .lca-save export/restore', async () => {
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
})
