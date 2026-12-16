import assert from 'node:assert/strict'
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { newBook, openBook, root, start } from './world-book-fixture.mjs'
import { cards, click, coast, depart, latest, minute, openAlbum, readPlate, restoreBook,
  saveBook, setClock, sha, shop } from './world-visual-fixture.mjs'
import { allowOrders, checkOrder, connectBook, denied, order, server, simulatedPng } from './world-visual-simulator.mjs'

const dir = join(root, 'test-results/visual-persist-01')
await mkdir(dir, { recursive: true })
const sim = await server()
const book = connectBook(await newBook(), sim)
const archive = join(book.data, 'coast.lca-save')
const [first, interrupted, lost, mismatch] = [order(), order(), order(), order()]
let win, archiveId, kept
try {
  win = await openBook(book)
  await setClock(win, start + minute)
  await depart(book, win, coast)
  const trip = await latest(win)
  assert.equal(sim.stats.health, 0)
  const noBudget = order()
  await win.send(noBudget)
  await checkOrder(win, noBudget, 'failed', null, 'budget')
  assert.equal(sim.stats.health, 0)
  await allowOrders(win, 4)
  await Promise.all([win.send(first), win.send(first)])
  assert.equal((await checkOrder(win, first, 'ready', 'charged')).release, 'V1')
  assert.equal(sim.stats.starts, 1)
  await openAlbum(win)
  await click(win, '选入本书')
  kept = await readPlate(win, (await cards(win))[0].viewToken)
  assert.ok(kept.ok)
  assert.equal(kept.sha256, sha(simulatedPng('V1', false)))
  assert.notEqual(kept.sha256, sha(simulatedPng('V1')))
  await win.page.locator('.plate-window img').evaluate(img => img.decode())
  await win.page.screenshot({ path: join(dir, 'simulator-coast.png') })
  await click(win, '回到当前页')
  assert.deepEqual(await latest(win), trip)
  sim.control.release = 'V2'
  sim.control.mode = 'drop-status'
  await win.send(interrupted)
  assert.ok((await checkOrder(win, interrupted, 'unknown', 'uncertain', 'unavailable')).receipt)
  sim.control.release = 'V1'
  sim.control.mode = 'drop-accepted'
  await win.send(lost)
  assert.ok(!(await checkOrder(win, lost, 'unknown', 'uncertain', 'unavailable')).receipt)
  assert.equal(sim.stats.starts, 3)
  const before = { ...sim.stats }
  await win.close()
  sim.control.mode = 'normal'
  win = await openBook(book)
  await win.until(s => s.visualLab?.enabled, 'reopened simulator orders')
  await win.send(lost)
  await denied(win, order(lost.operationId, 'reconcile'))
  assert.deepEqual(sim.stats, before)
  await win.send(order(interrupted.operationId, 'reconcile'))
  assert.equal((await checkOrder(win, interrupted, 'ready', 'charged')).release, 'V2')
  assert.equal(sim.stats.posts, before.posts)
  assert.equal(sim.stats.polls, before.polls + 1)
  assert.equal(sim.stats.gets, before.gets + 1)
  assert.deepEqual((await cards(win)).map(c => c.release), ['V2', 'V1'])
  sim.control.mode = 'dimensions'
  await win.send(mismatch)
  await checkOrder(win, mismatch, 'failed', 'charged', 'integrity')
  const exhausted = order()
  await win.send(exhausted)
  await checkOrder(win, exhausted, 'failed', null, 'budget')
  assert.equal((await cards(win)).length, 2)
  assert.deepEqual(await latest(win), trip)
  const projection = JSON.stringify(await win.snapshot())
  assert.ok(!projection.includes(sim.endpoint.token))
  for (const run of sim.runs.values()) {
    assert.ok(!projection.includes(run.id))
    assert.equal(run.starts, 1)
    assert.ok(!run.body.includes(book.sceneId) && !run.body.includes(trip.id))
    assert.deepEqual(JSON.parse(run.body).context, { place: 'coast' })
  }
  assert.equal(sim.stats.unverified, 0)
  assert.equal(sim.stats.traps, 0)
  assert.equal(sim.stats.starts, 4)
  assert.equal(sim.stats.posts, 4)
  const trace = [...sim.runs.values()].map(({ release, starts, polls, gets }) => ({ release, starts, polls, gets }))
  console.log('PASS V02 duplicate click, same release GET after restart, unknown no receipt, damage and quota', sim.stats, trace)
  archiveId = await saveBook(win, archive)
  assert.equal((await readFile(archive)).includes(sim.endpoint.token), false)
  await win.close()
  const store = connectBook(await newBook(), sim)
  win = await openBook(store)
  await setClock(win, start + minute)
  await depart(store, win, shop)
  await allowOrders(win, 1)
  const unsupported = order()
  await win.send(unsupported)
  await checkOrder(win, unsupported, 'failed', null, 'unsupported')
  await win.send({ type: 'developer.visual.disable' })
  await denied(win, order())
  assert.equal(sim.stats.posts, 4)
  assert.equal((await cards(win)).length, 0)
  assert.equal((await latest(win)).place, shop)
  console.log('PASS V02 bookstore cannot be sent to a library or coast node')
} finally { try { await win?.close() } finally { await sim.close() } }

const restored = await restoreBook(archive, archiveId, start + 86400000)
try {
  win = restored.win
  const state = await win.snapshot()
  assert.equal(state.visualLab, undefined)
  await denied(win, first)
  assert.equal(state.illustrations.total, 1)
  const [card] = await cards(win)
  assert.ok(card.historical && card.release === 'V1')
  assert.deepEqual(await readPlate(win, card.viewToken), kept)
  console.log('PASS V02 service absent, verified V1 restored, zero jobs imported', kept.sha256)
} finally { await win.close() }
