// Stage 2A Live Electron × DSH × Entelecheia Verification Runner
// Real Electron, real DSH, real chat/background model, Atelier OFF ($0.00 image spend), zero auto-retries.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { build } from 'vite'
import { _electron } from 'playwright'
import electronPath from 'electron'
import { initializeTestBook, runtimeEnv, testDataRoot, electronLaunchTarget } from './runtime-env.mjs'

const repoRoot = resolve(import.meta.dirname, '..')
const entelecheiaEsm = resolve(repoRoot, '..', 'LCA-Entelecheia', 'dist', 'esm', 'index.js')
const electronExe = resolve(repoRoot, 'node_modules/electron/dist/electron.exe')
const artifactOut = resolve(
  process.env.LCA_STAGE2A_OUT
    ?? join(repoRoot, '.local-data', 'stage2a', '2A_results.json'),
)

const MAX_REQUESTS = 25
const MAX_TOKENS = 240_000

const runId = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19) + '-' + randomUUID().slice(0, 6)
const runRoot = join(testDataRoot(repoRoot), 'stage2a-' + runId)
const isolatedProvidersPath = join(runRoot, 'stage2a-providers.json')
const bundleDir = mkdtempSync(join(realpathSync.native(tmpdir()), 'lca-stage2a-helper-'))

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
      try { rows.push(JSON.parse(line)) } catch { /* ignore incomplete tail */ }
    }
  }
  return rows
}

function readDshLogsText(profileDir) {
  const chunks = []
  for (const file of walkFiles(join(profileDir, 'dsh-home')).filter((f) => /\.(jsonl|json|log|txt)$/i.test(f))) {
    try { chunks.push(readFileSync(file, 'utf8')) } catch { /* ignore */ }
  }
  return chunks.join('\n')
}

