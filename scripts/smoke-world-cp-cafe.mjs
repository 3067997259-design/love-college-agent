// CP-CAFE-02 end-to-end verification on real built Electron + pinned DSH.
// Strictly synthetic/local fixtures: zero real model calls, zero paid API probes, zero core enum edits.
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { appendFile, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { deflateSync } from 'node:zlib'
import { _electron } from 'playwright'
import electronPath from 'electron'
import JSZip from 'jszip'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { electronLaunchTarget, initializeTestBook, openSettings, runtimeEnv, testDataRoot } from './runtime-env.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const preserveVisualReview = process.argv.includes('--preserve-visual-review')
const shotDir = resolve(join(root, 'test-results', 'world-goals', 'CP-CAFE-02', 'electron'))
const evidencePath = resolve(join(root, 'docs', 'research', 'evidence', 'world-cp-cafe-02-20261123.json'))
const runRoot = join(testDataRoot(root), 'world-cp-cafe-' + randomUUID())
const SECRET_SENTINEL = 'SECRET_PACK_SOURCE_DIR_CAFE02'
const packSourceRoot = join(runRoot, SECRET_SENTINEL)

// Rejected historical candidate hashes from CP-CAFE-01 Gate 1 (r1/r2/r3/r4b) and Gate 2 details-r1 that must NEVER appear in runtime/out.
const REJECTED_CAFE_CANDIDATE_HASHES = new Set([
  '6f5d86e66889', // Gate 1 r1
  'ebd14e1af6de', // Gate 1 r2
  'be97b4d1c1ed', // Gate 1 r3
  '6032e8d61ad2', // Gate 1 r4b crossed ankles
  '3c23d564d458', // Gate 2 details-r1 vase-day
  'c6643f21c084', // Gate 2 details-r1 vase-evening
  '43d9cab03c20', // Gate 2 details-r1 vase-night
  '0fcef22621c9', // Gate 2 details-r1 coaster-day
  'b345c910dc1b', // Gate 2 details-r1 coaster-evening
  'de7905ebe74f', // Gate 2 details-r1 coaster-night
])

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')

async function listFilesRecursive(folder) {
  const entries = await readdir(folder, { withFileTypes: true })
  const nested = await Promise.all(entries.map((entry) => {
    const full = join(folder, entry.name)
    return entry.isDirectory() ? listFilesRecursive(full) : [full]
  }))
  return nested.flat()
}

// Programmatic RGBA PNG encoder for synthetic external content-pack fixtures.
const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = (c & 1) !== 0 ? (0xedb88320 ^ (c >>> 1)) >>> 0 : c >>> 1
    table[n] = c
  }
  return table
})()

function crc32(buf) {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length, 0)
  const typeBytes = Buffer.from(type, 'ascii')
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(Buffer.concat([typeBytes, data])), 0)
  return Buffer.concat([len, typeBytes, data, crc])
}

function encodeRgbaPng(width, height, pixelFn) {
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
    for (let x = 0; x < width; x++) {
      const [r, g, b, a] = pixelFn(x, y, width, height)
      const offset = y * stride + 1 + x * 4
      raw[offset] = r
      raw[offset + 1] = g
      raw[offset + 2] = b
      raw[offset + 3] = a
    }
  }
  return Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', deflateSync(raw)), pngChunk('IEND', Buffer.alloc(0))])
}

function drawCafeAnnexScenePng() {
  return encodeRgbaPng(640, 420, (x, y, w, h) => {
    const ny = y / h
    const nx = x / w
    let r = Math.round(234 - ny * 46)
    let g = Math.round(216 - ny * 42)
    let b = Math.round(188 - ny * 38)
    // Awning stripes along top
    if (ny < 0.18) {
      return Math.floor(nx * 14) % 2 === 0 ? [196, 132, 92, 255] : [244, 236, 220, 255]
    }
    // Wood terrace rail
    if (ny > 0.62 && ny < 0.67) return [124, 92, 68, 255]
    // Warm wooden cafe table foreground
    if (ny > 0.72) {
      return [176, 138, 102, 255]
    }
    // Window frame & foliage silhouette on left
    if (nx < 0.3 && ny >= 0.18 && ny <= 0.62) {
      if (Math.abs(nx - 0.15) < 0.012 || Math.abs(ny - 0.4) < 0.015) return [104, 82, 64, 255]
      return [192, 212, 186, 255]
    }
    return [r, g, b, 255]
  })
}

function drawRoasteryScenePng() {
  return encodeRgbaPng(640, 420, (x, y, w, h) => {
    const ny = y / h
    const nx = x / w
    if (ny > 0.74) return [84, 62, 48, 255]
    // Brass roaster drum silhouette
    const dx = x - w * 0.52
    const dy = y - h * 0.5
    if (Math.hypot(dx, dy) < 88) {
      return Math.hypot(dx, dy) > 74 ? [196, 152, 82, 255] : [64, 54, 48, 255]
    }
    return [Math.round(52 + nx * 38), Math.round(44 + ny * 34), Math.round(40 + ny * 26), 255]
  })
}

function drawTicketSouvenirPng() {
  return encodeRgbaPng(128, 128, (x, y, w, h) => {
    if (x < 16 || x > w - 16 || y < 28 || y > h - 28) return [0, 0, 0, 0]
    if (x < 22 || x > w - 22 || y < 34 || y > h - 34) return [176, 134, 88, 255]
    const cx = w / 2
    const cy = h / 2
    if (Math.hypot((x - cx) * 1.2, y - cy) < 16) return [114, 150, 108, 255]
    return [244, 236, 218, 255]
  })
}

function drawBeanBagSouvenirPng() {
  return encodeRgbaPng(128, 128, (x, y, w, h) => {
    if (x < 26 || x > w - 26 || y < 16 || y > h - 16) return [0, 0, 0, 0]
    if (y < 30) return [142, 102, 68, 255]
    return [198, 166, 126, 255]
  })
}

function real1x1Webp() {
  return Buffer.from('UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoBAAEAAwA0JaQAA3AA/vuUAAA=', 'base64')
}

async function writeExternalPackFixture(dir, opts) {
  const {
    packId,
    version,
    nameZh,
    descriptionZh,
    placeId,
    placeNameZh,
    souvenirId,
    souvenirNameZh,
    sketch,
    retention,
    dayPng,
    eveningPng,
    nightWebp,
    souvenirPng,
    detailTextZh,
    eventTextZh,
    appearanceZh,
  } = opts
  const prefix = packId.replace(/[^a-z0-9]/g, '-') + '-' + version.replace(/\./g, '')
  const dayId = `${prefix}-day`
  const eveId = `${prefix}-evening`
  const nightId = `${prefix}-night`

  const manifest = {
    lca: 2,
    id: packId,
    version,
    uses: ['world'],
    name: { zh: nameZh },
    description: { zh: descriptionZh },
    hostApi: { major: 1, minimumMinor: 1 },
    retention,
    content: {
      places: ['place.json'],
      assets: 'assets.json',
    },
  }
  const place = {
    id: placeId,
    name: { zh: placeNameZh },
    note: { zh: `去${placeNameZh}坐一会儿` },
    walk: true,
    art: { day: dayId, evening: eveId, night: nightId },
    souvenirs: [
      { id: souvenirId, name: { zh: souvenirNameZh }, art: souvenirId, sketch },
    ],
    content: {
      schemaVersion: 1,
      details: [
        { id: `${placeId}.detail.1`, weight: 5, cooldownVisits: 0, text: { zh: detailTextZh } },
      ],
      events: [
        {
          id: `${placeId}.event.1`,
          weight: 5,
          cooldownVisits: 0,
          text: { zh: eventTextZh },
          detailIds: [`${placeId}.detail.1`],
          dayparts: ['morning', 'day', 'evening', 'night'],
          souvenirId,
        },
      ],
      souvenirs: [
        { id: souvenirId, name: { zh: souvenirNameZh }, appearances: [{ zh: appearanceZh }] },
      ],
    },
  }
  const assets = {
    assets: [
      { id: dayId, file: 'assets/day.png', mime: 'image/png', bytes: dayPng.length, width: 640, height: 420, sha256: sha256(dayPng), focus: '50% 50%', align: 'xMidYMid', lighting: 'ambient' },
      { id: eveId, file: 'assets/evening.png', mime: 'image/png', bytes: eveningPng.length, width: 640, height: 420, sha256: sha256(eveningPng), focus: '50% 50%', align: 'xMidYMid', lighting: 'ambient' },
      { id: nightId, file: 'assets/night.webp', mime: 'image/webp', bytes: nightWebp.length, width: 1, height: 1, sha256: sha256(nightWebp), focus: '50% 50%', align: 'xMidYMid', lighting: 'baked-night' },
    ],
    souvenirs: [
      { id: souvenirId, file: 'assets/souvenir.png', mime: 'image/png', bytes: souvenirPng.length, width: 128, height: 128, sha256: sha256(souvenirPng) },
    ],
  }
  await mkdir(join(dir, 'assets'), { recursive: true })
  await writeFile(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2))
  await writeFile(join(dir, 'place.json'), JSON.stringify(place, null, 2))
  await writeFile(join(dir, 'assets.json'), JSON.stringify(assets, null, 2))
  await writeFile(join(dir, 'assets', 'day.png'), dayPng)
  await writeFile(join(dir, 'assets', 'evening.png'), eveningPng)
  await writeFile(join(dir, 'assets', 'night.webp'), nightWebp)
  await writeFile(join(dir, 'assets', 'souvenir.png'), souvenirPng)
  return { daySha: sha256(dayPng), souvenirSha: sha256(souvenirPng) }
}

