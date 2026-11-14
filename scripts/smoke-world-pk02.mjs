// Real Electron and pinned DSH; local synthetic external content packs, fixed clock, isolated profiles only.
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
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
const evidencePath = join(root, 'docs', 'research', 'evidence', 'world-pk02-20261114.json')
const shotDir = join(root, 'test-results', 'world-goals', 'PK02', 'electron')
const runRoot = join(testDataRoot(root), 'world-pk02-' + randomUUID())
let sceneId = randomUUID()
let profileDir = join(runRoot, 'developer', sceneId)

const SECRET_SENTINEL = 'SECRET_PACK_SOURCE_DIR_PK02'
const packSourceRoot = join(runRoot, SECRET_SENTINEL)
const BASE_CLOCK_MS = Date.parse('2026-11-14T14:00:00+08:00')

const env = {
  ...runtimeEnv(root),
  LCA_DATA_DIR: runRoot,
  LCA_PROVIDERS_FILE: join(runRoot, 'absent-test-providers.json'),
  LCA_CDP_PORT: '0',
  LCA_MCP_PORT: '0',
}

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

function drawObservatoryScenePng(variant) {
  const warm = variant === 'v110'
  return encodeRgbaPng(640, 420, (x, y, w, h) => {
    const ny = y / h
    const nx = x / w
    let r = Math.round((warm ? 38 : 22) + ny * (warm ? 120 : 64))
    let g = Math.round((warm ? 28 : 34) + ny * (warm ? 84 : 88))
    let b = Math.round((warm ? 66 : 74) + ny * (warm ? 70 : 96))
    // Horizon glow band
    if (ny > 0.56 && ny <= 0.72) {
      const t = (ny - 0.56) / 0.16
      r = Math.min(255, Math.round(r + (warm ? 95 : 58) * (1 - t)))
      g = Math.min(255, Math.round(g + (warm ? 68 : 74) * (1 - t)))
    }
    // Stars in upper sky
    if (ny < 0.55 && ((x * 37 + y * 53) % 997) < 3) {
      return [250, 244, 224, 255]
    }
    // Terrace hill silhouette
    if (ny > 0.72 + Math.sin(nx * Math.PI * 2) * 0.025) {
      return warm ? [42, 34, 48, 255] : [30, 38, 46, 255]
    }
    // Observatory dome
    const cx = w * 0.52
    const cy = h * 0.72
    const dx = x - cx
    const dy = y - cy
    const dist = Math.hypot(dx, dy)
    if (dy <= 0 && dist < 118) {
      if (Math.abs(dx - dy * 0.25) < 12) return [186, 212, 232, 255]
      return warm ? [196, 152, 114, 255] : [148, 168, 184, 255]
    }
    // Terrace railing
    if (ny >= 0.69 && ny <= 0.72 && (x % 32 < 4 || Math.abs(ny - 0.695) < 0.006)) {
      return [98, 82, 68, 255]
    }
    return [r, g, b, 255]
  })
}

function drawClocktowerScenePng() {
  return encodeRgbaPng(640, 420, (x, y, w, h) => {
    const ny = y / h
    let r = Math.round(32 + ny * 60)
    let g = Math.round(38 + ny * 66)
    let b = Math.round(58 + ny * 72)
    const cx = w * 0.48
    if (Math.abs(x - cx) < 78 && ny > 0.28 && ny < 0.85) {
      const dy = y - h * 0.45
      const d = Math.hypot(x - cx, dy)
      if (d < 36) return [242, 226, 178, 255]
      return [74, 68, 62, 255]
    }
    if (ny >= 0.84) return [42, 38, 36, 255]
    return [r, g, b, 255]
  })
}

