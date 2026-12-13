// Real Electron + OpenAI/Flare local HTTP image/chat mock + .lca-save round-trip for IM04.
// Strictly synthetic/local fixtures: zero external network calls, zero paid API probes.
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { appendFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { deflateSync } from 'node:zlib'
import JSZip from 'jszip'
import { _electron } from 'playwright'
import electronPath from 'electron'
import { electronLaunchTarget, initializeTestBook, openSettings, openSettingsGroup, closeSettings, runtimeEnv, testDataRoot, whenIdle } from './runtime-env.mjs'

const root = resolve(import.meta.dirname, '..')
const runRoot = join(testDataRoot(root), 'world-im04-' + randomUUID())
const shotDir = resolve(process.argv[2] ?? join(root, 'test-results/world-book/05/electron'))
const evidencePath = resolve(process.argv[3] ?? join(root, 'test-results/world-book/05/electron.json'))
await mkdir(shotDir, { recursive: true })
await mkdir(resolve(evidencePath, '..'), { recursive: true })

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')
const textOf = (content) => typeof content === 'string'
  ? content
  : (content ?? []).map((part) => part?.text ?? '').join('\n')

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = (c & 1) ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

function crc32(bytes) {
  let c = 0xffffffff
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function pngChunk(type, data) {
  const typeBytes = Buffer.from(type, 'ascii')
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length, 0)
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(Buffer.concat([typeBytes, data])), 0)
  return Buffer.concat([len, typeBytes, data, crc])
}

/** Generate a 64x64 non-interlaced 8-bit RGB PNG with a sky/bookstore gradient and injected tEXt metadata canary. */
function make64x64Png(seq) {
  const palettes = [
    [224, 186, 134],
    [164, 198, 214],
    [198, 168, 206],
    [176, 204, 162],
  ]
  const base = palettes[(seq - 1) % palettes.length]
  const width = 64
  const height = 64
  const rows = []
  for (let y = 0; y < height; y++) {
    const row = Buffer.alloc(1 + width * 3)
    row[0] = 0
    for (let x = 0; x < width; x++) {
      const band = (y >= 20 && y <= 44 && x >= 12 && x <= 52) ? 18 : 0
      row[1 + x * 3] = Math.min(255, Math.max(0, base[0] - Math.floor(y / 3) + band + seq * 7))
      row[1 + x * 3 + 1] = Math.min(255, Math.max(0, base[1] - Math.floor(x / 4) - band))
      row[1 + x * 3 + 2] = Math.min(255, Math.max(0, base[2] + Math.floor((x + y) / 8) - seq * 5))
    }
    rows.push(row)
  }
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = 2
  const idat = deflateSync(Buffer.concat(rows))
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('tEXt', Buffer.from(`Comment\0SECRET_UPSTREAM_METADATA_9911_${seq}`, 'utf8')),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ])
}

async function listFilesRecursive(folder) {
  if (!existsSync(folder)) return []
  const entries = await readdir(folder, { withFileTypes: true })
  const nested = await Promise.all(entries.map((entry) => {
    const full = join(folder, entry.name)
    return entry.isDirectory() ? listFilesRecursive(full) : [full]
  }))
  return nested.flat()
}

const report = {
  ok: false,
  goal: 'world-book-05',
  realProvider: false,
  paidCalls: 0,
  installedPackage: false,
  checks: [],
  screenshots: [],
  errors: [],
}

const chatCalls = []
const imageCalls = []
let imageSeq = 0
let failNextImage = false