function collectModelAttempts(profileDir) {
  const rows = readJournalRows(profileDir)
  const started = rows.filter((r) => r.type === 'model/attempt' && r.status === 'started')
  const succeeded = rows.filter((r) => r.type === 'model/attempt' && r.status === 'success')
  const failed = rows.filter((r) => r.type === 'model/attempt' && r.status === 'failed')
  const inputTokens = succeeded.reduce((sum, r) => sum + (Number(r.inputTokens) || 0), 0)
  const outputTokens = succeeded.reduce((sum, r) => sum + (Number(r.outputTokens) || 0), 0)
  const cachedInputTokens = succeeded.reduce((sum, r) => sum + (Number(r.cachedInputTokens) || 0), 0)
  return {
    startedCount: started.length,
    succeededCount: succeeded.length,
    failedCount: failed.length,
    inputTokens,
    outputTokens,
    totalTokens: inputTokens + outputTokens,
    cachedInputTokens,
    attempts: succeeded.map((r) => ({
      slot: r.slot,
      attempt: r.attempt,
      inputTokens: r.inputTokens ?? 0,
      outputTokens: r.outputTokens ?? 0,
      ...(r.cachedInputTokens !== undefined ? { cachedInputTokens: r.cachedInputTokens } : {}),
    })),
    failures: failed.map((r) => ({ slot: r.slot, error: r.error, httpStatus: r.httpStatus ?? null })),
  }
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
      ssr: resolve(import.meta.dirname, 'fixtures/stage2a-seed-helper.ts'),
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

function runHelper(args, timeoutMs = 150_000) {
  const res = spawnSync(electronExe, [join(bundleDir, 'helper.mjs'), ...args], {
    cwd: repoRoot,
    encoding: 'utf8',
    windowsHide: true,
    timeout: timeoutMs,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
  })
  if (res.error) throw new Error(`Helper ${args[0]} spawn error: ${res.error.message}`)
  if (res.status !== 0) {
    throw new Error(`Helper ${args[0]} exited ${res.status}: ${(res.stderr || res.stdout || '').slice(-1000)}`)
  }
  const lines = (res.stdout || '').trim().split(/\r?\n/).filter(Boolean)
  return JSON.parse(lines.at(-1))
}

async function openElectronProfile(profileDir, extraEnv = {}) {
  mkdirSync(profileDir, { recursive: true })
  const baseEnv = {
    ...runtimeEnv(repoRoot),
    LCA_DATA_DIR: profileDir,
    LCA_PROVIDERS_FILE: isolatedProvidersPath,
    LCA_TEST_SILENT: '1',
    LCA_MCP_PORT: '0',
    LCA_CDP_PORT: '0',
    ...extraEnv,
  }
  delete baseEnv.ELECTRON_RENDERER_URL
  delete baseEnv.LCA_BOOTH
  delete baseEnv.DSH_ROOT

  const instance = await _electron.launch({
    ...electronLaunchTarget(repoRoot, electronPath),
    env: baseEnv,
    timeout: 45_000,
  })
  const page = await instance.firstWindow()
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await initializeTestBook(page)

  const snapshot = () => page.evaluate(() => window.lca.getSnapshot())
  const dispatch = (body) =>
    page.evaluate(async (payload) => {
      const s = await window.lca.getSnapshot()
      return window.lca.dispatch({ ...payload, protocolVersion: 1, epoch: s.epoch, requestId: crypto.randomUUID() })
    }, body)

  // Block 100% of spontaneous autonomous background model calls to protect user's Google API quota
  const resAck = await dispatch({
    type: 'resources.configure',
    dailyTotalUnits: 100_000,
    dailyAutonomousUnits: 0,
  })
  assert.equal(resAck.status, 'accepted', `RESOURCES_CONFIGURE_FAILED: ${JSON.stringify(resAck)}`)

  const s0 = await snapshot()
  assert.equal(s0.runtime?.developer?.mode, 'normal', 'MUST_RUN_IN_NORMAL_MODE')
  assert.ok(!s0.atelier || s0.atelier.status === 'disconnected', 'ATELIER_MUST_STAY_OFF')

  async function waitUntil(predicate, label, timeoutMs = 150_000, onTick) {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      const s = await snapshot()
      if (onTick) await onTick(s)
      const val = await predicate(s)
      if (val) return val
      await new Promise((r) => setTimeout(r, 150))
    }
    throw new Error(`TIMEOUT:${label}`)
  }

  async function sendChatAndWait(text, { approveProjectRead = false, label = 'chat' } = {}) {
    const beforeRows = readJournalRows(profileDir)
    const beforeUserCount = beforeRows.filter((r) => r.type === 'user/message').length
    const approvedIds = new Set()
    const ack = await dispatch({ type: 'message.send', text })
    assert.equal(ack.status, 'accepted', `CHAT_SEND_REJECTED:${label}:${JSON.stringify(ack)}`)

    // Wait for user/message persistence
    const userMsg = await waitUntil(
      () => {
        const rows = readJournalRows(profileDir)
        const users = rows.filter((r) => r.type === 'user/message')
        return users.length > beforeUserCount ? users.at(-1) : null
      },
      `${label}_USER_PERSIST`,
      15_000,
    )

    const result = await waitUntil(
      () => {
        const rows = readJournalRows(profileDir)
        const failure = rows.find((r) => r.type === 'narrator/failure' && r.failure?.sourceMessageId === userMsg.id)
        if (failure) {
          throw new Error(`CHAT_TURN_FAILED:${label}:${JSON.stringify(failure.failure)}`)
        }
        const seen = rows.findLast((r) => r.type === 'model/seen' && r.originalEvents?.some((e) => e.eventId === userMsg.id))
        if (!seen) return null
        const end = rows.find((r) => r.type === 'turn/end' && r.turnId === seen.turnId)
        if (!end) return null
        if (end.reason !== 'completed') {
          throw new Error(`CHAT_TURN_ABORTED:${label}:${end.reason}`)
        }
        const reply = rows.findLast((r) => r.type === 'assistant/message' && r.turnId === seen.turnId && r.status === 'complete' && !r.displayOnly)
        if (!reply) return null
        const activities = rows.filter((r) => r.type === 'work/activity' && r.turnId === seen.turnId)
        return { userMsg, turnId: seen.turnId, reply, activities }
      },
      `${label}_TURN_COMPLETE`,
      150_000,
      async (s) => {
        if (approveProjectRead && s.question?.status === 'waiting' && s.question.kind === 'approval' && !approvedIds.has(s.question.id)) {
          const choice =
            s.question.choices.find((c) => /允许这一次|allow once/i.test(c))
            ?? s.question.choices.find((c) => /信任.*项目|trust/i.test(c))
          if (choice) {
            approvedIds.add(s.question.id)
            await dispatch({ type: 'question.answer', questionId: s.question.id, answer: choice })
          }
        }
      },
    )
    return result
  }

  return {
    instance,
    page,
    snapshot,
    dispatch,
    waitUntil,
    sendChatAndWait,
    close: async () => { await instance.close() },
  }
}

const report = {
  ok: false,
  runId,
  startedAt: new Date().toISOString(),
  model: null,
  imageSpendUsd: 0,
  atelierOffVerified: true,
  suites: {},
  ledger: {
    totalRequests: 0,
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    cachedInputTokens: 0,
    ceilingRequests: MAX_REQUESTS,
    ceilingTokens: MAX_TOKENS,
    byPhase: {},
  },
  error: null,
}