function drawLensSouvenirPng() {
  return encodeRgbaPng(128, 128, (x, y, w, h) => {
    const dx = x - w / 2
    const dy = y - h / 2
    const d = Math.hypot(dx, dy)
    if (d > 54) return [0, 0, 0, 0]
    if (d > 44) return [176, 134, 72, 255]
    const spec = Math.hypot(x - w * 0.4, y - h * 0.38)
    if (spec < 12) return [228, 250, 255, 255]
    if (Math.abs(dx) < 1.5 || Math.abs(dy) < 1.5) return [110, 186, 206, 255]
    return [68, 148, 186, 255]
  })
}

function drawGearSouvenirPng() {
  return encodeRgbaPng(128, 128, (x, y, w, h) => {
    const dx = x - w / 2
    const dy = y - h / 2
    const d = Math.hypot(dx, dy)
    const angle = Math.atan2(dy, dx)
    const tooth = Math.cos(angle * 8) > 0.35
    if (d < 16 || d > (tooth ? 54 : 44)) return [0, 0, 0, 0]
    return [198, 148, 66, 255]
  })
}

function real1x1Webp() {
  return Buffer.from('UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoBAAEAAwA0JaQAA3AA/vuUAAA=', 'base64')
}

function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex')
}

async function writePackFixture(dir, opts) {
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
    note: { zh: `去${placeNameZh}散步` },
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

let instance
let page
let client
const pageErrors = []
const checks = []
const screenshots = []

const snapshot = () => page.evaluate(() => window.lca.getSnapshot())
const send = (body) =>
  page.evaluate(async (b) => {
    const s = await window.lca.getSnapshot()
    return window.lca.dispatch({ ...b, protocolVersion: 1, epoch: s.epoch, requestId: crypto.randomUUID() })
  }, body)

async function sendWhenIdle(body) {
  for (let i = 0; i < 100; i++) {
    const ack = await send(body)
    if (ack.status !== 'rejected' || ack.error?.code !== 'unavailable') return ack
    await new Promise((r) => setTimeout(r, 150))
  }
  return send(body)
}

async function until(predicate, label) {
  let last
  for (let i = 0; i < 400; i++) {
    last = await snapshot()
    if (await predicate(last)) return last
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error(`${label} :: contentPacks=${JSON.stringify(last?.contentPacks)} location=${last?.companion?.locationId} backup=${JSON.stringify(last?.backup)}`)
}

const idle = () => until(
  (s) => (!s.task || ['completed', 'failed', 'cancelled'].includes(s.task.status))
    && s.extensions?.status !== 'reconciling'
    && s.skills?.status !== 'loading',
  'TURN_NOT_IDLE',
)

async function debug(name, args = {}) {
  const result = await client.callTool({ name, arguments: args })
  assert.ok(!result.isError, `MCP_FAILED: ${name}`)
  return JSON.parse(result.content[0].text)
}

async function assertNoLeakAndZeroCsp(label) {
  const snap = await snapshot()
  assert.ok(!JSON.stringify(snap).includes(SECRET_SENTINEL), `SECRET_PATH_LEAK_SNAPSHOT(${label})`)
  const domLeak = await page.evaluate((marker) => {
    const html = document.documentElement.outerHTML
    return html.includes(marker)
  }, SECRET_SENTINEL)
  assert.equal(domLeak, false, `SECRET_PATH_LEAK_DOM(${label})`)
  const csp = await page.evaluate(() => window.__lcaCspViolations ?? [])
  assert.equal(csp.length, 0, `CSP_VIOLATIONS(${label}): ${JSON.stringify(csp)}`)
}

async function launch() {
  instance = await _electron.launch({ ...electronLaunchTarget(root, electronPath), env, timeout: 30_000 })
  page = await instance.firstWindow()
  page.on('pageerror', (err) => pageErrors.push(String(err)))
  await page.emulateMedia({ reducedMotion: 'reduce' })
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
  await initializeTestBook(page)
  const conn = JSON.parse(await readFile(join(profileDir, 'debug-connection.json'), 'utf8'))
  client = new Client({ name: 'world-pk02-smoke', version: '1.0.0' })
  await client.connect(new StreamableHTTPClientTransport(new URL(conn.url), { requestInit: { headers: { Authorization: 'Bearer ' + conn.token } } }))
}

async function stop() {
  await client?.close().catch(() => {})
  client = undefined
  await instance?.close().catch(() => {})
  instance = undefined
}

async function chatWithOuting(text, actions) {
  await idle()
  const beforeTaskId = (await snapshot()).task?.id
  await debug('set_fake_model', {
    script: [
      ...actions.map((args) => ({ text: '', delayMs: 0, toolCalls: [{ id: randomUUID(), name: 'life_outing', arguments: JSON.stringify(args) }] })),
      { text: '合成回执：' + text, toolCalls: [], delayMs: 0 },
    ],
  })
  const ack = await send({ type: 'message.send', text })
  assert.equal(ack.status, 'accepted', `message.send rejected: ${JSON.stringify(ack)}`)
  const done = await until((s) => s.task?.id !== beforeTaskId && ['completed', 'failed'].includes(s.task?.status), `CHAT_NOT_DONE(${text})`)
  assert.equal(done.task.status, 'completed', text)
  return done
}

async function stubOpenDir(dir) {
  await instance.evaluate(({ dialog }, targetDir) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [targetDir] })
  }, dir)
}

