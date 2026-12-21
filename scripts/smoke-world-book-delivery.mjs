// Synthetic account, real Electron -> local DSH -> tool -> delivered reply.
// The developer endpoint is created only inside this test's fresh profile.
import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { account, recall, tool, turn } from './world-book-turn.mjs'
import { newBook, openBook, start } from './world-book-fixture.mjs'

const book = await newBook()
const dir = 'test-results/world-book/13'
await mkdir(dir, { recursive: true })
const end = start + 100 * 86400000

let win = await openBook(book)
try {
  await win.send({ type: 'life.propose', place: 'lca.place.bookstore' })
  const plan = (await win.snapshot()).life.outings.at(-1)
  await win.send({ type: 'life.depart', outingId: plan.id })
  await win.send({ type: 'developer.clock', nowMs: plan.returnsAtMs, frozen: true })
  await win.until(s => s.life.story?.pending === 'revisit', 'meeting')
  await win.close()
  await writeFile(join(book.profile, 'clock.json'), JSON.stringify({ nowMs: end, frozen: true, rate: 1 }))
  win = await openBook(book)
  const life = (await win.snapshot()).life
  const event = life.story.latest.id
  assert.equal(life.story.latest.dayOnly, true)
  await turn(book, win, '今天是工作日。', [tool('life_schedule', { schedule: 'work' })], '好，今天留在房间里。')
  assert.equal((await win.snapshot()).life.userSchedule, 'work')
  const before = await turn(book, win, '之前和我说过赴约的事吗？', [recall('shared')], '我还没跟你讲过。')
  assert.ok(before.includes('known') && /known[^a-z]{1,10}false/.test(before), 'shared should be unknown')
  const history = await turn(book, win, '后来你去看那箱旧书了吗？', [recall('taozi')], account)
  assert.ok(history.includes('retelling') && history.includes(event) && history.includes(account), 'missing verified observation')
  await win.close()
  win = await openBook(book)
  const after = await turn(book, win, '那次回来以后你和我说过吗？', [recall('shared')], '说过啦。')
  assert.ok(after.includes('sharedDay') && after.includes('2026-04-15') && after.includes(event), 'missing delivered evidence')
  assert.deepEqual((await win.snapshot()).life.interludes, life.interludes)
  await writeFile(join(dir, 'delivery.json'), JSON.stringify({ synthetic: true, localDsh: true, actualProjectWork: false,
    scheduleChanged: true, unknownBefore: true, retellingOffered: true, sharedAfterRestart: true, pagesUnchanged: true }, null, 2) + '\n')
  console.log('Verified local scripted DSH schedule and shared recall across restart')
} finally { await win.close() }
