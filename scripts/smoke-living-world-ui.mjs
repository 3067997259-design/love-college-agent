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

  // 4. U2 Real UI custom paper upward channel switcher & 5-tuple channel draft isolation
  const textbox = page.getByRole('textbox')
  await textbox.fill('桃子私聊草稿-L3-隔离检验')
  assert.equal(await page.locator('select.composer-channel-select').count(), 0, 'Must not render unstyled native OS <select> for composer channel')
  const chTrigger = page.locator('.composer-channel-trigger')
  await chTrigger.waitFor({ state: 'visible', timeout: 8_000 })
  await chTrigger.click()
  const chMenu = page.locator('.composer-channel-menu[role="listbox"]')
  await chMenu.waitFor({ state: 'visible', timeout: 8_000 })
  await chMenu.locator('[role="option"]', { hasText: '房间见闻' }).click()
  await page.waitForFunction(() => {
    const el = document.querySelector('textarea')
    return el && el.value === ''
  }, null, { timeout: 8_000 })
  await textbox.fill('房间公开频道草稿-L3')

  // 4b. Production Day-1 Chronicle invariant: ZERO pre-exposed residents & ZERO pre-unlocked terminal borrowing!
  const prematureSeatAck = await page.evaluate(async () => {
    const snap = await window.lca.getSnapshot()
    return {
      residentsCount: snap.worldLive?.chronicle.residents.length ?? -1,
      ack: await window.lca.dispatch({
        protocolVersion: 1,
        epoch: snap.epoch,
        requestId: crypto.randomUUID(),
        type: 'world.seat.select',
        seatActorId: 'linwan',
      }),
    }
  })
  assert.equal(prematureSeatAck.residentsCount, 0, 'Fresh production book must NOT pre-display un-met residents')
  assert.equal(prematureSeatAck.ack.status, 'rejected', 'Fresh production book must reject un-met resident terminal borrow')
  assert.equal(prematureSeatAck.ack.error?.code, 'permission-denied')

  // Verify ScheduleChronicle -> 风物纪事 DOM shows empty state and zero .person-dossier cards
  await page.locator('.bookmark', { hasText: '日程' }).click()
  await page.getByRole('tab', { name: '风物纪事' }).click()
  assert.equal(await page.locator('.person-dossier').count(), 0, 'Production Day-1 风物纪事 must render zero pre-seeded person cards')
  await page.locator('.bookmark', { hasText: /^对话/ }).click()

  // Switch back to private channel via custom upward popover -> exact original draft restored!
  await chTrigger.click()
  await chMenu.waitFor({ state: 'visible', timeout: 8_000 })
  await chMenu.locator('[role="option"]', { hasText: '桌前私聊' }).click()
  await page.waitForFunction(() => {
    const el = document.querySelector('textarea')
    return el && el.value === '桃子私聊草稿-L3-隔离检验'
  }, null, { timeout: 8_000 })

  // 5. Pre-send recipient confirmation guard + Cherry Studio InlineErrorCard preserves unsent draft on unconfigured send
  await page.getByRole('button', { name: '确认收件人', exact: true }).click()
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
} finally {
  await instance.close()
}

// 9. Opt-in Engineering Demo seed (`LCA_WORLD_DEMO_SEED=1`): verify U3 borrowed-seat stream isolation & host tray hiding
const demoData = join(root, '.local-data', `living-world-ui-demo-${randomUUID()}`)
const demoInstance = await _electron.launch({
  executablePath: electronPath,
  args: [root],
  env: {
    ...runtimeEnv(root),
    LCA_TEST_SILENT: '1',
    LCA_DATA_DIR: demoData,
    LCA_PROVIDERS_FILE: join(demoData, 'absent-test-providers.json'),
    LCA_WORLD_DEMO_SEED: '1',
  },
  timeout: 30_000,
})
try {
  const demoPage = await demoInstance.firstWindow()
  await initializeTestBook(demoPage)
  await demoPage.locator('[data-mode][data-pose][data-location]').waitFor({ timeout: 15_000 })
  const demoTextbox = demoPage.getByRole('textbox')
  await demoTextbox.fill('宿主私聊草稿-Demo')
  await demoPage.locator('.host-tray-btn').waitFor({ state: 'visible', timeout: 8_000 })

  const borrowed = await demoPage.evaluate(async () => {
    const snap = await window.lca.getSnapshot()
    await window.lca.dispatch({
      protocolVersion: 1,
      epoch: snap.epoch,
      requestId: crypto.randomUUID(),
      type: 'world.seat.select',
      seatActorId: 'linwan',
    })
    return (await window.lca.getSnapshot()).worldLive?.terminalSeat
  })
  assert.equal(borrowed?.seatActorId, 'linwan')
  assert.equal(borrowed?.canUseProjectWorkspace, false)
  assert.equal(await demoPage.locator('.host-tray-btn').count(), 0, 'Host reality tray must hide on borrowed seat')
  await demoPage.locator('.borrowed-empty-note').waitFor({ state: 'visible', timeout: 8_000 })

  await demoTextbox.fill('你好，今天海风大吗？')
  await demoPage.getByRole('button', { name: '发送', exact: true }).click()
  await demoPage.locator('.resident-isolated-msg[data-resident-role="resident"]').waitFor({ state: 'visible', timeout: 8_000 })
  assert.equal(await demoPage.locator('.resident-isolated-msg').count(), 2)

  await demoPage.evaluate(async () => {
    const snap = await window.lca.getSnapshot()
    await window.lca.dispatch({
      protocolVersion: 1,
      epoch: snap.epoch,
      requestId: crypto.randomUUID(),
      type: 'world.seat.return_host',
    })
  })
  await demoPage.waitForFunction(() => {
    const el = document.querySelector('textarea')
    return el && el.value === '宿主私聊草稿-Demo'
  }, null, { timeout: 8_000 })
  assert.equal(await demoPage.locator('.resident-isolated-msg').count(), 0)
  await demoPage.locator('.host-tray-btn').waitFor({ state: 'visible', timeout: 8_000 })
  console.log('L3_LIVING_WORLD_UI_PASS: 1920x1080 + 1366x768 + 980x800 folded + PaperChannelPicker + EpistemicChronicle + U2/U3 + U4>=360px + InlineErrorCard + SettingsSpread')
} finally {
  await demoInstance.close()
}
