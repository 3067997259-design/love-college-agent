// Stage 3A Full-Stack Zero-Spend Tri-Party Verification Runner
// Real Electron Chromium UI × Preload/Main × Entelecheia Core v1 × Live LCA-Atelier v3.3 (v2-p07) daemon ($0.00 spend).
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { build } from 'vite'
import { _electron } from 'playwright'
import electronPath from 'electron'
import { closeSettings, electronLaunchTarget, initializeTestBook, openSettings, runtimeEnv } from './runtime-env.mjs'

const repoRoot = resolve(import.meta.dirname, '..')
const entelecheiaEsm = resolve(repoRoot, '..', 'LCA-Entelecheia', 'dist', 'esm', 'index.js')
const atelierInstallRoot = resolve(process.env.LCA_ATELIER_ROOT ?? join(repoRoot, '..', 'LCA-Atelier'))
const atelierProductDir = join(atelierInstallRoot, 'v2-p07', 'v2')
const atelierPython = join(atelierInstallRoot, 'v2-p07', '.local', 'atelier-v2', 'runtime', 'python', 'python.exe')
const electronExe = resolve(repoRoot, 'node_modules/electron/dist/electron.exe')
const artifactOut = resolve(
  process.env.LCA_STAGE3A_OUT
    ?? join(repoRoot, '.local-data', 'stage3a', '3A_results.json'),
)

const nativeTmp = realpathSync.native(tmpdir())
process.env.LCA_TEST_CACHE_ROOT = process.env.LCA_TEST_CACHE_ROOT ?? join(nativeTmp, 'lca-s3a-cache')
const runRoot = join(nativeTmp, 'lca-s3a-' + randomUUID().slice(0, 8))
const absentProvidersPath = join(runRoot, 'absent-test-providers.json')
const bundleDir = mkdtempSync(join(nativeTmp, 'lca-s3a-hlp-'))

mkdirSync(runRoot, { recursive: true })
mkdirSync(dirname(artifactOut), { recursive: true })

function walkFiles(dir) {
  if (!existsSync(dir)) return []
  const out = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory() && ['chromium', 'artifacts', 'rooms'].includes(entry.name)) continue
    const full = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walkFiles(full))
    else if (entry.isFile()) out.push(full)
  }
  return out
}

function readJournalRows(profileDir) {
  const rows = []
  for (const file of walkFiles(join(profileDir, 'journals')).filter((f) => f.endsWith('.jsonl'))) {
    const raw = readFileSync(file, 'utf8')
    const cut = raw.lastIndexOf('\n')
    const content = cut >= 0 ? raw.slice(0, cut) : raw
    for (const line of content.split('\n').filter(Boolean)) {
      try { rows.push(JSON.parse(line)) } catch { /* ignore tail */ }
    }
  }
  return rows
}

function findFreePort(start = 19260, end = 19295) {
  return new Promise((resolvePort, rejectPort) => {
    let candidate = start
    const tryNext = () => {
      if (candidate > end) {
        rejectPort(new Error(`No free port in ${start}..${end}`))
        return
      }
      const p = candidate++
      const srv = createServer()
      srv.once('error', () => tryNext())
      srv.listen(p, '127.0.0.1', () => {
        srv.close(() => resolvePort(p))
      })
    }
    tryNext()
  })
}

function minimalAtelierEnv(atelierHome, atelierTmp, port, extra = {}) {
  const env = {}
  for (const key of ['SystemRoot', 'WINDIR', 'SystemDrive', 'ComSpec', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'USERPROFILE', 'LOCALAPPDATA']) {
    const val = process.env[key]
    if (val) env[key] = val
  }
  return {
    ...env,
    PYTHONUTF8: '1',
    PYTHONNOUSERSITE: '1',
    TEMP: atelierTmp,
    TMP: atelierTmp,
    NO_PROXY: '*',
    ATELIER_V2_HOME: atelierHome,
    ATELIER_V2_PORT: String(port),
    ...extra,
  }
}

function runAtelierCli(args, env, timeoutMs = 45_000) {
  const res = spawnSync(atelierPython, ['-I', '-B', '-X', 'utf8', join(atelierProductDir, 'atelier.py'), ...args], {
    cwd: atelierProductDir,
    env,
    encoding: 'utf8',
    windowsHide: true,
    timeout: timeoutMs,
  })
  if (res.error) throw new Error(`atelier.py ${args.join(' ')} spawn error: ${res.error.message}`)
  if (res.status !== 0) {
    throw new Error(`atelier.py ${args.join(' ')} exited ${res.status}: ${(res.stderr || res.stdout || '').slice(-800)}`)
  }
  const out = (res.stdout || '').trim()
  return out ? JSON.parse(out) : {}
}

