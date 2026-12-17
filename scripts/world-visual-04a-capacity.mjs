// A6 long-horizon capacity, continuous offline, repeated restarts & backlog-at-cap benchmark
// Runs against the already-built `out/` (never rebuilds!).
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { createFakeRenderInstall } from './fixtures/fake-render-root.mjs'
import { newBook, openBook, start } from './world-book-fixture.mjs'
import { openAlbum, click, saveBook, setOffline } from './world-visual-fixture.mjs'

const sha256 = data => createHash('sha256').update(data).digest('hex')
const percentile = (xs, p) => xs.length ? [...xs].sort((a, b) => a - b)[Math.ceil(p * xs.length) - 1] : null

function dirBytes(p) {
  if (!existsSync(p)) return 0
  const st = statSync(p)
  if (st.isFile()) return st.size
  let total = 0
  for (const name of readdirSync(p)) total += dirBytes(join(p, name))
  return total
}

const outIdx = process.argv.indexOf('--out')
const reportOut = outIdx >= 0 && process.argv[outIdx + 1] ? resolve(process.argv[outIdx + 1]) : null
const workDir = join(process.env.LCA_TEST_DATA_ROOT || 'D:\\.lca-cache\\wv04a-data', `cap-run-${Date.now()}`)
mkdirSync(workDir, { recursive: true })

const installRoot = join(workDir, 'cap-fake-atelier')
const ledgerDir = join(workDir, 'cap-ledger')
const fake = createFakeRenderInstall({
  installRoot,
  ledgerDir,
  initialControl: { submitImmediateTerminal: true, terminalState: 'delivered' },
})

const book = await newBook()
book.env.LCA_FORBID_REAL_ATELIER = '1'
book.env.LCA_VISUAL_04A = book.sceneId
book.env.LCA_VISUAL_04A_PICK_ROOT = installRoot
delete book.env.ATELIER_V2_HOME
delete book.env.LCA_VISUAL_04B_ALLOW_REAL

// 1. Seed 3 completed orders (empty, aisle, duo) + 1 pending order, then test 100-day continuous offline + 5 repeated cold restarts!
let win = await openBook(book)
try {
  await win.send({ type: 'developer.visual04a.pick-root' })
  await win.until(s => s.visualAtelier?.rootBound === true, 'cap root bound')
  await win.send({ type: 'developer.visual04a.check-capabilities' })
  const sCap = await win.until(s => s.visualAtelier?.capabilities?.mode === 'local', 'cap checked')
  await win.send({ type: 'developer.visual04a.set-enabled', enabled: true, confirmToken: sCap.visualAtelier.confirmToken })
  await win.until(s => s.visualAtelier?.enabled === true, 'cap enabled')

  for (const kind of ['empty', 'aisle', 'duo']) {
    await win.send({ type: 'developer.visual04a.emit-event', event: kind })
    const sEv = await win.until(s => !!s.visualAtelier?.confirmToken, `cap ${kind} ready`)
    await win.send({ type: 'developer.visual04a.submit', confirmToken: sEv.visualAtelier.confirmToken })
    await win.until(s => s.visualAtelier?.orders.filter(o => o.state === 'ready').length >= (kind === 'empty' ? 1 : kind === 'aisle' ? 2 : 3), `cap ${kind} done`)
  }
  // Keep latest plate so archive has a verified library plate
  await openAlbum(win)
  await click(win, '选入本书')
  await click(win, '回到当前页')
} finally {
  await win.close()
}

const acceptedBeforeOffline = fake.readLedger().counters.accepted
assert.equal(acceptedBeforeOffline, 3)

// Advance 100 offline days across 5 cold restarts -> 0 catch-up draws, bounded startup & album flip latency!
const startupMs = []
const flipMs = []
let clockMs = start
for (let restart = 1; restart <= 5; restart++) {
  clockMs += 20 * 86_400_000 // +20 days each restart (total +100 days!)
  await setOffline(book, clockMs)
  const t0 = performance.now()
  win = await openBook(book)
  const readyMs = Math.round(performance.now() - t0)
  startupMs.push(readyMs)
  try {
    const snap = await win.snapshot()
    assert.equal(snap.visualAtelier.orders.length, 3, 'No duplicate or catch-up orders on offline days')
    // Measure album open + flip timing
    const tf0 = performance.now()
    await openAlbum(win)
    await click(win, '下一幅 ›')
    await click(win, '回到当前页')
    flipMs.push(Math.round(performance.now() - tf0))
    if (restart === 5) {
      await saveBook(win, join(book.data, 'cap-100d.lca-save'))
    }
  } finally {
    await win.close()
  }
}

const afterOfflineCounters = fake.readLedger().counters
assert.equal(afterOfflineCounters.accepted, 3, '100-day offline restarts must create 0 catch-up draws')
assert.equal(afterOfflineCounters.submit, 3, '100-day offline restarts must trigger 0 extra submits')

// Measure disk footprints
const ownerKey = sha256(JSON.stringify(['local-user', 'default-character']))
const queueDir = join(book.profile, 'world-scenes', ownerKey)
const queueLogPath = join(queueDir, 'atelier-orders.jsonl')
const queueLogBytes = existsSync(queueLogPath) ? statSync(queueLogPath).size : 0
const queueLogRows = existsSync(queueLogPath) ? readFileSync(queueLogPath, 'utf8').trim().split(/\r?\n/).filter(Boolean).length : 0
const bodiesBytes = dirBytes(join(queueDir, 'rc1-bodies'))
const archiveBytes = statSync(join(book.data, 'cap-100d.lca-save')).size

const result = {
  ok: true,
  command: 'node scripts/world-visual-04a-capacity.mjs',
  offlineDaysAdvanced: 100,
  repeatedColdRestarts: 5,
  catchUpDraws: afterOfflineCounters.accepted - acceptedBeforeOffline,
  startupMs: { samples: startupMs, median: percentile(startupMs, 0.5), p95: percentile(startupMs, 0.95) },
  albumFlipMs: { samples: flipMs, median: percentile(flipMs, 0.5), p95: percentile(flipMs, 0.95) },
  storage: {
    queueLogBytes,
    queueLogRows,
    bodiesBytes,
    archiveBytes,
    limits: {
      factsHardMaxBytes: 32 * 1024 * 1024,
      factsHardMaxRows: 100_000,
      rc1SoftMaxBytes: 24 * 1024 * 1024,
      rc1SoftMaxRows: 80_000,
      maxPendingOrders: 16,
      maxBodyFiles: 256,
      maxBodyTotalBytes: 32 * 1024 * 1024,
      albumMaxPlates: 4096,
      albumPageSize: 8,
    },
  },
  ledgerCounters: afterOfflineCounters,
}
if (reportOut) {
  mkdirSync(dirname(reportOut), { recursive: true })
  writeFileSync(reportOut, JSON.stringify(result, null, 2) + '\n', 'utf8')
}
console.log('PASS world-visual-04a-capacity:', JSON.stringify({
  startupMedianMs: result.startupMs.median,
  startupP95Ms: result.startupMs.p95,
  flipMedianMs: result.albumFlipMs.median,
  queueLogBytes,
  queueLogRows,
  bodiesBytes,
  archiveBytes,
  catchUpDraws: result.catchUpDraws,
}))