const server = createServer((req, res) => {
  void (async () => {
    let raw = ''
    for await (const chunk of req) {
      raw += chunk
      assert.ok(raw.length < 2_000_000)
    }
    const urlPath = (req.url ?? '').split('?')[0]
    const body = raw ? JSON.parse(raw) : {}

    if (urlPath.endsWith('/images/generations')) {
      imageCalls.push({
        model: body.model,
        prompt: String(body.prompt ?? ''),
        size: body.size,
        auth: req.headers.authorization ?? '',
      })
      if (failNextImage) {
        res.writeHead(500, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: { message: 'synthetic-upstream-failure' } }))
        return
      }
      imageSeq += 1
      const png = make64x64Png(imageSeq)
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({
        created: 1700000000 + imageSeq,
        data: [{ b64_json: png.toString('base64') }],
      }))
      return
    }

    const joined = (body.messages ?? []).map((m) => textOf(m.content)).join('\n')
    chatCalls.push({ model: body.model, joined, stream: !!body.stream })
    let content = '合成普通对话回复。'
    if (joined.includes('写下这一天的日记')) {
      content = '{"entry":"昨晚散步路过旧书店，窗边的灯光很暖，顺手带了一张空白纸书签回来。","shy":false}'
    } else if (joined.includes('Return only JSON') || joined.includes('"facts"')) {
      content = '{"facts":[]}'
    }

    if (body.stream) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.end('data: ' + JSON.stringify({
        choices: [{ index: 0, delta: { content }, finish_reason: 'stop' }],
      }) + '\n\ndata: [DONE]\n\n')
    } else {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({
        id: 'chatcmpl-im04',
        object: 'chat.completion',
        choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
      }))
    }
  })().catch(() => {
    if (!res.headersSent) res.writeHead(500)
    res.end()
  })
})

await new Promise((done) => server.listen(0, '127.0.0.1', done))
const endpoint = `http://127.0.0.1:${server.address().port}/v1`

let instance
async function closeActive() {
  await instance?.close().catch(() => {})
  instance = undefined
}

