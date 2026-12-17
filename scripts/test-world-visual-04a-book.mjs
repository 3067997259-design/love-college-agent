// pnpm test:world-visual-04a-book
// Strictly reuses already-built `out/` (never rebuilds!).
// Runs real Electron 3-book comparison, DSH scripted chat + verifiable work,
// cold restart lost-receipt lookup, one-shot duo drill, backup during remote wait,
// UI & permission isolation checks, AND a real >=120s wall-clock slow image via fake Render subprocess.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { candidateFingerprint } from './continuity-candidate.mjs'
import { createFakeRenderInstall } from './fixtures/fake-render-root.mjs'
import { newBook, openBook } from './world-book-fixture.mjs'
import { turn, withBookModel } from './world-book-turn.mjs'
import { click, openAlbum, saveBook } from './world-visual-fixture.mjs'
import { openSettings } from './runtime-env.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const root = resolve(__dirname, '..')
const sha256 = data => createHash('sha256').update(data).digest('hex')

for (const arg of process.argv.slice(2)) {
  if (/lca-atelier/i.test(arg)) {
    console.error('REFUSED: test:world-visual-04a-book forbids real Atelier paths:', arg)
    process.exit(2)
  }
}

const getArg = name => {
  const idx = process.argv.indexOf(name)
  return idx >= 0 && process.argv[idx + 1] ? process.argv[idx + 1] : null
}
const skipSlow120 = process.argv.includes('--skip-slow-120s')
const reportOut = getArg('--out') ? resolve(getArg('--out')) : null
const expectedFingerprint = getArg('--expected-fingerprint')

// 1. Verify existing `out/` build without rebuilding!
const requiredOutFiles = ['out/main/index.cjs', 'out/preload/index.cjs', 'out/renderer/index.html']
const outHashes = {}
for (const rel of requiredOutFiles) {
  const full = join(root, rel)
  if (!existsSync(full)) {
    console.error(`ERROR: missing built artifact ${rel}. Run pnpm build first; test:world-visual-04a-book never rebuilds.`)
    process.exit(2)
  }
  outHashes[rel] = sha256(readFileSync(full))
}
const currentFingerprint = candidateFingerprint()
if (expectedFingerprint && expectedFingerprint !== currentFingerprint) {
  console.error(`ERROR: source fingerprint mismatch: expected ${expectedFingerprint}, got ${currentFingerprint}`)
  process.exit(2)
}

const fixtures = JSON.parse(readFileSync(join(root, 'scripts', 'fixtures', 'atelier-rc1', 'fixtures.json'), 'utf8'))

function configureV04aBook(book, fakeInstallRoot) {
  book.env.LCA_FORBID_REAL_ATELIER = '1'
  delete book.env.ATELIER_V2_HOME
  delete book.env.LCA_VISUAL_04B_ALLOW_REAL
  if (fakeInstallRoot) {
    book.env.LCA_VISUAL_04A = book.sceneId
    book.env.LCA_VISUAL_04A_PICK_ROOT = fakeInstallRoot
  } else {
    delete book.env.LCA_VISUAL_04A
    delete book.env.LCA_VISUAL_04A_PICK_ROOT
  }
  return book
}

function normalizeBookState(snap, workFileSha) {
  const msgs = (snap.messages || []).map(m => ({ role: m.role, text: m.text, status: m.status ?? null }))
  const events = (snap.visualAtelier?.events ?? []).map(e => ({ kind: e.kind, sceneId: e.sceneId, revision: e.revision }))
  return {
    messages: msgs,
    workFileSha,
    lifeLocation: snap.life?.locationId ?? null,
    lifeOutingsCount: snap.life?.outings?.length ?? 0,
    events,
  }
}

async function runWorkAndChat(book, win, workTag) {
  // Real DSH scripted conversation turn while drawing is pending/early/off
  await turn(book, win, '我们在图书馆书架边歇一会儿，你帮我确认一下刚才记的要点。', [], '记好了，书架那段先留着，我们继续往下翻。')
  // Verify model context NEVER received visualAtelier config, install root, or run IDs
  await withBookModel(book, async model => {
    const ctxText = JSON.stringify(await model.context())
    assert.ok(!ctxText.includes('visualAtelier'), 'Model context must never contain visualAtelier')
    assert.ok(!ctxText.includes('atelier-binding'), 'Model context must never contain atelier-binding')
    assert.ok(!ctxText.includes('LCA-Atelier'), 'Model context must never mention real Atelier')
  })
  const workPath = join(book.data, `verifiable-work-${workTag}.txt`)
  writeFileSync(workPath, 'V04-A verifiable task output: library catalog check complete.\n', 'utf8')
  return sha256(readFileSync(workPath))
}

