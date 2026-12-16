import assert from 'node:assert/strict'
import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { newBook, openBook } from './world-book-fixture.mjs'
import { cards, click, minute, openAlbum, readPlate, setOffline } from './world-visual-fixture.mjs'
import { allowOrders, checkOrder, denied, order } from './world-visual-simulator.mjs'
import { journal, photo } from './world-writer-conversation.mjs'

export const day = minute * 1440

// The old selected shop image stays on screen even when a new candidate arrives.
export async function outcome(win, sim, mode) {
  const previous = await win.snapshot()
  if (!sim) {
    assert.equal(previous.visualLab, undefined)
    assert.equal(previous.illustrations, undefined)
    return
  }
  const [shop] = await cards(win)
  assert.equal(shop.status, 'selected')
  await allowOrders(win, 2)
  sim.control.mode = mode
  const cmd = order()
  await win.send(cmd)
  if (mode === 'normal') {
    await checkOrder(win, cmd, 'ready', 'charged')
    assert.equal((await cards(win)).length, 2)
    assert.match(await win.page.locator('.plate-heading').innerText(), /旧书店/)
    sim.control.mode = 'dimensions'
    const wrong = order()
    await win.send(wrong)
    await checkOrder(win, wrong, 'failed', 'charged', 'integrity')
    assert.equal((await cards(win)).length, 2)
  } else {
    if (mode === 'rejected') await checkOrder(win, cmd, 'rejected', 'charged', 'rejected')
    else await checkOrder(win, cmd, 'unknown', 'uncertain', 'unavailable')
    assert.equal((await cards(win)).length, 1)
  }
  assert.equal(sim.stats.starts, mode === 'normal' ? 2 : 1)
  assert.equal(sim.stats.starts, sim.stats.posts)
  assert.equal(sim.stats.gets, mode === 'normal' ? 2 : 0)
  assert.equal(sim.stats.unverified, 0)
  assert.match(await win.page.locator('.plate-heading').innerText(), /旧书店/)
  assert.ok((await readPlate(win, shop.viewToken)).ok)
  const after = await win.snapshot()
  assert.deepEqual(after.writer, previous.writer)
  assert.deepEqual(after.life, previous.life)
  assert.deepEqual(after.work.current, previous.work.current)
  console.log('PASS C1/C4', mode, 'unchanged old page and scheduled return', JSON.stringify(sim.stats))
}

export async function blank(previous) {
  const book = await newBook()
  const win = await openBook(book)
  try {
    const state = await win.snapshot()
    assert.equal(state.illustrations, undefined)
    assert.equal(state.visualLab, undefined)
    assert.deepEqual(state.writer.documentIds, [])
    assert.notEqual(state.writer.book, previous.book)
    assert.equal(await win.page.locator('.composer-input').inputValue(), '')
    assert.ok(!state.messages.some(m => m.role === 'user' || m.text.includes(previous.secret)))
    assert.ok(!JSON.stringify(state).includes(previous.documentId))
    assert.ok(!JSON.stringify(state).includes(previous.token))
    assert.ok(!(await readPlate(win, previous.token)).ok)
    assert.equal(await denied(win, { type: 'message.send', address: previous.address, text: '不能改投' }), 'stale-candidate')
    assert.equal(await denied(win, { type: 'writer.detach', address: previous.address }), 'stale-candidate')
    assert.equal((await win.snapshot()).life.outings.length, 0)
    console.log('PASS C2/C5 blank new book, no foreign draft, token, files, chat or consent')
  } finally { await win.close() }
}

export async function gap(book, sim, previous) {
  // Keep the simulator listening to detect even a read-only probe on restart.
  const counts = sim && { ...sim.stats }
  const before = await journal(book)
  const time = previous.clock.nowMs + 100 * day
  const index = before.length
  const old = before.filter(row => row.type === 'work/checkpoint')
  assert.equal(old.length, 1)
  const file = join(previous.work.current.path, 'breeze.txt')
  const original = await stat(file)
  await setOffline(book, time)
  delete book.env.LCA_VISUAL_FIXTURES
  for (const pass of [1, 2]) {
    const win = await openBook(book)
    try {
      const state = await win.snapshot()
      assert.equal(state.life.settledUntilMs, time)
      assert.ok(state.life.interludes?.length)
      assert.equal(state.life.locationId, 'room')
      for (const trip of state.life.outings) {
        assert.deepEqual(trip.attendance, previous.life.outings.find(original => original.id === trip.id)?.attendance)
      }
      assert.equal(state.writer.address.attachment, null)
      assert.equal(await win.page.locator('.composer-input').inputValue(), '')
      assert.equal(await denied(win, { type: 'message.send', text: '过期', address: previous.writer.address }), 'stale-candidate')
      assert.ok(!state.messages.some(m => m.role === 'assistant' || m.role === 'user'))
      assert.equal(state.continuousWorks.items.length, 1)
      assert.equal(state.continuousWorks.items[0].checkpointId, old[0].id)
      assert.equal(state.continuousWorks.items[0].status, 'completed')
      assert.equal((await stat(file)).mtimeMs, original.mtimeMs)
      if (sim) {
        assert.equal(state.illustrations.total, 2)
        await openAlbum(win)
        await click(win, '下一幅 ›')
        assert.match(await win.page.locator('.plate-heading').innerText(), /旧书店/)
        await click(win, '放大')
        await click(win, '返回画页')
        if (pass === 1) await photo(win, 'writer-after-gap')
        await click(win, '回到当前页')
      } else assert.equal(state.illustrations, undefined)
      assert.deepEqual((await win.snapshot()).life, state.life)
    } finally { await win.close() }
    const suffix = (await journal(book)).slice(index)
    assert.equal(suffix.filter(r => r.type === 'life/delta' && r.calendar?.kind === 'gap').length, 1)
    assert.deepEqual(suffix.filter(r => ['user/message', 'assistant/message', 'work/checkpoint', 'work/delivery-seen',
      'model/attempt', 'work/activity', 'work/turn'].includes(r.type)).map(r => r.type), [])
    if (sim) assert.deepEqual(sim.stats, counts)
  }
  console.log('PASS C5', sim ? 'illustrated' : 'plain', '100 days, two restarts, one interlude, no replies, draws or repeated deliveries')
}
