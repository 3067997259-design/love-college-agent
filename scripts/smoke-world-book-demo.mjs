import assert from 'node:assert/strict'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { newBook, openBook, resumeBook, root } from './world-book-fixture.mjs'

const output = join(root, 'test-results/world-book/02')
await mkdir(output, { recursive: true })
const cases = []
const shop = 'lca.place.bookstore'
let win
const state = async () => (await win.snapshot()).life
const story = async () => (await state()).bookLab
const panel = () => win.page.getByRole('region', { name: '书签故事' })
const open = async book => {
  win = await openBook(book)
  await panel().waitFor({ timeout: 5000 })
}
const click = async name => {
  await panel().getByRole('button', { name, exact: true }).click({ timeout: 5000 })
  await win.page.waitForFunction(() => !document.querySelector('.book-lab fieldset')?.disabled)
  assert.equal(await panel().getByRole('alert').count(), 0, name)
}
const shot = async name => {
  await win.page.locator('.book-lab').waitFor()
  await win.page.screenshot({ path: join(output, name + '.png'), animations: 'disabled' })
}
const next = async () => {
  const before = await story()
  await click(before.next.label)
  await win.until(s => s.clock.nowMs === before.next.atMs, 'CLOCK_NOT_ADVANCED')
  return state()
}
const verifyBook = async (target, count) => {
  const live = await state()
  assert.equal(live.locationId, target)
  assert.equal(live.items.length, count)
  if (target !== 'room') {
    assert.equal(await panel().getByText(/也可以先约她出门/).count(), 0)
    const image = (await win.snapshot()).companion.awayArt
    assert.ok(image?.key.startsWith(target === shop ? 'bookstore-' : 'coast-'))
    await win.page.locator('[data-art="' + image.key + '"]').first().waitFor({ timeout: 5000 })
  }
}
try {
  const normal = await newBook()
  await assert.rejects(resumeBook(normal.code))
  await assert.rejects(resumeBook('../book-123456'))
  win = await openBook(normal)
  assert.equal((await state()).bookLab, undefined)
  const ack = await win.page.evaluate(async () => window.lca.dispatch({ type: 'developer.book.mention',
    requestId: crypto.randomUUID(), epoch: (await window.lca.getSnapshot()).epoch, protocolVersion: 1 }))
  assert.equal(ack.error.code, 'permission-denied')
  await win.close()
  cases.push('ordinary developer book excluded')

  const book = await newBook({ lab: true })
  await open(book)
  assert.equal((await story()).entries.length, 0)
  await shot('start')
  await next()
  await verifyBook('lca.place.coast', 0)
  assert.equal((await story()).entries.length, 0)
  await shot('coast')
  const home = await next()
  const road = home.bookLab.entries[0]
  assert.equal(road.kind, 'road')
  assert.equal(home.bookLab.causeId, road.id)
  assert.equal(home.bookLab.pending, 'meet')
  await next()
  assert.equal((await story()).causeId, road.id)
  cases.push('unprompted discovery and overnight cause')
  await next()
  await verifyBook(shop, 0)
  assert.equal((await story()).pending, 'meet')
  await shot('bookstore')
  await next()
  await verifyBook('room', 1)
  const first = await state()
  assert.equal(first.items[0].kind, shop + '.bookmark')
  assert.match(first.items[0].instance.appearance, /圆孔/)
  assert.deepEqual(first.bookLab.entries.map(e => e.kind), ['road', 'meeting', 'bookmark'])
  assert.equal(first.bookLab.pending, 'revisit')
  assert.deepEqual(first.bookLab.entries[1].witnesses, ['taozi', 'shopkeeper'])
  assert.deepEqual(first.bookLab.entries[2].witnesses, ['taozi'])
  await shot('bookmark')
  await win.close()
  await open(await resumeBook(book.code))
  const recovered = await state()
  assert.deepEqual(recovered.bookLab, first.bookLab)
  assert.deepEqual(recovered.items, first.items)
  await next()
  await next()
  await verifyBook(shop, 1)
  const again = await next()
  assert.equal(again.bookLab.entries.at(-1).kind, 'revisit')
  assert.equal(again.bookLab.pending, null)
  assert.deepEqual(again.items, first.items)
  await next()
  await next()
  assert.equal((await state()).outings.length, 3)
  await win.close()
  await open(book)
  assert.deepEqual((await state()).items, first.items)
  assert.equal((await story()).entries.filter(e => e.kind === 'bookmark').length, 1)
  await win.close()
  const folder = join(book.profile, 'journals')
  const owner = join(folder, (await readdir(folder))[0])
  const records = []
  for (const name of (await readdir(owner)).filter(name => name.endsWith('.jsonl')).sort()) {
    records.push(...(await readFile(join(owner, name), 'utf8')).trim().split('\n').map(JSON.parse))
  }
  const frames = records.filter(row => row.type === 'developer/book-delta')
  assert.ok(frames.length)
  assert.equal(records.filter(row => row.type === 'life/state').length, 0)
  const itemWrites = frames.flatMap(frame => frame.patch.items).length
  assert.equal(itemWrites, 1)
  cases.push('revisit completed once, two restarts, quiet day, one saved item change')

  await open(await newBook({ lab: true }))
  await click('随口提起书店')
  await next()
  await verifyBook('lca.place.coast', 0)
  assert.match((await story()).thought, /多走十分钟/)
  assert.deepEqual((await story()).entries, [])
  await shot('detour')
  await next()
  assert.match((await story()).entries[0].text, /石阶/)
  await win.close()
  cases.push('a passing remark takes her on a detour without making a reservation')

  await open(await newBook({ lab: true }))
  await click('随口提起书店')
  assert.equal((await story()).remarkToday, true)
  assert.deepEqual((await state()).outings, [])
  assert.deepEqual((await story()).entries, [])
  await click('先忙工作')
  await click('邀请去旧书店')
  assert.equal((await state()).decisions.at(-1).outcome, 'rescheduled')
  assert.equal((await state()).outings.length, 0)
  await next()
  assert.equal((await story()).remarkToday, false)
  await click('邀请去旧书店')
  assert.equal((await state()).outings.at(-1).status, 'proposed')
  await verifyBook('room', 0)
  await click('出发')
  await verifyBook(shop, 0)
  await click('先忙工作')
  await verifyBook('room', 0)
  const cut = await state()
  assert.equal(cut.outings.at(-1).status, 'cut_short')
  assert.deepEqual(cut.bookLab.entries.map(e => e.kind), ['interruption'])
  await shot('interruption')
  await win.close()
  cases.push('remark, reschedule, invitation, departure, work interruption before observation')
  await open(await newBook({ lab: true }))
  await click('邀请去旧书店')
  await click('出发')
  await win.send({ type: 'message.send', text: '有件事情想请你帮我看看。' })
  const stopped = await win.until(s => s.life.locationId === 'room' && s.task?.status === 'completed', 'DSH_FOREGROUND')
  assert.equal(stopped.life.outings[0].status, 'cut_short')
  assert.equal(stopped.life.items.length, 0)
  assert.equal(stopped.life.bookLab.pending, 'meet')
  await next()
  await next()
  await verifyBook(shop, 0)
  await next()
  await verifyBook('room', 1)
  cases.push('DSH foreground interruption and next-day continuation')
  const report = { ok: true, synthetic: true, cases, deltaFrames: frames.length, itemWrites }
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n')
  console.log(JSON.stringify(report))
} catch (error) {
  console.error('Completed checks:', cases)
  if (win && !win.page.isClosed()) await win.page.screenshot({ path: join(output, 'failure.png') }).catch(() => {})
  throw error
} finally {
  await win?.close()
}
