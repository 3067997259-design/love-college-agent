import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, writeFile, readFile, readdir } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from 'playwright'
import electronPath from 'electron'
import { testDataRoot, runtimeEnv, electronLaunchTarget, initializeTestBook } from './runtime-env.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const data = join(testDataRoot(root), `pomodoro-smoke-${randomUUID()}`)
const realtime = process.argv.includes('--real-time')
await mkdir(data, { recursive: true })
await writeFile(join(data, 'settings.json'), JSON.stringify({ version: 1, developer: !realtime, booth: false, plugins: {} }))
const env = { ...runtimeEnv(root), LCA_DATA_DIR: data, LCA_PROVIDERS_FILE: join(data, 'absent-test-providers.json'), LCA_MCP_PORT: '0', LCA_CDP_PORT: '0' }
let instance; let page
const snapshot = () => page.evaluate(() => window.lca.getSnapshot())
const send = (body) => page.evaluate(async (body) => { const s = await window.lca.getSnapshot(); return window.lca.dispatch({ ...body, protocolVersion: 1, epoch: s.epoch, requestId: crypto.randomUUID() }) }, body)
const seek = async (ms) => { const before = await snapshot(); assert.equal((await send({ type: 'developer.clock', nowMs: before.clock.nowMs + ms })).status, 'accepted') }
async function waitFor(predicate, error) { for (let i = 0; i < 100; i++) { if (await predicate(await snapshot())) return; await new Promise((done) => setTimeout(done, 50)) } throw new Error(error) }
const miniSend = (mini, body) => mini.evaluate(async (body) => { const s = await window.lca.getSnapshot(); return window.lca.dispatch({ ...body, protocolVersion: 1, epoch: s.epoch, requestId: crypto.randomUUID() }) }, body)
const windows = () => instance.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((window) => ({ mini: window.webContents.getURL().includes('view=mini'), visible: window.isVisible(), top: window.isAlwaysOnTop(), background: window.getBackgroundColor(), preferences: window.webContents.getLastWebPreferences() })))
async function verifyMini(mini) {
  await mini.locator('.mini').waitFor(); await waitFor((s) => s.windows?.mode === 'mini', 'MINI_NOT_PRESENTED')
  const views = await windows(); assert.equal(views.length, 2); assert.equal(views.find((w) => !w.mini).visible, false); assert.equal(views.find((w) => w.mini).visible, true); assert.equal(views.find((w) => w.mini).top, true)
  assert.equal(views[0].preferences.preload, views[1].preferences.preload); assert.equal(views.find((w) => w.mini).preferences.sandbox, true)
  // A synthetic hover does not move the desktop cursor. In booth mode the
  // 200 ms pointer check can otherwise undo it between dispatch and snapshot.
  const probe = await instance.evaluateHandle(({ BrowserWindow, screen }) => {
    const window = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('view=mini'))
    const original = window.setIgnoreMouseEvents, cursor = screen.getCursorScreenPoint
    const calls = []
    let inside = true
    window.setIgnoreMouseEvents = (ignore, options) => { calls.push(ignore); original.call(window, ignore, options) }
    screen.getCursorScreenPoint = () => {
      const { x, y } = window.getBounds()
      return { x: x + (inside ? 1 : -1), y: y + 1 }
    }
    return { calls, leave() { inside = false }, restore() { screen.getCursorScreenPoint = cursor; window.setIgnoreMouseEvents = original } }
  })
  const hover = async over => assert.equal((await miniSend(mini, { type: 'window.mini.hover', over })).status, 'accepted')
  try {
    assert.equal((await snapshot()).windows.miniClickThrough, true)
    await hover(true); assert.equal((await snapshot()).windows.miniClickThrough, false)
    await hover(false); assert.equal((await snapshot()).windows.miniClickThrough, true)
    const ignored = await probe.evaluate(p => p.calls)
    assert.ok(ignored.includes(false) && ignored.includes(true), 'NATIVE_CLICK_THROUGH_NOT_CHANGED')
    if ((await snapshot()).runtime.developer.mode === 'booth') {
      await hover(true); assert.equal((await snapshot()).windows.miniClickThrough, false)
      await probe.evaluate(p => p.leave())
      await waitFor(s => s.windows.miniClickThrough, 'MISSED_LEAVE_NOT_RECOVERED')
    }
  } finally { await probe.evaluate(p => p.restore()); await probe.dispose() }
}
async function expandMini(mini) {
  const closed = mini.waitForEvent('close'); assert.equal((await miniSend(mini, { type: 'window.expand' })).status, 'accepted'); await closed
  await waitFor((s) => s.windows?.mode === 'book' && s.windows.miniBounds === null, 'MINI_NOT_DESTROYED')
  const views = await windows(); assert.equal(views.length, 1); assert.equal(views[0].visible, true)
}
async function launch() {
  instance = await _electron.launch({ ...electronLaunchTarget(root, electronPath), env, timeout: 30_000 })
  page = await instance.firstWindow(); await initializeTestBook(page); await page.locator('[data-mode][data-pose][data-location]').waitFor()
}
async function cache() {
  return instance.evaluate(({ app }) => {
    const builtin = process.mainModule.require.bind(process.mainModule)
    const { join } = builtin('node:path'); const { createRequire } = builtin('node:module')
    const require = createRequire(join(app.getAppPath(), 'package.json')); const Database = require('better-sqlite3')
    const db = new Database(join(app.getPath('userData'), 'projections.sqlite'), { readonly: true })
    try { return db.prepare("SELECT json_extract(state_json, '$.pomodoro.endsAtMs') AS endsAtMs, json_array_length(json_extract(state_json, '$.pomodoroEvents')) AS eventCount FROM session_projections ORDER BY journal_seq DESC LIMIT 1").get() }
    finally { db.close() }
  })
}
try {
  await launch()
  if (realtime) {
    const plan = { label: '实际计时验收', plannedCount: 2, focusDurationMs: 60_000, shortBreakDurationMs: 20_000, longBreakDurationMs: 20_000, longBreakEvery: 4, timing: 'demo' }
    assert.equal((await snapshot()).runtime.developer.mode, 'normal')
    await send({ type: 'pomodoro.plan', plan }); const planId = (await snapshot()).pomodoro.proposal.id
    await send({ type: 'pomodoro.confirm', planId }); await send({ type: 'pomodoro.start', planId })
    const started = await snapshot()
    await page.locator('[data-mode][data-phase="short-break"]').waitFor({ timeout: 75_000 })
    await page.locator('[data-mode][data-phase="idle"]').waitFor({ timeout: 35_000 })
    const finished = await snapshot()
    assert.equal(finished.pomodoro.focusIndex, 1); assert.equal(finished.pomodoro.plan.status, 'confirmed')
    const rows = []
    for (const owner of await readdir(join(data, 'journals'))) for (const name of await readdir(join(data, 'journals', owner))) if (name.endsWith('.jsonl')) rows.push(...(await readFile(join(data, 'journals', owner, name), 'utf8')).trim().split('\n').map(JSON.parse))
    const states = rows.filter((row) => row.type === 'pomodoro/state' && row.view.plan?.id === planId)
    const focusStart = states.find((row) => row.cause === 'started' && row.view.phase === 'focus')
    const focusEnd = states.find((row) => row.cause === 'elapsed' && row.view.phase === 'short-break')
    const breakEnd = states.find((row) => row.cause === 'elapsed' && row.view.phase === 'idle')
    assert.ok(focusStart && focusEnd && breakEnd)
    assert.equal(focusStart.view.phaseDurationMs, 60_000); assert.equal(focusEnd.view.phaseDurationMs, 20_000)
    // UI snapshots arrive after start/phase publication; use the durable code-owned deadlines.
    assert.ok(focusEnd.atMs >= focusStart.view.endsAtMs); assert.ok(breakEnd.atMs >= focusEnd.view.endsAtMs)
    const focusElapsedMs = focusEnd.atMs - (focusStart.view.endsAtMs - focusStart.view.phaseDurationMs)
    const breakElapsedMs = breakEnd.atMs - (focusEnd.view.endsAtMs - focusEnd.view.phaseDurationMs)
    assert.ok(focusElapsedMs >= 60_000); assert.ok(breakElapsedMs >= 20_000)
    assert.equal(started.clock.rate, 1); assert.equal(started.clock.frozen, false); assert.equal(finished.clock.rate, 1); assert.equal(finished.clock.frozen, false)
    console.log(JSON.stringify({ ok: true, probe: 'pomodoro-real-time', rate: finished.clock.rate, frozen: finished.clock.frozen,
      focusElapsedMs, breakElapsedMs, durableDeadlineAnchors: true, noAutomaticNext: true }))
  } else {
  await send({ type: 'developer.clock', frozen: true })
  // 书页上没有排专注的表单：她用番茄钟工具排草案（同一条 pomodoro.plan），你在对话里的计划卡上确认，再从顶栏开始。
  await send({ type: 'pomodoro.plan', plan: { label: '演示计划', plannedCount: 2, focusDurationMs: 60_000, shortBreakDurationMs: 20_000, longBreakDurationMs: 20_000, longBreakEvery: 4, timing: 'demo' } })
  let state = await snapshot(); let planId = state.pomodoro.proposal.id
  assert.equal(state.pomodoro.proposal.status, 'proposed'); assert.equal(state.pomodoro.plan, undefined)
  assert.equal((await send({ type: 'pomodoro.start', planId })).status, 'rejected')
  await page.locator('.plan-head').getByText('计划等你确认', { exact: true }).waitFor()
  await page.locator('.card-plan[data-status="proposed"]').getByRole('button', { name: '就这么排', exact: true }).click()
  const opened = instance.waitForEvent('window'); await page.locator('.plan-head').getByRole('button', { name: '开始专注', exact: true }).click(); let mini = await opened
  await verifyMini(mini)
  state = await snapshot(); assert.equal(state.pomodoro.phaseDurationMs, 60_000); assert.equal(state.companion.mode, 'quiet')
  assert.equal((await cache()).endsAtMs, state.pomodoro.endsAtMs)
  await seek(10_000); state = await snapshot(); assert.equal(state.pomodoro.remainingMs, 50_000)
  await instance.close(); await launch()
  assert.equal((await windows()).length, 1); assert.equal((await snapshot()).windows.mode, 'book'); assert.equal((await snapshot()).windows.miniBounds, null)
  state = await snapshot(); assert.equal(state.pomodoro.plan.id, planId); assert.equal(state.pomodoro.remainingMs, 50_000); assert.equal(state.clock.frozen, true)
  await seek(50_000); state = await snapshot(); assert.equal(state.pomodoro.phase, 'short-break'); assert.equal(state.companion.mode, 'rest')
  assert.equal((await cache()).eventCount, 2)
  await send({ type: 'developer.clock', frozen: true }); assert.equal((await cache()).eventCount, 2)
  await seek(20_000); state = await snapshot(); assert.equal(state.pomodoro.phase, 'idle'); assert.equal(state.pomodoro.plan.status, 'confirmed')
  await seek(60_000); assert.equal((await snapshot()).pomodoro.focusIndex, 1)
  const originalPlan = (await snapshot()).pomodoro.plan
  const revisedInput = { label: '今日总数调整', plannedCount: 3, focusDurationMs: 60_000, shortBreakDurationMs: 20_000, longBreakDurationMs: 20_000, longBreakEvery: 4, timing: 'demo' }
  await send({ type: 'pomodoro.plan', plan: revisedInput }); state = await snapshot()
  assert.deepEqual(state.pomodoro.plan, originalPlan); assert.equal(state.pomodoro.focusIndex, 1); assert.equal(state.pomodoro.completedCount, 1)
  await page.locator('.card-plan[data-status="proposed"]').getByRole('button', { name: '不用了', exact: true }).click()
  assert.equal((await snapshot()).pomodoro.proposal, undefined); assert.deepEqual((await snapshot()).pomodoro.plan, originalPlan)
  await send({ type: 'pomodoro.plan', plan: revisedInput })
  await page.locator('.card-plan[data-status="proposed"]').getByRole('button', { name: '就这么排', exact: true }).click()
  state = await snapshot(); planId = state.pomodoro.plan.id; assert.equal(state.pomodoro.focusIndex, 1); assert.equal(state.pomodoro.completedCount, 1)
  const next = instance.waitForEvent('window'); await send({ type: 'pomodoro.start', planId }); mini = await next; await verifyMini(mini); await seek(5000)
  await expandMini(mini); const running = (await snapshot()).pomodoro
  await send({ type: 'pomodoro.plan', plan: { ...revisedInput, plannedCount: 4 } })
  const proposal = (await snapshot()).pomodoro.proposal
  assert.equal((await send({ type: 'pomodoro.confirm', planId: proposal.id })).status, 'accepted')
  state = await snapshot(); assert.equal(state.pomodoro.endsAtMs, running.endsAtMs); assert.equal(state.pomodoro.remainingMs, running.remainingMs); assert.equal(state.pomodoro.focusIndex, 2); assert.equal(state.pomodoro.completedCount, 1)
  assert.equal(state.windows.mode, 'book'); assert.equal((await windows()).length, 1, 'CONFIRMATION_RECOLLAPSED_CURRENT_FOCUS')
  // During a focus the door sign reads 安静陪着. A click only asks; it must not end the focus by itself (fixed 2026-11-05).
  const doorAsk = page.getByRole('dialog', { name: '提前结束专注？', exact: true })
  assert.equal(await page.locator('.door-sign').innerText(), '安静陪着')
  await page.locator('.door-sign').click(); await doorAsk.waitFor()
  state = await snapshot(); assert.equal(state.pomodoro.phase, 'focus'); assert.equal(state.pomodoro.status, 'running'); assert.equal(state.companion.mode, 'quiet')
  await doorAsk.getByRole('button', { name: '继续专注', exact: true }).click(); await doorAsk.waitFor({ state: 'hidden' })
  await page.locator('.door-sign').click(); await doorAsk.waitFor(); await page.keyboard.press('Escape'); await doorAsk.waitFor({ state: 'hidden' })
  state = await snapshot(); assert.equal(state.pomodoro.phase, 'focus'); assert.equal(state.pomodoro.endsAtMs, running.endsAtMs); assert.equal(state.companion.mode, 'quiet')
  const again = instance.waitForEvent('window'); await send({ type: 'window.mini' }); mini = await again; await verifyMini(mini)
  await send({ type: 'lights.set', lightsOut: true }); const paused = await snapshot(); assert.equal(paused.pomodoro.status, 'paused')
  assert.equal(paused.windows.mode, 'mini'); assert.equal((await windows()).find((w) => !w.mini).visible, false)
  await seek(120_000); assert.equal((await snapshot()).pomodoro.remainingMs, paused.pomodoro.remainingMs)
  await send({ type: 'lights.set', lightsOut: false }); assert.equal((await snapshot()).pomodoro.status, 'running')
  await send({ type: 'pomodoro.pause' }); await send({ type: 'lights.set', lightsOut: true }); await send({ type: 'lights.set', lightsOut: false })
  assert.equal((await snapshot()).pomodoro.status, 'paused')
  await send({ type: 'pomodoro.resume' }); await send({ type: 'mode.set', mode: 'rest' })
  assert.equal((await snapshot()).pomodoro.phase, 'short-break'); assert.equal((await snapshot()).pomodoro.focusIndex, 1)
  assert.equal((await snapshot()).windows.mode, 'mini'); assert.equal((await windows()).find((w) => !w.mini).visible, false)
  await send({ type: 'pomodoro.stop' }); assert.equal((await snapshot()).pomodoro.plan.status, 'finished')
  assert.equal((await snapshot()).windows.mode, 'mini'); await expandMini(mini)
  await page.screenshot({ path: join(root, 'test-results/pomodoro.png') })
  // Only the confirmation ends the focus early: the segment does not count and a short break starts.
  const done = (await snapshot()).pomodoro.focusIndex
  await send({ type: 'pomodoro.plan', plan: { ...revisedInput, plannedCount: done + 1 } })
  assert.equal((await send({ type: 'pomodoro.confirm', planId: (await snapshot()).pomodoro.proposal.id })).status, 'accepted')
  const last = instance.waitForEvent('window'); await send({ type: 'pomodoro.start', planId: (await snapshot()).pomodoro.plan.id }); mini = await last; await verifyMini(mini); await expandMini(mini)
  await page.locator('.door-sign').click(); await doorAsk.waitFor()
  await page.screenshot({ path: join(root, 'test-results/pomodoro-door-confirm.png') })
  await doorAsk.getByRole('button', { name: /^提前结束这一段/ }).click()
  await waitFor((s) => s.pomodoro.phase === 'short-break', 'DOOR_CONFIRM_DID_NOT_END_FOCUS')
  state = await snapshot(); assert.equal(state.pomodoro.focusIndex, done); assert.equal(state.companion.mode, 'rest')
  await page.locator('.door-sign', { hasText: '常伴' }).waitFor()
  await send({ type: 'pomodoro.stop' })
  await instance.close()
  // Booth/normal mode uses the same window whitelist; forcing opaque mode must not require developer tools.
  env.LCA_DATA_DIR = join(data, 'opaque-booth'); env.LCA_PROVIDERS_FILE = join(data, 'absent-test-providers.json'); env.LCA_MINI_OPAQUE = '1'; env.LCA_BOOTH = '1'
  await mkdir(env.LCA_DATA_DIR, { recursive: true }); await writeFile(join(env.LCA_DATA_DIR, 'settings.json'), JSON.stringify({ version: 1, developer: false, booth: true, plugins: {}, miniPosition: { x: 99999, y: -99999 } }))
  await launch(); assert.equal((await snapshot()).runtime.developer.mode, 'booth')
  assert.equal((await send({ type: 'window.diagnostics.open' })).error.code, 'permission-denied'); assert.equal((await windows()).length, 1)
  const plan = { label: '不透明窗口验收', plannedCount: 1, items: [{ text: '窗口验收', count: 1, assist: false }], focusDurationMs: 60_000, shortBreakDurationMs: 20_000, longBreakDurationMs: 20_000, longBreakEvery: 4, timing: 'demo' }
  await send({ type: 'pomodoro.plan', plan }); const opaqueId = (await snapshot()).pomodoro.proposal.id
  await send({ type: 'pomodoro.confirm', planId: opaqueId }); const opaque = instance.waitForEvent('window'); await send({ type: 'pomodoro.start', planId: opaqueId }); mini = await opaque; await verifyMini(mini)
  assert.equal((await snapshot()).windows.miniPresentation, 'opaque'); assert.equal((await snapshot()).windows.miniFallbackReason, 'forced')
  const bounds = (await snapshot()).windows.miniBounds; const areas = await instance.evaluate(({ screen }) => screen.getAllDisplays().map((display) => display.workArea))
  assert.ok(areas.some((area) => bounds.x >= area.x && bounds.y >= area.y && bounds.x + bounds.width <= area.x + area.width && bounds.y + bounds.height <= area.y + area.height), 'OFFSCREEN_PROFILE_NOT_REHOMED')
  assert.equal((await windows()).find((w) => w.mini).background.toLowerCase(), '#f5eedc')
  await expandMini(mini); await instance.close(); await launch(); assert.equal((await windows()).length, 1)
  assert.equal((await snapshot()).windows.miniBounds, null); assert.equal((await snapshot()).windows.mode, 'book')
  await send({ type: 'pomodoro.stop' }); await instance.close()
  // Simulate compositor output, not an actual driver fault; the replacement itself is a real BrowserWindow.
  delete env.LCA_MINI_OPAQUE; env.LCA_DATA_DIR = join(data, 'black-corners-booth'); await launch()
  await instance.evaluate(({ app, nativeImage }) => { app.on('browser-window-created', (_event, window) => {
    window.webContents.capturePage = async () => { const bytes = Buffer.alloc(32 * 40 * 4); for (let i = 3; i < bytes.length; i += 4) bytes[i] = 255; return nativeImage.createFromBitmap(bytes, { width: 32, height: 40 }) }
  }) })
  const black = instance.waitForEvent('window'); await send({ type: 'window.mini' }); const blackMini = await black
  await waitFor(async (s) => s.windows?.miniFallbackReason === 'black-background' && s.windows.mode === 'mini' && (await windows()).find((w) => w.mini)?.visible === true, 'BLACK_COMPOSITOR_NOT_REPLACED')
  const blackState = await snapshot(); assert.equal(blackState.windows.miniPresentation, 'opaque')
  assert.equal((await windows()).filter((w) => w.mini).length, 1); assert.equal(blackMini.isClosed(), true)
  const opaqueMini = instance.windows().find((w) => w !== page && !w.isClosed()); await opaqueMini.locator('.mini').waitFor(); await expandMini(opaqueMini)
  console.log('Pomodoro smoke: confirmed plans, items, SQLite deadlines/restart, timing/lights/interruption, door-sign confirmation before an early end, real dual-window switching and native click-through calls, mini retention through rest/stop/lights, expand destroys, booth opaque rounded fallback, simulated black-compositor replacement and no mini after restart verified; real desktop pointer/driver acceptance still manual.')
  }
} finally { await instance?.close() }
