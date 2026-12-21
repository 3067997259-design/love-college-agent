import assert from 'node:assert/strict'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { newBook, openBook, resumeBook, root, start } from './world-book-fixture.mjs'

const out = join(root, 'test-results/world-book/08')
const day = 86400000
await mkdir(out, { recursive: true })
const report = { synthetic: true, cases: [] }
async function exercise(book, action) {
  const win = await openBook(book)
  try {
    const panel = win.page.getByRole('region', { name: '书签故事' })
    const click = async name => {
      await panel.getByRole('button', { name, exact: true }).click({ timeout: 6000 })
      await win.page.waitForFunction(() => !document.querySelector('.book-lab fieldset')?.disabled)
      assert.equal(await panel.getByRole('alert').count(), 0, name)
    }
    const verify = async (outcome, filename) => {
      const snap = await win.until(s => s.life.bookLab?.interlude?.last?.outcome === outcome, 'MISSING_' + outcome)
      const result = snap.life.bookLab.interlude.last
      const review = panel.getByRole('region', { name: '间章回看' })
      await review.waitFor({ timeout: 6000 })
      assert.equal(await review.getAttribute('data-outcome'), outcome)
      assert.ok((await review.innerText()).includes(result.before))
      assert.ok((await review.innerText()).includes(result.after))
      assert.equal(await review.locator('li').count(), result.entries.length)
      assert.equal(await review.getByRole('button').count(), 0)
      assert.equal(snap.life.items.length, 1)
      assert.equal(snap.life.locationId, 'room')
      assert.equal(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1), true)
      if (filename) await review.screenshot({ animations: 'disabled', path: join(out, filename + '.png') })
      return snap.life
    }
    return await action({ ...win, click, panel, verify })
  } finally { await win.close() }
}

async function meet(offset) {
  const book = await newBook({ lab: true, interludes: true })
  await exercise(book, async ({ click, snapshot, until }) => {
    if (offset) {
      await click('分别 1 天')
      await click('分别 1 天')
      assert.equal((await snapshot()).clock.nowMs, start + offset)
    }
    await click('邀请去旧书店')
    await click('出发')
    await click('等她回来')
    const snap = await until(s => s.life.bookLab?.pending === 'revisit', 'MEETING')
    assert.equal(snap.life.items.length, 1)
    assert.equal(snap.clock.nowMs, start + offset + 3600000)
  })
  return resumeBook(book.code)
}
const ordinary = await newBook()
ordinary.env.LCA_BOOK_INTERLUDES = ordinary.sceneId
await exercise(ordinary, async ({ snapshot }) => assert.equal((await snapshot()).life.bookLab, undefined))
await exercise(await newBook({ lab: true }), async ({ snapshot, panel }) => {
  assert.equal((await snapshot()).life.bookLab.interlude, undefined)
  assert.equal(await panel.getByText('分别 100 天').count(), 0)
})

const book = await meet(0)
const visit = await exercise(book, async ({ click, verify }) => {
  await click('分别 100 天')
  return verify('revisit', 'revisit')
})
assert.deepEqual(visit.bookLab.interlude.last.entries.map(e => e.kind), ['revisit'])
assert.equal(visit.outings.length, 2)
assert.equal(visit.bookLab.interlude.last.untilMs, start + 100 * day + 3600000)
await exercise(book, async ({ verify, click }) => {
  assert.deepEqual((await verify('revisit')).bookLab, visit.bookLab)
  await click('分别 3 天')
  const quiet = await verify('quiet', 'quiet')
  assert.deepEqual(quiet.items, visit.items)
  assert.deepEqual(quiet.outings, visit.outings)
})
report.cases.push('ordinary and 02 isolation', '100 days, revisit and restart', 'quiet aftermath')

const late = await meet(2 * day)
await exercise(late, async ({ click, verify }) => {
  await click('分别 100 天')
  const expired = await verify('expired', 'missed')
  assert.equal(expired.outings.length, 1)
  assert.deepEqual(expired.bookLab.interlude.last.entries.map(e => e.kind), ['expired'])
  assert.equal(expired.bookLab.pending, null)
})
report.cases.push('missed appointment')

const closed = await meet(0)
// Advance the isolated virtual clock while Electron is actually closed.
await writeFile(join(closed.profile, 'clock.json'), JSON.stringify({ nowMs: start + 100 * day + 3600000, frozen: true, rate: 1 }))
await exercise(closed, async ({ verify }) => {
  const actual = await verify('revisit')
  assert.deepEqual(actual.bookLab, visit.bookLab)
  assert.deepEqual(actual.items, visit.items)
  assert.deepEqual(actual.outings, visit.outings)
})
const folder = join(closed.profile, 'journals')
const owner = join(folder, (await readdir(folder))[0])
const pages = (await readdir(owner)).filter(name => name.endsWith('.jsonl'))
const rows = []
for (const file of pages) rows.push(...(await readFile(join(owner, file), 'utf8')).trim().split('\n').map(JSON.parse))
const gaps = rows.filter(row => row.type === 'developer/book-delta' && row.interludeFromMs !== undefined)
assert.equal(gaps.length, 1)
assert.equal(gaps[0].patch.outings.length, 1)
assert.equal(gaps[0].patch.items.length, 0)
assert.ok(pages.length <= 2)
assert.equal(rows.filter(row => ['life/delta', 'life/state', 'turn/start', 'model/seen'].includes(row.type)).length, 0)
report.cases.push('closed Electron, same history and one interval delta')
report.pages = pages.length
report.intervalBytes = Buffer.byteLength(JSON.stringify(gaps[0])) + 1
await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n')
console.log(report)
