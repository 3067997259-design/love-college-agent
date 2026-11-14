// AN04 adopted animations verification on packaged/built Electron (production packs, NO LCA_DEV_ANIMATION_FIXTURE).
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { _electron } from 'playwright'
import electronPath from 'electron'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { electronLaunchTarget, initializeTestBook, runtimeEnv, testDataRoot } from './runtime-env.mjs'

const root = resolve(import.meta.dirname, '..')
const sceneId = randomUUID()
const data = join(testDataRoot(root), 'world-an04-' + randomUUID())
const output = resolve(process.argv[2] ?? join(root, 'test-results/world-goals/AN04/electron'))
const env = {
  ...runtimeEnv(root),
  LCA_DATA_DIR: data,
  LCA_PROVIDERS_FILE: join(data, 'absent.json'),
  LCA_CDP_PORT: '0',
  LCA_MCP_PORT: '0',
}
delete env.LCA_DEV_ANIMATION_FIXTURE

const day0MorningMs = Date.parse('2026-11-10T10:00:00+08:00')
const errors = []
const consoleErrors = []
const checks = []
const screenshots = []
let allowExpectedAbortError = false
let expectedMissingLayerAborts = 0

let instance
let book
let client

const snapshot = () => book.evaluate(() => window.lca.getSnapshot())
const toRects = (view) =>
  (view?.protectedRegions ?? []).map((r, idx) => ({ id: 'protected-' + idx, x: r.x, y: r.y, w: r.width, h: r.height }))
const send = (body) =>
  book.evaluate(async (payload) => {
    const state = await window.lca.getSnapshot()
    return window.lca.dispatch({ ...payload, protocolVersion: 1, epoch: state.epoch, requestId: crypto.randomUUID() })
  }, body)

async function until(predicate, label, timeoutMs = 60_000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    const state = await snapshot()
    if (predicate(state)) return state
    await new Promise((done) => setTimeout(done, 100))
  }
  throw new Error(label)
}

const idle = () => until((state) => !state.task || ['completed', 'failed', 'cancelled'].includes(state.task.status), 'AN04_NOT_IDLE')

async function debug(name, args) {
  const result = await client.callTool({ name, arguments: args })
  assert.ok(!result.isError, `debug tool failed: ${name}`)
  return JSON.parse(result.content[0].text)
}

async function launch() {
  const target = electronLaunchTarget(root, electronPath)
  instance = await _electron.launch({ ...target, env })
  book = await instance.firstWindow()
  book.on('pageerror', (error) => errors.push(String(error)))
  book.on('console', (msg) => {
    if (msg.type() !== 'error') return
    const text = msg.text()
    if (allowExpectedAbortError && /ERR_FAILED|ERR_BLOCKED_BY_CLIENT|Failed to load resource/i.test(text)) {
      expectedMissingLayerAborts += 1
      return
    }
    consoleErrors.push(text)
  })
  await initializeTestBook(book)
  const connection = JSON.parse(await readFile(join(data, 'developer', sceneId, 'debug-connection.json'), 'utf8'))
  client = new Client({ name: 'world-an04-smoke', version: '1.0.0' })
  await client.connect(
    new StreamableHTTPClientTransport(new URL(connection.url), {
      requestInit: { headers: { Authorization: 'Bearer ' + connection.token } },
    }),
  )
}

async function stop() {
  await client?.close()
  client = undefined
  await instance?.close()
  instance = undefined
  book = undefined
}

async function chatOuting(text, place) {
  await idle()
  const before = (await snapshot()).task?.id
  const script = [
    {
      text: '',
      delayMs: 0,
      toolCalls: [{ id: randomUUID(), name: 'life_outing', arguments: JSON.stringify({ action: 'propose', place }) }],
    },
    {
      text: '',
      delayMs: 0,
      toolCalls: [{ id: randomUUID(), name: 'life_outing', arguments: JSON.stringify({ action: 'depart' }) }],
    },
    { text: '已出发：' + text, toolCalls: [], delayMs: 0 },
  ]
  await debug('set_fake_model', { script })
  const ack = await send({ type: 'message.send', text })
  assert.equal(ack.status, 'accepted', `message.send rejected for ${place}: ${JSON.stringify(ack)}`)
  const state = await until(
    (item) => item.task?.id !== before && ['completed', 'failed'].includes(item.task?.status),
    'AN04_CHAT_OUTING_TIMEOUT:' + place,
  )
  assert.equal(state.task.status, 'completed', `outing task failed for ${place}`)
  return state
}