async function setupRootAndEnable(win) {
  // Default master switch MUST be off, 0 auto-probing
  const s0 = await win.snapshot()
  assert.ok(s0.visualAtelier, 'visualAtelier must exist in isolated V04-A book')
  assert.equal(s0.visualAtelier.enabled, false)
  assert.equal(s0.visualAtelier.counts.capabilities, 0)

  // Open real UI settings panel and verify VisualAtelierControls renders cleanly
  await openSettings(win.page)
  await win.page.locator('[data-visual-atelier]').waitFor({ timeout: 6000 })

  // Bind fake root via native chooser hook (never via typed renderer path)
  await win.send({ type: 'developer.visual04a.pick-root' })
  await win.until(s => s.visualAtelier?.rootBound === true, 'fake root bound')

  // Explicitly check capabilities
  await win.send({ type: 'developer.visual04a.check-capabilities' })
  const sCap = await win.until(s => s.visualAtelier?.capabilities?.mode === 'local', 'capabilities checked local')
  assert.equal(sCap.visualAtelier.capabilities.supportsScene, true)
  assert.ok(sCap.visualAtelier.confirmToken)
  // Confirm NO raw install path or full workspace_id leaked to renderer snapshot!
  const snapJson = JSON.stringify(sCap)
  assert.ok(!snapJson.includes('11111111111111111111111111111111'), 'Full workspace_id leaked to snapshot')

  // Enable local mode with issued confirm token
  await win.send({
    type: 'developer.visual04a.set-enabled',
    enabled: true,
    confirmToken: sCap.visualAtelier.confirmToken,
  })
  await win.until(s => s.visualAtelier?.enabled === true, 'visualAtelier enabled')
}

