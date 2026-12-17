// The simulation's active book uses actual observations. Library people are
// contract fixtures only and must not appear on either page of this book.
import assert from 'node:assert/strict'
import { mkdir, readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { openBook, start, visualReceipts } from './world-book-fixture.mjs'
import { cards, click, depart, lab, latest, openAlbum, readPlate, saveBook, setOffline, sha, shop, withBookstore } from './world-visual-fixture.mjs'
import { allowOrders, checkOrder, connectBook, denied, order, server } from './world-visual-simulator.mjs'

await mkdir(visualReceipts, { recursive: true })
const source = await withBookstore(start - 86_400_000)
await setOffline(source, start)
const sim = await server()
const book = lab(connectBook(source, sim), 'A')
const unsupported = order()
let win
try {
  win = await openBook(book)
  await openAlbum(win)
  await click(win, '选入本书')
  const earlier = await readPlate(win, (await cards(win))[0].viewToken)
  assert.ok(earlier.ok)
  await click(win, '回到当前页')
  await depart(book, win, shop)
  const observation = await latest(win)
  await allowOrders(win, 2)
  const before = (await win.snapshot()).worldScenes
  for (const field of [{ observer: 'user' }, { subjects: [] }, { workflow: 'lca-scene' }, { request: '请换张图' },
    { composition: {} }, { appearanceHash: '1'.repeat(64) }]) {
    assert.equal(await denied(win, { ...order(), ...field }), 'invalid-command')
  }
  await win.send(unsupported)
  const record = await checkOrder(win, unsupported, 'failed', null, 'unsupported')
  assert.deepEqual(record.limitations, ['place'])
  assert.equal(record.receipt, false)
  const hint = win.page.getByRole('complementary', { name: '插画未送出' })
  await hint.waitFor({ timeout: 5000 })
  assert.match(await hint.innerText(), /工作流不支持这个地点。没有下单，保留原画页。/)
  await openAlbum(win)
  const image = win.page.locator('.plate-window img')
  await image.evaluate(node => node.decode(), undefined, { timeout: 6000 })
  const frame = await win.page.screenshot({ path: join(visualReceipts, 'scene-fallback.png') })
  assert.deepEqual(await readPlate(win, (await cards(win))[0].viewToken), earlier)
  assert.deepEqual(await latest(win), observation)
  assert.equal((await cards(win)).length, 1)
  assert.equal(sim.stats.health, 0)
  await hint.getByRole('button', { name: '知道了' }).click()
  await hint.waitFor({ state: 'hidden', timeout: 3000 })
  await click(win, '回到当前页')
  const after = await win.snapshot()
  assert.deepEqual(after.worldScenes.settings, before.settings)
  for (const [key, value] of Object.entries(after)) {
    const projected = JSON.stringify(value) ?? ''
    const unexpected = /visual-scene|decisionHash|workflowHash|晴汐|lca\.place\.library|appearanceHash|synthetic-[0-9a-f]{64}/.exec(projected)
    assert.ok(!projected.includes(sim.endpoint.token), 'unexpected endpoint credential')
    assert.ok(!unexpected, 'unexpected ' + key + ' ' + unexpected?.[0])
  }
  console.log('PASS V03 unsupported place, kept original plate', earlier.sha256, 'screen', sha(frame))
  await win.close()
  win = await openBook(lab(book))
  await win.send(unsupported)
  assert.deepEqual((await checkOrder(win, unsupported, 'failed', null, 'unsupported')).limitations, ['place'])
  assert.equal((await win.snapshot()).visualLab.orders.length, 1)
  assert.deepEqual(await readPlate(win, (await cards(win))[0].viewToken), earlier)
  const paths = (await readdir(join(book.profile, 'world-scenes'), { recursive: true })).filter(p => p.endsWith('visual-orders.jsonl'))
  assert.equal(paths.length, 1)
  const journal = await readFile(join(book.profile, 'world-scenes', paths[0]), 'utf8')
  const entries = journal.trim().split('\n').slice(1).map(line => JSON.parse(line).data)
  assert.equal(entries.length, 1)
  const [first] = entries
  assert.equal(first.snapshot.version, 'lca.visual-scene/1')
  assert.deepEqual(first.snapshot.scene, first.scene)
  assert.equal(first.scene.visitId, observation.id)
  assert.equal(first.scene.occurrenceId, observation.visit.details[0].id)
  assert.equal(first.snapshot.environment.kind, 'bookstore')
  assert.equal(first.sent, false)
  assert.equal(first.intentHash, null)
  const save = join(book.data, 'scene.lca-save')
  await saveBook(win, save)
  const bytes = await readFile(save)
  for (const value of [first.composition.decisionHash, unsupported.operationId, sim.endpoint.token, 'lca.visual-scene/1']) {
    assert.equal(bytes.includes(value), false)
  }
  assert.deepEqual([sim.stats.health, sim.stats.posts, sim.stats.gets, sim.stats.starts], [0, 0, 0, 0])
  console.log('PASS V03 one local observation after reopen, no image task in save, 0 network / 0 holds')
} finally {
  try { await win?.close() } finally { await sim.close() }
}
