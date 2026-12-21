// Real Electron E2E smoke test for AN02 bounded world-animation player.
// Runs in isolated profile with LCA_DEV_ANIMATION_FIXTURE=1 and absent providers file (realProvider: false, paidCalls: 0).
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { _electron } from 'playwright'
import electronPath from 'electron'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { electronLaunchTarget, initializeTestBook, runtimeEnv, testDataRoot } from './runtime-env.mjs'

const root = resolve(import.meta.dirname, '..')
const sceneId = randomUUID()
const data = join(testDataRoot(root), 'world-an02-' + randomUUID())
const outputDir = resolve(process.argv[2] ?? join(root, 'test-results/world-goals/AN02/electron'))
const env = {
  ...runtimeEnv(root),
  LCA_DATA_DIR: data,
  LCA_PROVIDERS_FILE: join(data, 'absent.json'),
  LCA_CDP_PORT: '0',
  LCA_MCP_PORT: '0',
  LCA_DEV_ANIMATION_FIXTURE: '1',
}
const baseMs = Date.parse('2026-11-10T10:00:00+08:00')
const pageErrors = []
const consoleErrors = []
let instance
let book
let mini
let client

// Packaged builds deliberately reject this procedural test fixture. Real
// character layers can draw there, so production art must use AN04 instead.
assert.ok(!process.env.LCA_TEST_EXECUTABLE, 'AN02_REQUIRES_SOURCE_ELECTRON_USE_AN04_FOR_PACKAGED_ART')
await mkdir(outputDir, { recursive: true })
await mkdir(join(data, 'developer', sceneId), { recursive: true })
await writeFile(join(data, 'settings.json'), JSON.stringify({ version: 1, developer: true, booth: false, plugins: {}, sceneId }))
await writeFile(join(data, 'developer', sceneId, 'clock.json'), JSON.stringify({ nowMs: baseMs, frozen: true, rate: 1 }))

const snapshot = () => book.evaluate(() => window.lca.getSnapshot())
const send = (body, target = book) => target.evaluate(async (payload) => {
  const state = await window.lca.getSnapshot()
  return window.lca.dispatch({ ...payload, protocolVersion: 1, epoch: state.epoch, requestId: crypto.randomUUID() })
}, body)

async function until(predicate, label) {
  for (let i = 0; i < 300; i++) {
    const state = await snapshot()
    if (predicate(state)) return state
    await new Promise((done) => setTimeout(done, 100))
  }
  throw new Error(label)
}

const idle = () => until((s) => !s.task || ['completed', 'failed', 'cancelled'].includes(s.task.status), 'AN02_NOT_IDLE')
async function debug(name, args = {}) {
  const result = await client.callTool({ name, arguments: args })
  assert.ok(!result.isError, `debug tool ${name} failed`)
  return JSON.parse(result.content[0].text)
}

async function chatOuting(place) {
  await idle()
  const before = (await snapshot()).task?.id
  await debug('set_fake_model', {
    script: [
      {
        text: '',
        delayMs: 0,
        toolCalls: [
          { id: randomUUID(), name: 'life_outing', arguments: JSON.stringify({ action: 'propose', place }) },
          { id: randomUUID(), name: 'life_outing', arguments: JSON.stringify({ action: 'depart' }) },
        ],
      },
      { text: `合成赴约：前往 ${place}`, toolCalls: [], delayMs: 0 },
    ],
  })
  assert.equal((await send({ type: 'message.send', text: `现在去 ${place}` })).status, 'accepted')
  const state = await until((s) => s.task?.id !== before && ['completed', 'failed'].includes(s.task?.status), 'AN02_CHAT_TIMEOUT')
  assert.equal(state.task.status, 'completed')
  return state
}

async function sampleCanvasMetrics(targetPage, selector, protectedRegions) {
  return targetPage.evaluate(async ({ selector: sel, regions }) => {
    const readFrame = () => {
      const canvas = document.querySelector(sel)
      if (!canvas) return null
      const ctx = canvas.getContext('2d')
      if (!ctx) return null
      const w = canvas.width
      const h = canvas.height
      // Sample 48x48 coarse grid across beam area + full scan across each protectedRegion
      let activeBeamSamples = 0
      const beamValues = []
      for (let gx = 4; gx <= 48; gx += 4) {
        for (let gy = 4; gy <= 84; gy += 6) {
          const px = Math.floor((gx / 100) * w)
          const py = Math.floor((gy / 100) * h)
          const pixel = ctx.getImageData(px, py, 1, 1).data
          if (pixel[3] > 0) activeBeamSamples++
          beamValues.push(pixel[0], pixel[1], pixel[2], pixel[3])
        }
      }
      let protectedAlphaPixels = 0
      for (const region of regions) {
        const x = Math.max(0, Math.floor(region.x * w))
        const y = Math.max(0, Math.floor(region.y * h))
        const rw = Math.min(w - x, Math.ceil((region.x + region.width) * w) - x)
        const rh = Math.min(h - y, Math.ceil((region.y + region.height) * h) - y)
        const data = ctx.getImageData(x, y, rw, rh).data
        for (let i = 3; i < data.length; i += 4) {
          if (data[i] !== 0) protectedAlphaPixels++
        }
      }
      return { width: w, height: h, activeBeamSamples, protectedAlphaPixels, beamValues }
    }
    const first = readFrame()
    if (!first) return null
    await new Promise((done) => setTimeout(done, 260))
    const second = readFrame()
    if (!second) return null
    let changedSamples = 0
    for (let i = 0; i < first.beamValues.length; i++) {
      if (first.beamValues[i] !== second.beamValues[i]) changedSamples++
    }
    return {
      width: first.width,
      height: first.height,
      activeBeamSamples: Math.max(first.activeBeamSamples, second.activeBeamSamples),
      protectedAlphaPixels: first.protectedAlphaPixels + second.protectedAlphaPixels,
      changedSamples,
    }
  }, { selector, regions: protectedRegions })
}