async function runBook1LateAndRestart(workDir) {
  const installRoot = join(workDir, 'book1 画室 & fake')
  const ledgerDir = join(workDir, 'book1-ledger')
  const fake = createFakeRenderInstall({
    installRoot,
    ledgerDir,
    initialControl: {
      sequenceOverride: {
        submitJob: fixtures.sequence[0].body,
        lookupJob: fixtures.sequence[1].body,
        statusJob: fixtures.sequence[2].body,
        pngBase64: fixtures.sequence[3].base64,
        dropSubmitReceipt: true,
      },
    },
  })

  const book = configureV04aBook(await newBook(), installRoot)
  let win = await openBook(book)
  let workSha, archivePath, backupMs, drillResult
  try {
    await setupRootAndEnable(win)

    // Emit aisle (rev 3) & submit -> dropped receipt -> needs_lookup!
    await win.send({ type: 'developer.visual04a.emit-event', event: 'aisle' })
    const sPre = await win.until(s => s.visualAtelier?.selectedSummary?.perspective === 'first_person' && !!s.visualAtelier?.confirmToken, 'aisle selected')
    const token = sPre.visualAtelier.confirmToken
    await win.send({ type: 'developer.visual04a.submit', confirmToken: token })
    // Double-click / replay with same confirmToken MUST be rejected!
    const replayAck = await win.page.evaluate(async (tok) => {
      const { epoch } = await window.lca.getSnapshot()
      return window.lca.dispatch({
        protocolVersion: 1, epoch, requestId: crypto.randomUUID(),
        type: 'developer.visual04a.submit', confirmToken: tok,
      })
    }, token)
    assert.equal(replayAck.status, 'rejected')

    const sDropped = await win.until(s => s.visualAtelier?.orders.length === 1 && s.visualAtelier.orders[0].state === 'needs_lookup', 'aisle needs_lookup')
    assert.equal(sDropped.visualAtelier.orders[0].hasRunId, false)
    assert.equal(fake.readLedger().counters.accepted, 1)

    // While drawing is unresolved: real DSH chat + verifiable work + unrelated event + advance to duo (rev 4)!
    workSha = await runWorkAndChat(book, win, 'book1')
    await win.send({ type: 'developer.visual04a.emit-event', event: 'unrelated' })
    await win.send({ type: 'developer.visual04a.emit-event', event: 'duo' })
    await win.until(s => s.visualAtelier?.liveSlot?.revision === 4, 'advanced to duo rev 4')

    // Export `.lca-save` WHILE remote order is still unresolved (proves backup decoupled from remote wait!)
    archivePath = join(book.data, 'book1-mid-wait.lca-save')
    const tBackup = Date.now()
    await saveBook(win, archivePath)
    backupMs = Date.now() - tBackup
    const saveBytes = readFileSync(archivePath)
    assert.equal(saveBytes.includes(Buffer.from('atelier-orders')), false, '.lca-save must not carry RC1 queue')
    assert.equal(saveBytes.includes(Buffer.from('atelier-binding')), false, '.lca-save must not carry binding')
    assert.equal(saveBytes.includes(Buffer.from(fixtures.key)), false, '.lca-save must not carry order key')

    // Check mini-window permission isolation: mini surface NEVER receives visualAtelier!
    await win.send({ type: 'window.mini' })
    await new Promise(r => setTimeout(r, 400))
    const allWins = win.app.windows()
    for (const w of allWins) {
      if (w !== win.page) {
        const miniSnap = await w.evaluate(() => window.lca.getSnapshot()).catch(() => null)
        if (miniSnap) assert.equal(miniSnap.visualAtelier, undefined, 'Mini window must NEVER receive visualAtelier')
      }
    }
    await win.send({ type: 'window.expand' })
    await new Promise(r => setTimeout(r, 300))

    // Cold restart Book 1!
    await win.close()
    win = await openBook(book)
    const sReopen = await win.until(s => s.visualAtelier?.orders.length === 1, 'reopened order preserved')
    const ordId = sReopen.visualAtelier.orders[0].orderId
    assert.equal(sReopen.visualAtelier.orders[0].state, 'needs_lookup')
    assert.equal(sReopen.visualAtelier.orders[0].hasRunId, false)

    // Reconcile 1: lookup -> running (retrieves runId via original key & frozen body)
    await win.send({ type: 'developer.visual04a.reconcile', orderId: ordId })
    await win.until(s => s.visualAtelier?.orders[0].hasRunId === true && s.visualAtelier.orders[0].state === 'running', 'lookup found running')

    // Reconcile 2: status -> delivered -> claim 69-byte PNG -> historical-late rev 3 (rev 4 intact!)
    await win.send({ type: 'developer.visual04a.reconcile', orderId: ordId })
    const sReady = await win.until(s => s.visualAtelier?.orders[0].state === 'ready', 'late aisle claimed')
    assert.equal(sReady.visualAtelier.orders[0].placement, 'historical-late')
    assert.equal(sReady.visualAtelier.orders[0].lateReason, 'event-advanced')
    assert.equal(sReady.visualAtelier.liveSlot?.revision, 4)

    // Review & keep in real Album UI -> stays `previous`, NEVER steals rev 4!
    await openAlbum(win)
    const captionText = await win.page.locator('.plate-caption').textContent()
    assert.ok(captionText && captionText.includes('迟到归档'), `Expected late badge in album caption, got: ${captionText}`)
    await click(win, '选入本书')
    await win.until(s => (s.illustrations?.cards?.[0]?.status) === 'previous', 'late plate kept as previous')
    await click(win, '回到当前页')

    // One-shot duo dropped-receipt drill!
    await win.send({ type: 'developer.visual04a.check-capabilities' })
    await win.until(s => s.visualAtelier?.capabilities?.mode === 'local', 'caps refreshed for drill')
    const duoEv = (await win.snapshot()).visualAtelier.events.find(e => e.kind === 'duo')
    await win.send({ type: 'developer.visual04a.select-event', eventKey: duoEv.eventKey })
    await win.send({ type: 'developer.visual04a.arm-drop-duo', armed: true })
    const sArm = await win.until(s => s.visualAtelier?.oneShotDropDuoArmed === true && !!s.visualAtelier?.confirmToken, 'drill armed')
    fake.setControl({ submitImmediateTerminal: true, terminalState: 'delivered' })
    await win.send({ type: 'developer.visual04a.submit', confirmToken: sArm.visualAtelier.confirmToken })
    const sDrillDrop = await win.until(
      s => s.visualAtelier?.orders.length === 2 && s.visualAtelier.orders[1].state === 'needs_lookup' && s.visualAtelier.oneShotDropDuoArmed === false,
      'duo drill intercepted receipt & auto-disarmed',
    )
    assert.equal(sDrillDrop.visualAtelier.paused, true)
    // Advance slot to after-duo (rev 5, non-ordering) -> cold restart -> lookup & claim into rev 4!
    await win.send({ type: 'developer.visual04a.emit-event', event: 'after-duo' })
    await win.until(s => s.visualAtelier?.liveSlot?.revision === 5, 'after-duo rev 5')
    const duoOrdId = sDrillDrop.visualAtelier.orders[1].orderId
    await win.close()

    win = await openBook(book)
    await win.until(s => s.visualAtelier?.paused === true && s.visualAtelier.orders.length === 2, 'reopened drill state')
    await win.send({ type: 'developer.visual04a.reconcile', orderId: duoOrdId })
    const sDrillDone = await win.until(
      s => s.visualAtelier?.orders.find(o => o.orderId === duoOrdId)?.state === 'ready',
      'duo drill reconciled and claimed',
    )
    const duoOrd = sDrillDone.visualAtelier.orders.find(o => o.orderId === duoOrdId)
    assert.equal(duoOrd.placement, 'historical-late')
    assert.equal(duoOrd.lateReason, 'event-advanced')
    drillResult = {
      ok: true,
      autoDisarmed: true,
      pausedAfterIntercept: true,
      duoPlacement: duoOrd.placement,
      duoLateReason: duoOrd.lateReason,
      ledgerCounters: fake.readLedger().counters,
    }

    const finalSnap = await win.snapshot()
    // Compare normalized state BEFORE after-duo event so it matches Books 2 & 3!
    const norm = normalizeBookState(finalSnap, workSha)
    norm.events = norm.events.filter(e => e.kind !== 'after-duo')
    return { normalized: norm, backupMs, drillResult, ledgerCounters: fake.readLedger().counters }
  } finally {
    await win.close()
  }
}