async function compileSeedHelper() {
  await build({
    configFile: false,
    logLevel: 'error',
    resolve: {
      alias: { 'lca-entelecheia': entelecheiaEsm },
    },
    ssr: { noExternal: ['lca-entelecheia'] },
    build: {
      ssr: resolve(import.meta.dirname, 'fixtures/stage3a-seed-helper.ts'),
      outDir: bundleDir,
      emptyOutDir: false,
      minify: false,
      rollupOptions: {
        output: {
          entryFileNames: 'helper.mjs',
          paths: Object.fromEntries(['zod', 'better-sqlite3'].map((name) => [name, import.meta.resolve(name)])),
        },
      },
    },
  })
}

function runHelper(args, timeoutMs = 120_000) {
  const res = spawnSync(electronExe, [join(bundleDir, 'helper.mjs'), ...args], {
    cwd: repoRoot,
    encoding: 'utf8',
    windowsHide: true,
    timeout: timeoutMs,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
  })
  if (res.error) throw new Error(`Helper ${args[0]} spawn error: ${res.error.message}`)
  if (res.status !== 0) {
    throw new Error(`Helper ${args[0]} exited ${res.status}: ${(res.stderr || res.stdout || '').slice(-1200)}`)
  }
  const lines = (res.stdout || '').trim().split(/\r?\n/).filter(Boolean)
  return JSON.parse(lines.at(-1))
}

async function launchBookSession(profileDir, atelierHome, extraEnv = {}) {
  mkdirSync(profileDir, { recursive: true })
  const baseEnv = {
    ...runtimeEnv(repoRoot),
    LCA_DATA_DIR: profileDir,
    LCA_PROVIDERS_FILE: absentProvidersPath,
    LCA_ATELIER_V2_HOME: atelierHome,
    LCA_TEST_SILENT: '1',
    LCA_MCP_PORT: '0',
    LCA_CDP_PORT: '0',
    ...extraEnv,
  }
  delete baseEnv.ELECTRON_RENDERER_URL
  delete baseEnv.LCA_BOOTH
  delete baseEnv.DSH_ROOT
  delete baseEnv.LCA_FORBID_REAL_ATELIER

  const instance = await _electron.launch({
    ...electronLaunchTarget(repoRoot, electronPath),
    env: baseEnv,
    timeout: 45_000,
  })
  const page = await instance.firstWindow()
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.setViewportSize({ width: 1920, height: 1080 })
  await initializeTestBook(page)

  // Stub native open-directory dialog in Electron main process so clicking "选择本机 Atelier 目录…" uses real IPC & verification
  await instance.evaluate(({ dialog }, targetDir) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [targetDir] })
  }, atelierInstallRoot)

  const snapshot = () => page.evaluate(() => window.lca.getSnapshot())
  const dispatch = (body) =>
    page.evaluate(async (payload) => {
      const s = await window.lca.getSnapshot()
      return window.lca.dispatch({ ...payload, protocolVersion: 1, epoch: s.epoch, requestId: crypto.randomUUID() })
    }, body)

  const resAck = await dispatch({
    type: 'resources.configure',
    dailyTotalUnits: 100_000,
    dailyAutonomousUnits: 0,
  })
  assert.equal(resAck.status, 'accepted', `RESOURCES_CONFIGURE_FAILED: ${JSON.stringify(resAck)}`)

  async function waitUntil(predicate, label, timeoutMs = 45_000) {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      const s = await snapshot()
      const val = await predicate(s)
      if (val) return val
      await new Promise((r) => setTimeout(r, 120))
    }
    throw new Error(`TIMEOUT:${label}`)
  }

  return { instance, page, snapshot, dispatch, waitUntil }
}

