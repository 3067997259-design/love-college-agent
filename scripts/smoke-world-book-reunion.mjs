// Real schedule, frozen clock and isolated ordinary profile. No model, image or network.
import assert from 'node:assert/strict'
import { mkdir, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { newBook, openBook, root, start } from './world-book-fixture.mjs'

const dir = join(root, 'test-results/world-book/12')
await mkdir(dir, { recursive: true })
const book = await newBook()
const day = 86400000
const setTime = days => writeFile(join(book.profile, 'clock.json'), JSON.stringify({ nowMs: start + days * day, frozen: true, rate: 1 }))
let win = await openBook(book)
try {
  await win.send({ type: 'life.propose', place: 'lca.place.bookstore' })
  const plan = (await win.snapshot()).life.outings.at(-1)
  await win.send({ type: 'life.depart', outingId: plan.id })
  await win.send({ type: 'developer.clock', nowMs: plan.returnsAtMs, frozen: true })
  await win.until(s => s.life.story?.pending === 'revisit', 'meeting')
  await win.close()
  await setTime(100)
  win = await openBook(book)
  const { life } = await win.snapshot()
  const first = life.interludes
  assert.equal(first.length, 1)
  assert.ok(first[0].entries.some(e => e.text.includes('窗边')))
  assert.equal(life.story.latest.dayOnly, true)
  await win.close()
  await rename(join(book.profile, 'world-index'), join(book.data, 'old-index'))
  await setTime(200)
  win = await openBook(book)
  const pages = (await win.snapshot()).life.interludes
  assert.equal(pages.length, 2)
  assert.deepEqual(pages[1], first[0])
  assert.equal(pages[0].entries.length, 0)
  await win.page.getByRole('navigation', { name: '书签' }).getByRole('button', { name: '日程', exact: true }).click()
  const sheet = win.page.locator('details.book-interludes')
  assert.equal(await sheet.locator('section').count(), 0)
  await sheet.locator('summary').click({ timeout: 5000 })
  await sheet.getByText('这段时间没有记下新的见闻。').waitFor({ timeout: 5000 })
  await sheet.getByText('前一篇').click()
  const text = await sheet.innerText()
  assert.ok(text.includes('窗边'))
  assert.doesNotMatch(text, /sessionId|event:|person:|undefined|null|\d+:\d+/)
  assert.ok(await sheet.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
  await sheet.screenshot({ path: join(dir, 'interlude.png') })
  const picture = sheet.locator('[data-visit-vignette]')
  assert.equal(await picture.count(), 0)
  await sheet.getByText('看地点插图').first().click({ timeout: 5000 })
  await picture.locator('img[data-vignette-source="static-fallback"]').evaluate(img => img.decode(), undefined, { timeout: 5000 })
  assert.equal(await picture.locator('button').count(), 0)
  await sheet.getByText('后一篇').click()
  assert.equal(await picture.count(), 0)
  await sheet.locator('summary').click()
  assert.deepEqual((await win.snapshot()).life.interludes, pages)
  await win.send({ type: 'life.schedule', schedule: 'work' })
  await win.until(s => s.life.userSchedule === 'work', 'today')
  await writeFile(join(dir, 'report.json'), JSON.stringify({ synthetic: true, days: 200, pages: pages.length,
    daysWithEntries: first[0].entries.map(e => e.dayKey), coldIndex: true, quietPage: true, lazyStaticScene: true, scheduleChange: true }, null, 2) + '\n')
  console.log('Verified quiet and observed interludes, cold index, date precision and schedule change')
} finally { await win.close() }