async function advanceToDayTime(dayIso, hms) {
  const current = await snapshot()
  const away = current.life.outings.at(-1)
  if (away?.status === 'away') {
    await debug('set_clock', { nowMs: away.returnsAtMs + 1000, frozen: true })
    await until((s) => s.life.outings.at(-1)?.status === 'returned', 'AN04_RETURN_TIMEOUT')
    await idle()
  }
  await debug('set_clock', { nowMs: Date.parse(`${dayIso}T09:30:00+08:00`), frozen: true })
  await idle()
  await stop()
  await launch()
  if (hms !== '09:30:00') {
    assert.equal((await send({ type: 'life.schedule', schedule: 'work' })).status, 'accepted')
    await debug('set_clock', { nowMs: Date.parse(`${dayIso}T${hms}+08:00`), frozen: true })
    await idle()
  }
  assert.equal((await send({ type: 'life.schedule', schedule: 'rest' })).status, 'accepted')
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

async function waitOpacityOne(page, selector, timeoutMs = 8000) {
  await page.waitForFunction(
    (sel) => {
      const el = document.querySelector(sel)
      return el && Number(getComputedStyle(el).opacity) >= 0.99
    },
    selector,
    { timeout: timeoutMs },
  )
}

async function shot(page, fileName) {
  const path = join(output, fileName)
  await page.screenshot({ path })
  const bytes = await readFile(path)
  screenshots.push({
    file: fileName,
    bytes: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  })
}

async function inspectRegions(page, selector, regions, diffRect) {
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
        const x1 = Math.min(W, Math.ceil((r.x + r.w) * W))
        const y1 = Math.min(H, Math.ceil((r.y + r.h) * H))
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

      const regionStats = rects.map((r) => ({ id: r.id, ...measureRectAlpha(r) }))
      const frames = [snapshotProbe()]
      for (let i = 0; i < 6; i++) {
        await new Promise((r) => setTimeout(r, 220))
        frames.push(snapshotProbe())
      }
      let maxProbeDiffRatio = 0
      let maxProbeAlpha = 0
      for (const f of frames) {
        for (let i = 3; i < f.length; i += 4) if (f[i] > maxProbeAlpha) maxProbeAlpha = f[i]
      }
      for (let k = 1; k < frames.length; k++) {
        let diff = 0
        const a = frames[0]
        const b = frames[k]
        for (let i = 0; i < a.length; i += 4) {
          if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) + Math.abs(a[i + 3] - b[i + 3]) > 4) {
            diff++
          }
        }
        const ratio = diff / Math.max(1, a.length / 4)
        if (ratio > maxProbeDiffRatio) maxProbeDiffRatio = ratio
      }
      const cornerPixel = probe.cornerPx
        ? Array.from(ctx.getImageData(probe.cornerPx.x, probe.cornerPx.y, 1, 1).data)
        : null
      return { width: W, height: H, regionStats, maxProbeDiffRatio, maxProbeAlpha, cornerPixel }
    },
    { sel: selector, rects: regions, probe: diffRect },
  )
}