const report = {
  ok: false,
  goal: 'CP-CAFE-02',
  date: '2026-11-23',
  realProvider: false,
  paidCalls: 0,
  installedPackage: false,
  visuallyReviewed: false,
  cspViolations: 0,
  pageErrors: 0,
  consoleErrors: 0,
  assetAudit: null,
  animationChecks: [],
  visualChecks: [],
  souvenirChecks: null,
  externalPackChecks: [],
  screenshots: [],
  errors: [],
}

let instance
let debugClient
const pageErrors = []
const consoleErrors = []

async function closeActive() {
  await debugClient?.close().catch(() => {})
  debugClient = undefined
  await instance?.close().catch(() => {})
  instance = undefined
}

async function attachCspAndErrors(page) {
  page.on('pageerror', (err) => {
    pageErrors.push(String(err))
    report.errors.push(`pageerror: ${String(err)}`)
  })
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      consoleErrors.push(msg.text())
      report.errors.push(`console.error: ${msg.text()}`)
    }
  })
  await page.evaluate(() => {
    window.__lcaCspViolations = []
    document.addEventListener('securitypolicyviolation', (event) => {
      window.__lcaCspViolations.push({
        violatedDirective: event.violatedDirective,
        effectiveDirective: event.effectiveDirective,
        blockedURI: event.blockedURI,
      })
    })
  })
}

async function assertZeroCspAndNoLeak(page, label) {
  const snap = await page.evaluate(() => window.lca.getSnapshot())
  assert.ok(!JSON.stringify(snap).includes(SECRET_SENTINEL), `SECRET_LEAK_SNAPSHOT(${label})`)
  const domLeak = await page.evaluate((marker) => document.documentElement.outerHTML.includes(marker), SECRET_SENTINEL)
  assert.equal(domLeak, false, `SECRET_LEAK_DOM(${label})`)
  const csp = await page.evaluate(() => window.__lcaCspViolations ?? [])
  report.cspViolations += csp.length
  assert.equal(csp.length, 0, `CSP_VIOLATIONS(${label}): ${JSON.stringify(csp)}`)
}

async function saveShot(page, fileName, disableAnimations = true) {
  await page.waitForFunction(() => !document.querySelector('canvas[data-photo-ready="false"]'))
  const filePath = join(shotDir, fileName)
  await page.screenshot({ path: filePath, ...(disableAnimations ? { animations: 'disabled' } : {}) })
  const bytes = await readFile(filePath)
  report.screenshots.push({ file: fileName, bytes: bytes.length, sha256: sha256(bytes) })
  return filePath
}

async function waitPlayingCanvas(page, selector, timeoutMs = 20_000) {
  await page.waitForFunction(
    (sel) => {
      const host = document.querySelector(sel)
      if (!host) return false
      const canvas = host.querySelector('canvas.world-animation-canvas')
      return host.getAttribute('data-playback-mode') === 'playing' && canvas?.getAttribute('data-photo-ready') === 'true'
    },
    selector,
    { timeout: timeoutMs },
  )
}

async function inspectAnimationCanvas(page, selector, protectedRegions, probeRect) {
  return page.evaluate(
    async ({ sel, rects, probe }) => {
      const canvas = document.querySelector(`${sel} canvas.world-animation-canvas`)
      if (!(canvas instanceof HTMLCanvasElement)) throw new Error('CANVAS_NOT_FOUND:' + sel)
      const ctx = canvas.getContext('2d')
      if (!ctx) throw new Error('NO_2D_CTX')
      const W = canvas.width
      const H = canvas.height

      const measureRectAlpha = (r) => {
        const x0 = Math.max(0, Math.floor(r.x * W))
        const y0 = Math.max(0, Math.floor(r.y * H))
        const x1 = Math.min(W, Math.ceil((r.x + r.width) * W))
        const y1 = Math.min(H, Math.ceil((r.y + r.height) * H))
        const data = ctx.getImageData(x0, y0, Math.max(1, x1 - x0), Math.max(1, y1 - y0)).data
        let nonZero = 0
        let maxAlpha = 0
        for (let i = 3; i < data.length; i += 4) {
          const a = data[i]
          if (a > 0) nonZero++
          if (a > maxAlpha) maxAlpha = a
        }
        return { nonZero, maxAlpha }
      }

      const snapshotProbe = () => {
        const px = Math.max(0, Math.floor(probe.x * W))
        const py = Math.max(0, Math.floor(probe.y * H))
        const pw = Math.max(1, Math.min(W - px, Math.ceil(probe.w * W)))
        const ph = Math.max(1, Math.min(H - py, Math.ceil(probe.h * H)))
        return new Uint8ClampedArray(ctx.getImageData(px, py, pw, ph).data)
      }

      const regionStats = rects.map((r, idx) => ({ id: 'protected-' + idx, ...measureRectAlpha(r) }))
      const frames = [snapshotProbe()]
      for (let i = 0; i < 6; i++) {
        await new Promise((r) => setTimeout(r, 240))
        frames.push(snapshotProbe())
      }
      let maxProbeAlpha = 0
      let maxProbeDiffRatio = 0
      for (const f of frames) {
        for (let i = 3; i < f.length; i += 4) if (f[i] > maxProbeAlpha) maxProbeAlpha = f[i]
      }
      for (let k = 1; k < frames.length; k++) {
        let diff = 0
        const a = frames[0]
        const b = frames[k]
        for (let i = 0; i < a.length; i += 4) {
          if (
            Math.abs(a[i] - b[i]) +
            Math.abs(a[i + 1] - b[i + 1]) +
            Math.abs(a[i + 2] - b[i + 2]) +
            Math.abs(a[i + 3] - b[i + 3]) > 2
          ) {
            diff++
          }
        }
        const ratio = diff / Math.max(1, a.length / 4)
        if (ratio > maxProbeDiffRatio) maxProbeDiffRatio = ratio
      }
      return { width: W, height: H, regionStats, maxProbeAlpha, maxProbeDiffRatio }
    },
    { sel: selector, rects: protectedRegions, probe: probeRect },
  )
}