async function openBookmark(name) {
  await page.locator('.bookmarks').getByRole('button', { name, exact: true }).click()
}

async function saveShot(filename) {
  await page.waitForFunction(() => !document.querySelector('canvas[data-photo-ready="false"]'))
  const filePath = join(shotDir, filename)
  await page.screenshot({ path: filePath, animations: 'disabled' })
  const bytes = await readFile(filePath)
  screenshots.push({ file: filename, sha256: sha256(bytes), bytes: bytes.length })
  return filePath
}

try {
  await mkdir(shotDir, { recursive: true })
  await mkdir(profileDir, { recursive: true })
  await mkdir(packSourceRoot, { recursive: true })
  await writeFile(join(runRoot, 'settings.json'), JSON.stringify({ version: 1, developer: true, booth: false, plugins: {}, sceneId }))
  await writeFile(join(profileDir, 'clock.json'), JSON.stringify({ nowMs: BASE_CLOCK_MS, frozen: true, rate: 1 }))

  const packAv100Dir = join(packSourceRoot, 'observatory-v100')
  const packAv110Dir = join(packSourceRoot, 'observatory-v110')
  const packBv100Dir = join(packSourceRoot, 'clocktower-v100')

  const obsLensPng = drawLensSouvenirPng()
  const packAv100 = await writePackFixture(packAv100Dir, {
    packId: 'ext.place.observatory',
    version: '1.0.0',
    nameZh: '山坡天文台',
    descriptionZh: '林坡圆顶与星图桌的外部内容包（v1.0.0）。',
    placeId: 'ext.place.observatory',
    placeNameZh: '天文台露台',
    souvenirId: 'ext.place.observatory.lens',
    souvenirNameZh: '赤道仪目镜',
    sketch: 'leaf',
    retention: { historicalAssets: 'retain-verified-media', allowSaveExport: true, license: 'CC-BY-4.0' },
    dayPng: drawObservatoryScenePng('v100'),
    eveningPng: drawObservatoryScenePng('v100'),
    nightWebp: real1x1Webp(),
    souvenirPng: obsLensPng,
    detailTextZh: '观测台黄铜圆顶门缝外正吹过干燥山风。',
    eventTextZh: '在天文台木桌角收好一枚赤道仪目镜。',
    appearanceZh: '黄铜外圈配淡青镀膜的天文台目镜。',
  })

  const packAv110 = await writePackFixture(packAv110Dir, {
    packId: 'ext.place.observatory',
    version: '1.1.0',
    nameZh: '山坡天文台',
    descriptionZh: '圆顶与赤道仪星图观测台的升级版内容包（v1.1.0）。',
    placeId: 'ext.place.observatory',
    placeNameZh: '天文台露台',
    souvenirId: 'ext.place.observatory.lens',
    souvenirNameZh: '赤道仪目镜',
    sketch: 'leaf',
    retention: { historicalAssets: 'retain-verified-media', allowSaveExport: true, license: 'CC-BY-4.0' },
    dayPng: drawObservatoryScenePng('v110'),
    eveningPng: drawObservatoryScenePng('v110'),
    nightWebp: real1x1Webp(),
    souvenirPng: obsLensPng,
    detailTextZh: '升级后的圆顶窗正对着清晰的黄道星座图。',
    eventTextZh: '在观测露台石栏旁收好一枚赤道仪目镜。',
    appearanceZh: '黄铜外圈配淡青镀膜的天文台目镜。',
  })

  const packBv100 = await writePackFixture(packBv100Dir, {
    packId: 'ext.place.clocktower',
    version: '1.0.0',
    nameZh: '老钟楼回廊',
    descriptionZh: '仅供本次使用、卸载后文字回退的钟楼外部内容包。',
    placeId: 'ext.place.clocktower',
    placeNameZh: '老钟楼回廊',
    souvenirId: 'ext.place.clocktower.gear',
    souvenirNameZh: '黄铜齿轮',
    sketch: 'shell',
    retention: { historicalAssets: 'text-only', allowSaveExport: false },
    dayPng: drawClocktowerScenePng(),
    eveningPng: drawClocktowerScenePng(),
    nightWebp: real1x1Webp(),
    souvenirPng: drawGearSouvenirPng(),
    detailTextZh: '老钟楼青砖拱廊里听得见稳重的摆轮声。',
    eventTextZh: '在钟楼工作台旁拾到一颗刻字黄铜齿轮。',
    appearanceZh: '带着八齿刻痕的旧黄铜小齿轮。',
  })

  assert.notEqual(packAv100.daySha, packAv110.daySha)
  const preloadBundle = await readFile(join(root, 'out', 'preload', 'index.cjs'), 'utf8')
  assert.equal(/require\(["']zod["']\)/.test(preloadBundle), false, 'PRELOAD_MUST_NOT_REQUIRE_ZOD')
  const rendererAssetsDir = join(root, 'out', 'renderer', 'assets')
  const rendererJsFiles = (await readdir(rendererAssetsDir)).filter((name) => /^index-.*\.js$/.test(name))
  assert.ok(rendererJsFiles.length > 0, 'MISSING_RENDERER_INDEX_BUNDLE')
  for (const file of rendererJsFiles) {
    const rendererBundle = await readFile(join(rendererAssetsDir, file), 'utf8')
    assert.equal(rendererBundle.includes('allowsEval'), false, `RENDERER_MUST_NOT_BUNDLE_ZOD_EVAL(${file})`)
    assert.equal(rendererBundle.includes('zod@'), false, `RENDERER_MUST_NOT_BUNDLE_ZOD(${file})`)
  }

  await launch()
  await assertNoLeakAndZeroCsp('startup')

  // 1. PluginCenter: install v1.0.0 -> inspect proposal card -> approve
  await openBookmark('插件')
  await page.locator('[data-action="content-pack-install"]').waitFor({ state: 'visible' })
  await stubOpenDir(packAv100Dir)
  await page.locator('[data-action="content-pack-install"]').click()
  const proposalCard = page.locator('[data-content-pack-proposal="ext.place.observatory"]')
  await proposalCard.waitFor({ state: 'visible' })
  await proposalCard.scrollIntoViewIfNeeded()
  const proposalDigestAttr = await proposalCard.locator('[data-archive-digest]').getAttribute('data-archive-digest')
  assert.match(proposalDigestAttr ?? '', /^[a-f0-9]{64}$/)
  const proposalDigestText = (await proposalCard.locator('[data-archive-digest]').innerText()).trim()
  assert.match(proposalDigestText, /^[a-f0-9]{16}(?:…|[a-f0-9]{0,48})$/)
  await assertNoLeakAndZeroCsp('proposal-review')
  await saveShot('01-proposal-review.png')

  await proposalCard.locator('[data-action="content-pack-approve"]').click()
  await until(
    (s) => !s.contentPacks?.pendingProposal
      && s.contentPacks?.items?.some((item) => item.id === 'ext.place.observatory' && item.status === 'active' && item.activeVersion === '1.0.0'),
    'PACK_A_V100_ACTIVE',
  )
  checks.push('ui-proposal-and-v100-activation')

  // 2. Upgrade Pack A to 1.1.0, switch cached versions 1.0.0 <-> 1.1.0, and install Pack B
  await stubOpenDir(packAv110Dir)
  await page.locator('[data-action="content-pack-install"]').click()
  await proposalCard.waitFor({ state: 'visible' })
  await proposalCard.locator('[data-action="content-pack-approve"]').click()
  await until(
    (s) => !s.contentPacks?.pendingProposal
      && s.contentPacks?.items?.some((item) => item.id === 'ext.place.observatory' && item.status === 'active' && item.activeVersion === '1.1.0' && item.cachedVersions.length === 2),
    'PACK_A_V110_UPGRADED',
  )

  const obsCard = page.locator('[data-content-pack-id="ext.place.observatory"]')
  await obsCard.locator('select').selectOption('1.0.0')
  await obsCard.locator('[data-action="content-pack-switch"]').click()
  await until(
    (s) => s.contentPacks?.items?.find((item) => item.id === 'ext.place.observatory')?.activeVersion === '1.0.0',
    'SWITCH_TO_V100',
  )
  await obsCard.locator('select').selectOption('1.1.0')
  await obsCard.locator('[data-action="content-pack-switch"]').click()
  await until(
    (s) => s.contentPacks?.items?.find((item) => item.id === 'ext.place.observatory')?.activeVersion === '1.1.0',
    'SWITCH_BACK_TO_V110',
  )
  checks.push('upgrade-and-cached-version-switch')

  await stubOpenDir(packBv100Dir)
  await page.locator('[data-action="content-pack-install"]').click()
  const proposalCardB = page.locator('[data-content-pack-proposal="ext.place.clocktower"]')
  await proposalCardB.waitFor({ state: 'visible' })
  await proposalCardB.locator('[data-action="content-pack-approve"]').click()
  const afterBothPacks = await until(
    (s) => s.world?.places?.some((p) => p.id === 'ext.place.observatory')
      && s.world?.places?.some((p) => p.id === 'ext.place.clocktower'),
    'BOTH_EXTERNAL_PLACES_REGISTERED',
  )
  assert.ok(afterBothPacks.world.places.length >= 8)
  checks.push('second-external-pack-no-core-edits')

  // 3. Outing to ext.place.observatory -> verify live lca-media:// away image
  await openBookmark('对话')
  assert.equal((await send({ type: 'mode.set', mode: 'rest' })).status, 'accepted')
  assert.equal((await send({ type: 'life.schedule', schedule: 'rest' })).status, 'accepted')
  const awayObsSnap = await chatWithOuting('去天文台露台看看（合成）', [
    { action: 'propose', place: 'ext.place.observatory' },
    { action: 'depart' },
  ])
  const obsOuting = awayObsSnap.life.outings.at(-1)
  assert.equal(obsOuting.status, 'away')
  assert.equal(obsOuting.place, 'ext.place.observatory')
  assert.equal(awayObsSnap.companion.locationId, 'ext.place.observatory')
  assert.equal(awayObsSnap.companion.awayArt?.mediaUrl, `lca-media://content/${packAv110.daySha}`)

  await page.locator('.away-scene[data-away="ext.place.observatory"] img.away-art').waitFor({ state: 'visible' })
  await page.waitForFunction(
    () => {
      const img = document.querySelector('.away-scene[data-away="ext.place.observatory"] img.away-art')
      const sceneEl = document.querySelector('.away-scene[data-away="ext.place.observatory"]')
      return Boolean(
        img instanceof HTMLImageElement
        && img.complete
        && img.naturalWidth === 640
        && img.naturalHeight === 420
        && sceneEl
        && parseFloat(getComputedStyle(sceneEl).opacity) > 0.98,
      )
    },
    null,
    { timeout: 10_000 },
  )
  await assertNoLeakAndZeroCsp('away-observatory')
  await saveShot('02-external-away-scene.png')
  checks.push('live-external-away-lca-media-640x420')

  // 4. Advance clock to settle observatory -> collect lens souvenir -> next day visit clocktower -> collect gear
  await debug('set_clock', { nowMs: obsOuting.returnsAtMs, frozen: true })
  const settledObs = await until(
    (s) => s.life?.outings?.at(-1)?.status === 'returned' && s.life.items.some((i) => i.kind === 'ext.place.observatory.lens'),
    'OBSERVATORY_RETURNED_WITH_LENS',
  )
  await idle()
  const obsItemId = settledObs.life.items.find((i) => i.kind === 'ext.place.observatory.lens').id

  await debug('set_clock', { nowMs: BASE_CLOCK_MS + 86_400_000, frozen: true })
  await idle()
  await stop()
  await launch()

  assert.equal((await send({ type: 'mode.set', mode: 'rest' })).status, 'accepted')
  assert.equal((await send({ type: 'life.schedule', schedule: 'rest' })).status, 'accepted')
  const awayClockSnap = await chatWithOuting('去老钟楼回廊散步（合成）', [
    { action: 'propose', place: 'ext.place.clocktower' },
    { action: 'depart' },
  ])
  const clockOuting = awayClockSnap.life.outings.at(-1)
  assert.equal(clockOuting.place, 'ext.place.clocktower')
  await debug('set_clock', { nowMs: clockOuting.returnsAtMs, frozen: true })
  const settledClock = await until(
    (s) => s.life?.outings?.at(-1)?.status === 'returned' && s.life.items.some((i) => i.kind === 'ext.place.clocktower.gear'),
    'CLOCKTOWER_RETURNED_WITH_GEAR',
  )
  await idle()
  const clockItemId = settledClock.life.items.find((i) => i.kind === 'ext.place.clocktower.gear').id

  await openBookmark('礼物')
  const obsCardShelf = page.locator(`[data-souvenir-id="${obsItemId}"]`)
  await obsCardShelf.scrollIntoViewIfNeeded()
  await obsCardShelf.locator('img.brought-sketch').waitFor({ state: 'visible' })
  const obsImgInfo = await obsCardShelf.locator('img.brought-sketch').evaluate((img) => ({
    src: img.getAttribute('src'),
    complete: img.complete,
    w: img.naturalWidth,
    h: img.naturalHeight,
  }))
  assert.equal(obsImgInfo.src, `lca-media://content/${packAv110.souvenirSha}`)
  assert.equal(obsImgInfo.complete, true)
  assert.equal(obsImgInfo.w, 128)
  assert.equal(obsImgInfo.h, 128)
  await assertNoLeakAndZeroCsp('active-souvenirs')
  await saveShot('03-external-souvenir.png')
  checks.push('external-souvenir-decoded-128x128')

  // 5. Remove both external packs -> inspect missingPacks panel & retained vs text-tombstone souvenirs
  await openBookmark('插件')
  await page.locator('[data-content-pack-id="ext.place.observatory"] [data-action="content-pack-remove"]').click()
  await page.locator('[data-missing-pack-id="ext.place.observatory"]').waitFor({ state: 'visible' })
  await page.locator('[data-content-pack-id="ext.place.clocktower"] [data-action="content-pack-remove"]').click()
  const missingObs = page.locator('[data-missing-pack-id="ext.place.observatory"]')
  const missingClock = page.locator('[data-missing-pack-id="ext.place.clocktower"]')
  await missingClock.waitFor({ state: 'visible' })
  await missingObs.scrollIntoViewIfNeeded()
  const afterRemoveSnap = await snapshot()
  assert.equal(afterRemoveSnap.world.places.some((p) => p.id === 'ext.place.observatory'), false)
  assert.equal(afterRemoveSnap.world.places.some((p) => p.id === 'ext.place.clocktower'), false)
  assert.equal(afterRemoveSnap.contentPacks.missingPacks.find((m) => m.packId === 'ext.place.observatory')?.historicalFallback, 'retained-media')
  assert.equal(afterRemoveSnap.contentPacks.missingPacks.find((m) => m.packId === 'ext.place.clocktower')?.historicalFallback, 'text-tombstone')
  await assertNoLeakAndZeroCsp('missing-packs-panel')
  await saveShot('04-missing-pack-panel.png')
  checks.push('missing-pack-panel-retained-vs-tombstone')

  await openBookmark('礼物')
  await page.locator(`[data-souvenir-id="${obsItemId}"]`).scrollIntoViewIfNeeded()
  const retainedImgInfo = await page.locator(`[data-souvenir-id="${obsItemId}"] img.brought-sketch`).evaluate((img) => ({
    src: img.getAttribute('src'),
    complete: img.complete,
    w: img.naturalWidth,
    h: img.naturalHeight,
  }))
  assert.equal(retainedImgInfo.src, `lca-media://content/${packAv110.souvenirSha}`)
  assert.equal(retainedImgInfo.complete, true)
  assert.equal(retainedImgInfo.w, 128)
  assert.equal(retainedImgInfo.h, 128)
  assert.equal(await page.locator(`[data-souvenir-id="${clockItemId}"] img`).count(), 0)
  assert.ok((await page.locator(`[data-souvenir-id="${clockItemId}"]`).innerText()).includes('黄铜齿轮'))
  await assertNoLeakAndZeroCsp('retained-souvenir-recovery')
  await saveShot('05-retained-souvenir-recovery.png')
  checks.push('retained-media-survives-removal-while-text-only-tombstones')

  // 6. Export .lca-save, inspect ZIP bytes, restore into a clean scene profile + cold relaunch + reinstall
  const saveFile = join(runRoot, 'pk02-backup.lca-save')
  await instance.evaluate(({ dialog }, target) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: target })
  }, saveFile)
  assert.equal((await sendWhenIdle({ type: 'backup.export' })).status, 'accepted')
  await until((s) => s.backup?.status === 'exported', 'BACKUP_EXPORT_FINISHED')

  const saveBytes = await readFile(saveFile)
  const zip = await JSZip.loadAsync(saveBytes, { checkCRC32: true })
  const zipPaths = Object.keys(zip.files).filter((name) => !zip.files[name].dir)
  assert.ok(zipPaths.some((p) => /^content-pack-history\/[a-f0-9]{64}\.json$/.test(p)), 'missing content-pack-history manifest')
  assert.ok(zipPaths.some((p) => p.endsWith(`/blobs/${packAv110.souvenirSha}.blob`)), 'missing retained observatory souvenir blob')
  assert.equal(zipPaths.some((p) => p.includes(packBv100.souvenirSha)), false, 'text-only souvenir blob must not be archived')
  for (const zipPath of zipPaths) {
    assert.ok(!zipPath.includes(SECRET_SENTINEL))
    const raw = await zip.file(zipPath).async('nodebuffer')
    assert.ok(!raw.includes(Buffer.from(SECRET_SENTINEL)), `ZIP_LEAK: ${zipPath}`)
  }
  checks.push('private-save-export-verified-blobs-and-no-source-path')

  await stop()
  sceneId = randomUUID()
  profileDir = join(runRoot, 'developer', sceneId)
  await mkdir(profileDir, { recursive: true })
  await writeFile(join(runRoot, 'settings.json'), JSON.stringify({ version: 1, developer: true, booth: false, plugins: {}, sceneId }))
  await writeFile(join(profileDir, 'clock.json'), JSON.stringify({ nowMs: BASE_CLOCK_MS + 90_000_000, frozen: true, rate: 1 }))
  await launch()

  await openSettings(page)
  await instance.evaluate(({ dialog }, file) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] })
  }, saveFile)
  assert.equal((await sendWhenIdle({ type: 'backup.import' })).status, 'accepted')
  await until((s) => s.backup?.status === 'awaiting-confirmation', 'BACKUP_AWAITING_CONFIRMATION')
  await instance.evaluate(({ app }) => { app.relaunch = () => {} })
  const closed = instance.waitForEvent('close')
  await page.getByRole('alertdialog', { name: '恢复私人存档确认' }).getByRole('button', { name: '备份当前数据并恢复', exact: true }).click()
  await closed
  client = undefined
  await launch()

  const restoredSnap = await until((s) => s.backup?.status === 'restored', 'BACKUP_RESTORED')
  assert.equal(restoredSnap.contentPacks.missingPacks.length, 2)
  assert.ok(restoredSnap.life.items.some((i) => i.id === obsItemId))
  await openBookmark('礼物')
  const restoredImgInfo = await page.locator(`[data-souvenir-id="${obsItemId}"] img.brought-sketch`).evaluate((img) => ({
    src: img.getAttribute('src'),
    complete: img.complete,
    w: img.naturalWidth,
    h: img.naturalHeight,
  }))
  assert.equal(restoredImgInfo.src, `lca-media://content/${packAv110.souvenirSha}`)
  assert.equal(restoredImgInfo.complete, true)
  assert.equal(restoredImgInfo.w, 128)
  assert.equal(restoredImgInfo.h, 128)
  checks.push('cold-save-restore-preserves-missing-packs-and-retained-media')

  // Re-install Pack A v1.1.0 after cold restore -> returns active & leaves missingPacks
  await openBookmark('插件')
  await stubOpenDir(packAv110Dir)
  await page.locator('[data-action="content-pack-install"]').click()
  await page.locator('[data-content-pack-proposal="ext.place.observatory"]').waitFor({ state: 'visible' })
  await page.locator('[data-content-pack-proposal="ext.place.observatory"] [data-action="content-pack-approve"]').click()
  const afterReinstall = await until(
    (s) => !s.contentPacks?.pendingProposal
      && s.contentPacks?.items?.some((p) => p.id === 'ext.place.observatory' && p.status === 'active' && p.activeVersion === '1.1.0')
      && s.contentPacks?.missingPacks?.every((m) => m.packId !== 'ext.place.observatory'),
    'REINSTALL_AFTER_RESTORE',
  )
  assert.equal(afterReinstall.contentPacks.missingPacks.map((m) => m.packId).join(','), 'ext.place.clocktower')
  checks.push('reinstall-exits-missing-packs')

  await assertNoLeakAndZeroCsp('final')
  assert.deepEqual(pageErrors, [], `PAGE_ERRORS: ${JSON.stringify(pageErrors)}`)

  let existingEvidence = null
  try {
    existingEvidence = JSON.parse(await readFile(evidencePath, 'utf8'))
  } catch {
    existingEvidence = null
  }
  const keepReviewed = preserveVisualReview && existingEvidence?.visuallyReviewed === true

  await mkdir(dirname(evidencePath), { recursive: true })
  await writeFile(evidencePath, JSON.stringify({
    ok: true,
    goal: 'PK02',
    date: '2026-11-14',
    realProvider: false,
    paidCalls: 0,
    installedPackage: false,
    visuallyReviewed: keepReviewed,
    cspViolations: 0,
    pageErrors: 0,
    checks,
    screenshots,
  }, null, 2) + '\n')

  console.log('WORLD_PK02_SMOKE_OK', JSON.stringify({ checks: checks.length, screenshots: screenshots.length, visuallyReviewed: keepReviewed }))
} finally {
  await stop()
  await rm(runRoot, { recursive: true, force: true }).catch(() => {})
}