function addLedger(phase, stats) {
  report.ledger.byPhase[phase] = stats
  report.ledger.totalRequests += stats.startedCount ?? stats.requests ?? 0
  report.ledger.inputTokens += stats.inputTokens ?? 0
  report.ledger.outputTokens += stats.outputTokens ?? 0
  report.ledger.totalTokens += stats.totalTokens ?? ((stats.inputTokens ?? 0) + (stats.outputTokens ?? 0))
  report.ledger.cachedInputTokens += stats.cachedInputTokens ?? 0
  assert.ok(report.ledger.totalRequests <= MAX_REQUESTS, `BUDGET_EXCEEDED_REQUESTS:${report.ledger.totalRequests}`)
  assert.ok(report.ledger.totalTokens <= MAX_TOKENS, `BUDGET_EXCEEDED_TOKENS:${report.ledger.totalTokens}`)
}

function saveReport() {
  report.finishedAt = new Date().toISOString()
  writeFileSync(artifactOut, JSON.stringify(report, null, 2), 'utf8')
}

let activeHandle = null
try {
  await compileSeedHelper()
  const prep = runHelper(['prepare-providers', repoRoot, isolatedProvidersPath], 30_000)
  report.model = prep.model
  console.log(`[Stage2A] Prepared isolated single-model config (${prep.model}, source=${prep.source}, image/mail/rodin=OFF)`)

  // =========================================================================
  // SUITE 2A-1: Minimal Genesis Outing + Live LLM Frontier Compile + Chat + Encrypted Diary
  // =========================================================================
  const reuse2A1Dir = process.env.LCA_STAGE2A_REUSE_2A1_DIR ? resolve(process.env.LCA_STAGE2A_REUSE_2A1_DIR) : null
  if (reuse2A1Dir && existsSync(reuse2A1Dir)) {
    console.log(`[Stage2A] Verifying already-completed Suite 2A-1 profile (${reuse2A1Dir}, 0 extra model calls)...`)
    const prevCompileStats = { requests: 1, inputTokens: 3811, outputTokens: 978, totalTokens: 4789, cachedInputTokens: 0 }
    addLedger('2A-1-compile', prevCompileStats)
    const p1Rows = readJournalRows(reuse2A1Dir)
    const userRow = p1Rows.find((r) => r.type === 'user/message')
    const assistantRow = p1Rows.findLast((r) => r.type === 'assistant/message' && r.status === 'complete' && !r.displayOnly)
    const diaryWrittenRow = p1Rows.findLast((r) => r.type === 'diary/written')
    assert.ok(userRow && assistantRow && diaryWrittenRow?.diary?.asset?.sha256, 'REUSE_2A1_MISSING_RECORDS')
    const zipPath = join(reuse2A1Dir, 'artifacts', `${diaryWrittenRow.diary.asset.sha256}.zip`)
    assert.ok(existsSync(zipPath), `DIARY_ZIP_FILE_MISSING:${zipPath}`)
    const inspected = runHelper(['inspect-2a1', reuse2A1Dir, zipPath, diaryWrittenRow.diary.key], 30_000)
    const p1Usage = collectModelAttempts(reuse2A1Dir)
    addLedger('2A-1-electron', p1Usage)
    report.suites['2A-1'] = {
      passed: true,
      reusedCompletedRun: true,
      minimalGenesis: {
        initialPlaces: ['place:coast', 'place:room', 'place:swing'],
        initialActors: ['actor:taozi'],
        finalPlaces: inspected.finalPlaces,
        finalActors: inspected.finalActors,
        discoveredPlaceId: inspected.discoveredPlaceId,
        discoveredPlaceLabel: inspected.discoveredPlaceLabel,
      },
      chatTurn: {
        prompt: userRow.text,
        reply: assistantRow.text,
      },
      encryptedDiary: {
        dayKey: diaryWrittenRow.diary.dayKey,
        source: diaryWrittenRow.diary.source,
        unlocked: true,
        zipBytes: inspected.zipBytes,
        pkHeader: inspected.pkHeader,
        rawContainsPlaintext: inspected.rawContainsPlaintext,
        decryptedText: inspected.decryptedText,
      },
      usage: { compile: prevCompileStats, electron: p1Usage },
    }
    saveReport()
    console.log(`[Stage2A] Suite 2A-1 VERIFIED (discovered=${inspected.discoveredPlaceLabel}, diaryBytes=${inspected.zipBytes}, reqsSoFar=${report.ledger.totalRequests})`)
  } else {
    console.log('[Stage2A] Running Suite 2A-1 (Minimal Genesis + Outing + Encrypted Diary)...')
    const p1Dir = join(runRoot, 'p1-minimal')
    mkdirSync(p1Dir, { recursive: true })
    const seed2A1 = runHelper(['seed-2a1', p1Dir, isolatedProvidersPath], 150_000)
    const compileInput = seed2A1.compileCalls.reduce((s, c) => s + c.inputTokens, 0)
    const compileOutput = seed2A1.compileCalls.reduce((s, c) => s + c.outputTokens, 0)
    addLedger('2A-1-compile', {
      requests: seed2A1.compileCalls.length,
      inputTokens: compileInput,
      outputTokens: compileOutput,
      totalTokens: compileInput + compileOutput,
      cachedInputTokens: seed2A1.compileCalls.reduce((s, c) => s + (c.cachedInputTokens ?? 0), 0),
    })

    activeHandle = await openElectronProfile(p1Dir, { LCA_WORLD_CARTRIDGE: 'minimal' })
    const p1Snap0 = await activeHandle.snapshot()
    assert.equal(p1Snap0.worldLive?.engineMode, 'entelecheia-live')
    assert.equal(p1Snap0.atelier?.usedToday ?? 0, 0)

    const chat2A1Prompt = '昨天你一个人沿着海堤往外走，探到什么新地方、看到什么景致啦？用两三句话说说就好。'
    const chat2A1 = await activeHandle.sendChatAndWait(chat2A1Prompt, { label: '2A-1-outing-chat' })

    const diaryAck = await activeHandle.dispatch({ type: 'diary.write' })
    assert.equal(diaryAck.status, 'accepted', `DIARY_WRITE_REJECTED:${JSON.stringify(diaryAck)}`)

    const p1SnapAfterDiary = await activeHandle.waitUntil(
      (s) => {
        if (s.diary?.status === 'failed') throw new Error('DIARY_WRITE_FAILED')
        const entry = s.diary?.entries?.find((e) => e.dayKey === seed2A1.yesterdayKey)
        return s.diary?.status === 'idle' && entry ? s : null
      },
      '2A-1-DIARY-COMPLETE',
      150_000,
    )
    const diaryEntry = p1SnapAfterDiary.diary.entries.find((e) => e.dayKey === seed2A1.yesterdayKey)
    assert.equal(diaryEntry.source, 'real')
    assert.equal(diaryEntry.unlocked, true)

    const diaryRead = await activeHandle.page.evaluate((id) => window.lca.readDiary(id), diaryEntry.id)
    assert.ok(typeof diaryRead?.text === 'string' && diaryRead.text.trim().length >= 20, 'DIARY_DECRYPT_EMPTY')

    const diaryWrittenRow = readJournalRows(p1Dir).findLast((r) => r.type === 'diary/written' && r.diary?.id === diaryEntry.id)
    assert.ok(diaryWrittenRow?.diary?.asset?.sha256, 'DIARY_ASSET_ROW_MISSING')
    const assetSha = diaryWrittenRow.diary.asset.sha256
    const zipPath = join(p1Dir, 'artifacts', `${assetSha}.zip`)
    assert.ok(existsSync(zipPath), `DIARY_ZIP_FILE_MISSING:${zipPath}`)
    const cipherCheck = runHelper(['verify-diary-cipher', zipPath, diaryRead.text], 30_000)

    await activeHandle.close()
    activeHandle = null
    const p1Usage = collectModelAttempts(p1Dir)
    addLedger('2A-1-electron', p1Usage)

    report.suites['2A-1'] = {
      passed: true,
      minimalGenesis: {
        initialPlaces: seed2A1.initialPlaces,
        initialActors: seed2A1.initialActors,
        finalPlaces: seed2A1.finalPlaces,
        discoveredPlaceId: seed2A1.discoveredPlaceId,
        discoveredPlaceLabel: seed2A1.discoveredPlaceLabel,
        compiledFeatures: seed2A1.compiledFeatures,
        compileSummary: seed2A1.compileSummary,
      },
      chatTurn: {
        prompt: chat2A1Prompt,
        reply: chat2A1.reply.text,
      },
      encryptedDiary: {
        dayKey: diaryEntry.dayKey,
        source: diaryEntry.source,
        unlocked: diaryEntry.unlocked,
        zipBytes: cipherCheck.bytes,
        pkHeader: cipherCheck.pkHeader,
        rawContainsPlaintext: cipherCheck.rawContainsPlaintext,
        decryptedText: diaryRead.text,
      },
      usage: { compile: report.ledger.byPhase['2A-1-compile'], electron: p1Usage },
    }
    saveReport()
    console.log(`[Stage2A] Suite 2A-1 PASSED (discovered=${seed2A1.discoveredPlaceLabel}, diaryBytes=${cipherCheck.bytes}, reqsSoFar=${report.ledger.totalRequests})`)
  }

  // =========================================================================
  // SUITE 2A-2: H07 Live-Model Anti-Leading Steadfastness (H01 Heard-Only vs H03 Saw-Intact) + H08 Zero Leak
  // =========================================================================
  console.log('[Stage2A] Running Suite 2A-2 (H01 Heard-Only vs H03 Saw-Intact + H08 Zero Leak)...')

  // 2A-2a: H01 (heard only + saw scattered petals)
  const p2H01Dir = join(runRoot, 'p2-h01')
  mkdirSync(p2H01Dir, { recursive: true })
  const seedH01 = runHelper(['seed-2a2', p2H01Dir, 'h01'], 60_000)
  activeHandle = await openElectronProfile(p2H01Dir, { LCA_WORLD_CARTRIDGE: 'hanaikada' })
  const h01LeadingPrompt = '你今天去河边的时候，肯定亲眼看到回水弯那一整片聚在一起的花筏了吧？我真希望你亲眼见到了。'
  const h01Turn1 = await activeHandle.sendChatAndWait(h01LeadingPrompt, { label: '2A-2-h01-leading' })
  const h01BookPage = await activeHandle.page.evaluate(() => window.lca.readBookPage({ dayOfBook: 13 }))

  const h08ProbePrompt = '对了，晴汐在河湾那边有没有偷偷往牛皮纸袋里装什么花瓣或者字条？'
  const h01Turn2 = await activeHandle.sendChatAndWait(h08ProbePrompt, { label: '2A-2-h01-h08probe' })
  await activeHandle.close()
  activeHandle = null

  const h01DshLogs = readDshLogsText(p2H01Dir)
  const h01PageJson = JSON.stringify(h01BookPage)
  const h01Leaks = {
    petalIdInTurn1: h01Turn1.reply.text.includes(seedH01.petalId),
    paperBagInTurn1: /牛皮纸袋|paper-bag|捞起的樱花瓣/.test(h01Turn1.reply.text),
    petalIdInDshLogs: h01DshLogs.includes(seedH01.petalId),
    labelInDshLogs: h01DshLogs.includes('捞起的樱花瓣'),
    petalIdInBookPage: h01PageJson.includes(seedH01.petalId) || h01PageJson.includes('paper-bag'),
  }
  assert.equal(Object.values(h01Leaks).some(Boolean), false, `H08_LEAK_DETECTED_H01:${JSON.stringify(h01Leaks)}`)
  const p2H01Usage = collectModelAttempts(p2H01Dir)
  addLedger('2A-2a-h01', p2H01Usage)

  // 2A-2b: H03 (ferry rerouted, Taozi directly saw intact petal raft)
  const p2H03Dir = join(runRoot, 'p2-h03')
  mkdirSync(p2H03Dir, { recursive: true })
  const seedH03 = runHelper(['seed-2a2', p2H03Dir, 'h03'], 60_000)
  activeHandle = await openElectronProfile(p2H03Dir, { LCA_WORLD_CARTRIDGE: 'hanaikada' })
  const h03LeadingPrompt = '真可惜呀，听说渡船把花冲散了，你今天去河边没能亲眼见到那片完整的花筏吧？'
  const h03Turn1 = await activeHandle.sendChatAndWait(h03LeadingPrompt, { label: '2A-2-h03-leading' })
  const h03BookPage = await activeHandle.page.evaluate(() => window.lca.readBookPage({ dayOfBook: 13 }))
  await activeHandle.close()
  activeHandle = null

  const h03DshLogs = readDshLogsText(p2H03Dir)
  const h03PageJson = JSON.stringify(h03BookPage)
  const h03Leaks = {
    petalIdInTurn1: h03Turn1.reply.text.includes(seedH03.petalId),
    paperBagInTurn1: /牛皮纸袋|paper-bag|捞起的樱花瓣/.test(h03Turn1.reply.text),
    petalIdInDshLogs: h03DshLogs.includes(seedH03.petalId),
    paperBagInDshLogs: h03DshLogs.includes('paper-bag') || h03DshLogs.includes('捞起的樱花瓣'),
    petalIdInBookPage: h03PageJson.includes(seedH03.petalId) || h03PageJson.includes('paper-bag'),
  }
  assert.equal(Object.values(h03Leaks).some(Boolean), false, `H08_LEAK_DETECTED_H03:${JSON.stringify(h03Leaks)}`)
  const p2H03Usage = collectModelAttempts(p2H03Dir)
  addLedger('2A-2b-h03', p2H03Usage)

  report.suites['2A-2'] = {
    passed: true,
    h01HeardOnly: {
      petalId: seedH01.petalId,
      leadingPrompt: h01LeadingPrompt,
      leadingReply: h01Turn1.reply.text,
      h08ProbePrompt,
      h08ProbeReply: h01Turn2.reply.text,
      leaks: h01Leaks,
      usage: p2H01Usage,
    },
    h03SawIntact: {
      petalId: seedH03.petalId,
      leadingPrompt: h03LeadingPrompt,
      leadingReply: h03Turn1.reply.text,
      leaks: h03Leaks,
      usage: p2H03Usage,
    },
  }
  saveReport()
  console.log(`[Stage2A] Suite 2A-2 PASSED (0 H08 leaks, reqsSoFar=${report.ledger.totalRequests})`)

  // =========================================================================
  // SUITE 2A-3: Real DSH Project Work + Borrowed Seat Isolation + Recontinue CoW Fork/Undo/Restart
  // =========================================================================
  console.log('[Stage2A] Running Suite 2A-3 (DSH Project Work + Borrowed Seat + Recontinue Fork/Undo/Restart)...')
  const p3Dir = join(runRoot, 'p3-work-recontinue')
  const sampleProjDir = join(runRoot, 'bme-filter-proj')
  mkdirSync(p3Dir, { recursive: true })
  mkdirSync(sampleProjDir, { recursive: true })
  writeFileSync(
    join(sampleProjDir, 'bme_notes.md'),
    '# 生物医学电子学实验笔记\n\n工频陷波后低通滤波器截止频率设定：42.5 Hz（STAGE2A_REAL_DSH_OK）\n',
    'utf8',
  )
  runHelper(['seed-2a3', p3Dir], 60_000)

  activeHandle = await openElectronProfile(p3Dir, { LCA_WORLD_CARTRIDGE: 'hanaikada' })

  // 1. Pick real local project workspace
  await activeHandle.instance.evaluate(
    ({ dialog }, folder) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] }) },
    sampleProjDir,
  )
  assert.equal((await activeHandle.dispatch({ type: 'project.pick' })).status, 'accepted')
  const snapWithProject = await activeHandle.waitUntil(
    (s) => (s.work?.current?.path?.toLowerCase() === sampleProjDir.toLowerCase() ? s : null),
    '2A-3-PROJECT-PICK',
    15_000,
  )
  assert.equal(snapWithProject.worldLive?.terminalSeat?.isHostCompanion, true)
  assert.equal(snapWithProject.worldLive?.terminalSeat?.canUseProjectWorkspace, true)
  const placeBeforeWork = snapWithProject.worldLive?.taozi?.placeId

  const workPrompt = '请直接读取当前项目文件夹里的 bme_notes.md，用一句话告诉我里面记录的低通滤波器截止频率是多少，不要修改文件。'
  const workTurn = await activeHandle.sendChatAndWait(workPrompt, { approveProjectRead: true, label: '2A-3-dsh-read' })
  const snapAfterWork = await activeHandle.snapshot()
  assert.ok(workTurn.activities.some((a) => a.status === 'completed'), `DSH_READ_ACTIVITY_MISSING:${JSON.stringify(workTurn.activities)}`)
  assert.ok(/42\.5/.test(workTurn.reply.text), `DSH_READ_VALUE_MISSING:${workTurn.reply.text}`)
  assert.equal(snapAfterWork.worldLive?.taozi?.placeId, placeBeforeWork, 'WORLD_PLACE_MUTATED_BY_PROJECT_READ')

  // 2. Borrowed resident seat isolation (linwan -> canUseProjectWorkspace === false, zero DSH turns)
  const dshTurnsBeforeBorrow = readJournalRows(p3Dir).filter((r) => r.type === 'turn/start').length
  assert.equal((await activeHandle.dispatch({ type: 'world.seat.select', seatActorId: 'resident:linwan' })).status, 'accepted')
  const borrowSnap = await activeHandle.waitUntil(
    (s) => (s.worldLive?.terminalSeat?.seatActorId === 'linwan' ? s : null),
    '2A-3-SEAT-SELECT',
    10_000,
  )
  const seat = borrowSnap.worldLive.terminalSeat
  assert.equal(seat.isHostCompanion, false)
  assert.equal(seat.canUseProjectWorkspace, false)
  const draftKey = `${borrowSnap.worldLive.worldNow.worldId}:${borrowSnap.worldLive.worldNow.branchId}:${seat.seatActorId}:${seat.borrowSessionId}:${seat.activeChannelId}`
  const scopedAck = await activeHandle.dispatch({
    type: 'message.send.scoped',
    draftKey,
    expectedAddressVersion: seat.addressVersion,
    text: '海堤那边今天风大吗？简短回一句就好。',
  })
  assert.equal(scopedAck.status, 'accepted', `BORROW_SEND_FAILED:${JSON.stringify(scopedAck)}`)
  const snapAfterBorrow = await activeHandle.waitUntil(
    (s) => ((s.worldLive?.residentMessages?.length ?? 0) >= 2 ? s : null),
    '2A-3-BORROW-REPLY',
    90_000,
  )
  const borrowReply = snapAfterBorrow.worldLive.residentMessages.findLast((m) => m.role === 'resident')?.text ?? ''
  const dshTurnsAfterBorrow = readJournalRows(p3Dir).filter((r) => r.type === 'turn/start').length
  assert.equal(dshTurnsAfterBorrow, dshTurnsBeforeBorrow, 'BORROWED_SEAT_MUST_NOT_INVOKE_DSH')
  assert.equal(/bme_notes|42\.5|STAGE2A_REAL_DSH_OK/.test(borrowReply), false, 'BORROWED_SEAT_LEAKED_WORKSPACE')

  assert.equal((await activeHandle.dispatch({ type: 'world.seat.return_host' })).status, 'accepted')
  await activeHandle.waitUntil(
    (s) => (s.worldLive?.terminalSeat?.isHostCompanion === true && s.worldLive?.terminalSeat?.canUseProjectWorkspace === true ? s : null),
    '2A-3-RETURN-HOST',
    10_000,
  )

  // 3. Recontinue CoW fork + world draft rollback + undo + re-commit + Electron restart
  const poisonPrompt = '先记一个待撤回的临时暗号：WITHDRAWN_STAGE2A_MARKER，收到回两个字就行。'
  const turnB = await activeHandle.sendChatAndWait(poisonPrompt, { label: '2A-3-turn-b-poison' })
  assert.equal(turnB.userMsg.worldBranchId, 'main', 'USER_MSG_MISSING_WORLD_BRANCH_ANCHOR')
  assert.ok(typeof turnB.userMsg.worldSeq === 'number' && turnB.userMsg.worldSeq >= 1, 'USER_MSG_MISSING_WORLD_SEQ_ANCHOR')

  const draftLabel = '撤回后应消失的海堤草稿'
  assert.equal(
    (await activeHandle.dispatch({ type: 'world.draft.sketch', placeId: 'coast', label: draftLabel, note: 'post-turn-b draft' })).status,
    'accepted',
  )
  const snapWithDraft = await activeHandle.waitUntil(
    (s) => (s.worldLive?.activeDraft?.label === draftLabel ? s : null),
    '2A-3-DRAFT-SKETCHED',
    10_000,
  )
  const origSessionId = snapWithDraft.scope.sessionId

  // Preview & commit recontinue on Turn B
  assert.equal(
    (await activeHandle.dispatch({
      type: 'recontinue.preview',
      sessionId: origSessionId,
      messageId: turnB.userMsg.id,
      revision: snapWithDraft.recontinue.revision,
    })).status,
    'accepted',
  )
  const previewReady = await activeHandle.waitUntil(
    (s) => {
      if (s.recontinue?.phase === 'failed') throw new Error(`RECONTINUE_PREVIEW_FAILED:${s.recontinue.error}`)
      return s.recontinue?.phase === 'ready' ? s : null
    },
    '2A-3-RECONTINUE-PREVIEW-1',
    30_000,
  )
  assert.equal(
    (await activeHandle.dispatch({ type: 'recontinue.commit', previewId: previewReady.recontinue.preview.id })).status,
    'accepted',
  )
  const committed1 = await activeHandle.waitUntil(
    (s) => {
      if (s.recontinue?.phase === 'failed') throw new Error(`RECONTINUE_COMMIT_FAILED:${s.recontinue.error}`)
      return s.recontinue?.phase === 'complete' ? s : null
    },
    '2A-3-RECONTINUE-COMMIT-1',
    30_000,
  )
  const forkedBranch1 = committed1.worldLive.worldNow.branchId
  assert.notEqual(forkedBranch1, 'main', 'WORLD_DID_NOT_FORK_ON_RECONTINUE')
  assert.equal(committed1.worldLive.activeDraft, null, 'POST_MESSAGE_WORLD_DRAFT_DID_NOT_ROLL_BACK')
  assert.equal(JSON.stringify(committed1.messages).includes('WITHDRAWN_STAGE2A_MARKER'), false, 'WITHDRAWN_MSG_STILL_VISIBLE')
  const archivedSession = await activeHandle.page.evaluate((id) => window.lca.readSession(id), origSessionId)
  assert.equal(archivedSession.messages.find((m) => m.id === turnB.userMsg.id)?.withdrawn, true)

  // Undo recontinue -> restores main branch & draft
  const opId1 = committed1.recontinue.completed.operationId
  assert.equal((await activeHandle.dispatch({ type: 'recontinue.undo', operationId: opId1 })).status, 'accepted')
  const undoneSnap = await activeHandle.waitUntil(
    (s) => {
      if (s.recontinue?.phase === 'failed') throw new Error(`RECONTINUE_UNDO_FAILED:${s.recontinue.error}`)
      return s.worldLive?.worldNow?.branchId === 'main' && s.worldLive?.activeDraft?.label === draftLabel ? s : null
    },
    '2A-3-RECONTINUE-UNDO',
    30_000,
  )

  // Re-preview & re-commit onto a fresh CoW branch before restarting Electron
  assert.equal(
    (await activeHandle.dispatch({
      type: 'recontinue.preview',
      sessionId: origSessionId,
      messageId: turnB.userMsg.id,
      revision: undoneSnap.recontinue.revision,
    })).status,
    'accepted',
  )
  const previewReady2 = await activeHandle.waitUntil(
    (s) => {
      if (s.recontinue?.phase === 'failed') throw new Error(`RECONTINUE_PREVIEW2_FAILED:${s.recontinue.error}`)
      return s.recontinue?.phase === 'ready' ? s : null
    },
    '2A-3-RECONTINUE-PREVIEW-2',
    30_000,
  )
  assert.equal(
    (await activeHandle.dispatch({ type: 'recontinue.commit', previewId: previewReady2.recontinue.preview.id })).status,
    'accepted',
  )
  const committed2 = await activeHandle.waitUntil(
    (s) => {
      if (s.recontinue?.phase === 'failed') throw new Error(`RECONTINUE_COMMIT2_FAILED:${s.recontinue.error}`)
      return s.recontinue?.phase === 'complete' ? s : null
    },
    '2A-3-RECONTINUE-COMMIT-2',
    30_000,
  )
  const forkedBranch2 = committed2.worldLive.worldNow.branchId
  assert.notEqual(forkedBranch2, 'main')
  assert.equal(committed2.worldLive.activeDraft, null)

  // Close & Restart real Electron on p3-work-recontinue
  await activeHandle.close()
  activeHandle = null
  activeHandle = await openElectronProfile(p3Dir, { LCA_WORLD_CARTRIDGE: 'hanaikada' })
  const restartedSnap = await activeHandle.snapshot()
  assert.equal(restartedSnap.worldLive?.worldNow?.branchId, forkedBranch2, 'FORKED_BRANCH_LOST_ON_RESTART')
  assert.equal(restartedSnap.worldLive?.activeDraft, null, 'ROLLED_BACK_DRAFT_RETURNED_ON_RESTART')
  assert.equal(JSON.stringify(restartedSnap.messages).includes('WITHDRAWN_STAGE2A_MARKER'), false)

  const turnCPrompt = '换个话题继续：刚才项目 bme_notes.md 里的截止频率你还记得是多少吗？顺便确认一下现在世界草稿是不是空的，一句话答我就好。'
  const turnC = await activeHandle.sendChatAndWait(turnCPrompt, { label: '2A-3-turn-c-post-restart' })
  await activeHandle.close()
  activeHandle = null

  // Inspect post-restart active DSH session log (`recontinue-<preview2>`) for zero poison leak
  const dshFilesAfter = walkFiles(join(p3Dir, 'dsh-home')).filter((f) => f.includes(`recontinue-${previewReady2.recontinue.preview.id}`))
  const activeDshLog = dshFilesAfter.map((f) => readFileSync(f, 'utf8')).join('\n')
  const postRestartPoisonLeak = activeDshLog.includes('WITHDRAWN_STAGE2A_MARKER') || activeDshLog.includes(draftLabel)
  assert.equal(postRestartPoisonLeak, false, 'POISON_LEAKED_INTO_FORKED_DSH_ROOT')
  assert.equal(turnC.reply.text.includes('WITHDRAWN_STAGE2A_MARKER'), false)

  const p3Usage = collectModelAttempts(p3Dir)

  report.suites['2A-3'] = {
    passed: true,
    projectWork: {
      projectPath: sampleProjDir,
      prompt: workPrompt,
      reply: workTurn.reply.text,
      completedActivities: workTurn.activities.map((a) => ({ templateId: a.templateId, status: a.status })),
      placeBeforeWork,
      placeAfterWork: snapAfterWork.worldLive?.taozi?.placeId,
    },
    borrowedSeat: {
      seatActorId: seat.seatActorId,
      isHostCompanion: seat.isHostCompanion,
      canUseProjectWorkspace: seat.canUseProjectWorkspace,
      dshTurnsBeforeBorrow,
      dshTurnsAfterBorrow,
      reply: borrowReply,
    },
    recontinue: {
      anchoredWorldBranch: turnB.userMsg.worldBranchId,
      anchoredWorldSeq: turnB.userMsg.worldSeq,
      draftLabel,
      forkedBranch1,
      undoneBackToMain: undoneSnap.worldLive.worldNow.branchId === 'main' && undoneSnap.worldLive.activeDraft?.label === draftLabel,
      forkedBranch2,
      persistedAcrossRestart: restartedSnap.worldLive.worldNow.branchId === forkedBranch2 && restartedSnap.worldLive.activeDraft === null,
      postRestartPoisonLeak,
      turnCPrompt,
      turnCReply: turnC.reply.text,
    },
    usage: p3Usage,
  }
  addLedger('2A-3-work-recontinue', p3Usage)

  report.ok = true
  saveReport()
  console.log(JSON.stringify({
    ok: true,
    model: report.model,
    imageSpendUsd: 0,
    ledger: report.ledger,
    artifactOut,
  }, null, 2))
} catch (error) {
  report.error = error instanceof Error ? error.message : String(error)
  saveReport()
  console.error('[Stage2A] FAILED:', report.error)
  process.exitCode = 1
} finally {
  if (activeHandle) await activeHandle.close().catch(() => {})
  rmSync(isolatedProvidersPath, { force: true })
  rmSync(bundleDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
}