try {
  await mkdir(shotDir, { recursive: true })
  await mkdir(dirname(evidencePath), { recursive: true })
  await mkdir(packSourceRoot, { recursive: true })

  // ============================================================================
  // Phase 1: Static Runtime Asset, D4 Adoption Receipt & CSP Bundle Audit
  // ============================================================================
  const cafeManifest = JSON.parse(await readFile(join(root, 'packs/builtin/lca.place.cafe/manifest.json'), 'utf8'))
  const cafePlace = JSON.parse(await readFile(join(root, 'packs/builtin/lca.place.cafe/place.json'), 'utf8'))
  const cafeAssets = JSON.parse(await readFile(join(root, 'packs/builtin/lca.place.cafe/assets.json'), 'utf8'))
  const cafeScene = JSON.parse(await readFile(join(root, 'packs/builtin/lca.place.cafe/scene.json'), 'utf8'))
  const cafeAnimations = JSON.parse(await readFile(join(root, 'packs/builtin/lca.place.cafe/animations.json'), 'utf8'))
  const d4Receipt = JSON.parse(await readFile(join(root, 'art/prompts/2026-11-14-cafe-cp01/d4-adoption-receipt.json'), 'utf8'))

  assert.equal(cafeManifest.version, '1.2.0')
  assert.equal(cafeManifest.content.animations, 'animations.json')
  assert.equal(cafeScene.location.packVersion, '1.2.0')
  assert.equal(cafeAnimations.clips.length, 6)
  assert.deepEqual(cafePlace.art, { day: 'cafe-day', evening: 'cafe-evening', night: 'cafe-night' })
  assert.deepEqual(cafePlace.souvenirs.map((s) => s.id), ['lca.place.cafe.coaster', 'lca.place.cafe.sleeve'])
  assert.equal(cafePlace.content.details.length, 3)
  assert.equal(cafePlace.content.events.length, 5)
  assert.equal(cafePlace.content.events.find((e) => e.id === 'lca.place.cafe.event.5')?.souvenirId, 'lca.place.cafe.sleeve')

  const expectedSceneHashes = new Map(cafeAssets.assets.map((a) => [a.builtin + '.png', a.sha256]))
  const expectedSouvenirHashes = new Map(cafeAssets.souvenirs.map((s) => [s.file, s.sha256]))
  assert.equal(expectedSceneHashes.size, 12)
  assert.equal(expectedSouvenirHashes.size, 2)

  for (const [fileName, expectedSha] of expectedSceneHashes) {
    const bytes = await readFile(join(root, 'src/renderer/src/assets/character/taozi/away', fileName))
    assert.equal(sha256(bytes), expectedSha, `Scene runtime hash mismatch: ${fileName}`)
    const d4Entry = d4Receipt.runtimeAssets.away.find((item) => item.runtime === fileName)
    assert.equal(d4Entry?.sha256, expectedSha, `D4 receipt mismatch: ${fileName}`)
  }
  for (const [fileName, expectedSha] of expectedSouvenirHashes) {
    const bytes = await readFile(join(root, 'src/renderer/src/assets/character/taozi/souvenirs', fileName))
    assert.equal(sha256(bytes), expectedSha, `Souvenir runtime hash mismatch: ${fileName}`)
    const d4Entry = d4Receipt.runtimeAssets.souvenirs.find((item) => item.runtime === fileName)
    assert.equal(d4Entry?.sha256, expectedSha, `D4 receipt mismatch: ${fileName}`)
  }

  // Scan all runtime and built assets to guarantee zero rejected candidates leaked.
  let scannedRuntimeFiles = 0
  for (const dir of [join(root, 'src/renderer/src/assets'), join(root, 'out/renderer/assets')]) {
    for (const filePath of await listFilesRecursive(dir)) {
      scannedRuntimeFiles++
      const prefix = sha256(await readFile(filePath)).slice(0, 12)
      assert.ok(!REJECTED_CAFE_CANDIDATE_HASHES.has(prefix), `Rejected cafe candidate leaked: ${filePath}`)
    }
  }

  // Verify preload & renderer bundles preserve CSP invariants (no zod eval).
  const preloadBundle = await readFile(join(root, 'out', 'preload', 'index.cjs'), 'utf8')
  assert.equal(/require\(["']zod["']\)/.test(preloadBundle), false, 'PRELOAD_MUST_NOT_REQUIRE_ZOD')
  const rendererJsFiles = (await readdir(join(root, 'out', 'renderer', 'assets'))).filter((n) => /^index-.*\.js$/.test(n))
  assert.ok(rendererJsFiles.length > 0, 'MISSING_RENDERER_INDEX_BUNDLE')
  for (const file of rendererJsFiles) {
    const bundle = await readFile(join(root, 'out', 'renderer', 'assets', file), 'utf8')
    assert.equal(bundle.includes('allowsEval'), false, `RENDERER_MUST_NOT_BUNDLE_ZOD_EVAL(${file})`)
  }

  report.assetAudit = {
    packVersion: cafeManifest.version,
    adoptedScenesVerified: expectedSceneHashes.size,
    adoptedSouvenirsVerified: expectedSouvenirHashes.size,
    adoptedAnimationClips: cafeAnimations.clips.length,
    scannedRuntimeFiles,
    rejectedCandidatesPresent: 0,
  }

  // ============================================================================
  // Phase 2A: Live Walk Rules + Live Procedural Animation + Protected Regions + Reduced Motion
  // ============================================================================
  {
    const profileDir = join(runRoot, 'live-walk-anim')
    const sceneId = randomUUID()
    const devDir = join(profileDir, 'developer', sceneId)
    await mkdir(devDir, { recursive: true })
    const startMs = Date.parse('2026-11-23T14:00:00+08:00')
    await writeFile(join(profileDir, 'settings.json'), JSON.stringify({ version: 1, developer: true, booth: false, plugins: {}, sceneId }))
    await writeFile(join(devDir, 'clock.json'), JSON.stringify({ nowMs: startMs, frozen: true, rate: 1 }))

    const env = { ...runtimeEnv(root), LCA_DATA_DIR: profileDir, LCA_PROVIDERS_FILE: join(profileDir, 'absent.json'), LCA_MCP_PORT: '0', LCA_CDP_PORT: '0' }
    delete env.LCA_DEV_ANIMATION_FIXTURE
    instance = await _electron.launch({ ...electronLaunchTarget(root, electronPath), env, timeout: 30_000 })
    const page = await instance.firstWindow()
    await attachCspAndErrors(page)
    await initializeTestBook(page)

    const conn = JSON.parse(await readFile(join(devDir, 'debug-connection.json'), 'utf8'))
    debugClient = new Client({ name: 'cp-cafe-live', version: '1.0.0' })
    await debugClient.connect(new StreamableHTTPClientTransport(new URL(conn.url), {
      requestInit: { headers: { Authorization: 'Bearer ' + conn.token } },
    }))

    const snap0 = await page.evaluate(() => window.lca.getSnapshot())
    const cafePlaceView = snap0.world?.places?.find((p) => p.id === 'lca.place.cafe')
    assert.ok(cafePlaceView, 'CAFE_PLACE_REGISTERED')
    assert.equal(cafePlaceView.hasArt, true)
    assert.deepEqual(cafePlaceView.souvenirs.map((s) => s.id), ['lca.place.cafe.coaster', 'lca.place.cafe.sleeve'])

    const send = (body) => page.evaluate(async (b) => {
      const s = await window.lca.getSnapshot()
      return window.lca.dispatch({ ...b, protocolVersion: 1, epoch: s.epoch, requestId: crypto.randomUUID() })
    }, body)
    assert.equal((await send({ type: 'mode.set', mode: 'rest' })).status, 'accepted')
    assert.equal((await send({ type: 'life.schedule', schedule: 'rest' })).status, 'accepted')

    const beforeTaskId = (await page.evaluate(() => window.lca.getSnapshot())).task?.id
    await debugClient.callTool({
      name: 'set_fake_model',
      arguments: {
        script: [
          { text: '', delayMs: 0, toolCalls: [{ id: randomUUID(), name: 'life_outing', arguments: JSON.stringify({ action: 'propose', place: 'lca.place.cafe' }) }] },
          { text: '', delayMs: 0, toolCalls: [{ id: randomUUID(), name: 'life_outing', arguments: JSON.stringify({ action: 'depart' }) }] },
          { text: '去街角咖啡馆坐一会儿。', toolCalls: [], delayMs: 0 },
        ],
      },
    })
    assert.equal((await send({ type: 'message.send', text: '下午去咖啡馆坐一会儿吧。' })).status, 'accepted')
    let awaySnap
    for (let i = 0; i < 300; i++) {
      awaySnap = await page.evaluate(() => window.lca.getSnapshot())
      if (awaySnap.task?.id !== beforeTaskId && awaySnap.task?.status === 'completed') break
      await new Promise((r) => setTimeout(r, 100))
    }
    assert.equal(awaySnap.task?.status, 'completed')
    assert.equal(awaySnap.companion.locationId, 'lca.place.cafe')
    assert.match(awaySnap.companion.awayArt?.key ?? '', /^cafe-(?:vase-|coaster-|window-)?day$/)
    assert.equal(awaySnap.companion.awayAnimation?.layers?.length, 2)
    assert.equal(awaySnap.companion.awayAnimation?.protectedRegions?.length, 2)

    await waitPlayingCanvas(page, '.away-scene[data-away="lca.place.cafe"] .world-animation-layer')
    const dayAnimStats = await inspectAnimationCanvas(
      page,
      '.away-scene[data-away="lca.place.cafe"] .world-animation-layer',
      awaySnap.companion.awayAnimation.protectedRegions,
      { x: 0.01, y: 0.02, w: 0.28, h: 0.58 },
    )
    for (const stat of dayAnimStats.regionStats) {
      assert.equal(stat.nonZero, 0, `DAY_PROTECTED_REGION_INTRUSION(${stat.id}): ${stat.nonZero}`)
    }
    assert.ok(dayAnimStats.maxProbeAlpha > 0, 'DAY_AMBIENT_ANIM_ZERO_ALPHA')
    assert.ok(dayAnimStats.maxProbeDiffRatio > 0, 'DAY_AMBIENT_ANIM_STATIC')

    // Reduced-motion static fallback verification
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.waitForFunction(() => document.querySelector('.away-scene[data-away="lca.place.cafe"] .world-animation-layer')?.getAttribute('data-playback-mode') === 'static-fallback')

    // Settle outing through real clock advance
    const activeOuting = awaySnap.life.outings.at(-1)
    assert.equal(activeOuting.status, 'away')
    await debugClient.callTool({ name: 'set_clock', arguments: { nowMs: activeOuting.returnsAtMs, frozen: true } })
    let returnedSnap
    for (let i = 0; i < 200; i++) {
      returnedSnap = await page.evaluate(() => window.lca.getSnapshot())
      if (returnedSnap.life.outings.at(-1)?.status === 'returned') break
      await new Promise((r) => setTimeout(r, 100))
    }
    assert.equal(returnedSnap.life.outings.at(-1)?.status, 'returned')
    await assertZeroCspAndNoLeak(page, 'live-walk-anim')

    report.animationChecks.push({
      id: 'cafe-day-live-walk',
      staticKey: awaySnap.companion.awayArt.key,
      layerKinds: awaySnap.companion.awayAnimation.layers.map((l) => l.spec.kind),
      protectedIntrusionPixels: dayAnimStats.regionStats.reduce((s, r) => s + r.nonZero, 0),
      maxProbeAlpha: dayAnimStats.maxProbeAlpha,
      maxProbeDiffRatio: Number(dayAnimStats.maxProbeDiffRatio.toFixed(6)),
      reducedMotionStaticFallback: true,
      outingSettledCleanly: true,
    })
    await closeActive()
  }

  // ============================================================================
  // Phase 2B: 3 Dayparts + 3 Detail Variants + Night Baked-Light & Anim + Mini + HistoryPhoto + Both Souvenirs
  // ============================================================================
  const visualCases = [
    {
      id: 'vase-day',
      iso: '2026-11-23T14:00:00+08:00',
      detailId: 'lca.place.cafe.detail.1',
      detailText: '窗边桌上的小花瓶里插着一枝绿叶。',
      expectedKey: 'cafe-vase-day',
      lighting: 'ambient',
      shotFile: '01-cafe-vase-day.png',
      captureMini: true,
    },
    {
      id: 'base-day',
      iso: '2026-11-23T15:00:00+08:00',
      detailId: null,
      detailText: null,
      expectedKey: 'cafe-day',
      lighting: 'ambient',
      shotFile: '03-cafe-base-day.png',
    },
    {
      id: 'coaster-evening',
      iso: '2026-11-23T18:00:00+08:00',
      detailId: 'lca.place.cafe.detail.2',
      detailText: '柜台旁叠着一小摞浅色纸杯垫。',
      expectedKey: 'cafe-coaster-evening',
      lighting: 'ambient',
      shotFile: '04-cafe-coaster-evening.png',
    },
    {
      id: 'window-night',
      iso: '2026-11-23T21:30:00+08:00',
      detailId: 'lca.place.cafe.detail.3',
      detailText: '玻璃窗角映着一块柔和的光。',
      expectedKey: 'cafe-window-night',
      lighting: 'baked-night',
      shotFile: '05-cafe-window-night.png',
      verifyNightAnim: true,
      captureHistory: true,
    },
  ]

  for (const vc of visualCases) {
    const profileDir = join(runRoot, 'visual-' + vc.id)
    const sceneId = randomUUID()
    const devDir = join(profileDir, 'developer', sceneId)
    await mkdir(devDir, { recursive: true })
    const startMs = Date.parse(vc.iso)
    await writeFile(join(profileDir, 'settings.json'), JSON.stringify({ version: 1, developer: true, booth: false, plugins: {}, sceneId }))
    await writeFile(join(devDir, 'clock.json'), JSON.stringify({ nowMs: startMs, frozen: true, rate: 1 }))

    const env = { ...runtimeEnv(root), LCA_DATA_DIR: profileDir, LCA_PROVIDERS_FILE: join(profileDir, 'absent.json'), LCA_MCP_PORT: '0', LCA_CDP_PORT: '0' }
    delete env.LCA_DEV_ANIMATION_FIXTURE

    const launchVisual = async (reduceMotion) => {
      instance = await _electron.launch({ ...electronLaunchTarget(root, electronPath), env, timeout: 30_000 })
      const p = await instance.firstWindow()
      await attachCspAndErrors(p)
      if (reduceMotion) await p.emulateMedia({ reducedMotion: 'reduce' })
      await initializeTestBook(p)
      return p
    }

    let page = await launchVisual(true)
    const initial = await page.evaluate(() => window.lca.getSnapshot())
    await closeActive()

    const journal = (await listFilesRecursive(join(devDir, 'journals'))).filter((f) => f.endsWith('.jsonl')).sort().at(-1)
    const rows = (await readFile(journal, 'utf8')).trim().split('\n').map(JSON.parse)
    const now = initial.clock.nowMs
    const awayOuting = {
      id: 'outing-' + vc.id,
      place: 'lca.place.cafe',
      worldId: 'local',
      authority: 'local-rule',
      source: { kind: 'pack', packId: 'lca.place.cafe', packVersion: '1.2.0' },
      startsAtMs: now - 600_000,
      returnsAtMs: now + 3_600_000,
      acquiredAtMs: now + 1_800_000,
      item: 'lca.place.cafe.coaster',
      status: 'away',
      settledAtMs: null,
      offline: false,
      visit: {
        schemaVersion: 1,
        decisionId: null,
        departedAtMs: now - 600_000,
        selection: {
          ruleVersion: '1.0.0',
          seed: 'c'.repeat(64),
          visitIndex: 1,
          daypart: vc.id.endsWith('night') ? 'night' : vc.id.endsWith('evening') ? 'evening' : 'day',
          recent: [],
          detailCooldownFallback: false,
          eventCooldownFallback: false,
        },
        plannedEvent: null,
        details: vc.detailId ? [{ id: 'det-' + vc.id, templateId: vc.detailId, atMs: now - 600_000, text: vc.detailText }] : [],
        events: [],
      },
    }
    const seededLife = {
      dayKey: initial.life.dayKey,
      userSchedule: 'rest',
      locationId: 'lca.place.cafe',
      settledUntilMs: now,
      agenda: [],
      outings: [awayOuting],
      items: [],
    }
    await appendFile(journal, JSON.stringify({ type: 'life/state', view: seededLife, version: 1, seq: rows.at(-1).seq + 1, atMs: now }) + '\n')

    page = await launchVisual(!vc.verifyNightAnim)
    const state = await page.evaluate(() => window.lca.getSnapshot())
    assert.equal(state.companion.locationId, 'lca.place.cafe')
    assert.equal(state.companion.awayArt?.key, vc.expectedKey)
    assert.equal(state.companion.awayArt?.lighting, vc.lighting)

    await page.locator(`.away-scene[data-away="lca.place.cafe"][data-art="${vc.expectedKey}"]`).waitFor()
    const imgMetrics = await page.locator('.away-scene img.away-art').evaluate((img) => ({
      complete: img.complete,
      naturalWidth: img.naturalWidth,
      naturalHeight: img.naturalHeight,
      rect: img.getBoundingClientRect().toJSON(),
    }))
    assert.equal(imgMetrics.complete, true)
    assert.equal(imgMetrics.naturalWidth, 1536)
    assert.equal(imgMetrics.naturalHeight, 1024)
    assert.ok(imgMetrics.rect.width >= 300 && imgMetrics.rect.height >= 400)

    if (vc.verifyNightAnim) {
      assert.deepEqual(state.companion.awayAnimation?.layers?.map((l) => l.spec.kind), ['shimmer', 'light-drift'])
      await waitPlayingCanvas(page, `.away-scene[data-away="lca.place.cafe"][data-art="${vc.expectedKey}"] .world-animation-layer`)
      const nightAnim = await inspectAnimationCanvas(
        page,
        `.away-scene[data-away="lca.place.cafe"][data-art="${vc.expectedKey}"] .world-animation-layer`,
        state.companion.awayAnimation.protectedRegions,
        { x: 0.74, y: 0.04, w: 0.25, h: 0.44 },
      )
      for (const stat of nightAnim.regionStats) {
        assert.equal(stat.nonZero, 0, `NIGHT_PROTECTED_REGION_INTRUSION(${stat.id}): ${stat.nonZero}`)
      }
      assert.ok(nightAnim.maxProbeAlpha > 0, 'NIGHT_LAMPGLOW_ZERO_ALPHA')
      assert.ok(nightAnim.maxProbeDiffRatio > 0, 'NIGHT_LAMPGLOW_STATIC')
      report.animationChecks.push({
        id: 'cafe-window-night-variant',
        staticKey: vc.expectedKey,
        layerKinds: state.companion.awayAnimation.layers.map((l) => l.spec.kind),
        protectedIntrusionPixels: nightAnim.regionStats.reduce((s, r) => s + r.nonZero, 0),
        maxProbeAlpha: nightAnim.maxProbeAlpha,
        maxProbeDiffRatio: Number(nightAnim.maxProbeDiffRatio.toFixed(6)),
      })
      await page.emulateMedia({ reducedMotion: 'reduce' })
      await page.waitForFunction(() => document.querySelector('.away-scene[data-away="lca.place.cafe"] .world-animation-layer')?.getAttribute('data-playback-mode') === 'static-fallback')
    }

    await saveShot(page, vc.shotFile)

    // Verify ScheduleSheet observation fact text
    let scheduleObservationMatched = !vc.detailId
    if (vc.detailId) {
      await page.getByRole('navigation', { name: '书签' }).getByRole('button', { name: '日程', exact: true }).click()
      const obsText = await page.locator('.visit-observations').innerText()
      assert.ok(obsText.includes(vc.detailText), `OBSERVATION_MISSING(${vc.id}): ${obsText}`)
      scheduleObservationMatched = true
    }

    // Verify MiniCompanion crop
    const miniPromise = instance.waitForEvent('window')
    const miniAck = await page.evaluate(async () => {
      const s = await window.lca.getSnapshot()
      return window.lca.dispatch({ type: 'window.mini', protocolVersion: 1, requestId: crypto.randomUUID(), epoch: s.epoch })
    })
    assert.equal(miniAck.status, 'accepted')
    const mini = await miniPromise
    mini.on('pageerror', (err) => pageErrors.push(String(err)))
    await mini.locator('.mini-paper').waitFor()
    assert.equal(await mini.locator('.mini-tag').innerText(), '她去咖啡馆了')
    const miniHref = await mini.locator('.mini-paper image').first().getAttribute('href')
    assert.match(miniHref ?? '', new RegExp(vc.expectedKey))
    if (vc.captureMini) {
      await saveShot(mini, '02-cafe-mini-day.png')
    }

    // Verify HistoryPhoto capture + next-day turn-back playback on night case
    let historyPhotoVerified = false
    if (vc.captureHistory) {
      await page.evaluate(async () => {
        const s = await window.lca.getSnapshot()
        return window.lca.dispatch({ type: 'window.expand', protocolVersion: 1, requestId: crypto.randomUUID(), epoch: s.epoch })
      })
      await page.getByRole('navigation', { name: '书签' }).getByRole('button', { name: '对话', exact: true }).click()
      const capAck = await page.evaluate(async () => {
        const s = await window.lca.getSnapshot()
        return window.lca.dispatch({ type: 'history.photo.capture', protocolVersion: 1, requestId: crypto.randomUUID(), epoch: s.epoch })
      })
      assert.equal(capAck.status, 'accepted')
      for (let i = 0; i < 100; i++) {
        const s = await page.evaluate(() => window.lca.getSnapshot())
        if (s.history?.photos?.length === 1 && s.history.captureStatus === 'idle') break
        await new Promise((r) => setTimeout(r, 100))
      }
      const afterCap = await page.evaluate(() => window.lca.getSnapshot())
      assert.equal(afterCap.history?.photos?.length, 1, 'CAFE_HISTORY_PHOTO_NOT_CAPTURED')
      const capturedPhoto = afterCap.history.photos[0]

      const connection = JSON.parse(await readFile(join(devDir, 'debug-connection.json'), 'utf8'))
      debugClient = new Client({ name: 'cp-cafe-history', version: '1.0.0' })
      await debugClient.connect(new StreamableHTTPClientTransport(new URL(connection.url), {
        requestInit: { headers: { Authorization: 'Bearer ' + connection.token } },
      }))
      await debugClient.callTool({
        name: 'set_fake_model',
        arguments: {
          script: [
            { text: '合成夜晚咖啡馆记录。', toolCalls: [], delayMs: 0 },
            { text: '从街角咖啡馆回来了，窗角的暖光很安静。', toolCalls: [], delayMs: 0 },
          ],
        },
      })
      await page.evaluate(async () => {
        const s = await window.lca.getSnapshot()
        return window.lca.dispatch({ type: 'message.send', text: '记下今晚的咖啡馆。', protocolVersion: 1, requestId: crypto.randomUUID(), epoch: s.epoch })
      })
      for (let i = 0; i < 200; i++) {
        const s = await page.evaluate(() => window.lca.getSnapshot())
        if (s.task?.status === 'completed' && s.messages.length >= 2) break
        await new Promise((r) => setTimeout(r, 100))
      }
      await debugClient.callTool({ name: 'set_clock', arguments: { nowMs: startMs + 86_400_000, frozen: false } })
      for (let i = 0; i < 200; i++) {
        const s = await page.evaluate(() => window.lca.getSnapshot())
        if (s.session?.dayKey !== initial.life.dayKey) break
        await new Promise((r) => setTimeout(r, 100))
      }
      await page.locator('.turn-back').click()
      const histLocator = page.locator('.history-photo[data-mode="page"] .history-photo-img')
      await histLocator.waitFor()
      assert.equal(await histLocator.getAttribute('src'), capturedPhoto.imageUrl)
      const histImg = await histLocator.evaluate((img) => ({
        complete: img.complete,
        naturalWidth: img.naturalWidth,
        naturalHeight: img.naturalHeight,
      }))
      assert.equal(histImg.complete, true)
      assert.ok(histImg.naturalWidth > 100 && histImg.naturalHeight > 100)
      await saveShot(page, '06-cafe-history-photo.png')
      historyPhotoVerified = true
    }

    await assertZeroCspAndNoLeak(page, 'visual-' + vc.id)
    report.visualChecks.push({
      id: vc.id,
      expectedKey: vc.expectedKey,
      lighting: vc.lighting,
      bookSceneLoaded: true,
      miniLoaded: true,
      scheduleObservationMatched,
      historyPhotoVerified,
    })
    await closeActive()
  }

  // ============================================================================
  // Phase 2C: Both Adopted Builtin Cafe Souvenirs (Coaster & Sleeve) on Room Sill & GiftShelf
  // ============================================================================
  {
    const profileDir = join(runRoot, 'cafe-souvenirs')
    const sceneId = randomUUID()
    const devDir = join(profileDir, 'developer', sceneId)
    await mkdir(devDir, { recursive: true })
    const startMs = Date.parse('2026-11-23T15:30:00+08:00')
    await writeFile(join(profileDir, 'settings.json'), JSON.stringify({ version: 1, developer: true, booth: false, plugins: {}, sceneId }))
    await writeFile(join(devDir, 'clock.json'), JSON.stringify({ nowMs: startMs, frozen: true, rate: 1 }))

    const env = { ...runtimeEnv(root), LCA_DATA_DIR: profileDir, LCA_PROVIDERS_FILE: join(profileDir, 'absent.json'), LCA_MCP_PORT: '0', LCA_CDP_PORT: '0' }
    delete env.LCA_DEV_ANIMATION_FIXTURE

    const launchSouvenir = async () => {
      instance = await _electron.launch({ ...electronLaunchTarget(root, electronPath), env, timeout: 30_000 })
      const p = await instance.firstWindow()
      await attachCspAndErrors(p)
      await p.emulateMedia({ reducedMotion: 'reduce' })
      await initializeTestBook(p)
      return p
    }

    let page = await launchSouvenir()
    const initial = await page.evaluate(() => window.lca.getSnapshot())
    await closeActive()

    const journal = (await listFilesRecursive(join(devDir, 'journals'))).filter((f) => f.endsWith('.jsonl')).sort().at(-1)
    const rows = (await readFile(journal, 'utf8')).trim().split('\n').map(JSON.parse)
    const now = initial.clock.nowMs
    const seededLife = {
      dayKey: initial.life.dayKey,
      userSchedule: 'rest',
      locationId: 'room',
      settledUntilMs: now,
      agenda: [],
      outings: [],
      items: [
        {
          id: 'item-cafe-coaster',
          kind: 'lca.place.cafe.coaster',
          place: 'lca.place.cafe',
          worldId: 'local',
          authority: 'local-rule',
          source: { kind: 'pack', packId: 'lca.place.cafe', packVersion: '1.2.0' },
          dayKey: initial.life.dayKey,
          acquiredAtMs: now - 3600_000,
          outingId: 'outing-cafe-1',
          display: 'desk',
          instance: {
            schemaVersion: 1,
            templateId: 'lca.place.cafe.coaster',
            name: '咖啡馆的纸杯垫',
            appearance: '浅米色的圆纸片，边缘压着一圈细纹。',
            visitId: 'outing-cafe-1',
            eventId: 'evt-cafe-1',
            origin: '从自取处拿了一张空白纸杯垫留作纪念。',
          },
        },
        {
          id: 'item-cafe-sleeve',
          kind: 'lca.place.cafe.sleeve',
          place: 'lca.place.cafe',
          worldId: 'local',
          authority: 'local-rule',
          source: { kind: 'pack', packId: 'lca.place.cafe', packVersion: '1.2.0' },
          dayKey: initial.life.dayKey,
          acquiredAtMs: now - 1800_000,
          outingId: 'outing-cafe-2',
          display: 'desk',
          instance: {
            schemaVersion: 1,
            templateId: 'lca.place.cafe.sleeve',
            name: '咖啡馆的纸杯套',
            appearance: '浅牛皮米白的瓦楞纸杯套，正中压着极淡的一枝小叶细纹。',
            visitId: 'outing-cafe-2',
            eventId: 'evt-cafe-2',
            origin: '从自取台旁收起一枚压着小叶细纹的纸杯套留作纪念。',
          },
        },
      ],
    }
    await appendFile(journal, JSON.stringify({ type: 'life/state', view: seededLife, version: 1, seq: rows.at(-1).seq + 1, atMs: now }) + '\n')

    page = await launchSouvenir()
    await page.locator('.sill-item img.sill-sketch').nth(1).waitFor({ state: 'visible' })
    const sillImgs = await page.locator('.sill-item img.sill-sketch').evaluateAll((imgs) =>
      imgs.map((img) => ({ complete: img.complete, w: img.naturalWidth, h: img.naturalHeight, src: img.getAttribute('src') })),
    )
    assert.equal(sillImgs.length, 2)
    for (const info of sillImgs) {
      assert.equal(info.complete, true)
      assert.equal(info.w, 1024)
      assert.equal(info.h, 1024)
    }

    await page.locator('.bookmarks').getByRole('button', { name: '礼物', exact: true }).click()
    for (const id of ['item-cafe-coaster', 'item-cafe-sleeve']) {
      const card = page.locator(`[data-souvenir-id="${id}"]`)
      await card.scrollIntoViewIfNeeded()
      await card.locator('img.brought-sketch').waitFor({ state: 'visible' })
      const metrics = await card.locator('img.brought-sketch').evaluate((img) => ({
        complete: img.complete,
        w: img.naturalWidth,
        h: img.naturalHeight,
      }))
      assert.equal(metrics.complete, true)
      assert.equal(metrics.w, 1024)
      assert.equal(metrics.h, 1024)
    }
    await saveShot(page, '07-cafe-souvenirs-sill-and-shelf.png')
    await assertZeroCspAndNoLeak(page, 'cafe-souvenirs')
    report.souvenirChecks = {
      sillDecodedCount: sillImgs.length,
      coasterDecoded1024: true,
      sleeveDecoded1024: true,
    }
    await closeActive()
  }

  // ============================================================================
  // Phase 3: External Installable Content Pack Fixtures (Install, Uninstall, Missing Pack, .lca-save Cold Restore)
  // ============================================================================
  {
    const extRoot = join(runRoot, 'external-lifecycle')
    let sceneId = randomUUID()
    let profileDir = join(extRoot, 'developer', sceneId)
    const BASE_MS = Date.parse('2026-11-23T14:00:00+08:00')
    await mkdir(profileDir, { recursive: true })
    await writeFile(join(extRoot, 'settings.json'), JSON.stringify({ version: 1, developer: true, booth: false, plugins: {}, sceneId }))
    await writeFile(join(profileDir, 'clock.json'), JSON.stringify({ nowMs: BASE_MS, frozen: true, rate: 1 }))

    const annexDir = join(packSourceRoot, 'cafe-annex-v100')
    const roasteryDir = join(packSourceRoot, 'cafe-roastery-v100')
    const annexFix = await writeExternalPackFixture(annexDir, {
      packId: 'ext.place.cafe-annex',
      version: '1.0.0',
      nameZh: '咖啡馆露台角',
      descriptionZh: '街角咖啡馆外的遮阳棚露台（保留已获纪念物图片）。',
      placeId: 'ext.place.cafe-annex',
      placeNameZh: '咖啡馆露台角',
      souvenirId: 'ext.place.cafe-annex.ticket',
      souvenirNameZh: '手冲豆卡片',
      sketch: 'leaf',
      retention: { historicalAssets: 'retain-verified-media', allowSaveExport: true, license: 'CC-BY-4.0' },
      dayPng: drawCafeAnnexScenePng(),
      eveningPng: drawCafeAnnexScenePng(),
      nightWebp: real1x1Webp(),
      souvenirPng: drawTicketSouvenirPng(),
      detailTextZh: '遮阳棚下木栏边摆着两盆刚修剪过的迷迭香。',
      eventTextZh: '从露台吧台收了一张印着风味记号的手冲豆卡片。',
      appearanceZh: '浅米厚卡纸上印着一枚浅绿叶标的手冲豆卡片。',
    })
    const roasteryFix = await writeExternalPackFixture(roasteryDir, {
      packId: 'ext.place.cafe-roastery',
      version: '1.0.0',
      nameZh: '街角烘豆间',
      descriptionZh: '卸载后仅保留文字墓碑与线稿回退的烘豆间测试包。',
      placeId: 'ext.place.cafe-roastery',
      placeNameZh: '街角烘豆间',
      souvenirId: 'ext.place.cafe-roastery.bean',
      souvenirNameZh: '烘焙样本袋',
      sketch: 'shell',
      retention: { historicalAssets: 'text-only', allowSaveExport: false },
      dayPng: drawRoasteryScenePng(),
      eveningPng: drawRoasteryScenePng(),
      nightWebp: real1x1Webp(),
      souvenirPng: drawBeanBagSouvenirPng(),
      detailTextZh: '铜色烘豆滚筒安静停着，空气里带着浅烘坚果香。',
      eventTextZh: '在样本桌旁带回一只小小烘焙样本袋。',
      appearanceZh: '折口封好的牛皮纸小样本袋。',
    })

    const env = { ...runtimeEnv(root), LCA_DATA_DIR: extRoot, LCA_PROVIDERS_FILE: join(extRoot, 'absent.json'), LCA_MCP_PORT: '0', LCA_CDP_PORT: '0' }
    delete env.LCA_DEV_ANIMATION_FIXTURE

    let page
    const snapshot = () => page.evaluate(() => window.lca.getSnapshot())
    const send = (body) => page.evaluate(async (b) => {
      const s = await window.lca.getSnapshot()
      return window.lca.dispatch({ ...b, protocolVersion: 1, epoch: s.epoch, requestId: crypto.randomUUID() })
    }, body)
    const sendWhenIdle = async (body) => {
      for (let i = 0; i < 100; i++) {
        const ack = await send(body)
        if (ack.status !== 'rejected' || ack.error?.code !== 'unavailable') return ack
        await new Promise((r) => setTimeout(r, 150))
      }
      return send(body)
    }
    const until = async (pred, label) => {
      let last
      for (let i = 0; i < 400; i++) {
        last = await snapshot()
        if (await pred(last)) return last
        await new Promise((r) => setTimeout(r, 100))
      }
      throw new Error(`${label} :: contentPacks=${JSON.stringify(last?.contentPacks)} location=${last?.companion?.locationId}`)
    }
    const idle = () => until(
      (s) => (!s.task || ['completed', 'failed', 'cancelled'].includes(s.task.status))
        && s.extensions?.status !== 'reconciling'
        && s.skills?.status !== 'loading',
      'EXT_NOT_IDLE',
    )
    const debug = async (name, args = {}) => {
      const result = await debugClient.callTool({ name, arguments: args })
      assert.ok(!result.isError, `MCP_FAILED: ${name}`)
      return JSON.parse(result.content[0].text)
    }
    const launchExt = async () => {
      instance = await _electron.launch({ ...electronLaunchTarget(root, electronPath), env, timeout: 30_000 })
      page = await instance.firstWindow()
      await attachCspAndErrors(page)
      await page.emulateMedia({ reducedMotion: 'reduce' })
      await initializeTestBook(page)
      const conn = JSON.parse(await readFile(join(profileDir, 'debug-connection.json'), 'utf8'))
      debugClient = new Client({ name: 'cp-cafe-ext', version: '1.0.0' })
      await debugClient.connect(new StreamableHTTPClientTransport(new URL(conn.url), {
        requestInit: { headers: { Authorization: 'Bearer ' + conn.token } },
      }))
    }
    const stubOpenDir = async (dir) => {
      await instance.evaluate(({ dialog }, targetDir) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [targetDir] })
      }, dir)
    }
    const openBookmark = (name) => page.locator('.bookmarks').getByRole('button', { name, exact: true }).click()
    const chatOuting = async (text, place) => {
      await idle()
      const beforeTaskId = (await snapshot()).task?.id
      await debug('set_fake_model', {
        script: [
          { text: '', delayMs: 0, toolCalls: [{ id: randomUUID(), name: 'life_outing', arguments: JSON.stringify({ action: 'propose', place }) }] },
          { text: '', delayMs: 0, toolCalls: [{ id: randomUUID(), name: 'life_outing', arguments: JSON.stringify({ action: 'depart' }) }] },
          { text: '合成外出：' + text, toolCalls: [], delayMs: 0 },
        ],
      })
      assert.equal((await send({ type: 'message.send', text })).status, 'accepted')
      const done = await until((s) => s.task?.id !== beforeTaskId && ['completed', 'failed'].includes(s.task?.status), `OUTING_DONE(${place})`)
      assert.equal(done.task.status, 'completed')
      return done
    }

    await launchExt()

    // 1. Install both external cafe-annex & cafe-roastery packs via PluginCenter UI
    await openBookmark('插件')
    await page.locator('[data-action="content-pack-install"]').waitFor({ state: 'visible' })
    await stubOpenDir(annexDir)
    await page.locator('[data-action="content-pack-install"]').click()
    const propAnnex = page.locator('[data-content-pack-proposal="ext.place.cafe-annex"]')
    await propAnnex.waitFor({ state: 'visible' })
    await propAnnex.locator('[data-action="content-pack-approve"]').click()
    await until((s) => !s.contentPacks?.pendingProposal && s.contentPacks?.items?.some((p) => p.id === 'ext.place.cafe-annex' && p.status === 'active'), 'ANNEX_ACTIVE')

    await stubOpenDir(roasteryDir)
    await page.locator('[data-action="content-pack-install"]').click()
    const propRoast = page.locator('[data-content-pack-proposal="ext.place.cafe-roastery"]')
    await propRoast.waitFor({ state: 'visible' })
    await propRoast.locator('[data-action="content-pack-approve"]').click()
    const afterInstall = await until(
      (s) => s.world?.places?.some((p) => p.id === 'ext.place.cafe-annex')
        && s.world?.places?.some((p) => p.id === 'ext.place.cafe-roastery')
        && s.world?.places?.some((p) => p.id === 'lca.place.cafe'),
      'ALL_CAFE_AND_EXT_REGISTERED',
    )
    assert.ok(afterInstall.world.places.length >= 8)
    report.externalPackChecks.push('installed-two-external-packs-alongside-builtin-cafe')

    // 2. Visit ext.place.cafe-annex -> verify lca-media:// 640x420 -> collect ticket
    await openBookmark('对话')
    assert.equal((await send({ type: 'mode.set', mode: 'rest' })).status, 'accepted')
    assert.equal((await send({ type: 'life.schedule', schedule: 'rest' })).status, 'accepted')
    const annexAway = await chatOuting('去咖啡馆露台角坐坐', 'ext.place.cafe-annex')
    const annexOuting = annexAway.life.outings.at(-1)
    assert.equal(annexAway.companion.awayArt?.mediaUrl, `lca-media://content/${annexFix.daySha}`)
    await page.waitForFunction(() => {
      const img = document.querySelector('.away-scene[data-away="ext.place.cafe-annex"] img.away-art')
      return img instanceof HTMLImageElement && img.complete && img.naturalWidth === 640 && img.naturalHeight === 420
    })
    await saveShot(page, '08-external-cafe-annex-away.png')
    await debug('set_clock', { nowMs: annexOuting.returnsAtMs, frozen: true })
    const annexReturned = await until((s) => s.life?.outings?.at(-1)?.status === 'returned' && s.life.items.some((i) => i.kind === 'ext.place.cafe-annex.ticket'), 'ANNEX_RETURNED')
    await idle()
    const ticketId = annexReturned.life.items.find((i) => i.kind === 'ext.place.cafe-annex.ticket').id

    // 3. Next day: visit ext.place.cafe-roastery -> collect bean
    await debug('set_clock', { nowMs: BASE_MS + 86_400_000, frozen: true })
    await idle()
    await closeActive()
    await launchExt()
    assert.equal((await send({ type: 'mode.set', mode: 'rest' })).status, 'accepted')
    assert.equal((await send({ type: 'life.schedule', schedule: 'rest' })).status, 'accepted')
    const roastAway = await chatOuting('去街角烘豆间看看', 'ext.place.cafe-roastery')
    const roastOuting = roastAway.life.outings.at(-1)
    await debug('set_clock', { nowMs: roastOuting.returnsAtMs, frozen: true })
    const roastReturned = await until((s) => s.life?.outings?.at(-1)?.status === 'returned' && s.life.items.some((i) => i.kind === 'ext.place.cafe-roastery.bean'), 'ROAST_RETURNED')
    await idle()
    const beanId = roastReturned.life.items.find((i) => i.kind === 'ext.place.cafe-roastery.bean').id

    // 4. Next day: visit builtin lca.place.cafe v1.2.0 and settle so builtin cafe coexists in save archive
    await debug('set_clock', { nowMs: BASE_MS + 2 * 86_400_000, frozen: true })
    await idle()
    await closeActive()
    await launchExt()
    assert.equal((await send({ type: 'mode.set', mode: 'rest' })).status, 'accepted')
    assert.equal((await send({ type: 'life.schedule', schedule: 'rest' })).status, 'accepted')
    const builtinCafeAway = await chatOuting('再去内置咖啡馆坐一会儿', 'lca.place.cafe')
    const builtinCafeOuting = builtinCafeAway.life.outings.at(-1)
    assert.equal(builtinCafeOuting.source?.packVersion, '1.2.0')
    await debug('set_clock', { nowMs: builtinCafeOuting.returnsAtMs, frozen: true })
    await until((s) => s.life?.outings?.at(-1)?.status === 'returned' && s.life.outings.at(-1).place === 'lca.place.cafe', 'BUILTIN_CAFE_RETURNED')
    await idle()
    report.externalPackChecks.push('coexisting-builtin-cafe-v120-and-external-outings-settled')

    // 5. Uninstall both external packs -> verify missing-pack tombstones & retained media vs sketch fallback
    await openBookmark('插件')
    await page.locator('[data-content-pack-id="ext.place.cafe-annex"] [data-action="content-pack-remove"]').click()
    await page.locator('[data-missing-pack-id="ext.place.cafe-annex"]').waitFor({ state: 'visible' })
    await page.locator('[data-content-pack-id="ext.place.cafe-roastery"] [data-action="content-pack-remove"]').click()
    await page.locator('[data-missing-pack-id="ext.place.cafe-roastery"]').waitFor({ state: 'visible' })
    const afterRemove = await snapshot()
    assert.equal(afterRemove.world.places.some((p) => p.id === 'lca.place.cafe'), true)
    assert.equal(afterRemove.world.places.some((p) => p.id === 'ext.place.cafe-annex'), false)
    assert.equal(afterRemove.world.places.some((p) => p.id === 'ext.place.cafe-roastery'), false)
    assert.equal(afterRemove.contentPacks.missingPacks.find((m) => m.packId === 'ext.place.cafe-annex')?.historicalFallback, 'retained-media')
    assert.equal(afterRemove.contentPacks.missingPacks.find((m) => m.packId === 'ext.place.cafe-roastery')?.historicalFallback, 'text-tombstone')
    await saveShot(page, '09-missing-pack-panel.png')
    report.externalPackChecks.push('uninstall-produces-retained-media-and-text-tombstone')

    await openBookmark('礼物')
    await page.locator(`[data-souvenir-id="${ticketId}"]`).scrollIntoViewIfNeeded()
    const retainedTicket = await page.locator(`[data-souvenir-id="${ticketId}"] img.brought-sketch`).evaluate((img) => ({
      src: img.getAttribute('src'),
      complete: img.complete,
      w: img.naturalWidth,
      h: img.naturalHeight,
    }))
    assert.equal(retainedTicket.src, `lca-media://content/${annexFix.souvenirSha}`)
    assert.equal(retainedTicket.complete, true)
    assert.equal(retainedTicket.w, 128)
    assert.equal(retainedTicket.h, 128)
    assert.equal(await page.locator(`[data-souvenir-id="${beanId}"] img`).count(), 0)
    assert.ok((await page.locator(`[data-souvenir-id="${beanId}"]`).innerText()).includes('烘焙样本袋'))
    await saveShot(page, '10-souvenir-retained-vs-tombstone.png')
    await assertZeroCspAndNoLeak(page, 'after-uninstall')

    // 6. Export .lca-save, inspect ZIP integrity & zero source-path leak, cold restore into clean profile
    const saveFile = join(runRoot, 'cp-cafe-02-backup.lca-save')
    await instance.evaluate(({ dialog }, target) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: target })
    }, saveFile)
    assert.equal((await sendWhenIdle({ type: 'backup.export' })).status, 'accepted')
    await until((s) => s.backup?.status === 'exported', 'BACKUP_EXPORT_DONE')

    const zip = await JSZip.loadAsync(await readFile(saveFile), { checkCRC32: true })
    const zipPaths = Object.keys(zip.files).filter((n) => !zip.files[n].dir)
    assert.ok(zipPaths.some((p) => /^content-pack-history\/[a-f0-9]{64}\.json$/.test(p)), 'MISSING_PACK_HISTORY_IN_ZIP')
    assert.ok(zipPaths.some((p) => p.endsWith(`/blobs/${annexFix.souvenirSha}.blob`)), 'MISSING_RETAINED_TICKET_BLOB')
    assert.equal(zipPaths.some((p) => p.includes(roasteryFix.souvenirSha)), false, 'TEXT_ONLY_BLOB_MUST_NOT_EXPORT')
    for (const zpath of zipPaths) {
      assert.ok(!zpath.includes(SECRET_SENTINEL))
      const raw = await zip.file(zpath).async('nodebuffer')
      assert.ok(!raw.includes(Buffer.from(SECRET_SENTINEL)), `ZIP_SOURCE_PATH_LEAK: ${zpath}`)
    }
    report.externalPackChecks.push('lca-save-export-verified-blobs-and-zero-path-leak')

    await closeActive()
    sceneId = randomUUID()
    profileDir = join(extRoot, 'developer', sceneId)
    await mkdir(profileDir, { recursive: true })
    await writeFile(join(extRoot, 'settings.json'), JSON.stringify({ version: 1, developer: true, booth: false, plugins: {}, sceneId }))
    await writeFile(join(profileDir, 'clock.json'), JSON.stringify({ nowMs: BASE_MS + 3 * 86_400_000, frozen: true, rate: 1 }))
    await launchExt()

    await openSettings(page)
    await instance.evaluate(({ dialog }, file) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] })
    }, saveFile)
    assert.equal((await sendWhenIdle({ type: 'backup.import' })).status, 'accepted')
    await until((s) => s.backup?.status === 'awaiting-confirmation', 'BACKUP_AWAITING_CONFIRM')
    await instance.evaluate(({ app }) => { app.relaunch = () => {} })
    const closed = instance.waitForEvent('close')
    await page.getByRole('alertdialog', { name: '恢复私人存档确认' }).getByRole('button', { name: '备份当前数据并恢复', exact: true }).click()
    await closed
    debugClient = undefined
    await launchExt()

    const restored = await until((s) => s.backup?.status === 'restored', 'BACKUP_RESTORED')
    assert.equal(restored.contentPacks.missingPacks.length, 2)
    assert.ok(restored.life.outings.some((o) => o.place === 'lca.place.cafe' && o.source?.packVersion === '1.2.0'))
    assert.ok(restored.life.items.some((i) => i.id === ticketId))
    assert.ok(restored.life.items.some((i) => i.id === beanId))
    await openBookmark('礼物')
    const restoredTicket = await page.locator(`[data-souvenir-id="${ticketId}"] img.brought-sketch`).evaluate((img) => ({
      src: img.getAttribute('src'),
      complete: img.complete,
      w: img.naturalWidth,
      h: img.naturalHeight,
    }))
    assert.equal(restoredTicket.src, `lca-media://content/${annexFix.souvenirSha}`)
    assert.equal(restoredTicket.complete, true)
    assert.equal(restoredTicket.w, 128)
    assert.equal(restoredTicket.h, 128)
    assert.equal(await page.locator(`[data-souvenir-id="${beanId}"] img`).count(), 0)
    await assertZeroCspAndNoLeak(page, 'after-cold-restore')
    report.externalPackChecks.push('cold-restore-preserves-builtin-cafe-missing-packs-and-retained-media')
    await closeActive()
  }

  assert.equal(pageErrors.length, 0, `PAGE_ERRORS: ${JSON.stringify(pageErrors)}`)
  assert.equal(consoleErrors.length, 0, `CONSOLE_ERRORS: ${JSON.stringify(consoleErrors)}`)

  let existingEvidence = null
  try {
    existingEvidence = JSON.parse(await readFile(evidencePath, 'utf8'))
  } catch {
    existingEvidence = null
  }
  report.ok = true
  report.pageErrors = pageErrors.length
  report.consoleErrors = consoleErrors.length
  report.visuallyReviewed = preserveVisualReview && existingEvidence?.visuallyReviewed === true
  await writeFile(evidencePath, JSON.stringify(report, null, 2) + '\n')

  console.log('WORLD_CP_CAFE_SMOKE_OK', JSON.stringify({
    visualChecks: report.visualChecks.length,
    animationChecks: report.animationChecks.length,
    externalPackChecks: report.externalPackChecks.length,
    screenshots: report.screenshots.length,
    cspViolations: report.cspViolations,
    pageErrors: report.pageErrors,
  }))
} finally {
  await closeActive()
  await rm(runRoot, { recursive: true, force: true }).catch(() => {})
}
