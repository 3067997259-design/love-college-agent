// pnpm test:world-visual-cost. No configured service, no automatic generation.
import assert from 'node:assert/strict'
import { mkdir, readdir, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { openBook, root } from './world-book-fixture.mjs'
import { hash, owner, round } from './world-book-replay.mjs'
import { century } from './world-visual-century.mjs'
import { cards, click, openAlbum, readPlate, restoreBook, saveBook, setOffline } from './world-visual-fixture.mjs'
import { journal } from './world-writer-conversation.mjs'

const dir = join(root, 'test-results', 'visual-persist-01')
const repeat = 3
const millis = t => round(performance.now() - t)
const percentile = (xs, p) => xs.length ? xs.toSorted((a, b) => a - b)[Math.ceil(p * xs.length) - 1] : null
async function bytes(path) {
  const info = await stat(path).catch(e => { if (e.code !== 'ENOENT') throw e })
  if (!info) return 0
  if (info.isFile()) return info.size
  let n = 0
  for (const name of await readdir(path)) n += await bytes(join(path, name))
  return n
}
const decode = (win, id) => win.page.waitForFunction(id => {
  const img = document.querySelector('.plate-window img')
  return img?.complete && img.naturalWidth && img.getAttribute('src') !== id
}, id, { timeout: 8000 }).then(handle => handle.dispose())

async function browse(win) {
  const times = []
  const t = performance.now()
  await openAlbum(win)
  await decode(win, null)
  const first = millis(t)
  // Include the page boundary (8 cards), frame scheduling and image decoding.
  for (let n = 0; n < 16; ++n) {
    const old = await win.page.locator('.plate-window img').getAttribute('src')
    const start = performance.now()
    await click(win, '下一幅 ›')
    await decode(win, old)
    times.push(millis(start))
  }
  await click(win, '回到当前页')
  return { first, times }
}
async function verify(win, plates, historical) {
  if (!plates.length) {
    assert.equal((await win.snapshot()).illustrations, undefined)
    return
  }
  const expected = new Map(plates.map(p => [p.id, p]))
  const first = (await win.snapshot()).illustrations
  assert.equal(first.total, plates.length)
  assert.equal(first.pages, Math.ceil(plates.length / 8))
  for (let page = 0; page < first.pages; ++page) {
    await win.send({ type: 'illustration.page', page })
    const batch = await cards(win)
    assert.ok(batch.length && batch.length <= 8)
    for (const row of batch) {
      const plate = expected.get(row.id)
      assert.ok(plate)
      assert.equal(row.historical, historical)
      assert.equal(row.status, 'selected')
      const png = await readPlate(win, row.viewToken)
      assert.deepEqual(png, { ok: true, sha256: plate.sha256, bytes: plate.bytes })
      expected.delete(row.id)
    }
  }
  assert.equal(expected.size, 0)
}
async function sample(group, pair) {
  const { book, now, plates, stats } = group
  const clock = now + 100 * 86400000
  await setOffline(book, clock)
  const t = performance.now()
  const win = await openBook(book)
  const ready = millis(t)
  const path = join(book.data, 'century.lca-save')
  let id
  try {
    const before = await win.snapshot()
    assert.equal(before.life.settledUntilMs, clock)
    assert.equal(before.life.interludes?.length, 1)
    assert.equal(before.visualLab, undefined)
    assert.equal(before.illustrations?.total ?? 0, stats.records)
    const snapshot = JSON.stringify(before.illustrations ?? null)
    assert.ok(snapshot.length < 8192 && !/base64|data:image|viewBytes/.test(snapshot))
    const turn = stats.records ? await browse(win) : null
    assert.deepEqual((await win.snapshot()).life, before.life)
    stats.samples.push({ pair, ready, first: turn?.first ?? null, flips: turn?.times ?? [] })
    stats.snapshotBytes = Buffer.byteLength(snapshot)
    console.log('sample', stats.mode, pair, ready, 'ms, median flip', percentile(turn?.times ?? [], .5))
    if (pair === repeat) {
      await verify(win, plates, false)
      id = await saveBook(win, path)
    }
  } finally { await win.close() }
  if (pair !== repeat) return
  stats.indexBytes = await bytes(join(book.profile, 'world-index'))
  stats.ledgerBytes = await bytes(join(book.profile, 'world-scenes', hash([owner.userId, owner.characterId]), 'illustrations.jsonl'))
  stats.runtimeBlobs = await bytes(join(book.profile, 'managed-artifacts', hash([owner.userId, owner.characterId]), 'blobs'))
  assert.equal(stats.runtimeBlobs, stats.uniqueBytes)
  stats.archiveBytes = await bytes(path)
  assert.ok(stats.archiveBytes)
  const rows = await journal(book)
  assert.equal(rows.filter(r => r.type === 'life/delta' && r.calendar?.kind === 'gap').length, 1)
  stats.modelAttempts = rows.filter(r => r.type === 'model/attempt' && r.status === 'started').length
  assert.equal(stats.modelAttempts, 0)
  const begin = performance.now()
  const restored = await restoreBook(path, id, clock)
  stats.restoreMs = millis(begin)
  try {
    await verify(restored.win, plates, true)
    stats.restored = (await restored.win.snapshot()).illustrations?.total ?? 0
    assert.equal(stats.restored, stats.records)
    assert.equal(await bytes(join(restored.book.profile, 'world-scenes-history', 'blobs')), stats.uniqueBytes)
  } finally { await restored.win.close() }
  stats.startMedianMs = percentile(stats.samples.map(r => r.ready), .5)
  const flips = stats.samples.flatMap(r => r.flips)
  stats.flipMedianMs = percentile(flips, .5)
  stats.flipP95Ms = percentile(flips, .95)
  console.log('verified', stats.mode, JSON.stringify({ ...stats, samples: stats.samples.length }))
}

await mkdir(dir, { recursive: true })
const groups = []
for (const mode of ['plain', 'same', 'distinct']) {
  const group = await century(mode)
  group.stats.samples = []
  console.log('seeded', mode, group.stats.schedule, group.stats.uniqueBytes)
  groups.push(group)
}
assert.equal(new Set(groups.map(g => g.stats.schedule)).size, 1)
for (let i = 0; i < repeat; ++i) {
  for (let j = 0; j < groups.length; ++j) await sample(groups[(j + i) % groups.length], i + 1)
}
await writeFile(join(dir, 'century.json'), JSON.stringify(groups.map(g => g.stats), null, 2) + '\n')
console.log('PASS 100 attended days, 100 absent days, no images / same bytes / different bytes, private restoration, limits')
