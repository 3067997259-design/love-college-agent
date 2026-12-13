// Two isolated ordinary books. Only the synthetic clock and desktop file
// chooser are controlled. The app writes and restores its own private saves.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { mkdir, rename, writeFile } from 'node:fs/promises'
import { newBook, openBook, root } from './world-book-fixture.mjs'
import { openSettings } from './runtime-env.mjs'

const output = join(root, 'test-results/world-book/10')
await mkdir(output, { recursive: true })
const day = 86400000, start = Date.parse('2026-01-14T10:00:00+08:00')
const book = await newBook(), other = await newBook()
const early = join(book.data, 'first.lca-save'), late = join(book.data, 'second.lca-save')
const clock = (target, nowMs) => writeFile(join(target.profile, 'clock.json'), JSON.stringify({ nowMs, frozen: true, rate: 1 }))
const inspect = async win => (await win.snapshot()).life.people ?? []
const step = (win, nowMs) => win.send({ type: 'developer.clock', nowMs, frozen: true })

async function visit(win) {
  const people = await inspect(win)
  await win.send({ type: 'life.propose', place: 'lca.place.bookstore' })
  const plan = (await win.snapshot()).life.outings.at(-1)
  assert.equal(plan.status, 'proposed')
  await win.send({ type: 'life.depart', outingId: plan.id })
  await step(win, plan.acquiredAtMs - 1)
  assert.deepEqual(await inspect(win), people)
  // Reconcile on the next scheduled minute. The event itself must retain
  // its observation threshold, even when the wake-up was later.
  await step(win, plan.acquiredAtMs + 60000)
  const seen = await win.until(s => s.life.outings.at(-1)?.visit?.events.length === 1, 'missing observation')
  assert.equal(seen.life.people?.length, 2)
  assert.equal(seen.life.outings.at(-1).status, 'away')
  assert.equal(seen.life.outings.at(-1).visit.events[0].atMs, plan.acquiredAtMs)
  await step(win, plan.returnsAtMs)
  await win.until(s => s.life.outings.at(-1)?.status === 'returned', 'missing return')
  assert.deepEqual(await inspect(win), seen.life.people)
  return seen.life.people
}

async function save(win, file) {
  await win.app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }) }, file)
  await win.send({ type: 'backup.export' })
  await win.until(s => s.backup.status === 'exported', 'export')
}

async function restore(file, expected) {
  let win = await openBook(other)
  try {
    await win.app.evaluate(({ dialog, app }, archive) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [archive] })
      app.relaunch = () => {}
    }, file)
    await openSettings(win.page)
    await win.send({ type: 'backup.import' })
    await win.until(s => s.backup.status === 'awaiting-confirmation', 'stage')
    const confirm = win.page.getByRole('alertdialog', { name: '恢复私人存档确认' }).getByRole('button', { name: '备份当前数据并恢复' })
    await confirm.waitFor()
    try {
      await Promise.all([win.app.waitForEvent('close'), confirm.click()])
    } catch (error) {
      if (!win.page.isClosed()) {
        const { backup } = await win.snapshot()
        console.error('Restore status', backup.status, backup.error?.code)
      }
      throw error
    }
  } finally { await win.close() }
  for (let iteration = 0; iteration < 2; iteration++) {
    await clock(other, start + 100 * day)
    win = await openBook(other)
    try {
      if (!iteration) assert.equal((await win.snapshot()).backup.status, 'restored')
      assert.deepEqual(await inspect(win), expected)
    } finally { await win.close() }
  }
  console.log('Verified restore and repeat start for', expected[0].latest.dayKey)
}

async function checkSheet(win, expected, shot) {
  await win.page.getByRole('navigation', { name: '书签' }).getByRole('button', { name: '日程', exact: true }).click()
  await win.page.getByText('在旧书店遇见的人', { exact: true }).click({ timeout: 5000 })
  const sheet = win.page.locator('details.book-people[open]')
  const sections = sheet.locator('section')
  assert.equal(await sections.count(), 2)
  for (const [index, person] of expected.entries()) {
    const page = sections.nth(index)
    assert.equal(await page.locator('h3').innerText(), person.latest.label)
    const text = await page.innerText()
    assert.ok(text.includes(person.first.label) && text.includes(person.first.text))
    const metAgain = person.first.eventId !== person.latest.eventId
    assert.equal(text.includes('再遇'), metAgain)
    assert.ok(text.includes(person.latest.text))
    assert.equal(await page.locator('time').count(), metAgain ? 2 : 1)
    assert.doesNotMatch(text, /person:|event:|sessionId|null|undefined/)
  }
  assert.ok(await sheet.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
  await sheet.screenshot({ path: join(output, shot) })
}

await clock(book, start)
let win = await openBook(book)
let first, second
try {
  assert.deepEqual(await inspect(win), [])
  first = await visit(win)
  assert.deepEqual(first.map(p => p.first.label), ['店主', '翻图鉴的来客'])
  assert.ok(first.every(p => p.name === null && p.first.eventId === p.latest.eventId))
  assert.notEqual(first[0].id, first[1].id)
  await save(win, early)
  await checkSheet(win, first, 'first.png')
  await win.close()
  await clock(book, start + day)
  win = await openBook(book)
  assert.deepEqual(await inspect(win), first)
  second = await visit(win)
  assert.deepEqual(second.map(p => p.id), first.map(p => p.id))
  assert.deepEqual(second.map(p => p.first), first.map(p => p.first))
  assert.deepEqual(second.map(p => p.latest.label), ['老板', '上次那位来客'])
  await save(win, late)
  await checkSheet(win, second, 'reunion.png')
  await win.close()
  await rename(join(book.profile, 'world-index'), join(book.data, 'saved-index'))
  win = await openBook(book)
  assert.deepEqual(await inspect(win), second)
  console.log('Verified observations, schedule, two identities, revised labels and a cold index.')
} finally { await win.close() }

await clock(other, start + 100 * day)
await restore(late, second)
await restore(early, first)
const report = { synthetic: true, ordinaryBook: true, daysToRestore: 100, observations: 4, distinctPeople: 2,
  firstLabels: first.map(p => p.first.label), laterLabels: second.map(p => p.latest.label),
  identitiesStable: true, noInventedNames: true, rebuiltIndex: true, separateProfileRestores: 2, startsPerRestore: 2,
  earlierSaveOmitsReunion: true, screens: ['first.png', 'reunion.png'] }
await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n')
console.log(JSON.stringify(report))