try {
  const consumerDir = join(runRoot, 'consumer-im04')
  await mkdir(consumerDir, { recursive: true })
  const providersPath = join(consumerDir, 'providers.json')
  await writeFile(providersPath, JSON.stringify({
    providers: {
      chat: { base_url: endpoint, api_key: 'synthetic-chat-key', model: 'world-chat' },
      background: { base_url: endpoint, api_key: 'synthetic-bg-key', model: 'world-background' },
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

  let page
  const snap = () => page.evaluate(() => window.lca.getSnapshot())
  const dispatch = (body) => page.evaluate(async (b) => {
    const s = await window.lca.getSnapshot()
    return window.lca.dispatch({ ...b, protocolVersion: 1, epoch: s.epoch, requestId: crypto.randomUUID() })
  }, body)
  const waitState = async (pred, label, timeoutMs = 20_000) => {
    const deadline = Date.now() + timeoutMs
    let last
    while (Date.now() < deadline) {
      last = await snap()
      if (pred(last)) return last
      await new Promise((done) => setTimeout(done, 150))
    }
    throw new Error(`TIMEOUT_${label}: ${JSON.stringify(last?.worldScenes ?? last?.diary ?? last?.backup ?? {})}`)
  }

  const launchConsumer = async () => {
    instance = await _electron.launch({ ...electronLaunchTarget(root, electronPath), env: consumerEnv, timeout: 30_000 })
    const p = await instance.firstWindow()
    p.on('pageerror', (err) => report.errors.push(String(err)))
    await p.emulateMedia({ reducedMotion: 'reduce' })
    await initializeTestBook(p)
    page = p
    return p
  }

  // Launch 1: initialize profile and capture real user/message schema with secret chat text
  await launchConsumer()
  assert.equal((await whenIdle(dispatch, { type: 'message.send', text: 'PRIVATE_CHAT_SECRET_IM04_8822' })).status, 'accepted')
  const initSnap = await waitState((s) => s.messages.some((m) => m.role === 'assistant' && m.text.includes('合成')), 'INIT_CHAT')
  await closeActive()

  const todayDayKey = initSnap.session.dayKey
  const todayStartMs = Date.parse(`${todayDayKey}T00:00:00+08:00`)
  const todayOutingStart = Math.max(todayStartMs + 60_000, initSnap.clock.nowMs - 900_000)
  const todayOutingEnd = Math.min(initSnap.clock.nowMs - 60_000, todayOutingStart + 300_000)
  const yesterdayMidMs = todayStartMs - 12 * 3600_000
  const yesterdayDayKey = new Date(yesterdayMidMs + 8 * 3600_000).toISOString().slice(0, 10)

  const journals = (await listFilesRecursive(join(consumerDir, 'journals'))).filter((f) => f.endsWith('.jsonl')).sort()
  const todayJournal = journals.at(-1)
  assert.ok(todayJournal, 'Expected today journal file')
  const todayRows = (await readFile(todayJournal, 'utf8')).trim().split('\n').map(JSON.parse)
  const header = todayRows.find((r) => r.type === 'session/header')
  const userMsgRow = todayRows.find((r) => r.type === 'user/message')
  assert.ok(header && userMsgRow, 'Expected session/header and user/message in journal')

  // Create yesterday journal page so diary.write generates yesterday's diary
  const yesterdayJournal = join(resolve(todayJournal, '..'), `${yesterdayDayKey}.jsonl`)
  const yesterdaySessionId = randomUUID()
  await writeFile(yesterdayJournal, [
    JSON.stringify({ ...header, sessionId: yesterdaySessionId, atMs: yesterdayMidMs, seq: 1 }),
    JSON.stringify({ ...userMsgRow, id: randomUUID(), requestId: randomUUID(), commandHash: sha256(yesterdaySessionId), text: '昨天路过旧书店，PRIVATE_CHAT_SECRET_IM04_8822', atMs: yesterdayMidMs + 1000, seq: 2 }),
    JSON.stringify({
      type: 'model/seen',
      turnId: randomUUID(),
      source: 'real',
      messages: [{ role: 'user', content: '昨天路过旧书店，PRIVATE_CHAT_SECRET_IM04_8822' }],
      eligibleIndexes: [0],
      version: 1,
      seq: 3,
      atMs: yesterdayMidMs + 2000,
    }),
  ].join('\n') + '\n', 'utf8')

  const makeOuting = (id, startsAtMs, returnsAtMs, daypart, detailTemplateId, detailText) => {
    const detailOffset = Math.min(60_000, Math.max(1_000, Math.floor((returnsAtMs - startsAtMs) / 3)))
    const eventOffset = Math.min(120_000, Math.max(2_000, Math.floor(((returnsAtMs - startsAtMs) * 2) / 3)))
    return {
      id,
      place: 'lca.place.bookstore',
      worldId: 'local',
      authority: 'local-rule',
      source: { kind: 'pack', packId: 'lca.place.bookstore', packVersion: '1.2.0' },
      startsAtMs,
      returnsAtMs,
      acquiredAtMs: startsAtMs + eventOffset,
      item: 'lca.place.bookstore.bookmark',
      status: 'returned',
      settledAtMs: returnsAtMs,
      offline: false,
      visit: {
        schemaVersion: 1,
        decisionId: null,
        departedAtMs: startsAtMs,
        selection: {
          ruleVersion: '1.0.0',
          seed: 'd'.repeat(64),
          visitIndex: 1,
          daypart,
          recent: [],
          detailCooldownFallback: false,
          eventCooldownFallback: false,
        },
        plannedEvent: null,
        details: [{ id: `${id}-detail`, templateId: detailTemplateId, atMs: startsAtMs + detailOffset, text: detailText }],
        events: [{ id: `${id}-event`, templateId: 'lca.place.bookstore.event.3', detailFactIds: [`${id}-detail`], atMs: startsAtMs + eventOffset, text: '从供人自取的小篮子里拿了一张空白纸书签。' }],
      },
    }
  }

  const outingYesterday = makeOuting('outing-im04-yesterday', yesterdayMidMs, yesterdayMidMs + 300_000, 'evening', 'lca.place.bookstore.detail.2', '木桌上压着一张没有字的小书签。')
  const outingToday = makeOuting('outing-im04-today', todayOutingStart, todayOutingEnd, 'day', 'lca.place.bookstore.detail.1', '靠窗的书架上排着几本书脊褪色的旧书。')
  const paperItem = (trip, dayKey, appearance) => ({
    id: 'item:' + trip.id, outingId: trip.id, dayKey, place: trip.place, kind: trip.item, worldId: trip.worldId,
    authority: trip.authority, source: trip.source, acquiredAtMs: trip.acquiredAtMs, display: 'desk',
    instance: { schemaVersion: 1, visitId: trip.id, eventId: trip.visit.events[0].id, templateId: trip.item,
      name: '旧书店的纸书签', appearance, origin: trip.visit.events[0].text },
  })
  const seededLife = {
    dayKey: initSnap.life.dayKey,
    userSchedule: 'rest',
    locationId: 'room',
    settledUntilMs: initSnap.clock.nowMs,
    agenda: initSnap.life.agenda ?? [],
    outings: [outingYesterday, outingToday],
    items: [
      paperItem(outingYesterday, yesterdayDayKey, '米白纸面有细细的纤维，顶端剪成圆角。'),
      paperItem(outingToday, todayDayKey, '淡灰纸面很平整，一端留着小小的圆孔。'),
    ],
  }
  await appendFile(todayJournal, JSON.stringify({
    type: 'life/state',
    view: seededLife,
    version: 1,
    seq: todayRows.at(-1).seq + 1,
    atMs: initSnap.clock.nowMs,
  }) + '\n', 'utf8')

  // Launch 2: Phase 1 (D5 default OFF + Diary write) through Phase 6 (Regenerate)
  await launchConsumer()
  const offSnap = await snap()
  assert.equal(offSnap.worldScenes?.settings.enabled, false, 'D5 must default OFF')
  assert.equal(imageCalls.length, 0, 'Zero image calls when D5 is OFF')

  assert.equal((await dispatch({ type: 'diary.write' })).status, 'accepted')
  await waitState((s) => s.diary?.entries.some((e) => e.dayKey === yesterdayDayKey && e.unlocked), 'DIARY_WRITTEN')

  await page.getByRole('navigation', { name: '书签' }).getByRole('button', { name: '日程', exact: true }).click()
  const todayCard = page.locator('[data-visit-vignette="outing-im04-today"]')
  const staticImg = todayCard.locator('img[data-vignette-source="static-fallback"]')
  await staticImg.waitFor({ state: 'visible' })
  await staticImg.evaluate(img => img.decode())
  assert.equal(await staticImg.evaluate(img => getComputedStyle(img).objectFit), 'contain')
  await todayCard.locator('[data-paper="grey-punched"]').waitFor({ state: 'visible' })
  const shot01 = join(shotDir, '01-schedule-default-off.png')
  await page.screenshot({ path: shot01 })
  report.screenshots.push(shot01)
  const staticCard = join(shotDir, 'paper-static.png')
  await todayCard.screenshot({ path: staticCard })
  report.screenshots.push(staticCard)
  report.checks.push('d5-default-off-static-fallback')

  // Phase 2: Configure ImageCard + Enable SceneVignetteControls via UI
  await openSettings(page)
  const imageCard = page.locator('[data-service="image"]')
  await imageCard.getByLabel('生图接口地址').fill(endpoint)
  await imageCard.getByLabel('生图模型').fill('flare-test-image')
  await imageCard.getByLabel('生图密钥').fill('SECRET_IMAGE_API_KEY_4455')
  await imageCard.getByRole('button', { name: '保存生图连接' }).click()
  const savedImgSnap = await waitState((s) =>
    s.modelSettings?.status === 'saved'
    && s.modelSettings?.services?.image === true
    && s.modelSettings?.imageService?.model === 'flare-test-image'
    && s.worldScenes?.settings.availableTargets.some((t) => t.key === 'service' && t.available),
  'IMAGE_SERVICE_SAVED')
  assert.ok(!JSON.stringify(savedImgSnap).includes('SECRET_IMAGE_API_KEY_4455'), 'API key must not appear in snapshot')
  assert.ok(!(await page.locator('[data-settings="user"]').innerText()).includes('SECRET_IMAGE_API_KEY_4455'), 'API key must not appear in DOM')

  await openSettingsGroup(page, '她的生活与书桌')
  const controls = page.locator('[data-scene-controls]')
  await controls.locator('[data-scene-enabled]').check()
  await controls.locator('[data-scene-daily-calls]').fill('5')
  await controls.locator('[data-scene-save]').click()
  await waitState((s) => s.worldScenes?.settings.enabled === true, 'SCENES_ENABLED')
  await closeSettings(page)
  report.checks.push('settings-image-card-and-d5-enable-ui')

  // Phase 3: Wait for both generated vignettes, verify sanitization & zero leakage
  const readySnap = await waitState((s) =>
    ['outing-im04-yesterday', 'outing-im04-today'].every((id) =>
      s.worldScenes?.items.find((item) => item.visitId === id)?.status === 'ready',
    ),
  'BOTH_VIGNETTES_READY', 30_000)
  assert.equal(imageCalls.length, 2)
  for (const call of imageCalls) {
    assert.ok(!call.prompt.includes('PRIVATE_CHAT_SECRET_IM04_8822'), 'Image prompt leaked private chat text')
    assert.ok(call.prompt.includes('zero people') && call.prompt.includes('depictsCharacter is strictly false'), 'Image prompt must enforce scenery-only zero-people rule')
  }
  const blobDir = join(consumerDir, 'managed-artifacts', sha256(JSON.stringify([header.userId, header.characterId])), 'blobs')
  const blobFiles = await listFilesRecursive(blobDir)
  assert.ok(blobFiles.length >= 2)
  for (const bf of blobFiles) {
    const rawBlob = await readFile(bf)
    assert.ok(!rawBlob.includes(Buffer.from('SECRET_UPSTREAM_METADATA_9911')), `Sanitized blob still contained tEXt canary: ${bf}`)
  }

  await page.getByRole('navigation', { name: '书签' }).getByRole('button', { name: '日程', exact: true }).click()
  const genImg = todayCard.locator('img[data-vignette-source="generated"]')
  await genImg.waitFor({ state: 'visible' })
  await genImg.evaluate(async (img) => {
    if (!img.complete) await new Promise((r) => { img.onload = r })
  })
  assert.equal(await genImg.evaluate((img) => img.naturalWidth), 400)
  assert.equal(await genImg.evaluate(img => getComputedStyle(img).objectFit), 'contain')
  assert.equal(new Set(imageCalls.map(call => call.prompt)).size, 2)
  const shot02 = join(shotDir, '02-schedule-generated.png')
  await page.screenshot({ path: shot02 })
  const closeup = join(shotDir, 'paper-closeup.png')
  await todayCard.screenshot({ path: closeup })
  report.screenshots.push(closeup)
  report.screenshots.push(shot02)
  const firstTodaySha = readySnap.worldScenes.items.find((i) => i.visitId === 'outing-im04-today').artifact.sha256
  report.checks.push('generated-vignette-sanitized-and-rendered')

  // Phase 4: Diary Read-Only Vignette Illustration
  await page.getByRole('navigation', { name: '书签' }).getByRole('button', { name: '日记', exact: true }).click()
  await page.locator('.diary-list').getByRole('button', { name: '翻开' }).first().click()
  const diaryGenImg = page.locator('[data-diary-vignettes] [data-visit-vignette="outing-im04-yesterday"] img[data-vignette-source="generated"]')
  await diaryGenImg.waitFor({ state: 'visible' })
  assert.equal(await diaryGenImg.evaluate((img) => img.naturalWidth), 400)
  assert.equal(await diaryGenImg.evaluate(img => getComputedStyle(img).objectFit), 'contain')
  const shot03 = join(shotDir, '03-diary-vignette.png')
  await page.screenshot({ path: shot03 })
  report.screenshots.push(shot03)
  assert.ok(!chatCalls.some((c) => c.joined.includes('outing-im04') || c.joined.includes('flare-test-image')), 'Chat/diary prompt must stay free of scene generation details')
  report.checks.push('diary-read-only-scene-vignette')

  // Phase 5: Hide & Show
  await page.getByRole('navigation', { name: '书签' }).getByRole('button', { name: '日程', exact: true }).click()
  await todayCard.locator('[data-action="toggle-hide"]').click()
  await waitState((s) => s.worldScenes?.items.find((i) => i.visitId === 'outing-im04-today')?.hidden === true, 'VIGNETTE_HIDDEN')
  await todayCard.locator('.visit-vignette-hidden').waitFor({ state: 'visible' })
  assert.equal(await todayCard.locator('img').count(), 0)
  const shot05 = join(shotDir, '05-schedule-hidden.png')
  await page.screenshot({ path: shot05 })
  report.screenshots.push(shot05)

  await todayCard.locator('[data-action="toggle-hide"]').click()
  await waitState((s) => s.worldScenes?.items.find((i) => i.visitId === 'outing-im04-today')?.hidden === false, 'VIGNETTE_SHOWN')
  await todayCard.locator('img[data-vignette-source="generated"]').waitFor({ state: 'visible' })
  report.checks.push('artifact-hide-and-show')

  // Phase 6: Regenerate (keeps previous blob on disk)
  await todayCard.locator('[data-action="regenerate"]').click()
  const regenSnap = await waitState((s) => {
    const v = s.worldScenes?.items.find((i) => i.visitId === 'outing-im04-today')
    return v?.status === 'ready' && v.artifact?.sha256 && v.artifact.sha256 !== firstTodaySha
  }, 'VIGNETTE_REGENERATED', 30_000)
  const savedTodaySha = regenSnap.worldScenes.items.find((i) => i.visitId === 'outing-im04-today').artifact.sha256
  assert.ok(existsSync(join(blobDir, `${firstTodaySha}.blob`)), 'Regenerate must preserve previous blob')
  await todayCard.locator('img[data-vignette-source="generated"]').waitFor({ state: 'visible' })
  await page.waitForTimeout(200)
  const shot06 = join(shotDir, '06-schedule-regenerated.png')
  await page.screenshot({ path: shot06 })
  report.screenshots.push(shot06)
  report.checks.push('regenerate-preserves-prior-blob')

  // Phase 7: Failure Fallback on Fresh Observed Outing
  await closeActive()
  const rowsBeforeFail = (await readFile(todayJournal, 'utf8')).trim().split('\n').map(JSON.parse)
  const latestLifeRow = rowsBeforeFail.findLast((r) => r.type === 'life/state')
  const outingFail = makeOuting('outing-im04-fail', todayOutingEnd + 5_000, todayOutingEnd + 25_000, 'day', 'lca.place.bookstore.detail.3', '最下面一层书架留着一个窄窄的空位。')
  const failAtMs = rowsBeforeFail.at(-1).atMs + 100
  await appendFile(todayJournal, JSON.stringify({
    type: 'life/state',
    view: {
      ...latestLifeRow.view,
      settledUntilMs: failAtMs,
      outings: [...latestLifeRow.view.outings, outingFail],
      items: [...latestLifeRow.view.items, paperItem(outingFail, todayDayKey, '浅褐色的窄纸条，边沿略有压痕。')],
    },
    version: 1,
    seq: rowsBeforeFail.at(-1).seq + 1,
    atMs: failAtMs,
  }) + '\n', 'utf8')
  failNextImage = true

  await launchConsumer()
  const failSnap = await waitState((s) => {
    const item = s.worldScenes?.items.find((i) => i.visitId === 'outing-im04-fail')
    return item?.status === 'static-fallback' && item?.error !== null
  }, 'FAIL_OUTING_STATIC_FALLBACK', 20_000)
  assert.equal(failSnap.worldScenes.items.find((i) => i.visitId === 'outing-im04-today')?.artifact?.sha256, savedTodaySha)
  assert.equal(failSnap.worldScenes.items.find(i => i.visitId === 'outing-im04-fail').bookmark.paper, 'brown-pressed')
  assert.equal(failSnap.life.outings.length, 3, 'Failure must leave life.facts intact')
  report.checks.push('upstream-failure-falls-back-without-mutating-facts')

  // Phase 8: .lca-save Export, Post-Save Mutation & Restore
  const saveFile = join(runRoot, 'im04-scenes.lca-save')
  await instance.evaluate(({ dialog }, file) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: file })
  }, saveFile)
  assert.equal((await whenIdle(dispatch, { type: 'backup.export' })).status, 'accepted')
  await waitState((s) => s.backup?.status === 'exported', 'IM04_BACKUP_EXPORTED')

  const zip = await JSZip.loadAsync(await readFile(saveFile))
  const zipNames = Object.keys(zip.files)
  assert.ok(zipNames.some((n) => /^world-scenes-history\/[a-f0-9]{64}\.json$/.test(n)), 'Archive missing world-scenes-history JSON')
  assert.ok(zipNames.some((n) => /^world-scenes-history\/blobs\/[a-f0-9]{64}\.blob$/.test(n)), 'Archive missing scene PNG blob')
  for (const [name, entry] of Object.entries(zip.files)) {
    if (entry.dir) continue
    const buf = await entry.async('nodebuffer')
    const txt = buf.toString('utf8')
    assert.ok(!txt.includes('SECRET_IMAGE_API_KEY_4455'), `Archive leaked image key in ${name}`)
    if (name.startsWith('world-scenes-history/')) {
      assert.ok(!txt.includes('PRIVATE_CHAT_SECRET_IM04_8822'), `Archive leaked chat text in ${name}`)
    }
    assert.ok(!buf.includes(Buffer.from('SECRET_UPSTREAM_METADATA_9911')), `Archive contained tEXt canary in ${name}`)
  }

  // Post-save mutation: regenerate again so live sha differs from archived savedTodaySha
  failNextImage = false
  assert.equal((await dispatch({ type: 'world.scenes.regenerate', visitId: 'outing-im04-today' })).status, 'accepted')
  await waitState((s) => {
    const v = s.worldScenes?.items.find((i) => i.visitId === 'outing-im04-today')
    return v?.status === 'ready' && v.artifact?.sha256 && v.artifact.sha256 !== savedTodaySha
  }, 'POST_SAVE_REGEN', 30_000)

  await instance.evaluate(({ dialog, app }, file) => {
    app.relaunch = () => {}
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] })
  }, saveFile)
  assert.equal((await whenIdle(dispatch, { type: 'backup.import' })).status, 'accepted')
  const staged = await waitState((s) => s.backup?.status === 'awaiting-confirmation', 'IM04_BACKUP_IMPORTED')
  const closeWait = instance.waitForEvent('close')
  await dispatch({ type: 'backup.restore', restoreId: staged.backup.restoreId })
  await closeWait
  instance = undefined

  // Launch 4: Restored Historical Mode
  await launchConsumer()
  const restoredSnap = await snap()
  assert.equal(restoredSnap.backup?.status, 'restored')
  const restoredToday = restoredSnap.worldScenes?.items.find((i) => i.visitId === 'outing-im04-today')
  assert.ok(restoredToday, 'Restored schedule must include outing-im04-today')
  assert.equal(restoredToday.historical, true)
  assert.equal(restoredToday.canRegenerate, false)
  assert.equal(restoredToday.artifact?.sha256, savedTodaySha, 'Restore must show pre-mutation saved PNG')

  const rejectedRegen = await dispatch({ type: 'world.scenes.regenerate', visitId: 'outing-im04-today' })
  assert.equal(rejectedRegen.status, 'rejected')
  assert.equal(rejectedRegen.error.code, 'permission-denied')

  await page.getByRole('navigation', { name: '书签' }).getByRole('button', { name: '日程', exact: true }).click()
  const restoredCard = page.locator('[data-visit-vignette="outing-im04-today"]')
  await restoredCard.locator('img[data-vignette-source="generated"]').waitFor({ state: 'visible' })
  assert.equal(await restoredCard.locator('img').evaluate(img => getComputedStyle(img).objectFit), 'contain')
  assert.equal(await restoredCard.locator('[data-action="regenerate"]').count(), 0)
  assert.equal(await restoredCard.locator('[data-action="toggle-hide"]').count(), 0)
  await page.waitForTimeout(200)
  const shot07 = join(shotDir, '07-restored-historical.png')
  await page.screenshot({ path: shot07 })
  report.screenshots.push(shot07)
  report.checks.push('lca-save-restores-read-only-scene-vignette')

  report.ok = true
  console.log('Verified bookmark inset, generated texture, diary, hide/show, fallback and read-only restore.')
  await writeFile(evidencePath, JSON.stringify({
    ...report,
    imageCalls: imageCalls.length,
    chatCalls: chatCalls.length,
    shaFirst: sha256(firstTodaySha),
    shaSaved: sha256(savedTodaySha),
  }, null, 2))
} catch (error) {
  report.errors.push(error instanceof Error ? (error.stack ?? error.message) : String(error))
  await writeFile(evidencePath, JSON.stringify(report, null, 2)).catch(() => {})
  throw error
} finally {
  await closeActive()
  server.close()
}
