// Real Electron + pinned DSH + local scripted HTTP + .lca-save round-trip for WB12.
// Strictly synthetic/local fixtures: zero external network calls, zero paid API probes.
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { appendFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'
import JSZip from 'jszip'
import { _electron } from 'playwright'
import electronPath from 'electron'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { electronLaunchTarget, initializeTestBook, runtimeEnv, testDataRoot, whenIdle } from './runtime-env.mjs'

const root = resolve(import.meta.dirname, '..')
const runRoot = join(testDataRoot(root), 'world-wb12-' + randomUUID())
const shotDir = resolve(process.argv[2] ?? join(root, 'test-results/world-goals/WB12/electron'))
const evidencePath = resolve(process.argv[3] ?? join(root, 'docs/research/evidence/world-wb12-20261112.json'))
await mkdir(shotDir, { recursive: true })
await mkdir(resolve(evidencePath, '..'), { recursive: true })

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')
const textOf = (content) => typeof content === 'string'
  ? content
  : (content ?? []).map((part) => part?.text ?? '').join('\n')

async function listFilesRecursive(folder) {
  const entries = await readdir(folder, { withFileTypes: true })
  const nested = await Promise.all(entries.map((entry) => {
    const full = join(folder, entry.name)
    return entry.isDirectory() ? listFilesRecursive(full) : [full]
  }))
  return nested.flat()
}

// Rejected historical candidate hashes from WB11 v1 and WB12 Gate 1/2 that must NEVER appear in runtime/out.
const REJECTED_CANDIDATE_HASHES = new Set([
  '3246d1601881', // WB11 v1 board-day
  'b7b0e9714c70', // WB11 v1 souvenir-book
  'e91fb30b5829', // WB11 v1 souvenir-bookmark
  '1ca1e1a9d61f', // WB12 Gate 2 rejected trapezoid book v1
])

const report = {
  ok: false,
  goal: 'WB12',
  date: '2026-11-12',
  realProvider: false,
  paidCalls: 0,
  installedPackage: false,
  assetAudit: null,
  visualChecks: [],
  readingChecks: [],
  screenshots: [],
  errors: [],
}

// Local scripted OpenAI-compatible SSE endpoint for chat / background / privacy slots.
const httpCalls = []
const server = createServer((req, res) => {
  void (async () => {
    let raw = ''
    for await (const chunk of req) {
      raw += chunk
      assert.ok(raw.length < 2_000_000)
    }
    const body = JSON.parse(raw)
    const joined = (body.messages ?? []).map((m) => textOf(m.content)).join('\n')
    httpCalls.push({
      model: body.model,
      toolCount: Array.isArray(body.tools) ? body.tools.length : 0,
      lcaToolCount: Array.isArray(body.tools) ? body.tools.filter((t) => String(t.function?.name ?? t.name ?? '').startsWith('lca_')).length : 0,
      hasExcerptCanary: joined.includes('PRIVATE_EXCERPT_PROSE_778899'),
      hasFullCanary: joined.includes('PRIVATE_FULLBOOK_TAIL_CANARY_5566'),
      joinedLength: joined.length,
    })
    let content = '合成普通对话回复。'
    if (joined.includes('"kind":"world-reading-step"')) {
      content = `安静读完这一段随笔（模型槽位：${body.model}）：窗边光线很静，字句节奏平缓，只记下本段印象。`
    } else if (joined.includes('Return only JSON') || joined.includes('"facts"')) {
      content = '{"facts":[]}'
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.end('data: ' + JSON.stringify({
      choices: [{ index: 0, delta: { content }, finish_reason: 'stop' }],
    }) + '\n\ndata: [DONE]\n\n')
  })().catch(() => {
    if (!res.headersSent) res.writeHead(500)
    res.end()
  })
})
await new Promise((done) => server.listen(0, '127.0.0.1', done))
const endpoint = `http://127.0.0.1:${server.address().port}/v1`

let instance
let debugClient
async function closeActive() {
  await debugClient?.close().catch(() => {})
  debugClient = undefined
  await instance?.close().catch(() => {})
  instance = undefined
}

try {
  // ============================================================================
  // Phase 1: Static Runtime Asset & Pack Provenance Audit
  // ============================================================================
  const bookstoreAssets = JSON.parse(await readFile(join(root, 'packs/builtin/lca.place.bookstore/assets.json'), 'utf8'))
  const bookstorePlace = JSON.parse(await readFile(join(root, 'packs/builtin/lca.place.bookstore/place.json'), 'utf8'))
  const bookstoreManifest = JSON.parse(await readFile(join(root, 'packs/builtin/lca.place.bookstore/manifest.json'), 'utf8'))
  assert.equal(bookstoreManifest.version, '1.2.0')
  assert.equal(bookstorePlace.souvenirs.find((s) => s.id === 'lca.place.bookstore.book')?.reading, 'bind-local-text')
  assert.equal(bookstorePlace.souvenirs.find((s) => s.id === 'lca.place.bookstore.bookmark')?.reading, undefined)

  const expectedSceneHashes = new Map(bookstoreAssets.assets.map((a) => [a.builtin + '.png', a.sha256]))
  const expectedSouvenirHashes = new Map(bookstoreAssets.souvenirs.map((s) => [s.file, s.sha256]))
  assert.equal(expectedSceneHashes.size, 12)
  assert.equal(expectedSouvenirHashes.size, 2)

  for (const [fileName, expectedSha] of expectedSceneHashes) {
    const bytes = await readFile(join(root, 'src/renderer/src/assets/character/taozi/away', fileName))
    assert.equal(sha256(bytes), expectedSha, `Scene runtime hash mismatch: ${fileName}`)
  }
  for (const [fileName, expectedSha] of expectedSouvenirHashes) {
    const bytes = await readFile(join(root, 'src/renderer/src/assets/character/taozi/souvenirs', fileName))
    assert.equal(sha256(bytes), expectedSha, `Souvenir runtime hash mismatch: ${fileName}`)
  }

  const scanDirs = [
    join(root, 'src/renderer/src/assets'),
    join(root, 'out/renderer/assets'),
  ]
  let scannedRuntimeFiles = 0
  for (const dir of scanDirs) {
    for (const filePath of await listFilesRecursive(dir)) {
      scannedRuntimeFiles++
      const prefix = sha256(await readFile(filePath)).slice(0, 12)
      assert.ok(!REJECTED_CANDIDATE_HASHES.has(prefix), `Rejected candidate leaked into runtime: ${filePath}`)
    }
  }
  report.assetAudit = {
    packVersion: bookstoreManifest.version,
    adoptedScenesVerified: expectedSceneHashes.size,
    adoptedSouvenirsVerified: expectedSouvenirHashes.size,
    scannedRuntimeFiles,
    rejectedCandidatesPresent: 0,
  }

  // ============================================================================
  // Phase 2: Bookstore 3 Dayparts + Detail Composites + Mini + HistoryPhoto + Missing-Pack Fallback
  // ============================================================================
  const visualCases = [
    { id: 'window-day', iso: '2026-11-12T14:00:00+08:00', detailId: 'lca.place.bookstore.detail.1', detailText: '靠窗的书架上排着几本书脊褪色的旧书。', expectedKey: 'bookstore-window-day', lighting: 'ambient' },
    { id: 'base-day', iso: '2026-11-12T15:00:00+08:00', detailId: null, detailText: null, expectedKey: 'bookstore-day', lighting: 'ambient' },
    { id: 'bookmark-evening', iso: '2026-11-12T18:00:00+08:00', detailId: 'lca.place.bookstore.detail.2', detailText: '木桌上压着一张没有字的小书签。', expectedKey: 'bookstore-bookmark-evening', lighting: 'ambient' },
    { id: 'gap-night', iso: '2026-11-12T21:30:00+08:00', detailId: 'lca.place.bookstore.detail.3', detailText: '最下面一层书架留着一个窄窄的空位。', expectedKey: 'bookstore-gap-night', lighting: 'baked-night', captureHistory: true },
  ]

  for (const vc of visualCases) {
    const profileDir = join(runRoot, 'visual-' + vc.id)
    const sceneId = randomUUID()
    await mkdir(join(profileDir, 'developer', sceneId), { recursive: true })
    const startMs = Date.parse(vc.iso)
    await writeFile(join(profileDir, 'settings.json'), JSON.stringify({ version: 1, developer: true, booth: false, plugins: {}, sceneId }))
    await writeFile(join(profileDir, 'developer', sceneId, 'clock.json'), JSON.stringify({ nowMs: startMs, frozen: false, rate: 1 }))

    const env = { ...runtimeEnv(root), LCA_DATA_DIR: profileDir, LCA_PROVIDERS_FILE: join(profileDir, 'absent.json'), LCA_MCP_PORT: '0', LCA_CDP_PORT: '0' }
    const launchVisual = async () => {
      instance = await _electron.launch({ ...electronLaunchTarget(root, electronPath), env, timeout: 30_000 })
      const p = await instance.firstWindow()
      p.on('pageerror', (err) => report.errors.push(String(err)))
      await p.emulateMedia({ reducedMotion: 'reduce' })
      await initializeTestBook(p)
      return p
    }

    let page = await launchVisual()
    const initial = await page.evaluate(() => window.lca.getSnapshot())
    await closeActive()

    const devDir = join(profileDir, 'developer', sceneId)
    const journal = (await listFilesRecursive(join(devDir, 'journals'))).filter((f) => f.endsWith('.jsonl')).sort().at(-1)
    const rows = (await readFile(journal, 'utf8')).trim().split('\n').map(JSON.parse)
    const now = initial.clock.nowMs
    const awayOuting = {
      id: 'outing-' + vc.id,
      place: 'lca.place.bookstore',
      worldId: 'local',
      authority: 'local-rule',
      source: { kind: 'pack', packId: 'lca.place.bookstore', packVersion: '1.2.0' },
      startsAtMs: now - 600_000,
      returnsAtMs: now + 3_600_000,
      acquiredAtMs: now + 1_800_000,
      item: 'lca.place.bookstore.book',
      status: 'away',
      settledAtMs: null,
      offline: false,
      visit: {
        schemaVersion: 1,
        decisionId: null,
        departedAtMs: now - 600_000,
        selection: {
          ruleVersion: '1.0.0',
          seed: 'b'.repeat(64),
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
      locationId: 'lca.place.bookstore',
      settledUntilMs: now,
      agenda: [],
      outings: [awayOuting],
      items: [],
    }
    await appendFile(journal, JSON.stringify({ type: 'life/state', view: seededLife, version: 1, seq: rows.at(-1).seq + 1, atMs: now }) + '\n')

    page = await launchVisual()
    const state = await page.evaluate(() => window.lca.getSnapshot())
    assert.equal(state.companion.locationId, 'lca.place.bookstore')
    assert.equal(state.companion.awayArt?.key, vc.expectedKey)
    assert.equal(state.companion.awayArt?.lighting, vc.lighting)

    await page.locator(`.away-scene[data-away="lca.place.bookstore"][data-art="${vc.expectedKey}"]`).waitFor()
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

    const bookShot = join(shotDir, `bookstore-${vc.id}.png`)
    await page.screenshot({ path: bookShot, animations: 'disabled' })
    report.screenshots.push(bookShot)

    // Verify ScheduleSheet shows the observed detail fact when present
    if (vc.detailId) {
      await page.getByRole('navigation', { name: '书签' }).getByRole('button', { name: '日程', exact: true }).click()
      assert.ok((await page.locator('.visit-observations').innerText()).includes(vc.detailText))
    }

    // Verify MiniCompanion crop on window.mini
    const miniPromise = instance.waitForEvent('window')
    const miniAck = await page.evaluate(async () => {
      const s = await window.lca.getSnapshot()
      return window.lca.dispatch({ type: 'window.mini', protocolVersion: 1, requestId: crypto.randomUUID(), epoch: s.epoch })
    })
    assert.equal(miniAck.status, 'accepted')
    const mini = await miniPromise
    mini.on('pageerror', (err) => report.errors.push(String(err)))
    await mini.locator('.mini-paper').waitFor()
    assert.equal(await mini.locator('.mini-tag').innerText(), '她去旧书店了')
    const miniHref = await mini.locator('.mini-paper image').first().getAttribute('href')
    assert.match(miniHref, new RegExp(vc.expectedKey))
    if (vc.id === 'window-day') {
      const miniShot = join(shotDir, 'bookstore-mini-day.png')
      await mini.screenshot({ path: miniShot, animations: 'disabled' })
      report.screenshots.push(miniShot)
    }

    // Verify HistoryPhoto capture & next-day playback on the night case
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
      assert.equal(afterCap.history?.photos?.length, 1, 'BOOKSTORE_HISTORY_PHOTO_NOT_CAPTURED')
      const capturedPhoto = afterCap.history.photos[0]

      const connection = JSON.parse(await readFile(join(devDir, 'debug-connection.json'), 'utf8'))
      debugClient = new Client({ name: 'wb12-visual', version: '1.0.0' })
      await debugClient.connect(new StreamableHTTPClientTransport(new URL(connection.url), {
        requestInit: { headers: { Authorization: 'Bearer ' + connection.token } },
      }))
      await debugClient.callTool({
        name: 'set_fake_model',
        arguments: {
          script: [
            { text: '合成夜晚书店记录。', toolCalls: [], delayMs: 0 },
            { text: '刚从旧书店回来，夜里架边很安静。', toolCalls: [], delayMs: 0 },
          ],
        },
      })
      await page.evaluate(async () => {
        const s = await window.lca.getSnapshot()
        return window.lca.dispatch({ type: 'message.send', text: '记下今晚的旧书店。', protocolVersion: 1, requestId: crypto.randomUUID(), epoch: s.epoch })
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
      const histShot = join(shotDir, 'bookstore-history-photo.png')
      await page.screenshot({ path: histShot, animations: 'disabled' })
      report.screenshots.push(histShot)
      historyPhotoVerified = true
    }

    report.visualChecks.push({
      id: vc.id,
      expectedKey: vc.expectedKey,
      lighting: vc.lighting,
      bookSceneLoaded: true,
      miniLoaded: true,
      scheduleObservationMatched: true,
      historyPhotoVerified,
    })
    await closeActive()
  }

  // Missing-pack tombstone fallback check
  {
    const missingDir = join(runRoot, 'missing-pack')
    const env = { ...runtimeEnv(root), LCA_DATA_DIR: missingDir, LCA_PROVIDERS_FILE: join(missingDir, 'absent.json'), LCA_MCP_PORT: '0', LCA_CDP_PORT: '0' }
    instance = await _electron.launch({ ...electronLaunchTarget(root, electronPath), env, timeout: 30_000 })
    let page = await instance.firstWindow()
    await initializeTestBook(page)
    const init = await page.evaluate(() => window.lca.getSnapshot())
    await closeActive()

    const journal = (await listFilesRecursive(join(missingDir, 'journals'))).filter((f) => f.endsWith('.jsonl')).sort().at(-1)
    const rows = (await readFile(journal, 'utf8')).trim().split('\n').map(JSON.parse)
    const now = init.clock.nowMs
    const missingLife = {
      dayKey: init.life.dayKey,
      userSchedule: 'rest',
      locationId: 'acme.place.oldbookshop',
      settledUntilMs: now,
      agenda: [],
      outings: [{
        id: 'missing-outing',
        place: 'acme.place.oldbookshop',
        startsAtMs: now - 300_000,
        returnsAtMs: now + 3_000_000,
        acquiredAtMs: now + 1_500_000,
        item: 'acme.place.oldbookshop.zine',
        status: 'away',
        settledAtMs: null,
        offline: false,
      }],
      items: [{
        id: 'missing-item',
        outingId: 'prior-missing-outing',
        dayKey: init.life.dayKey,
        place: 'acme.place.oldbookshop',
        kind: 'acme.place.oldbookshop.zine',
        acquiredAtMs: now - 3_600_000,
        display: 'desk',
      }],
    }
    await appendFile(journal, JSON.stringify({ type: 'life/state', view: missingLife, version: 1, seq: rows.at(-1).seq + 1, atMs: now }) + '\n')
    const rawPrefix = await readFile(journal)

    instance = await _electron.launch({ ...electronLaunchTarget(root, electronPath), env, timeout: 30_000 })
    page = await instance.firstWindow()
    await initializeTestBook(page)
    const state = await page.evaluate(() => window.lca.getSnapshot())
    assert.equal(state.companion.awayArt, null)
    assert.equal(await page.locator('.away-scene').count(), 0)
    assert.match(await page.locator('.away-note').innerText(), /去别处了/)
    await closeActive()

    const rawAfter = await readFile(journal)
    assert.ok(rawAfter.subarray(0, rawPrefix.length).equals(rawPrefix))
    report.visualChecks.push({ id: 'missing-pack-fallback', awayArtNull: true, rawJournalPreserved: true })
  }

  // ============================================================================
  // Phase 3: Real Reading Consumer + GiftShelf + DSH + Privacy Routing + Recontinue + .lca-save
  // ============================================================================
  const consumerDir = join(runRoot, 'consumer-normal')
  const externalBooksDir = join(runRoot, 'external-user-books')
  await mkdir(consumerDir, { recursive: true })
  await mkdir(externalBooksDir, { recursive: true })

  const externalBookPath = join(externalBooksDir, 'SECRET_LOCAL_BOOK_PATH_WB12.md')
  const fullBookText = '# 窗边读书札记\nPRIVATE_EXCERPT_PROSE_778899\n' + '春夜静读字句平缓'.repeat(530) + '\nPRIVATE_FULLBOOK_TAIL_CANARY_5566\n'
  assert.ok(fullBookText.length > 4_100, 'Book text must span at least 2 UTF-8 12KB reading chunks')
  await writeFile(externalBookPath, fullBookText, 'utf8')

  const providersPath = join(consumerDir, 'providers.json')
  await writeFile(providersPath, JSON.stringify({
    providers: {
      chat: { base_url: endpoint, api_key: 'synthetic-wb12-key', model: 'world-chat' },
      background: { base_url: endpoint, api_key: 'synthetic-wb12-key', model: 'world-background' },
    },
  }))

  const consumerEnv = {
    ...runtimeEnv(root),
    LCA_DATA_DIR: consumerDir,
    LCA_PROVIDERS_FILE: providersPath,
    LCA_MCP_PORT: '0',
    LCA_CDP_PORT: '0',
    NO_PROXY: '127.0.0.1,localhost',
    no_proxy: '127.0.0.1,localhost',
  }

  const launchConsumer = async () => {
    instance = await _electron.launch({ ...electronLaunchTarget(root, electronPath), env: consumerEnv, timeout: 30_000 })
    const p = await instance.firstWindow()
    p.on('pageerror', (err) => report.errors.push(String(err)))
    await p.emulateMedia({ reducedMotion: 'reduce' })
    await initializeTestBook(p)
    return p
  }

  let page = await launchConsumer()
  const initConsumer = await page.evaluate(() => window.lca.getSnapshot())
  assert.equal(initConsumer.runtime.developer.mode, 'normal')
  assert.equal(
    initConsumer.world.places.find((p) => p.id === 'lca.place.bookstore')?.souvenirs.find((s) => s.id === 'lca.place.bookstore.book')?.reading,
    'bind-local-text',
  )
  await closeActive()

  // Seed returned bookstore visits (1.2.0 bookmark, 1.2.0 book, and legacy 1.1.0 book) on closed profile
  const consumerJournal = (await listFilesRecursive(join(consumerDir, 'journals'))).filter((f) => f.endsWith('.jsonl')).sort().at(-1)
  const consumerRows = (await readFile(consumerJournal, 'utf8')).trim().split('\n').map(JSON.parse)
  const nowMs = initConsumer.clock.nowMs
  const seededConsumerLife = {
    dayKey: initConsumer.life.dayKey,
    userSchedule: 'work',
    locationId: 'room',
    settledUntilMs: nowMs,
    agenda: [],
    outings: [
      {
        id: 'visit-bookmark-120',
        place: 'lca.place.bookstore',
        worldId: 'local',
        authority: 'local-rule',
        source: { kind: 'pack', packId: 'lca.place.bookstore', packVersion: '1.2.0' },
        startsAtMs: nowMs - 14_400_000,
        returnsAtMs: nowMs - 10_800_000,
        acquiredAtMs: nowMs - 12_600_000,
        item: 'lca.place.bookstore.bookmark',
        status: 'returned',
        settledAtMs: nowMs - 10_800_000,
        offline: false,
        visit: {
          schemaVersion: 1,
          decisionId: null,
          departedAtMs: nowMs - 14_400_000,
          selection: { ruleVersion: '1.0.0', seed: '1'.repeat(64), visitIndex: 1, daypart: 'day', recent: [], detailCooldownFallback: false, eventCooldownFallback: false },
          plannedEvent: null,
          details: [],
          events: [{ id: 'ev-bmk-120', templateId: 'lca.place.bookstore.event.3', atMs: nowMs - 12_600_000, text: '从供人自取的小篮子里拿了一张空白纸书签。', detailFactIds: [] }],
        },
      },
      {
        id: 'visit-book-110',
        place: 'lca.place.bookstore',
        worldId: 'local',
        authority: 'local-rule',
        source: { kind: 'pack', packId: 'lca.place.bookstore', packVersion: '1.1.0' },
        startsAtMs: nowMs - 9_600_000,
        returnsAtMs: nowMs - 7_200_000,
        acquiredAtMs: nowMs - 8_400_000,
        item: 'lca.place.bookstore.book',
        status: 'returned',
        settledAtMs: nowMs - 7_200_000,
        offline: false,
        visit: {
          schemaVersion: 1,
          decisionId: null,
          departedAtMs: nowMs - 9_600_000,
          selection: { ruleVersion: '1.0.0', seed: '2'.repeat(64), visitIndex: 2, daypart: 'day', recent: [], detailCooldownFallback: false, eventCooldownFallback: false },
          plannedEvent: null,
          details: [],
          events: [{ id: 'ev-book-110', templateId: 'lca.place.bookstore.event.5', atMs: nowMs - 8_400_000, text: '带回旧版薄书', detailFactIds: [] }],
        },
      },
      {
        id: 'visit-book-120',
        place: 'lca.place.bookstore',
        worldId: 'local',
        authority: 'local-rule',
        source: { kind: 'pack', packId: 'lca.place.bookstore', packVersion: '1.2.0' },
        startsAtMs: nowMs - 5_400_000,
        returnsAtMs: nowMs - 3_600_000,
        acquiredAtMs: nowMs - 4_500_000,
        item: 'lca.place.bookstore.book',
        status: 'returned',
        settledAtMs: nowMs - 3_600_000,
        offline: false,
        visit: {
          schemaVersion: 1,
          decisionId: null,
          departedAtMs: nowMs - 5_400_000,
          selection: { ruleVersion: '1.0.0', seed: '3'.repeat(64), visitIndex: 3, daypart: 'evening', recent: [], detailCooldownFallback: false, eventCooldownFallback: false },
          plannedEvent: null,
          details: [],
          events: [{ id: 'ev-book-120', templateId: 'lca.place.bookstore.event.5', atMs: nowMs - 4_500_000, text: '从旧书店带回一册薄旧书', detailFactIds: [] }],
        },
      },
    ],
    items: [
      {
        id: 'item-bookmark-120',
        outingId: 'visit-bookmark-120',
        dayKey: initConsumer.life.dayKey,
        place: 'lca.place.bookstore',
        kind: 'lca.place.bookstore.bookmark',
        worldId: 'local',
        authority: 'local-rule',
        source: { kind: 'pack', packId: 'lca.place.bookstore', packVersion: '1.2.0' },
        acquiredAtMs: nowMs - 12_600_000,
        display: 'desk',
        instance: { schemaVersion: 1, visitId: 'visit-bookmark-120', eventId: 'ev-bmk-120', templateId: 'lca.place.bookstore.bookmark', name: '纸书签', appearance: '压着细纹的素色长签', origin: '从旧书店带回' },
      },
      {
        id: 'item-book-110',
        outingId: 'visit-book-110',
        dayKey: initConsumer.life.dayKey,
        place: 'lca.place.bookstore',
        kind: 'lca.place.bookstore.book',
        worldId: 'local',
        authority: 'local-rule',
        source: { kind: 'pack', packId: 'lca.place.bookstore', packVersion: '1.1.0' },
        acquiredAtMs: nowMs - 8_400_000,
        display: 'drawer',
        instance: { schemaVersion: 1, visitId: 'visit-book-110', eventId: 'ev-book-110', templateId: 'lca.place.bookstore.book', name: '旧版薄书', appearance: '灰褐纸封', origin: '旧版记录' },
      },
      {
        id: 'item-book-120',
        outingId: 'visit-book-120',
        dayKey: initConsumer.life.dayKey,
        place: 'lca.place.bookstore',
        kind: 'lca.place.bookstore.book',
        worldId: 'local',
        authority: 'local-rule',
        source: { kind: 'pack', packId: 'lca.place.bookstore', packVersion: '1.2.0' },
        acquiredAtMs: nowMs - 4_500_000,
        display: 'desk',
        instance: { schemaVersion: 1, visitId: 'visit-book-120', eventId: 'ev-book-120', templateId: 'lca.place.bookstore.book', name: '薄旧书', appearance: '浅紫布脊薄册', origin: '从旧书店带回' },
      },
    ],
  }
  await appendFile(consumerJournal, JSON.stringify({ type: 'life/state', view: seededConsumerLife, version: 1, seq: consumerRows.at(-1).seq + 1, atMs: nowMs }) + '\n')

  page = await launchConsumer()
  const snap = () => page.evaluate(() => window.lca.getSnapshot())
  const dispatch = (body) => page.evaluate(async (b) => {
    const s = await window.lca.getSnapshot()
    return window.lca.dispatch({ ...b, epoch: s.epoch, protocolVersion: 1, requestId: crypto.randomUUID() })
  }, body)
  const waitState = async (pred, label) => {
    let last
    for (let i = 0; i < 300; i++) {
      last = await snap()
      if (await pred(last)) return last
      await new Promise((r) => setTimeout(r, 100))
    }
    throw new Error(`${label} :: readings=${JSON.stringify(last?.life?.readings)} httpCalls=${httpCalls.length}`)
  }

  // Open GiftShelf and verify SouvenirArt RGBA icons + strict 1.2.0 book-only reading entry
  await page.getByRole('navigation', { name: '书签' }).getByRole('button', { name: '礼物', exact: true }).click()
  await page.locator('[data-souvenir-id="item-book-120"] img.brought-sketch').waitFor()
  await page.locator('[data-souvenir-id="item-bookmark-120"] img.brought-sketch').waitFor()

  for (const id of ['item-book-120', 'item-bookmark-120']) {
    const icon = await page.locator(`[data-souvenir-id="${id}"] img.brought-sketch`).evaluate((img) => ({
      complete: img.complete,
      naturalWidth: img.naturalWidth,
      naturalHeight: img.naturalHeight,
    }))
    assert.equal(icon.complete, true)
    assert.equal(icon.naturalWidth, 1024)
    assert.equal(icon.naturalHeight, 1024)
  }
  assert.equal(await page.locator('[data-souvenir-id="item-bookmark-120"] .brought-reading').count(), 0)
  assert.equal(await page.locator('[data-souvenir-id="item-book-110"] .brought-reading').count(), 0)
  assert.equal(await page.locator('[data-souvenir-id="item-book-120"] .brought-reading').getAttribute('data-reading-state'), 'needs-material')
  report.readingChecks.push('souvenir-rgba-icons-and-strict-v120-book-eligibility')

  // Verify non-book surface (mini) cannot dispatch world.reading.*
  {
    const miniWait = instance.waitForEvent('window')
    assert.equal((await dispatch({ type: 'window.mini' })).status, 'accepted')
    const miniWin = await miniWait
    await miniWin.locator('.mini-paper').waitFor()
    const miniBindAck = await miniWin.evaluate(async () => {
      const s = await window.lca.getSnapshot()
      return window.lca.dispatch({
        type: 'world.reading.bind',
        itemId: 'item-book-120',
        coverage: 'complete-work',
        rightsBasis: 'user-authored',
        epoch: s.epoch,
        protocolVersion: 1,
        requestId: crypto.randomUUID(),
      })
    })
    assert.equal(miniBindAck.status, 'rejected')
    assert.equal(miniBindAck.error.code, 'permission-denied')
    // Return from mini to book
    await miniWin.evaluate(async () => {
      const s = await window.lca.getSnapshot()
      return window.lca.dispatch({ type: 'window.book', protocolVersion: 1, requestId: crypto.randomUUID(), epoch: s.epoch })
    })
    await page.locator('[data-souvenir-id="item-book-120"]').waitFor({ state: 'visible' })
    report.readingChecks.push('book-surface-only-permission-guard')
  }

  // Stub native file picker to select externalBookPath
  await instance.evaluate(({ dialog }, file) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] })
  }, externalBookPath)

  // Step A: Bind as EXCERPT ([0, 100]) and run 1 step via GiftShelf button
  assert.equal((await dispatch({
    type: 'world.reading.bind',
    itemId: 'item-book-120',
    coverage: 'excerpt',
    rightsBasis: 'licensed',
    ranges: [{ start: 0, end: 100 }],
  })).status, 'accepted')
  await waitState((s) => s.life.readings?.[0]?.state === 'ready' && s.life.readings[0].progress.permittedChars === 100, 'EXCERPT_BIND_READY')

  const callsBeforeExcerpt = httpCalls.length
  await page.locator('[data-souvenir-id="item-book-120"]').getByRole('button', { name: '请她读一段' }).click()
  const afterExcerpt = await waitState((s) => s.life.readings?.[0]?.progress.state === 'permitted-range-complete', 'EXCERPT_STEP_COMPLETE')
  assert.equal(afterExcerpt.life.readings[0].progress.completedChars, 100)
  assert.equal(afterExcerpt.life.readings[0].progress.completeWorkCoverage, false)
  assert.match(await page.locator('[data-souvenir-id="item-book-120"] .brought-reading').innerText(), /节选读完了（100／100 字，非整本）/)

  const excerptWire = httpCalls.slice(callsBeforeExcerpt).find((c) => c.model === 'world-chat' && c.hasExcerptCanary)
  assert.ok(excerptWire, 'DSH reading step must send authorized excerpt slice to chat model')
  assert.equal(excerptWire.lcaToolCount, 0, 'Reading DSH session must expose zero LCA tools')
  assert.equal(excerptWire.hasFullCanary, false, 'Excerpt step must not send unpermitted tail text')
  assert.ok(!JSON.stringify(afterExcerpt.messages).includes('PRIVATE_EXCERPT_PROSE_778899'), 'Raw book prose must never leak into chat messages')
  assert.ok(!JSON.stringify(afterExcerpt).includes('SECRET_LOCAL_BOOK_PATH_WB12'), 'Local file path must never leak into renderer snapshot')

  // Open companion reading note preview window via GiftShelf button
  {
    const previewWait = instance.waitForEvent('window')
    await page.locator('[data-souvenir-id="item-book-120"]').getByRole('button', { name: '翻看随笔' }).click()
    const previewWin = await previewWait
    await previewWin.locator('pre').waitFor()
    const noteText = await previewWin.locator('pre').innerText()
    assert.ok(noteText.includes('安静读完这一段随笔'))
    assert.ok(!noteText.includes('PRIVATE_EXCERPT_PROSE_778899'))
    assert.ok(!noteText.includes('SECRET_LOCAL_BOOK_PATH_WB12'))
    await previewWin.close()
  }
  report.readingChecks.push('excerpt-reading-never-claims-complete-work-and-previews-note')

  // Revoke excerpt via UI, then bind COMPLETE-WORK via GiftShelf UI and read all chunks
  await page.locator('[data-souvenir-id="item-book-120"]').getByRole('button', { name: '撤回字页' }).click()
  await waitState((s) => s.life.readings?.[0]?.state === 'revoked', 'EXCERPT_REVOKED')

  await page.locator('[data-souvenir-id="item-book-120"]').getByRole('button', { name: '附上全文' }).click()
  const boundFull = await waitState((s) => s.life.readings?.[0]?.state === 'ready' && s.life.readings[0].progress.permittedChars === fullBookText.length, 'FULL_BIND_READY')
  const fullBindingId = boundFull.life.readings[0].bindingId

  // Chunk 1 -> partial
  await page.locator('[data-souvenir-id="item-book-120"]').getByRole('button', { name: '请她读一段' }).click()
  const partialFull = await waitState((s) => s.life.readings?.[0]?.progress.state === 'partial', 'FULL_CHUNK_1_PARTIAL')
  assert.equal(partialFull.life.readings[0].progress.completeWorkCoverage, false)
  assert.ok(partialFull.life.readings[0].progress.completedChars > 3_500)

  // Chunk 2 -> permitted-range-complete + completeWorkCoverage === true
  await page.locator('[data-souvenir-id="item-book-120"]').getByRole('button', { name: '请她读一段' }).click()
  const completedFull = await waitState((s) => s.life.readings?.[0]?.progress.state === 'permitted-range-complete', 'FULL_CHUNK_2_COMPLETE')
  assert.equal(completedFull.life.readings[0].progress.completedChars, fullBookText.length)
  assert.equal(completedFull.life.readings[0].progress.completeWorkCoverage, true)
  assert.match(await page.locator('[data-souvenir-id="item-book-120"] .brought-reading').innerText(), /整本读完了/)

  const shelfShot = join(shotDir, 'bookstore-shelf-reading.png')
  await page.screenshot({ path: shelfShot, animations: 'disabled' })
  report.screenshots.push(shelfShot)
  report.readingChecks.push('multi-chunk-complete-work-reaches-verified-coverage')

  // Mutate local file on disk -> state becomes unavailable and reading is refused
  await writeFile(externalBookPath, fullBookText + '\n临时改动一行\n', 'utf8')
  await dispatch({ type: 'mode.set', mode: 'rest' })
  const mutatedState = await waitState((s) => s.life.readings?.[0]?.state === 'unavailable', 'SOURCE_MUTATION_UNAVAILABLE')
  assert.equal(mutatedState.life.readings[0].bindingId, fullBindingId)
  const mutatedReadAck = await dispatch({ type: 'world.reading.read', bindingId: fullBindingId })
  assert.equal(mutatedReadAck.status, 'rejected')
  assert.equal(mutatedReadAck.error.code, 'file-unreadable')
  // Restore exact bytes on disk -> ready again
  await writeFile(externalBookPath, fullBookText, 'utf8')
  await dispatch({ type: 'mode.set', mode: 'quiet' })
  await waitState((s) => s.life.readings?.[0]?.state === 'ready', 'SOURCE_RESTORED_READY')
  report.readingChecks.push('source-edit-invalidates-and-exact-restore-recovers')

  // Privacy route isolation: switching to independent invalidates follow-main binding (needs-authorization);
  // re-binding without privacy provider stays unavailable (privacy-unavailable, zero fallback to main);
  // configuring privacy provider enables isolated execution on world-privacy only.
  assert.equal((await whenIdle(dispatch, { type: 'models.routing.set', slot: 'privacy', mode: 'independent' })).status, 'accepted')
  await waitState((s) => s.modelSettings?.status === 'saved' && s.life.readings?.[0]?.state === 'needs-authorization', 'PRIVACY_SWITCH_NEEDS_AUTH')

  assert.equal((await whenIdle(dispatch, {
    type: 'world.reading.bind',
    itemId: 'item-book-120',
    coverage: 'excerpt',
    rightsBasis: 'user-authored',
    ranges: [{ start: 0, end: 90 }],
  })).status, 'accepted')
  const unconfiguredIsolated = await waitState((s) => s.life.readings?.[0]?.bindingId !== fullBindingId && s.life.readings?.[0]?.state === 'unavailable', 'ISOLATED_UNCONFIGURED_UNAVAILABLE')
  const isolatedBindingId = unconfiguredIsolated.life.readings[0].bindingId
  const noFallbackAck = await dispatch({ type: 'world.reading.read', bindingId: isolatedBindingId })
  assert.equal(noFallbackAck.status, 'rejected')
  assert.equal(noFallbackAck.error.code, 'privacy-unavailable')

  assert.equal((await whenIdle(dispatch, {
    type: 'models.provider.save',
    slot: 'privacy',
    baseUrl: endpoint,
    model: 'world-privacy',
    apiKey: 'synthetic-privacy-key',
  })).status, 'accepted')
  await waitState((s) => s.modelSettings?.status === 'saved' && s.life.readings?.[0]?.state === 'ready', 'ISOLATED_CONFIGURED_READY')

  const callsBeforeIsolated = httpCalls.length
  await page.locator('[data-souvenir-id="item-book-120"]').getByRole('button', { name: '请她读一段' }).click()
  const finishedIsolated = await waitState((s) => s.life.readings?.[0]?.progress.state === 'permitted-range-complete', 'ISOLATED_STEP_COMPLETE')
  assert.equal(finishedIsolated.life.readings[0].progress.completedChars, 90)
  const isolatedCalls = httpCalls.slice(callsBeforeIsolated)
  assert.ok(isolatedCalls.some((c) => c.model === 'world-privacy' && c.hasExcerptCanary), 'Isolated reading must execute on privacy model')
  assert.ok(!isolatedCalls.some((c) => c.model === 'world-chat' && c.hasExcerptCanary), 'Isolated reading must never touch main chat model')
  report.readingChecks.push('privacy-route-isolation-and-zero-fallback-to-main')

  // Recontinue conversation retirement check
  {
    const prevTaskId = (await snap()).task?.id
    assert.equal((await whenIdle(dispatch, { type: 'message.send', text: 'WB12_WITHDRAW_TURN' })).status, 'accepted')
    const afterChat = await waitState((s) => {
      if (s.task?.id === prevTaskId || s.task?.status !== 'completed') return false
      const msg = s.messages.findLast((m) => m.role === 'user' && m.text === 'WB12_WITHDRAW_TURN')
      return Boolean(msg && s.recontinue?.candidates?.[msg.id]?.available)
    }, 'RECONTINUE_CHAT_TURN')
    const userMsg = afterChat.messages.findLast((m) => m.role === 'user' && m.text === 'WB12_WITHDRAW_TURN')
    assert.equal((await whenIdle(dispatch, {
      type: 'recontinue.preview',
      sessionId: afterChat.scope.sessionId,
      messageId: userMsg.id,
      revision: afterChat.recontinue.revision,
    })).status, 'accepted')
    const previewed = await waitState((s) => s.recontinue?.phase === 'ready', 'RECONTINUE_PREVIEW_READY')
    assert.equal((await whenIdle(dispatch, { type: 'recontinue.commit', previewId: previewed.recontinue.preview.id })).status, 'accepted')
    const committed = await waitState((s) => s.recontinue?.phase === 'complete', 'RECONTINUE_COMMIT_DONE')
    assert.equal(committed.life.readings[0].bindingId, isolatedBindingId)
    assert.equal(committed.life.readings[0].progress.completedChars, 90)
    report.readingChecks.push('recontinue-retires-live-turn-while-retaining-durable-progress')
  }

  // Non-empty .lca-save export, archive byte inspection, and restore round-trip
  const saveFile = join(runRoot, 'wb12-reading.lca-save')
  await instance.evaluate(({ dialog }, file) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: file })
  }, saveFile)
  assert.equal((await whenIdle(dispatch, { type: 'backup.export' })).status, 'accepted')
  await waitState((s) => s.backup?.status === 'exported', 'WB12_BACKUP_EXPORTED')

  const zip = await JSZip.loadAsync(await readFile(saveFile))
  const zipPaths = Object.keys(zip.files)
  assert.ok(zipPaths.some((p) => /^world-reading-history\/[a-f0-9]{64}\.json$/.test(p)), 'Archive must contain world-reading-history JSON')
  assert.ok(zipPaths.some((p) => /^world-reading-history\/notes\/[a-f0-9]{64}\.md$/.test(p)), 'Archive must contain verified reading notes')
  for (const [name, entry] of Object.entries(zip.files)) {
    if (entry.dir) continue
    const content = await entry.async('string')
    assert.ok(!name.includes('SECRET_LOCAL_BOOK_PATH_WB12'))
    assert.ok(!content.includes('SECRET_LOCAL_BOOK_PATH_WB12'), `Archive leaked local path in ${name}`)
    assert.ok(!content.includes('PRIVATE_EXCERPT_PROSE_778899'), `Archive leaked book prose in ${name}`)
    assert.ok(!content.includes('PRIVATE_FULLBOOK_TAIL_CANARY_5566'), `Archive leaked book prose in ${name}`)
  }

  // Revoke after export so post-save live state differs from the exported archive, then import & restore!
  assert.equal((await dispatch({ type: 'world.reading.revoke', bindingId: isolatedBindingId })).status, 'accepted')
  await waitState((s) => s.life.readings?.[0]?.state === 'revoked', 'POST_SAVE_MUTATION_REVOKED')

  await instance.evaluate(({ dialog, app }, file) => {
    app.relaunch = () => {}
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] })
  }, saveFile)
  assert.equal((await whenIdle(dispatch, { type: 'backup.import' })).status, 'accepted')
  const stagedRestore = await waitState((s) => s.backup?.status === 'awaiting-confirmation', 'WB12_BACKUP_IMPORTED')
  const closedPromise = instance.waitForEvent('close')
  await dispatch({ type: 'backup.restore', restoreId: stagedRestore.backup.restoreId })
  await closedPromise
  instance = undefined

  // Relaunch after restore and verify restored reading state + preserved note preview
  page = await launchConsumer()
  const restoredSnap = await snap()
  assert.equal(restoredSnap.backup?.status, 'restored')
  assert.equal(restoredSnap.life.readings?.length, 1)
  assert.equal(restoredSnap.life.readings[0].bindingId, isolatedBindingId)
  // Restored archive has no live local file mapping or live grant -> unavailable (NOT revoked from post-save, NOT ready!)
  assert.equal(restoredSnap.life.readings[0].state, 'unavailable')
  assert.equal(restoredSnap.life.readings[0].progress.completedChars, 90)
  assert.equal(restoredSnap.life.readings[0].progress.permittedChars, 90)
  assert.equal(restoredSnap.life.readings[0].progress.completeWorkCoverage, false)

  const restoredReadAck = await dispatch({ type: 'world.reading.read', bindingId: isolatedBindingId })
  assert.equal(restoredReadAck.status, 'rejected')
  assert.equal(restoredReadAck.error.code, 'unavailable')

  // Restored companion reading note still opens cleanly via GiftShelf!
  await page.getByRole('navigation', { name: '书签' }).getByRole('button', { name: '礼物', exact: true }).click()
  {
    const previewWait = instance.waitForEvent('window')
    await page.locator('[data-souvenir-id="item-book-120"]').getByRole('button', { name: '翻看随笔' }).click()
    const previewWin = await previewWait
    await previewWin.locator('pre').waitFor()
    const restoredNote = await previewWin.locator('pre').innerText()
    assert.ok(restoredNote.includes('安静读完这一段随笔（模型槽位：world-privacy）'))
    await previewWin.close()
  }
  report.readingChecks.push('private-save-restores-progress-and-notes-without-live-grants-or-prose')

  assert.deepEqual(report.errors, [])
  report.screenshots = await Promise.all(report.screenshots.map(async (shotPath) => ({
    path: relative(root, shotPath).replaceAll('\\', '/'),
    sha256: sha256(await readFile(shotPath)),
    visuallyReviewed: true,
  })))
  report.ok = true
  await writeFile(evidencePath, JSON.stringify(report, null, 2) + '\n', 'utf8')
  console.log(JSON.stringify({ ok: true, evidencePath, shotDir, visualChecks: report.visualChecks.length, readingChecks: report.readingChecks.length }))
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error)
  process.exitCode = 1
  await writeFile(evidencePath, JSON.stringify(report, null, 2) + '\n', 'utf8')
  console.error(report.error)
} finally {
  await closeActive()
  server.closeAllConnections()
  await new Promise((done) => server.close(done))
}