async function runSustainedTelemetryWindow(durationMs = 4500) {
  const cpuSamples = []
  const heapSamples = []
  let stopSampling = false

  const nodeSampler = (async () => {
    while (!stopSampling) {
      try {
        const metrics = await instance.evaluate(({ app }) =>
          app.getAppMetrics().map((m) => ({
            type: m.type,
            percentCPUUsage: m.cpu?.percentCPUUsage ?? 0,
            workingSetSizeKB: m.memory?.workingSetSize ?? 0,
            privateBytesKB: m.memory?.privateBytes ?? 0,
          })),
        )
        const totalCpu = metrics.reduce((acc, m) => acc + m.percentCPUUsage, 0)
        const totalWorkingSetKB = metrics.reduce((acc, m) => acc + m.workingSetSizeKB, 0)
        const totalPrivateKB = metrics.reduce((acc, m) => acc + m.privateBytesKB, 0)
        const rendererMem = await book.evaluate(() => {
          const perf = performance
          return perf.memory ? { usedJSHeapSize: perf.memory.usedJSHeapSize, totalJSHeapSize: perf.memory.totalJSHeapSize } : null
        })
        cpuSamples.push({ totalCpu, totalWorkingSetKB, totalPrivateKB, byType: metrics })
        if (rendererMem) heapSamples.push(rendererMem)
      } catch {
        // Ignore transient sample during close.
      }
      await new Promise((r) => setTimeout(r, 250))
    }
  })()

  const rafResult = await book.evaluate(
    async ({ ms }) => {
      const canvas = document.querySelector('.away-scene canvas.world-animation-canvas')
      if (!(canvas instanceof HTMLCanvasElement)) throw new Error('SUSTAINED_CANVAS_MISSING')
      const ctx = canvas.getContext('2d')
      const deltas = []
      let last = performance.now()
      const start = last
      const headSnapshots = []
      const captureHead = () => Array.from(ctx.getImageData(1030, 145, 48, 48).data)
      headSnapshots.push(captureHead())
      let nextSnapAt = start + 850

      await new Promise((resolveDone) => {
        const step = (now) => {
          const dt = now - last
          deltas.push(dt)
          last = now
          if (now >= nextSnapAt) {
            headSnapshots.push(captureHead())
            nextSnapAt += 850
          }
          if (now - start >= ms) {
            headSnapshots.push(captureHead())
            resolveDone()
            return
          }
          requestAnimationFrame(step)
        }
        requestAnimationFrame(step)
      })

      const sorted = [...deltas].sort((a, b) => a - b)
      const p95DeltaMs = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0
      const maxDeltaMs = sorted[sorted.length - 1] ?? 0
      const framesOver50ms = deltas.filter((d) => d > 50).length
      const meanDeltaMs = deltas.reduce((s, v) => s + v, 0) / Math.max(1, deltas.length)
      let headLoopMaxDiff = 0
      for (let i = 1; i < headSnapshots.length; i++) {
        let changed = 0
        for (let p = 0; p < headSnapshots[0].length; p += 4) {
          if (
            Math.abs(headSnapshots[0][p] - headSnapshots[i][p]) +
              Math.abs(headSnapshots[0][p + 1] - headSnapshots[i][p + 1]) +
              Math.abs(headSnapshots[0][p + 2] - headSnapshots[i][p + 2]) +
              Math.abs(headSnapshots[0][p + 3] - headSnapshots[i][p + 3]) >
            4
          ) {
            changed++
          }
        }
        if (changed > headLoopMaxDiff) headLoopMaxDiff = changed
      }
      return {
        durationMs: Math.round(last - start),
        rafCallbacks: deltas.length,
        effectiveDisplayFps: Number((1000 / Math.max(1, meanDeltaMs)).toFixed(2)),
        p95DeltaMs: Number(p95DeltaMs.toFixed(2)),
        maxDeltaMs: Number(maxDeltaMs.toFixed(2)),
        framesOver50ms,
        headSampleCount: headSnapshots.length,
        headLoopMaxChangedPixels: headLoopMaxDiff,
      }
    },
    { ms: durationMs },
  )

  stopSampling = true
  await nodeSampler

  const avgCpu = cpuSamples.reduce((s, x) => s + x.totalCpu, 0) / Math.max(1, cpuSamples.length)
  const peakCpu = Math.max(...cpuSamples.map((x) => x.totalCpu), 0)
  const peakWorkingSetMB = Math.max(...cpuSamples.map((x) => x.totalWorkingSetKB / 1024), 0)
  const heapStartMB = (heapSamples[0]?.usedJSHeapSize ?? 0) / (1024 * 1024)
  const heapEndMB = (heapSamples.at(-1)?.usedJSHeapSize ?? 0) / (1024 * 1024)

  return {
    ...rafResult,
    cpuSampleCount: cpuSamples.length,
    avgTotalProcessCpuPct: Number(avgCpu.toFixed(2)),
    peakTotalProcessCpuPct: Number(peakCpu.toFixed(2)),
    peakWorkingSetMB: Number(peakWorkingSetMB.toFixed(2)),
    rendererHeapStartMB: Number(heapStartMB.toFixed(2)),
    rendererHeapEndMB: Number(heapEndMB.toFixed(2)),
    rendererHeapDeltaMB: Number((heapEndMB - heapStartMB).toFixed(2)),
  }
}