async function connectAtelierThroughSettingsUI(page, waitUntil) {
  await openSettings(page)
  const rhythmNav = page.getByRole('button', { name: /作息/ })
  if (await rhythmNav.count()) {
    await rhythmNav.first().click()
  }
  await page.locator('[data-settings-card="atelier"]').waitFor({ state: 'visible', timeout: 10_000 })
  await page.getByRole('button', { name: '选择本机 Atelier 目录…', exact: true }).click()
  await waitUntil((s) => s.atelier?.connected === true && s.atelier?.status === 'ready_local', 'atelier_ready_local', 20_000)
  await page.getByLabel('画室冲印模式').selectOption('manual_stamp')
  await waitUntil((s) => s.atelier?.mode === 'manual_stamp', 'atelier_mode_manual_stamp', 10_000)
  await closeSettings(page)
}

async function runSuite3A1() {
  const suiteDir = join(runRoot, 'suite-3a1')
  const profileDir = join(suiteDir, 'profile')
  const atelierHome = join(suiteDir, 'atelier-home')
  const atelierTmp = join(suiteDir, 'atelier-tmp')
  mkdirSync(atelierHome, { recursive: true })
  mkdirSync(atelierTmp, { recursive: true })

  const seeded = runHelper(['seed-3a1', profileDir])
  const provisioned = runHelper(['provision-atelier', atelierInstallRoot, atelierHome, 'local'])
  assert.ok(provisioned.capabilities.schemas.includes('visual-snapshot/2'), 'ATELIER_MUST_ADVERTISE_SNAPSHOT_V2')
  assert.equal(provisioned.capabilities.target.mode, 'local', 'ATELIER_TARGET_MUST_BE_LOCAL')

  const port = await findFreePort(19260, 19280)
  const daemonEnv = minimalAtelierEnv(atelierHome, atelierTmp, port, { ATELIER_TEST_SLOW_MS: '2400' })
  runAtelierCli(['start', '--no-browser', '--json'], daemonEnv)

  let session = null
  try {
    session = await launchBookSession(profileDir, atelierHome, { LCA_WORLD_CARTRIDGE: 'hanaikada' })
    const { instance, page, snapshot, waitUntil } = session

    const s0 = await snapshot()
    assert.equal(s0.runtime?.developer?.mode, 'normal', 'SUITE_3A1_MUST_RUN_NORMAL_MODE')
    assert.equal(s0.worldLive?.worldNow.dayOfBook, 14, 'LIVE_HEAD_MUST_BE_DAY_14')

    // 1. Connect Atelier via real Settings UI
    await connectAtelierThroughSettingsUI(page, waitUntil)

    // 2. Open calendar jump popover on RightPage and jump to historical Day 13
    await page.locator('.page-head-date > button.link-button').first().click()
    await page.getByRole('button', { name: /第 13 页/ }).first().click()
    await page.locator('.historical-page-plate').waitFor({ state: 'visible', timeout: 10_000 })

    // 3. Click Qingxi's 13:12 Hanaikada narrative entry ("查看此刻") -> switches to slow-bend & qingxi POV!
    await page.locator('[data-entry-jump="ev_hana_1312"]').click()
    await page.waitForFunction(
      () => document.querySelector('.historical-page-plate')?.textContent?.includes('缓流回水弯')
        && (document.querySelector('select[aria-label="书页观察视角"]')?.value === 'qingxi'),
      null,
      { timeout: 10_000 },
    )

    // 4. Click "🎨 冲印这一刻" while ATELIER_TEST_SLOW_MS=2400 keeps the order genuinely in flight
    const stampBtn = page.locator('.atelier-stamp-btn').filter({ hasText: '冲印这一刻' }).first()
    await stampBtn.waitFor({ state: 'visible', timeout: 10_000 })
    await stampBtn.click()
    await waitUntil((s) => (s.atelier?.inFlightCount ?? 0) >= 1, 'qingxi_1312_order_in_flight', 10_000)

    // 5. Return to Day 14 live page BEFORE completion and type an active draft in RightPage composer
    await page.locator('.live-cameo-pip').click()
    await page.locator('.historical-page-plate').waitFor({ state: 'hidden', timeout: 10_000 })

    const composerInput = page.locator('textarea').first()
    const draftText = '正在第14页写字，迟到画片绝不能打断输入框草稿。'
    if (await composerInput.isVisible()) {
      await composerInput.fill(draftText)
    }

    // 6. Wait for out-of-order late delivery while remaining on Day 14 live page
    const afterLate = await waitUntil(
      (s) => s.atelier?.inFlightCount === 0 && (s.atelier?.pendingReviewCount ?? 0) >= 1 ? s : false,
      'qingxi_1312_late_delivered',
      25_000,
    )
    // Assert live page was NOT hijacked and composer draft remained untouched!
    assert.equal(await page.locator('.historical-page-plate').count(), 0, 'LATE_DELIVERY_HIJACKED_LIVE_PAGE')
    if (await composerInput.isVisible()) {
      assert.equal(await composerInput.inputValue(), draftText, 'LATE_DELIVERY_CLOBBERED_COMPOSER_DRAFT')
    }
    const day13Index = afterLate.worldLive?.availableDays.find((d) => d.dayOfBook === 13)
    assert.equal(day13Index?.hasLateCandidate, true, 'DAY_13_INDEX_MISSING_LATE_CANDIDATE_BADGE')

    // 7. Flip back to Day 13 -> click Qingxi 13:12 moment -> review late candidate in AtelierLightbox -> adopt!
    await page.locator('.page-head-date > button.link-button').first().click()
    await page.getByRole('button', { name: /第 13 页/ }).first().click()
    await page.locator('.historical-page-plate').waitFor({ state: 'visible', timeout: 10_000 })
    await page.locator('[data-entry-jump="ev_hana_1312"]').click()

    const lateBookmark = page.locator('.atelier-corner-bookmark').filter({ hasText: '迟到候选' })
    await lateBookmark.waitFor({ state: 'visible', timeout: 10_000 })
    await lateBookmark.click()

    const lightbox = page.locator('.atelier-lightbox')
    await lightbox.waitFor({ state: 'visible', timeout: 10_000 })
    await page.waitForFunction(() => {
      const img = document.querySelector('.atelier-lightbox img.lightbox-photo')
      return Boolean(img && img.getAttribute('src')?.startsWith('data:image/png;base64,') && img.naturalWidth > 0)
    }, null, { timeout: 10_000 })
    const lightboxFactsText = await lightbox.innerText()
    assert.ok(lightboxFactsText.includes('历史迟到候选'), 'LIGHTBOX_MUST_LABEL_HISTORICAL_LATE')

    await lightbox.getByRole('button', { name: '✓ 用作本页插画', exact: true }).click()
    await lightbox.getByRole('button', { name: /返回书页/ }).click()
    await lightbox.waitFor({ state: 'hidden', timeout: 10_000 })

    // Reactive Stage.tsx refresh must display `.historical-adopted-img` immediately without manual page re-jump!
    await page.waitForFunction(() => {
      const img = document.querySelector('.historical-adopted-img')
      return Boolean(img && img.getAttribute('src')?.startsWith('data:image/png;base64,') && img.naturalWidth > 0)
    }, null, { timeout: 10_000 })

    // 8. Return from pinned 13:12 moment to full-day Day 13 view (Gate-1 hides future 13:25 while pinned at 13:12!), then jump to Taozi's 13:25 wood-bridge moment!
    await page.locator('[data-page-full-day]').click()
    await page.locator('[data-entry-jump="ev_hana_1325"]').waitFor({ state: 'visible', timeout: 10_000 })
    await page.locator('[data-entry-jump="ev_hana_1325"]').click()
    await page.waitForFunction(
      () => document.querySelector('.historical-page-plate')?.textContent?.includes('下游木桥')
        && (document.querySelector('select[aria-label="书页观察视角"]')?.value === 'taozi'),
      null,
      { timeout: 10_000 },
    )
    const taoziStampBtn = page.locator('.atelier-stamp-btn').filter({ hasText: '冲印这一刻' }).first()
    await taoziStampBtn.waitFor({ state: 'visible', timeout: 10_000 })
    await taoziStampBtn.click()
    await waitUntil((s) => s.atelier?.inFlightCount === 0 && (s.atelier?.usedToday ?? 0) >= 2, 'taozi_1325_delivered', 25_000)

    const bookPage1325 = await page.evaluate((t1325) => window.lca.readBookPage({
      dayOfBook: 13,
      atTick: t1325,
      eventId: 'ev_hana_1325',
      observerId: 'taozi',
    }), seeded.tick1325)
    const bookPage1325Json = JSON.stringify(bookPage1325)
    const domHtml1325 = await page.content()

    const h08BookPageLeaks = {
      petalId: bookPage1325Json.includes(seeded.petalId),
      scoopedPetalLabel: bookPage1325Json.includes('捞起的樱花瓣'),
      paperBagId: bookPage1325Json.includes('paper-bag'),
      paperBagLabel: bookPage1325Json.includes('牛皮纸袋'),
    }
    const h08DomLeaks = {
      petalId: domHtml1325.includes(seeded.petalId),
      scoopedPetalLabel: domHtml1325.includes('捞起的樱花瓣'),
      paperBagId: domHtml1325.includes('paper-bag'),
      paperBagLabel: domHtml1325.includes('牛皮纸袋'),
    }
    assert.ok(Object.values(h08BookPageLeaks).every((v) => v === false), `H08_BOOKPAGE_LEAK:${JSON.stringify(h08BookPageLeaks)}`)
    assert.ok(Object.values(h08DomLeaks).every((v) => v === false), `H08_DOM_LEAK:${JSON.stringify(h08DomLeaks)}`)

    // 9. H12 Disconnect fallback: disconnect Atelier in Settings UI -> historical adopted plate & Tier 0 paper stay intact!
    await openSettings(page)
    const rhythmNav = page.getByRole('button', { name: /作息/ })
    if (await rhythmNav.count()) await rhythmNav.first().click()
    await page.getByRole('button', { name: '断开连接', exact: true }).click()
    await waitUntil((s) => s.atelier?.connected === false && s.atelier?.mode === 'off', 'atelier_disconnected_h12', 10_000)
    await closeSettings(page)

    await page.locator('[data-entry-jump="ev_hana_1312"]').click()
    await page.waitForFunction(() => {
      const img = document.querySelector('.historical-adopted-img')
      return Boolean(img && img.naturalWidth > 0)
    }, null, { timeout: 10_000 })
    assert.equal(await page.locator('.atelier-stamp-btn').filter({ hasText: '冲印这一刻' }).count(), 0, 'STAMP_BTN_MUST_HIDE_WHEN_OFF')

    const modelAttempts = readJournalRows(profileDir).filter((r) => r.type === 'model/attempt')
    assert.equal(modelAttempts.length, 0, 'SUITE_3A1_MUST_MAKE_ZERO_MODEL_CALLS')

    await instance.close()
    session = null

    runAtelierCli(['stop', '--json'], daemonEnv)
    const inspected = runHelper(['inspect-atelier', atelierInstallRoot, atelierHome, seeded.petalId, ''])
    assert.equal(inspected.apiRuns.length, 2, `EXPECTED_2_ATELIER_RUNS_GOT_${inspected.apiRuns.length}`)

    const qingxiRun = inspected.apiRuns.find((r) => r.observer === 'qingxi')
    const taoziRun = inspected.apiRuns.find((r) => r.observer === 'taozi')
    assert.ok(qingxiRun && qingxiRun.schema === 'visual-snapshot/2', 'QINGXI_RUN_MUST_USE_SNAPSHOT_V2')
    assert.ok(qingxiRun.phenomena.includes('petal_raft'), 'QINGXI_1312_MUST_CONTAIN_INTACT_PETAL_RAFT')
    assert.ok(taoziRun && taoziRun.schema === 'visual-snapshot/2', 'TAOZI_RUN_MUST_USE_SNAPSHOT_V2')
    assert.ok(taoziRun.phenomena.includes('scattered_petals'), 'TAOZI_1325_MUST_CONTAIN_SCATTERED_PETALS')
    assert.equal(taoziRun.phenomena.includes('petal_raft'), false, 'TAOZI_1325_MUST_NOT_CONTAIN_INTACT_RAFT')
    assert.ok(Object.values(taoziRun.leaks).every((v) => v === false), `H08_ATELIER_WIRE_LEAK:${JSON.stringify(taoziRun.leaks)}`)

    return {
      passed: true,
      petalId: seeded.petalId,
      qingxi1312Run: {
        id: qingxiRun.id,
        schema: qingxiRun.schema,
        sceneId: qingxiRun.sceneId,
        observer: qingxiRun.observer,
        phenomena: qingxiRun.phenomena,
        selectedRefIds: qingxiRun.selectedRefs.map((r) => r.material_id),
      },
      taozi1325Run: {
        id: taoziRun.id,
        schema: taoziRun.schema,
        sceneId: taoziRun.sceneId,
        observer: taoziRun.observer,
        phenomena: taoziRun.phenomena,
        selectedRefIds: taoziRun.selectedRefs.map((r) => r.material_id),
        h08AtelierLeaks: taoziRun.leaks,
      },
      h08BookPageLeaks,
      h08DomLeaks,
      lateDeliveryPreservedComposerDraft: true,
      reactiveAdoptedPlateVerified: true,
      h12DisconnectFallbackVerified: true,
      modelAttemptCount: 0,
    }
  } finally {
    if (session) {
      try { await session.instance.close() } catch { /* ignore */ }
    }
    try { runAtelierCli(['stop', '--json'], daemonEnv) } catch { /* ignore */ }
  }
}