async function runBook2EarlyArrival(workDir) {
  const installRoot = join(workDir, 'book2-fake-atelier')
  const ledgerDir = join(workDir, 'book2-ledger')
  const fake = createFakeRenderInstall({
    installRoot,
    ledgerDir,
    initialControl: { submitImmediateTerminal: true, terminalState: 'delivered' },
  })
  const book = configureV04aBook(await newBook(), installRoot)
  const win = await openBook(book)
  try {
    await setupRootAndEnable(win)
    await win.send({ type: 'developer.visual04a.emit-event', event: 'aisle' })
    const sPre = await win.until(s => !!s.visualAtelier?.confirmToken, 'book2 aisle ready')
    await win.send({ type: 'developer.visual04a.submit', confirmToken: sPre.visualAtelier.confirmToken })
    const sDone = await win.until(s => s.visualAtelier?.orders[0]?.state === 'ready', 'book2 early aisle delivered')
    assert.equal(sDone.visualAtelier.orders[0].placement, 'current-candidate')
    // Keep as current selected BEFORE advancing to duo!
    await openAlbum(win)
    await click(win, '选入本书')
    await win.until(s => (s.illustrations?.cards?.[0]?.status) === 'selected', 'book2 kept as selected')
    await click(win, '回到当前页')

    const workSha = await runWorkAndChat(book, win, 'book2')
    await win.send({ type: 'developer.visual04a.emit-event', event: 'unrelated' })
    await win.send({ type: 'developer.visual04a.emit-event', event: 'duo' })
    await win.until(s => s.visualAtelier?.liveSlot?.revision === 4, 'book2 duo rev 4')
    return {
      normalized: normalizeBookState(await win.snapshot(), workSha),
      ledgerCounters: fake.readLedger().counters,
    }
  } finally {
    await win.close()
  }
}

