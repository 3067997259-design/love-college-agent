// The same instant can close a segment, record an event and start another segment.
// A completed tool read, a delivered statement and a joint memory are three distinct things.
import assert from 'node:assert/strict'
import { rename } from 'node:fs/promises'
import { join } from 'node:path'
import { newBook, openBook, start } from './world-book-fixture.mjs'
import { tool, turn, withBookModel } from './world-book-turn.mjs'
import { latest, minute, restoreBook, saveBook, setClock, tripRef, walk } from './world-visual-fixture.mjs'
import { chat, line } from './world-writer-conversation.mjs'

export async function witness() {
  const swing = 'lca.place.swing'
  let book = await newBook()
  let win = await openBook(book)
  const move = (q, args, reply) => walk(book, win, q, args, reply)
  const approach = async (q, action, target, reply) => tripRef(await move(q, { action, target }, reply))
  try {
    await setClock(win, start + minute)
    const plan = tripRef(await move('你要自己去荡秋千吗？', { action: 'propose', place: swing, party: 'solo' }, '去坐一坐。'))
    const alone = tripRef(await move('去吧。', { action: 'depart', target: plan, party: 'solo' }, '出门啦。'))
    const trip = await latest(win)
    assert.equal(trip.attendance, undefined)
    await setClock(win, trip.startsAtMs + 2 * minute)
    const joined = await approach('我想和你一起待一会儿。', 'join', alone, '来吧。')
    assert.match(await win.page.locator('.writer-line').innerText(), /正在同行/)
    const here = await chat(book, win, '一起看看天吧。', [], '好呀。')
    assert.equal(here.ref.worldFacts.writer.attending, true)
    const solo = await approach('我先走，你再玩一会。', 'leave', joined, '待会儿见。')
    const segment = (await latest(win)).attendance[0]
    assert.equal(segment.joinedAtMs, segment.leftAtMs)
    assert.equal(segment.end, 'leave')
    assert.deepEqual(segment.witnessedIds, [])
    assert.match(await move('我可以晚点来。', { action: 'join', target: alone }, '那就晚点。'), /false/)
    assert.equal((await latest(win)).attendance.length, 1)
    await setClock(win, trip.acquiredAtMs)
    const event = (await win.until(s => s.life.outings.at(-1)?.visit?.events.length, 'an observation during the absence')).life.outings.at(-1).visit.events[0]
    const again = await approach('我回来啦，再坐坐？', 'join', solo, '这边给你留了位置。')
    assert.notEqual(joined, again)
    const together = await latest(win)
    assert.equal(together.attendance.length, 2)
    assert.equal(together.attendance[1].joinedAtMs, event.atMs)
    assert.deepEqual(together.attendance.map(a => a.witnessedIds), [[], []])
    assert.match(await move('再等一等。', { action: 'leave', target: joined }, '好。'), /false/)
    assert.match(await move('我又来了。', { action: 'return', target: solo }, '还坐着呢。'), /false/)
    assert.deepEqual(await latest(win), together)
    const lookup = observer => tool('life_recall', { mode: 'latest', observer, factId: event.id })
    const query = (observer, reply = '我核对过了。') => turn(book, win, '核对一下这次的记录。', [lookup(observer)], reply)
    const check = async (shared, label) => {
      const own = await query('taozi')
      assert.ok(own.includes(event.id) && !own.includes('together'), label + ' own')
      const present = await query('together')
      assert.ok(!present.includes(event.id) && present.includes('false'), label + ' co-presence')
      const heard = await query('shared')
      assert.equal(heard.includes(event.id), shared, label + ' delivery')
      assert.equal(heard.includes('sharedDay'), shared)
      if (shared) assert.ok(heard.includes('2026-01-05'))
    }
    await check(false, 'join')
    await withBookModel(book, async model => {
      await model.set([lookup('taozi'), { ...line(event.text), delayMs: 60_000 }])
      const old = (await win.snapshot()).task.id
      await win.send({ type: 'message.send', text: '刚才发生了什么？' })
      const running = await win.until(s => s.task?.id !== old && s.task?.status === 'running' &&
        s.activities.some(a => a.taskId === s.task.id && a.templateId === 'life.recall' && a.status === 'completed'), 'successful recall before interruption')
      await win.send({ type: 'turn.stop', taskId: running.task.id })
      const stopped = await win.until(s => s.task?.id === running.task.id && s.task.status === 'aborted', 'interruption confirmed')
      assert.ok(!stopped.messages.some(m => m.text === event.text))
    })
    await check(false, 'interrupted')
    await query('taozi', event.text)
    await check(true, 'delivered')
    await move('我们回去吧。', { action: 'return', target: again }, '到家了。')
    const final = await latest(win)
    assert.equal(final.status, 'cut_short')
    assert.deepEqual(final.attendance.map(a => a.end), ['leave', 'return'])
    await win.close()
    win = await openBook(book)
    assert.deepEqual(await latest(win), final)
    await check(true, 'cold')
    await win.close()
    await rename(join(book.profile, 'world-index'), join(book.data, 'retained-index'))
    win = await openBook(book)
    assert.deepEqual(await latest(win), final)
    await check(true, 'rebuild')
    const archive = join(book.data, 'writer.lca-save')
    const id = await saveBook(win, archive)
    await win.close()
    const restored = await restoreBook(archive, id, trip.returnsAtMs + minute)
    book = restored.book
    win = restored.win
    assert.deepEqual(await latest(win), final)
    await check(true, 'restored')
    console.log('PASS C3 same-instant boundaries, stale join/leave/return, interrupted and delivered, cold restart, rebuilt index and restored book')
  } finally { await win.close() }
}
