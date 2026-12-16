// C1–C5. Only synthetic books, a frozen host clock and scripted local endpoints.
import assert from 'node:assert/strict'
import { openBook, start } from './world-book-fixture.mjs'
import { click, coast, depart, lab, latest, openAlbum, setOffline, tripRef, walk, withBookstore } from './world-visual-fixture.mjs'
import { tool, turn } from './world-book-turn.mjs'
import { connectBook, server } from './world-visual-simulator.mjs'
import { attachment, delayedSelection, deskWork, remoteChat, writerBook } from './world-writer-conversation.mjs'
import { blank, day, gap, outcome } from './world-writer-gap.mjs'
import { witness } from './world-writer-witness.mjs'

async function exercise(mode, sim) {
  const image = !!sim
  // On Jan 4 the adopted bookstore event really supplies a bookmark.
  const book = writerBook(await withBookstore(start - day))
  if (image) lab(connectBook(book, sim), 'A')
  await setOffline(book, start)
  const win = await openBook(book)
  let previous, auth, chat
  try {
    if (image) {
      await openAlbum(win)
      await click(win, '选入本书')
      await click(win, '回到当前页')
    }
    const target = await depart(book, win, coast)
    chat = await remoteChat(book, win, image)
    await outcome(win, sim, mode)
    const state = await win.snapshot()
    const bookmark = state.life.items.find(item => item.kind === 'lca.place.bookstore.bookmark')
    assert.ok(bookmark?.instance?.appearance)
    const facts = await turn(book, win, '还记得上次在旧书店拿到的那张书签吗？',
      [tool('life_recall', { observer: 'taozi', kind: 'item', mode: 'latest', place: 'lca.place.bookstore' })], '记得，那张书签还在。')
    assert.ok(facts.includes(bookmark.id) && facts.includes(bookmark.instance.appearance))
    assert.deepEqual((await win.snapshot()).life, state.life)
    assert.deepEqual((await win.snapshot()).visualLab, state.visualLab)
    if (mode === 'rejected' || mode === 'drop-accepted') return { chat }
    auth = await attachment(book, win, image)
    await deskWork(book, win, image)
    const joined = tripRef(await walk(book, win, '我也想和你一起走走。', { action: 'join', target }, '来听听海吧。'))
    const solo = tripRef(await walk(book, win, '我先走啦，你继续。', { action: 'leave', target: joined }, '回头见。'))
    assert.equal((await latest(win)).status, 'away')
    await walk(book, win, '你可以回去了。', { action: 'return', target: solo }, '已经回来了。')
    const trip = await latest(win)
    assert.equal(trip.status, 'cut_short')
    assert.deepEqual(trip.attendance.map(a => a.end), ['leave'])
    assert.equal(trip.attendance[0].witnessedIds.length, 0)
    console.log('PASS opening', mode, 'actual bookmark and appearance, joined and left, then explicit return')
    if (image) {
      await click(win, '‹ 上一幅')
      await click(win, '选入本书')
    }
    await win.page.locator('.composer-input').fill('这句没有发出')
    previous = await win.snapshot()
  } finally { await win.close() }
  await gap(book, sim, previous)
  return { chat, auth }
}
const control = await exercise('off')
for (const mode of ['normal', 'rejected', 'drop-accepted']) {
  const sim = await server()
  try {
    const result = await exercise(mode, sim)
    assert.deepEqual(result.chat, control.chat)
    if (result.auth) await blank(result.auth)
  } finally { await sim.close() }
}
await delayedSelection()
await witness()