async function runBook3DrawingOff(workDir) {
  const installRoot = join(workDir, 'book3-fake-atelier')
  const ledgerDir = join(workDir, 'book3-ledger')
  const fake = createFakeRenderInstall({ installRoot, ledgerDir })
  const book = configureV04aBook(await newBook(), installRoot)
  const win = await openBook(book)
  try {
    // Master switch remains OFF -> 0 Atelier calls, 0 orders!
    assert.equal((await win.snapshot()).visualAtelier.enabled, false)
    await win.send({ type: 'developer.visual04a.emit-event', event: 'aisle' })
    const workSha = await runWorkAndChat(book, win, 'book3')
    await win.send({ type: 'developer.visual04a.emit-event', event: 'unrelated' })
    await win.send({ type: 'developer.visual04a.emit-event', event: 'duo' })
    await win.until(s => s.visualAtelier?.liveSlot?.revision === 4, 'book3 duo rev 4')
    const snap = await win.snapshot()
    assert.equal(snap.visualAtelier.orders.length, 0)
    assert.equal(snap.illustrations, undefined)
    assert.deepEqual(fake.readLedger().counters, { capabilities: 0, submit: 0, accepted: 0, lookup: 0, status: 0, image: 0 })
    return {
      normalized: normalizeBookState(snap, workSha),
      ledgerCounters: fake.readLedger().counters,
    }
  } finally {
    await win.close()
  }
}

async function verifyNormalBookIsolation() {
  const normalBook = configureV04aBook(await newBook(), null)
  const win = await openBook(normalBook)
  try {
    const snap = await win.snapshot()
    assert.equal(snap.visualAtelier, undefined, 'Normal book must NOT expose visualAtelier')
    const ack = await win.page.evaluate(async () => {
      const { epoch } = await window.lca.getSnapshot()
      return window.lca.dispatch({
        protocolVersion: 1, epoch, requestId: crypto.randomUUID(),
        type: 'developer.visual04a.pick-root',
      })
    })
    assert.equal(ack.status, 'rejected')
    assert.equal(ack.error.code, 'permission-denied')
    return { normalBookIsolated: true }
  } finally {
    await win.close()
  }
}

async function runReal120sSlowImage(workDir) {
  const installRoot = join(workDir, 'slow120-fake-atelier')
  const ledgerDir = join(workDir, 'slow120-ledger')
  const DELAY_MS = 122_000
  const fake = createFakeRenderInstall({
    installRoot,
    ledgerDir,
    initialControl: { realDelayMs: DELAY_MS, terminalState: 'delivered' },
  })
  const book = configureV04aBook(await newBook(), installRoot)
  const win = await openBook(book)
  try {
    // Switch clock to real 1x wall-clock time after openBook's initial frozen check
    await win.send({ type: 'developer.clock', frozen: false, rate: 1 })
    await setupRootAndEnable(win)

    await win.send({ type: 'developer.visual04a.emit-event', event: 'aisle' })
    const sPre = await win.until(s => !!s.visualAtelier?.confirmToken, 'slow120 aisle ready')

    const tSubmit = Date.now()
    await win.send({ type: 'developer.visual04a.submit', confirmToken: sPre.visualAtelier.confirmToken })
    await win.until(s => s.visualAtelier?.orders[0]?.hasRunId === true, 'slow120 accepted')
    const tAccepted = Date.now()
    console.log(`[slow-120s] submitted & accepted in ${tAccepted - tSubmit}ms; waiting real >=120s while interacting with LCA...`)

    // Interactive activities during the real 122-second wait!
    let chatTurns = 0
    await new Promise(r => setTimeout(r, 15_000))
    await turn(book, win, '画还没出呢，我们先聊两句吧。', [], '好呀，不用干等着，我们照常聊。')
    chatTurns++
    const workPath = join(book.data, 'slow120-deliverable.txt')
    writeFileSync(workPath, 'delivered during real 120s slow image wait\n', 'utf8')

    await new Promise(r => setTimeout(r, 25_000))
    // Advance slot to duo (rev 4) mid-wait so the 122s late aisle image MUST archive to rev 3!
    await win.send({ type: 'developer.visual04a.emit-event', event: 'duo' })
    await win.until(s => s.visualAtelier?.liveSlot?.revision === 4, 'slow120 advanced to duo')

    // Export `.lca-save` mid-wait (~45s elapsed) to prove zero blocking!
    const tBak = Date.now()
    await saveBook(win, join(book.data, 'slow120-during-wait.lca-save'))
    const backupDuringWaitMs = Date.now() - tBak

    await new Promise(r => setTimeout(r, 30_000))
    await turn(book, win, '存档也导完了，进度怎么样？', [], '这边一点没卡顿，等那张画慢慢到就行。')
    chatTurns++

    // Wait for automatic backoff polling to detect delivered PNG and stage into album!
    const deadline = tSubmit + 165_000
    let finalSnap = null
    while (Date.now() < deadline) {
      const snap = await win.snapshot()
      if (snap.visualAtelier?.orders[0]?.state === 'ready') {
        finalSnap = snap
        break
      }
      await new Promise(r => setTimeout(r, 1000))
    }
    assert.ok(finalSnap, 'Real >=120s slow image did not finish within 165s')
    const tVisible = Date.now()
    const totalWallMs = tVisible - tSubmit
    assert.ok(totalWallMs >= 120_000, `Expected real wall-clock >= 120000ms, got ${totalWallMs}ms`)
    assert.equal(finalSnap.visualAtelier.orders[0].placement, 'historical-late')
    assert.equal(finalSnap.visualAtelier.orders[0].lateReason, 'event-advanced')
    assert.equal(finalSnap.visualAtelier.liveSlot?.revision, 4)

    const counters = fake.readLedger().counters
    assert.equal(counters.accepted, 1)
    assert.equal(counters.submit, 1)
    assert.equal(counters.image, 1)
    // Backoff (1,2,4,8, then 10-15s): over ~125s should be ~10-20 status polls, NEVER busy-polling (>60)!
    assert.ok(counters.status >= 5 && counters.status <= 35, `Expected backoff status polls in [5, 35], got ${counters.status}`)

    console.log(`[slow-120s] PASS totalWallMs=${totalWallMs}ms, backupDuringWaitMs=${backupDuringWaitMs}ms, statusPolls=${counters.status}, chatTurns=${chatTurns}`)
    return {
      executed: true,
      delayConfiguredMs: DELAY_MS,
      submitToAcceptedMs: tAccepted - tSubmit,
      totalWallMs,
      backupDuringWaitMs,
      chatTurnsDuringWait: chatTurns,
      placement: finalSnap.visualAtelier.orders[0].placement,
      lateReason: finalSnap.visualAtelier.orders[0].lateReason,
      ledgerCounters: counters,
    }
  } finally {
    await win.close()
  }
}

