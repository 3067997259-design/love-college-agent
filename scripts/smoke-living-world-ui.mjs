import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from 'playwright'
import electronPath from 'electron'
import { runtimeEnv, initializeTestBook } from './runtime-env.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const data = join(root, '.local-data', `living-world-ui-${randomUUID()}`)
const env = {
  ...runtimeEnv(root),
  LCA_TEST_SILENT: '1',
  LCA_DATA_DIR: data,
  LCA_PROVIDERS_FILE: join(data, 'absent-test-providers.json'),
}

const instance = await _electron.launch({ executablePath: electronPath, args: [root], env, timeout: 30_000 })
try {
  const page = await instance.firstWindow()
  const consoleErrors = []
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text())
  })

  await initializeTestBook(page)
  await page.locator('[data-mode][data-pose][data-location]').waitFor({ timeout: 15_000 })

  // 1. Electron sandbox / contextIsolation security invariants
  const webPrefs = await instance.evaluate(({ BrowserWindow }) => {
    const prefs = BrowserWindow.getAllWindows()[0].webContents.getLastWebPreferences()
    return { sandbox: prefs.sandbox, contextIsolation: prefs.contextIsolation, nodeIntegration: prefs.nodeIntegration }
  })
  assert.deepEqual(webPrefs, { sandbox: true, contextIsolation: true, nodeIntegration: false })

  // 2. Viewport 1920x1080 — dual-page spread
  await page.setViewportSize({ width: 1920, height: 1080 })
  await page.locator('.stage-inner .book').waitFor({ state: 'visible', timeout: 8_000 })

  // 3. U4 Coastal Footpath real DOM height >= 360px (NEVER collapses to 2px!)
  const draftStage = await page.evaluate(async () => {
    const snap = await window.lca.getSnapshot()
    await window.lca.dispatch({
      protocolVersion: 1,
      epoch: snap.epoch,
      requestId: crypto.randomUUID(),
      type: 'world.draft.sketch',
      placeId: 'coast',
      label: '海岸铅笔小径',
      note: 'L3 DOM 高度校验草稿',
    })
    const next = await window.lca.getSnapshot()
    return next.worldLive?.activeDraft?.stage ?? null
  })
  assert.equal(draftStage, 'pencil_draft', 'world.draft.sketch must transition activeDraft to pencil_draft')

  const canvas = page.locator('.wash-demo-canvas')
  await canvas.waitFor({ state: 'visible', timeout: 8_000 })
  const box = await canvas.boundingBox()
  assert.ok(box && box.height >= 360, `U4 violation: .wash-demo-canvas height=${box?.height ?? 0}px < 360px`)

  // Commit draft and verify stage updates in DOM
  await page.evaluate(async () => {
    const snap = await window.lca.getSnapshot()
    const draftId = snap.worldLive?.activeDraft?.draftId
    if (draftId) {
      await window.lca.dispatch({
        protocolVersion: 1,
        epoch: snap.epoch,
        requestId: crypto.randomUUID(),
        type: 'world.draft.commit',
        draftId,
      })
    }
  })
  await page.locator('.wash-demo-canvas[data-draft-stage="committed"]').waitFor({ timeout: 8_000 })

  // 4. U2/U3 Real UI 5-tuple channel & seat switching isolation
  const textbox = page.getByRole('textbox')
  await textbox.fill('桃子私聊草稿-L3-隔离检验')
  await page.evaluate(async () => {
    const snap = await window.lca.getSnapshot()
    await window.lca.dispatch({
      protocolVersion: 1,
      epoch: snap.epoch,
      requestId: crypto.randomUUID(),
      type: 'world.channel.select',
      channelId: 'room_public',
    })
  })
  await page.waitForFunction(() => {
    const el = document.querySelector('textarea')
    return el && el.value === ''
  }, null, { timeout: 8_000 })
  await textbox.fill('房间公开频道草稿-L3')

  // Switch to borrowed resident seat -> must isolate draft, hide host tray, AND set canUseProjectWorkspace=false
  await page.locator('.host-tray-btn').waitFor({ state: 'visible', timeout: 8_000 })
  const borrowedSeat = await page.evaluate(async () => {
    const snap = await window.lca.getSnapshot()
    await window.lca.dispatch({
      protocolVersion: 1,
      epoch: snap.epoch,
      requestId: crypto.randomUUID(),
      type: 'world.seat.select',
      seatActorId: 'resident:linwan',
    })
    const next = await window.lca.getSnapshot()
    return next.worldLive?.terminalSeat
  })
  assert.equal(borrowedSeat?.seatActorId, 'linwan')
  assert.equal(borrowedSeat?.canUseProjectWorkspace, false)
  await page.waitForFunction(() => {
    const el = document.querySelector('textarea')
    return el && el.value === ''
  }, null, { timeout: 8_000 })
  assert.equal(await page.locator('.host-tray-btn').count(), 0, 'Host reality tray must be hidden on borrowed resident seat')
  await page.locator('.borrowed-empty-note').waitFor({ state: 'visible', timeout: 8_000 })

  // Send an isolated resident message and verify deterministic reply renders in borrowed seat
  await textbox.fill('林湾你好，旧书店今天安静吗？')
  await page.getByRole('button', { name: '发送', exact: true }).click()
  await page.locator('.resident-isolated-msg[data-resident-role="resident"]').waitFor({ state: 'visible', timeout: 8_000 })
  assert.equal(await page.locator('.resident-isolated-msg').count(), 2)
  const speakerBadge = await page.locator('.resident-speaker-badge').textContent()
  assert.ok(speakerBadge && speakerBadge.includes('那位女生') && !speakerBadge.includes('林湾'), `Expected Day-1 epistemic appellation 那位女生 without future-name leak, got: ${speakerBadge}`)

  // Return to Taozi host seat & private channel -> resident stream hidden, host tray & exact original draft restored!
  await page.evaluate(async () => {
    const snap = await window.lca.getSnapshot()
    await window.lca.dispatch({
      protocolVersion: 1,
      epoch: snap.epoch,
      requestId: crypto.randomUUID(),
      type: 'world.seat.return_host',
    })
    const afterHost = await window.lca.getSnapshot()
    await window.lca.dispatch({
      protocolVersion: 1,
      epoch: afterHost.epoch,
      requestId: crypto.randomUUID(),
      type: 'world.channel.select',
      channelId: 'private',
    })
  })
  await page.waitForFunction(() => {
    const el = document.querySelector('textarea')
    return el && el.value === '桃子私聊草稿-L3-隔离检验'
  }, null, { timeout: 8_000 })
  assert.equal(await page.locator('.resident-isolated-msg').count(), 0, 'Borrowed resident messages must not leak into Taozi host stream')
  await page.locator('.host-tray-btn').waitFor({ state: 'visible', timeout: 8_000 })

  // 5. Cherry Studio InlineErrorCard preserves unsent draft on unconfigured send
  await page.getByRole('button', { name: '发送', exact: true }).click()
  const alertText = await page.getByRole('alert').textContent()
  assert.ok(alertText && alertText.includes('⚠'), `Expected Cherry Studio ⚠ error card, got: ${alertText}`)
  assert.equal(await textbox.inputValue(), '桃子私聊草稿-L3-隔离检验')

  // 5b. Live-page CalendarJumpPopover (availableDays + late-candidate legend) & Co-attendance ribbon toggle
  await page.locator('.page-head-date .link-button').first().click()
  const calPop = page.locator('.calendar-jump-popover')
  await calPop.waitFor({ state: 'visible', timeout: 8_000 })
  const calText = await calPop.textContent()
  assert.ok(calText && calText.includes('◇ 待审/迟到候选'), 'CalendarJumpPopover must display quadruple-coded late candidate legend')
  await page.locator('.page-head-date .link-button').first().click()
  await calPop.waitFor({ state: 'hidden', timeout: 8_000 })

  await page.evaluate(async () => {
    const snap = await window.lca.getSnapshot()
    await window.lca.dispatch({
      protocolVersion: 1,
      epoch: snap.epoch,
      requestId: crypto.randomUUID(),
      type: 'world.attendance.invite',
      placeId: 'coast',
    })
  })
  const attendBtn = page.locator('.ribbon-attend-btn')
  await attendBtn.waitFor({ state: 'visible', timeout: 8_000 })
  assert.equal((await attendBtn.textContent())?.trim(), '结束同行')
  await attendBtn.click()
  await page.waitForFunction(() => {
    const btn = document.querySelector('.ribbon-attend-btn')
    return btn && btn.textContent?.includes('陪她同行')
  }, null, { timeout: 8_000 })

  // 6. Viewport 1366x768 — standard laptop spread stays visible
  await page.setViewportSize({ width: 1366, height: 768 })
  await page.locator('.stage-inner .book').waitFor({ state: 'visible', timeout: 8_000 })

  // 7. Viewport 980x800 (< 1120px) — folded single-leaf posture activates cleanly!
  await page.setViewportSize({ width: 980, height: 800 })
  await page.locator('.folded-notebook-shell').waitFor({ state: 'visible', timeout: 8_000 })
  await page.locator('.folded-cameo-bar').waitFor({ state: 'visible', timeout: 8_000 })

  // 8. Dual-page SettingsSpread (back at 1366x768) with zero booth clutter & zero prototype raw-fetch controls
  await page.setViewportSize({ width: 1366, height: 768 })
  await page.locator('.bookmark', { hasText: '设置' }).click()
  await page.locator('.book-settings-spread').waitFor({ state: 'visible', timeout: 8_000 })
  const connectionPaneText = await page.locator('.book-settings-spread').textContent()
  assert.ok(!/拉取模型列表/.test(connectionPaneText ?? ''), 'SettingsSpread must not render CSP-violating prototype fetch card')
  await page.locator('.settings-nav-item', { hasText: '作息与额度' }).click()
  const settingsBody = await page.locator('.book-settings-spread').textContent()
  assert.ok(settingsBody && settingsBody.includes('本机画室'), 'SettingsSpread rhythm pane should render product Atelier card')
  assert.ok(!/microdollar|booth/i.test(settingsBody ?? ''), 'SettingsSpread must not expose booth/microdollar debug clutter')
  await page.locator('[data-settings-card="atelier"]').waitFor({ state: 'visible', timeout: 8_000 })
  const capInput = page.locator('[data-settings-card="atelier"] input[type="number"]')
  await capInput.fill('64')
  await page.waitForFunction(async () => {
    const snap = await window.lca.getSnapshot()
    return snap.atelier?.dailyCap === 64
  }, null, { timeout: 8_000 })

  assert.equal(consoleErrors.length, 0, `Unexpected renderer console errors: ${JSON.stringify(consoleErrors)}`)
  console.log('L3_LIVING_WORLD_UI_PASS: 1920x1080 + 1366x768 + 980x800 folded + U2/U3 + U4>=360px + InlineErrorCard + SettingsSpread')
} finally {
  await instance.close()
}