await mkdir(output, { recursive: true })
await mkdir(join(data, 'developer', sceneId), { recursive: true })
await writeFile(join(data, 'settings.json'), JSON.stringify({ version: 1, developer: true, booth: false, plugins: {}, sceneId }))
await writeFile(join(data, 'developer', sceneId, 'clock.json'), JSON.stringify({ nowMs: day0MorningMs, frozen: true, rate: 1 }))

let sustainedMetrics

try {
  await launch()
  assert.equal((await send({ type: 'life.schedule', schedule: 'rest' })).status, 'accepted')

  // Scenario 1: Bookstore day (morning -> day alias, 3 active layers including WebM head loop) + sustained 4.5s measurement
  let state = await chatOuting('去旧书店看看白天', 'bookstore')
  assert.equal(state.companion.locationId, 'lca.place.bookstore')
  assert.match(state.companion.awayArt?.key ?? '', /^bookstore-(?:(?:window|bookmark|gap)-)?day$/)
  assert.equal(state.companion.awayAnimation?.layers.length, 3)

  await waitPlayingCanvas(book, '.away-scene .world-animation-layer')
  await book.waitForFunction(() => {
    const layer = document.querySelector('.away-scene .world-animation-layer')
    const canvas = layer?.querySelector('canvas.world-animation-canvas')
    if (!(canvas instanceof HTMLCanvasElement)) return false
    const ctx = canvas.getContext('2d')
    if (!ctx) return false
    // Wait until WebM head frame is actually composited at head center ~(1056, 170)
    const center = ctx.getImageData(1056, 170, 1, 1).data
    return center[3] > 200
  })

  const bookstoreLayerAttrs = await book.locator('.away-scene .world-animation-layer').evaluate((el) => ({
    mode: el.getAttribute('data-playback-mode'),
    reason: el.getAttribute('data-playback-reason'),
    active: el.getAttribute('data-active-layers'),
    degraded: el.getAttribute('data-degraded-layers'),
    lighting: el.closest('.away-scene')?.getAttribute('data-lighting'),
  }))
  assert.equal(bookstoreLayerAttrs.mode, 'playing')
  assert.equal(bookstoreLayerAttrs.active, 'bookstore-beam-day,bookstore-dust-day,bookstore-taozi-head-day')
  assert.equal(bookstoreLayerAttrs.degraded, '')

  const bookstorePixels = await inspectRegions(
    book,
    '.away-scene .world-animation-layer',
    [
      { id: 'taozi-left-arm', x: 0.74, y: 0.34, w: 0.13, h: 0.12 },
      { id: 'taozi-body-below-head', x: 0.585, y: 0.3, w: 0.215, h: 0.66 },
    ],
    { x: 1020 / 1536, y: 130 / 1024, w: 80 / 1536, h: 90 / 1024, cornerPx: { x: 916, y: 56 } },
  )
  assert.equal(bookstorePixels.width, 1536)
  assert.equal(bookstorePixels.height, 1024)
  assert.equal(bookstorePixels.regionStats[0].nonZero, 0, 'taozi-left-arm must remain strictly clear')
  assert.equal(bookstorePixels.regionStats[1].nonZero, 0, 'taozi-body-below-head must remain strictly clear')
  assert.equal(bookstorePixels.cornerPixel[3], 0, 'WebM targetRegion corner must keep VP9 alpha=0')
  assert.ok(bookstorePixels.maxProbeAlpha > 200, 'WebM head pixels must decode opaque inside targetRegion')

  sustainedMetrics = await runSustainedTelemetryWindow(4500)
  assert.ok(sustainedMetrics.headLoopMaxChangedPixels > 0, 'Head WebM must show pixel change across >2 loops')
  assert.ok(sustainedMetrics.rafCallbacks >= 40, 'Sustained 4.5s window must collect continuous rAF samples')

  await waitOpacityOne(book, '.away-scene')
  await shot(book, '01-bookstore-day-book.png')

  // Capture photo artifact cleanly (`data-photo-omit` keeps static background crisp)
  const photosBefore = (await snapshot()).history.photos.length
  assert.equal((await send({ type: 'history.photo.capture' })).status, 'accepted')
  state = await until((s) => s.history.photos.length > photosBefore && s.history.captureStatus === 'idle', 'AN04_PHOTO_CAPTURE_TIMEOUT')
  const latestPhoto = state.history.photos.at(-1)
  assert.ok(latestPhoto?.imageUrl && latestPhoto.width > 0 && latestPhoto.height > 0, 'captured photo metadata must be valid')
  const capturedPng = await book.evaluate(async (url) => {
    const res = await fetch(url)
    const buf = new Uint8Array(await res.arrayBuffer())
    return { status: res.status, byteLength: buf.byteLength, pngHeader: Array.from(buf.slice(0, 4)) }
  }, latestPhoto.imageUrl)
  assert.equal(capturedPng.status, 200)
  assert.ok(capturedPng.byteLength > 1000, 'captured PNG must be non-empty')
  assert.deepEqual(capturedPng.pngHeader, [0x89, 0x50, 0x4e, 0x47], 'captured photo must be valid PNG')
  checks.push('scenario-1-bookstore-day-webm-and-photo')

  // Scenario 2: Resize Book & Mini handoff (single active loop + exterior-only on Mini)
  await instance.evaluate(({ BrowserWindow }, size) => {
    const win = BrowserWindow.getAllWindows().find((w) => !w.isDestroyed())
    win?.setSize(size.w, size.h)
  }, { w: 960, h: 680 })
  await new Promise((r) => setTimeout(r, 350))
  await shot(book, '02-bookstore-resized.png')

  await instance.evaluate(({ BrowserWindow }, size) => {
    const win = BrowserWindow.getAllWindows().find((w) => !w.isDestroyed())
    win?.setSize(size.w, size.h)
  }, { w: 1440, h: 920 })
  await new Promise((r) => setTimeout(r, 350))

  const alignment = await book.evaluate(() => {
    const img = document.querySelector('.away-scene img.away-art')
    const canvas = document.querySelector('.away-scene canvas.world-animation-canvas')
    if (!img || !canvas) return null
    const a = img.getBoundingClientRect()
    const b = canvas.getBoundingClientRect()
    const imgPos = getComputedStyle(img).objectPosition
    const canvasPos = getComputedStyle(canvas).objectPosition
    return {
      dx: Math.abs(a.left - b.left),
      dy: Math.abs(a.top - b.top),
      dw: Math.abs(a.width - b.width),
      dh: Math.abs(a.height - b.height),
      imgPos,
      canvasPos,
    }
  })
  assert.ok(alignment && alignment.dx <= 1 && alignment.dy <= 1 && alignment.dw <= 1 && alignment.dh <= 1, `resize rect drift: ${JSON.stringify(alignment)}`)
  assert.equal(alignment.canvasPos, alignment.imgPos)

  assert.equal((await send({ type: 'window.mini' })).status, 'accepted')
  const miniDeadline = Date.now() + 15_000
  let mini
  while (Date.now() < miniDeadline) {
    const windows = instance.windows()
    mini = windows.find((w) => w !== book)
    if (mini && (await mini.locator('.mini-animation').count()) > 0) break
    await new Promise((r) => setTimeout(r, 100))
  }
  assert.ok(mini, 'MINI_WINDOW_NOT_OPENED')

  await book.waitForFunction(
    () =>
      document.querySelector('.away-scene .world-animation-layer')?.getAttribute('data-playback-mode') === 'static-fallback' &&
      document.querySelectorAll('.away-scene canvas.world-animation-canvas').length === 0 &&
      document.querySelectorAll('.away-scene video').length === 0,
  )
  const bookPausedReason = await book.locator('.away-scene .world-animation-layer').getAttribute('data-playback-reason')
  assert.equal(bookPausedReason, 'surface-occluded')

  await waitPlayingCanvas(mini, '.mini-animation')
  const miniAttrs = await mini.locator('.mini-animation').evaluate((el) => ({
    mode: el.getAttribute('data-playback-mode'),
    active: el.getAttribute('data-active-layers'),
    degraded: el.getAttribute('data-degraded-layers'),
  }))
  assert.equal(miniAttrs.mode, 'playing')
  assert.equal(miniAttrs.active, 'bookstore-beam-day,bookstore-dust-day')
  assert.equal(miniAttrs.degraded, 'bookstore-taozi-head-day')

  const miniState = await snapshot()
  const miniPixels = await inspectRegions(
    mini,
    '.mini-animation',
    toRects(miniState.companion.awayAnimation),
    { x: 0.08, y: 0.12, w: 0.42, h: 0.5 },
  )
  for (const reg of miniPixels.regionStats) assert.equal(reg.nonZero, 0, `mini exterior-only leaked into ${reg.id}`)
  assert.ok(miniPixels.maxProbeDiffRatio > 0.001, 'mini beam/dust must animate')
  await shot(mini, '03-bookstore-mini.png')

  assert.equal((await send({ type: 'window.expand' })).status, 'accepted')
  await waitPlayingCanvas(book, '.away-scene .world-animation-layer')
  await book.waitForFunction(() => {
    const canvas = document.querySelector('.away-scene canvas.world-animation-canvas')
    if (!(canvas instanceof HTMLCanvasElement)) return false
    const ctx = canvas.getContext('2d')
    return Boolean(ctx && ctx.getImageData(1056, 170, 1, 1).data[3] > 200)
  })
  checks.push('scenario-2-resize-and-mini-handoff')

  // Scenario 3: Reduced-motion & lightsOut static fallbacks
  await book.emulateMedia({ reducedMotion: 'reduce' })
  await book.waitForFunction(
    () =>
      document.querySelector('.away-scene .world-animation-layer')?.getAttribute('data-playback-mode') === 'static-fallback' &&
      document.querySelectorAll('.away-scene canvas.world-animation-canvas').length === 0 &&
      document.querySelectorAll('.away-scene video').length === 0,
  )
  assert.equal(await book.locator('.away-scene .world-animation-layer').getAttribute('data-playback-reason'), 'reduced-motion')
  const staticImgReady = await book.locator('.away-scene img.away-art').evaluate((img) => img instanceof HTMLImageElement && img.complete && img.naturalWidth > 0)
  assert.ok(staticImgReady)

  await book.emulateMedia({ reducedMotion: 'no-preference' })
  await waitPlayingCanvas(book, '.away-scene .world-animation-layer')

  assert.equal((await send({ type: 'lights.set', lightsOut: true })).status, 'accepted')
  await until(
    (s) => s.companion.locationId === 'room' && s.companion.awayArt === null && s.life.outings.at(-1)?.status === 'cut_short',
    'AN04_LIGHTS_OUT_SETTLE_TIMEOUT',
  )
  await book.waitForFunction(() => document.querySelectorAll('.world-animation-layer, .mini-animation').length === 0)
  assert.equal((await send({ type: 'lights.set', lightsOut: false })).status, 'accepted')
  await idle()
  assert.equal((await snapshot()).companion.locationId, 'room')
  assert.equal(await book.locator('.world-animation-layer').count(), 0)
  checks.push('scenario-3-reduced-motion-and-lights-out')

  // Scenario 4a: Bookstore night (Day +1 20:15, hour < 21 invitation window)
  await advanceToDayTime('2026-11-11', '20:15:00')
  state = await chatOuting('夜晚去旧书店', 'bookstore')
  assert.equal(state.companion.locationId, 'lca.place.bookstore')
  assert.match(state.companion.awayArt?.key ?? '', /^bookstore-(?:(?:window|bookmark|gap)-)?night$/)
  await waitPlayingCanvas(book, '.away-scene .world-animation-layer')
  const nightAttrs = await book.locator('.away-scene .world-animation-layer').evaluate((el) => ({
    lighting: el.closest('.away-scene')?.getAttribute('data-lighting'),
    active: el.getAttribute('data-active-layers'),
    degraded: el.getAttribute('data-degraded-layers'),
  }))
  assert.equal(nightAttrs.lighting, 'baked-night')
  assert.equal(nightAttrs.active, 'bookstore-lamp-night,bookstore-glass-night')
  assert.equal(nightAttrs.degraded, '')
  const nightPixels = await inspectRegions(
    book,
    '.away-scene .world-animation-layer',
    toRects(state.companion.awayAnimation),
    { x: 0.06, y: 0.06, w: 0.56, h: 0.42 },
  )
  for (const reg of nightPixels.regionStats) assert.equal(reg.nonZero, 0)
  await waitOpacityOne(book, '.away-scene')
  await shot(book, '04-bookstore-night.png')

  // Scenario 4b: Swing day with missing pendulum layer fetch aborted via Electron session webRequest (graceful per-layer fallback)
  await advanceToDayTime('2026-11-12', '14:00:00')
  allowExpectedAbortError = true
  await instance.evaluate(({ session }) => {
    session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
      if (details.url.includes('swing-day-pendulum-layer')) callback({ cancel: true })
      else callback({})
    })
  })
  state = await chatOuting('秋千缺层降级测试', 'swing')
  assert.equal(state.companion.locationId, 'lca.place.swing')
  assert.equal(state.companion.awayArt?.key, 'swing-day')
  await waitPlayingCanvas(book, '.away-scene .world-animation-layer')
  await book.waitForFunction(() =>
    (document.querySelector('.away-scene .world-animation-layer')?.getAttribute('data-degraded-layers') ?? '').includes('swing-pendulum-day'),
  )
  const missingLayerAttrs = await book.locator('.away-scene .world-animation-layer').evaluate((el) => ({
    active: el.getAttribute('data-active-layers'),
    degraded: el.getAttribute('data-degraded-layers'),
  }))
  assert.equal(missingLayerAttrs.active, 'swing-sea-shimmer-day,swing-dapple-day')
  assert.equal(missingLayerAttrs.degraded, 'swing-pendulum-day')
  await instance.evaluate(({ session }) => {
    session.defaultSession.webRequest.onBeforeRequest(null)
  })
  allowExpectedAbortError = false

  // Scenario 4c: Swing day full 3-layer pendulum playback (Day +3 14:00)
  await advanceToDayTime('2026-11-13', '14:00:00')
  state = await chatOuting('白天去海边秋千', 'swing')
  assert.equal(state.companion.locationId, 'lca.place.swing')
  assert.equal(state.companion.awayArt?.key, 'swing-day')
  await waitPlayingCanvas(book, '.away-scene .world-animation-layer')
  await book.waitForFunction(() => {
    const canvas = document.querySelector('.away-scene canvas.world-animation-canvas')
    if (!(canvas instanceof HTMLCanvasElement)) return false
    const ctx = canvas.getContext('2d')
    return Boolean(ctx && ctx.getImageData(500, 200, 1, 1).data[3] > 200)
  })
  const swingAttrs = await book.locator('.away-scene .world-animation-layer').evaluate((el) => ({
    active: el.getAttribute('data-active-layers'),
    degraded: el.getAttribute('data-degraded-layers'),
  }))
  assert.equal(swingAttrs.active, 'swing-sea-shimmer-day,swing-dapple-day,swing-pendulum-day')
  assert.equal(swingAttrs.degraded, '')
  const swingPixels = await inspectRegions(
    book,
    '.away-scene .world-animation-layer',
    toRects(state.companion.awayAnimation),
    { x: 0.24, y: 0.18, w: 0.27, h: 0.48 },
  )
  for (const reg of swingPixels.regionStats) assert.equal(reg.nonZero, 0, `swing protected region leaked: ${reg.id}`)
  assert.ok(swingPixels.maxProbeAlpha > 150, 'swing pendulum layer must paint opaque pixels in pendulum region')
  assert.ok(swingPixels.maxProbeDiffRatio > 0.002, 'swing pendulum must animate across frames')
  await waitOpacityOne(book, '.away-scene')
  await shot(book, '05-swing-day-pendulum.png')

  // Scenario 4d: Coast evening (Day +4 18:00) + final room return & reboot
  await advanceToDayTime('2026-11-14', '18:00:00')
  state = await chatOuting('傍晚去海岸边', 'coast')
  assert.equal(state.companion.locationId, 'lca.place.coast')
  assert.equal(state.companion.awayArt?.key, 'coast-evening')
  await waitPlayingCanvas(book, '.away-scene .world-animation-layer')
  const coastAttrs = await book.locator('.away-scene .world-animation-layer').evaluate((el) => ({
    lighting: el.closest('.away-scene')?.getAttribute('data-lighting'),
    active: el.getAttribute('data-active-layers'),
    degraded: el.getAttribute('data-degraded-layers'),
  }))
  assert.equal(coastAttrs.lighting, 'ambient')
  assert.equal(coastAttrs.active, 'coast-sky-evening,coast-sea-evening')
  assert.equal(coastAttrs.degraded, '')
  const coastPixels = await inspectRegions(
    book,
    '.away-scene .world-animation-layer',
    toRects(state.companion.awayAnimation),
    { x: 0.02, y: 0.2, w: 0.18, h: 0.26 },
  )
  assert.equal(coastPixels.regionStats[0].nonZero, 0, 'taozi-coast-figure must remain strictly clear')
  assert.ok(coastPixels.maxProbeDiffRatio > 0.0005, 'coast evening left sea glint must animate')
  await waitOpacityOne(book, '.away-scene')
  await shot(book, '06-coast-evening.png')

  // Return to room & verify clean post-return reboot state
  await advanceToDayTime('2026-11-15', '09:30:00')
  state = await snapshot()
  assert.equal(state.companion.locationId, 'room')
  assert.equal(state.companion.awayArt, null)
  assert.equal(await book.locator('.world-animation-layer').count(), 0)
  checks.push('scenario-4-dayparts-swing-pendulum-missing-layer-coast-return')

  assert.equal(errors.length, 0, `unexpected pageerrors: ${errors.join('; ')}`)
  assert.equal(consoleErrors.length, 0, `unexpected console errors: ${consoleErrors.join('; ')}`)

  await writeFile(
    join(output, 'metrics.json'),
    JSON.stringify(
      {
        ok: true,
        realProvider: false,
        paidCalls: 0,
        fixtureEnvEnabled: Boolean(process.env.LCA_DEV_ANIMATION_FIXTURE),
        checks,
        pageErrorCount: errors.length,
        consoleErrorCount: consoleErrors.length,
        expectedMissingLayerAborts,
        sustainedMetrics,
        pixelChecks: {
          bookstoreDay: bookstorePixels,
          bookstoreMini: miniPixels,
          bookstoreNight: nightPixels,
          swingDay: swingPixels,
          coastEvening: coastPixels,
        },
        screenshots,
      },
      null,
      2,
    ),
  )
  console.log(JSON.stringify({ ok: true, checks, sustainedMetrics, screenshots: screenshots.map((s) => s.file) }, null, 2))
} finally {
  if (instance) {
    try {
      await instance.evaluate(({ session }) => {
        session.defaultSession.webRequest.onBeforeRequest(null)
      })
    } catch {
      // Window/app may already be closing.
    }
  }
  await stop()
}