async function launch() {
  instance = await _electron.launch({ ...electronLaunchTarget(root, electronPath), env, timeout: 30_000 })
  book = await instance.firstWindow()
  book.setDefaultTimeout(15_000)
  book.on('pageerror', (err) => pageErrors.push(String(err)))
  book.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text())
  })
  await instance.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows().find((w) => !w.webContents.getURL().includes('view='))?.webContents.setBackgroundThrottling(false)
  })
  await book.emulateMedia({ reducedMotion: 'no-preference' })
  await initializeTestBook(book)
  const conn = JSON.parse(await readFile(join(data, 'developer', sceneId, 'debug-connection.json'), 'utf8'))
  client = new Client({ name: 'world-an02-smoke', version: '1.0.0' })
  await client.connect(new StreamableHTTPClientTransport(new URL(conn.url), { requestInit: { headers: { Authorization: 'Bearer ' + conn.token } } }))
}

async function stop() {
  await client?.close()
  client = undefined
  await instance?.close()
  instance = undefined
}

try {
  await launch()

  assert.equal((await send({ type: 'life.schedule', schedule: 'rest' })).status, 'accepted')

  // 1. Bookstore animated procedural layer playback
  const bookstoreState = await chatOuting('bookstore')
  assert.equal(bookstoreState.companion.locationId, 'lca.place.bookstore')
  assert.ok(bookstoreState.companion.awayAnimation, 'BOOKSTORE_ANIMATION_MISSING')
  assert.equal(bookstoreState.companion.awayAnimation.worldEffect, 'none')
  await book.locator('.away-scene .world-animation-layer[data-playback-mode="playing"] canvas[data-photo-ready="true"]').waitFor()
  const bookMetrics = await sampleCanvasMetrics(book, '.away-scene .world-animation-canvas', bookstoreState.companion.awayAnimation.protectedRegions)
  assert.ok(bookMetrics, 'BOOK_CANVAS_METRICS_MISSING')
  assert.ok(bookMetrics.activeBeamSamples > 0, 'BOOK_BEAM_EMPTY')
  assert.equal(bookMetrics.protectedAlphaPixels, 0, 'BOOK_PROTECTED_REGION_LEAK')
  assert.ok(bookMetrics.changedSamples > 0, 'BOOK_ANIMATION_DID_NOT_ADVANCE')
  await book.screenshot({ path: join(outputDir, '01-bookstore-book-playing.png'), animations: 'disabled' })

  // 2. History photo capture omits data-photo-omit overlay cleanly
  assert.equal((await send({ type: 'history.photo.capture' })).status, 'accepted')
  const capturedState = await until((s) => s.history.photos.length === 1 && s.history.captureStatus === 'idle', 'AN02_PHOTO_FAILED')
  const photoBytes = Buffer.from(
    await book.evaluate(async (url) => [...new Uint8Array(await (await fetch(url)).arrayBuffer())], capturedState.history.photos[0].imageUrl),
  )
  assert.equal(photoBytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')

  // 3. Mini window handoff: book pauses (surface-occluded), mini plays (active) without protected-region intrusion
  const miniOpened = instance.waitForEvent('window')
  assert.equal((await send({ type: 'window.mini' })).status, 'accepted')
  mini = await miniOpened
  mini.on('pageerror', (err) => pageErrors.push('mini:' + String(err)))
  mini.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push('mini:' + msg.text())
  })
  await mini.emulateMedia({ reducedMotion: 'no-preference' })
  await book.locator('.away-scene .world-animation-layer[data-playback-mode="paused"][data-playback-reason="surface-occluded"]').waitFor({ state: 'attached' })
  await mini.locator('.mini-animation[data-playback-mode="playing"][data-playback-reason="active"] canvas[data-photo-ready="true"]').waitFor()
  const miniMetrics = await sampleCanvasMetrics(mini, '.mini-animation .world-animation-canvas', bookstoreState.companion.awayAnimation.protectedRegions)
  assert.ok(miniMetrics, 'MINI_CANVAS_METRICS_MISSING')
  assert.equal(miniMetrics.protectedAlphaPixels, 0, 'MINI_PROTECTED_REGION_LEAK')
  await mini.screenshot({ path: join(outputDir, '02-bookstore-mini-playing.png'), animations: 'disabled' })

  const miniClosed = mini.waitForEvent('close')
  assert.equal((await send({ type: 'window.expand' }, mini)).status, 'accepted')
  await miniClosed
  mini = undefined
  await book.locator('.away-scene .world-animation-layer[data-playback-mode="playing"]').waitFor()

  // 4. Prefers-reduced-motion tears down canvas/video and falls back to static image
  await book.emulateMedia({ reducedMotion: 'reduce' })
  await book.locator('.away-scene .world-animation-layer[data-playback-mode="static-fallback"][data-playback-reason="reduced-motion"]').waitFor({ state: 'attached' })
  assert.equal(await book.locator('.away-scene .world-animation-layer canvas, .away-scene .world-animation-layer video').count(), 0)
  assert.equal(await book.evaluate(() => {
    const img = document.querySelector('.away-scene img.away-art')
    return Boolean(img && img.complete && img.naturalWidth > 0)
  }), true)
  await book.screenshot({ path: join(outputDir, '03-bookstore-reduced-motion.png'), animations: 'disabled' })
  await book.emulateMedia({ reducedMotion: 'no-preference' })
  await book.locator('.away-scene .world-animation-layer[data-playback-mode="playing"]').waitFor()

  // 5. Lights-out settle cleanly unmounts overlay without lingering leases
  assert.equal((await send({ type: 'lights.set', lightsOut: true })).status, 'accepted')
  await until((s) => s.companion.lightsOut === true && s.companion.locationId === 'room', 'AN02_LIGHTS_OUT_RETURN_FAILED')
  assert.equal(await book.locator('.world-animation-layer').count(), 0)
  assert.equal((await send({ type: 'lights.set', lightsOut: false })).status, 'accepted')
  await until((s) => s.companion.lightsOut === false, 'AN02_LIGHTS_ON_FAILED')

  // Advance to Day 2 and reboot so the journal reopens the new calendar day cleanly
  await debug('set_clock', { nowMs: baseMs + 86_400_000, frozen: true })
  await idle()
  await stop()
  await launch()
  await until((s) => s.session.dayKey === '2026-11-11', 'AN02_DAY_ROLLOVER_FAILED')
  assert.equal((await send({ type: 'life.schedule', schedule: 'rest' })).status, 'accepted')

  // 6. Depart to swing with unbundled layer key -> missing-layer-asset static fallback without crash/CSP error
  const swingState = await chatOuting('swing')
  assert.equal(swingState.companion.locationId, 'lca.place.swing')
  assert.ok(swingState.companion.awayAnimation, 'SWING_FIXTURE_VIEW_MISSING')
  await book.locator('.away-scene .world-animation-layer[data-playback-mode="static-fallback"][data-playback-reason="missing-layer-asset"]').waitFor({ state: 'attached' })
  assert.equal(await book.locator('.away-scene .world-animation-layer canvas, .away-scene .world-animation-layer video').count(), 0)
  assert.equal(await book.evaluate(() => {
    const img = document.querySelector('.away-scene img.away-art')
    return Boolean(img && img.complete && img.naturalWidth > 0)
  }), true)
  await book.screenshot({ path: join(outputDir, '04-swing-missing-layer-fallback.png'), animations: 'disabled' })

  // 7. Return from swing by clock expiry -> unmounts layer cleanly
  const swingOuting = swingState.life.outings.at(-1)
  await debug('set_clock', { nowMs: swingOuting.returnsAtMs + 1000, frozen: true })
  await until((s) => s.companion.locationId === 'room' && s.companion.awayAnimation === null, 'AN02_RETURN_ROOM_FAILED')
  assert.equal(await book.locator('.world-animation-layer').count(), 0)

  assert.equal(pageErrors.length, 0, 'UNEXPECTED_PAGE_ERRORS:' + pageErrors.join('; '))
  assert.equal(consoleErrors.length, 0, 'UNEXPECTED_CONSOLE_ERRORS:' + consoleErrors.join('; '))

  const report = {
    ok: true,
    realProvider: false,
    paidCalls: 0,
    fixture: 'LCA_DEV_ANIMATION_FIXTURE=1',
    bookMetrics,
    miniMetrics,
    historyPhotoBytes: photoBytes.length,
    screenshots: [
      '01-bookstore-book-playing.png',
      '02-bookstore-mini-playing.png',
      '03-bookstore-reduced-motion.png',
      '04-swing-missing-layer-fallback.png',
    ],
  }
  await writeFile(join(outputDir, 'report.json'), JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report))
} finally {
  await client?.close()
  await instance?.close()
}