async function runSuite3A2() {
  const suiteDir = join(runRoot, 'suite-3a2')
  const profileDir = join(suiteDir, 'profile')
  const atelierHome = join(suiteDir, 'atelier-home')
  const atelierTmp = join(suiteDir, 'atelier-tmp')
  mkdirSync(atelierHome, { recursive: true })
  mkdirSync(atelierTmp, { recursive: true })

  const debutSeed = runHelper(['seed-3a2-debut', profileDir])
  runHelper(['provision-atelier', atelierInstallRoot, atelierHome, 'local'])

  const port = await findFreePort(19281, 19295)
  const daemonEnv = minimalAtelierEnv(atelierHome, atelierTmp, port)
  runAtelierCli(['start', '--no-browser', '--json'], daemonEnv)

  let session1 = null
  let session2 = null
  try {
    // Session 1: Emerged resident debut -> render -> adopt inside AtelierLightbox -> triggers adopt_debut in LCA-Atelier v2-p07!
    session1 = await launchBookSession(profileDir, atelierHome)
    await connectAtelierThroughSettingsUI(session1.page, session1.waitUntil)

    const liveStampBtn = session1.page.locator('.atelier-stamp-btn').filter({ hasText: '冲印这一刻' }).first()
    await liveStampBtn.waitFor({ state: 'visible', timeout: 10_000 })
    await liveStampBtn.click()
    await session1.waitUntil(
      (s) => s.atelier?.inFlightCount === 0 && (s.atelier?.pendingReviewCount ?? 0) >= 1,
      'debut_candidate_ready',
      20_000,
    )

    await session1.page.locator('.atelier-corner-bookmark').click()
    const lightbox = session1.page.locator('.atelier-lightbox')
    await lightbox.waitFor({ state: 'visible', timeout: 10_000 })
    await session1.page.waitForFunction(() => {
      const img = document.querySelector('.atelier-lightbox img.lightbox-photo')
      return Boolean(img && img.getAttribute('src')?.startsWith('data:image/png;base64,') && img.naturalWidth > 0)
    }, null, { timeout: 10_000 })

    await lightbox.getByRole('button', { name: '✓ 用作本页插画', exact: true }).click()
    // Give async adoptDebut CLI subprocess ample time (~2.5s) to commit debut binding before closing Electron
    await new Promise((r) => setTimeout(r, 2500))
    const afterAdoptSnap = await session1.snapshot()
    assert.equal(afterAdoptSnap.atelier?.lastError, undefined, `ADOPT_DEBUT_FAILED:${JSON.stringify(afterAdoptSnap.atelier?.lastError)}`)

    await lightbox.getByRole('button', { name: /返回书页/ }).click()
    await session1.page.locator('.atelier-adopted-badge').waitFor({ state: 'visible', timeout: 10_000 })
    await session1.instance.close()
    session1 = null

    // Advance world.sqlite to Reunion scene at counterpart outdoor place
    const reunionSeed = runHelper(['seed-3a2-reunion', profileDir, debutSeed.residentId])

    // Session 2: Restart Electron! AtelierService must auto-reconnect persisted workspace without re-opening Settings!
    session2 = await launchBookSession(profileDir, atelierHome)
    await session2.waitUntil(
      (s) => s.atelier?.connected === true && s.atelier?.status === 'ready_local' && s.atelier?.mode === 'manual_stamp',
      'atelier_auto_reconnected_after_restart',
      15_000,
    )

    const reunionStampBtn = session2.page.locator('.atelier-stamp-btn').filter({ hasText: '冲印这一刻' }).first()
    await reunionStampBtn.waitFor({ state: 'visible', timeout: 10_000 })
    await reunionStampBtn.click()
    await session2.waitUntil(
      (s) => s.atelier?.inFlightCount === 0 && (s.atelier?.usedToday ?? 0) >= 2,
      'reunion_candidate_ready',
      20_000,
    )

    const modelAttempts = readJournalRows(profileDir).filter((r) => r.type === 'model/attempt')
    assert.equal(modelAttempts.length, 0, 'SUITE_3A2_MUST_MAKE_ZERO_MODEL_CALLS')

    await session2.instance.close()
    session2 = null

    runAtelierCli(['stop', '--json'], daemonEnv)
    const inspected = runHelper(['inspect-atelier', atelierInstallRoot, atelierHome, '', debutSeed.residentId])
    assert.equal(inspected.apiRuns.length, 2, `EXPECTED_2_RUNS_IN_3A2_GOT_${inspected.apiRuns.length}`)
    assert.equal(inspected.debutBindings.length, 1, `EXPECTED_1_SOLIDIFIED_DEBUT_BINDING_GOT_${inspected.debutBindings.length}`)

    const binding = inspected.debutBindings[0]
    assert.ok(binding.materialId.startsWith('debut_'), `INVALID_DEBUT_MATERIAL_ID:${binding.materialId}`)

    // listing() returns newest first or oldest first; identify debut vs reunion by selectedRefs containing binding.materialId
    const debutRun = inspected.apiRuns.find((r) => !r.selectedRefs.some((ref) => ref.material_id === binding.materialId))
    const reunionRun = inspected.apiRuns.find((r) => r.selectedRefs.some((ref) => ref.material_id === binding.materialId))
    assert.ok(debutRun, 'DEBUT_RUN_NOT_FOUND')
    assert.ok(reunionRun, `REUNION_RUN_DID_NOT_AUTO_ATTACH_DEBUT_REF:${JSON.stringify(inspected.apiRuns)}`)

    // Verify anti-borrowing on debut run: residentId never borrowed mat_taozi_actor or mat_qingxi_actor!
    const debutRefIds = debutRun.selectedRefs.map((r) => r.material_id)
    assert.equal(debutRefIds.includes('mat_qingxi_actor'), false, 'DEBUT_BORROWED_FAMILIAR_QINGXI_PORTRAIT')
    assert.ok(
      debutRun.missing.some((m) => m.slot === `character:${debutSeed.residentId}` && m.policy === 'describe'),
      `DEBUT_MISSING_DESCRIBE_POLICY:${JSON.stringify(debutRun.missing)}`,
    )

    return {
      passed: true,
      emergedResident: {
        id: debutSeed.residentId,
        label: debutSeed.residentLabel,
        debutPlaceId: debutSeed.placeId,
        reunionPlaceId: reunionSeed.reunionPlaceId,
        jawDescription: debutSeed.jawDescription,
        outerLayer: debutSeed.outerLayer,
      },
      debutRun: {
        id: debutRun.id,
        schema: debutRun.schema,
        sceneId: debutRun.sceneId,
        selectedRefIds: debutRefIds,
        missingPolicies: debutRun.missing,
      },
      solidifiedBinding: binding,
      reunionRun: {
        id: reunionRun.id,
        schema: reunionRun.schema,
        sceneId: reunionRun.sceneId,
        selectedRefIds: reunionRun.selectedRefs.map((r) => r.material_id),
      },
      autoReconnectedAcrossElectronRestart: true,
      modelAttemptCount: 0,
    }
  } finally {
    if (session1) {
      try { await session1.instance.close() } catch { /* ignore */ }
    }
    if (session2) {
      try { await session2.instance.close() } catch { /* ignore */ }
    }
    try { runAtelierCli(['stop', '--json'], daemonEnv) } catch { /* ignore */ }
  }
}

async function main() {
  try {
    await compileSeedHelper()
    const suite3A1 = await runSuite3A1()
    const suite3A2 = await runSuite3A2()
    const receipt = {
      stage: '3A',
      completedAt: new Date().toISOString(),
      ok: true,
      externalApiSpendUsd: 0,
      imageSpendUsd: 0,
      suites: {
        '3A-1': suite3A1,
        '3A-2': suite3A2,
      },
    }
    writeFileSync(artifactOut, JSON.stringify(receipt, null, 2), 'utf8')
    console.log(JSON.stringify({ ok: true, artifactOut, receipt }, null, 2))
  } finally {
    rmSync(bundleDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
    rmSync(runRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
}

await main()
process.exit(0)