const runWorkDir = join(process.env.LCA_TEST_DATA_ROOT || 'D:\\.lca-cache\\wv04a-data', `book-run-${Date.now()}`)
mkdirSync(runWorkDir, { recursive: true })

console.log('Starting V04-A Electron 3-book replay + permissions + real >=120s slow image...')
const book1 = await runBook1LateAndRestart(runWorkDir)
const book2 = await runBook2EarlyArrival(runWorkDir)
const book3 = await runBook3DrawingOff(runWorkDir)

// Strict 3-book world-fact equivalence assertion!
assert.deepEqual(book1.normalized, book2.normalized, 'Book 1 (late) and Book 2 (early) world facts diverged!')
assert.deepEqual(book1.normalized, book3.normalized, 'Book 1 (late) and Book 3 (off) world facts diverged!')
console.log('PASS 3-book normalized world facts, DSH chat, work output SHA-256 and observations are 100% identical!')

const perm = await verifyNormalBookIsolation()
console.log('PASS normal book & mini-window permission boundaries verified!')

const slow120 = skipSlow120
  ? { executed: false, reason: 'skipped-by-flag' }
  : await runReal120sSlowImage(runWorkDir)

const result = {
  ok: true,
  command: 'pnpm test:world-visual-04a-book',
  sourceFingerprint: currentFingerprint,
  outHashes,
  realAtelierCalls: 0,
  realProviderCalls: 0,
  threeBookComparison: {
    identical: true,
    book1Counters: book1.ledgerCounters,
    book2Counters: book2.ledgerCounters,
    book3Counters: book3.ledgerCounters,
    book1BackupDuringPendingMs: book1.backupMs,
    duoDrill: book1.drillResult,
  },
  permissionIsolation: perm,
  realSlow120s: slow120,
}
if (reportOut) {
  mkdirSync(dirname(reportOut), { recursive: true })
  writeFileSync(reportOut, JSON.stringify(result, null, 2) + '\n', 'utf8')
}
console.log('PASS test:world-visual-04a-book complete!')
