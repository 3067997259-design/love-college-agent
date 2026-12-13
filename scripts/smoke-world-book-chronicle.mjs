import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import JSZip from 'jszip'
import { newBook, openBook, root, start } from './world-book-fixture.mjs'
import { openSettings } from './runtime-env.mjs'

const output = join(root, 'test-results/world-book/04')
await mkdir(output, { recursive: true })
const book = await newBook()
const file = join(book.data, 'early.lca-save')
let win = await openBook(book)
const step = nowMs => win.send({ type: 'developer.clock', nowMs, frozen: true })
async function depart() {
  await win.send({ type: 'life.propose', place: 'lca.place.bookstore' })
  const proposed = (await win.snapshot()).life.outings.at(-1)
  assert.equal(proposed?.status, 'proposed')
  await win.send({ type: 'life.depart', outingId: proposed.id })
  return (await win.snapshot()).life.outings.at(-1)
}

try {
  const first = await depart()
  assert.equal((await win.snapshot()).life.story, undefined)
  await step(first.acquiredAtMs)
  const observed = await win.until(s => s.life.story?.pending === 'revisit', 'first meeting missing')
  assert.equal(observed.life.items.length, 0)
  const meeting = observed.life.story.firstMeeting
  await step(first.returnsAtMs)
  const before = await win.until(s => s.life.outings[0].status === 'returned', 'return missing')
  await win.page.getByRole('button', { name: '日程', exact: true }).click()
  await win.page.getByText('和店主的约定', { exact: true }).click({ timeout: 5000 })
  await win.page.getByText(/初遇店主/).waitFor({ timeout: 5000 })
  await win.app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }) }, file)
  await win.send({ type: 'backup.export' })
  await win.until(s => s.backup.status === 'exported', 'export')
  const zip = await JSZip.loadAsync(await readFile(file), { checkCRC32: true })
  assert.ok(!Object.keys(zip.files).some(name => name.includes('world-index') || name.includes('life-v1')))
  const journal = Object.keys(zip.files).find(name => name.endsWith('.jsonl') && name.startsWith('journals/'))
  const rows = (await zip.file(journal).async('string')).trim().split('\n').map(JSON.parse)
  assert.ok(rows.some(row => row.type === 'life/delta'))
  assert.ok(!rows.some(row => row.type === 'life/state'))
  await win.close()
  win = await openBook(book)
  assert.deepEqual((await win.snapshot()).life.story.firstMeeting, meeting)
  await step(start + 86400000)
  await win.until(s => s.life.dayKey === '2026-01-06', 'calendar change')
  const second = await depart()
  await step(second.returnsAtMs)
  const later = await win.until(s => s.life.story?.latest?.id !== meeting.id && s.life.story?.pending === null, 'revisit')
  assert.equal(later.life.outings[1].visit.story.causeId, meeting.id)
  assert.deepEqual(later.life.story.firstMeeting, meeting)
  assert.equal((await readdir(join(book.profile, 'world-index'))).filter(name => name.endsWith('.sqlite')).length, 1)
  await win.app.evaluate(({ dialog, app }, archive) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [archive] })
    app.relaunch = () => {}
  }, file)
  await openSettings(win.page)
  await win.send({ type: 'backup.import' })
  await win.until(s => s.backup.status === 'awaiting-confirmation', 'stage')
  const confirm = win.page.getByRole('alertdialog', { name: '恢复私人存档确认' }).getByRole('button', { name: '备份当前数据并恢复' })
  await confirm.waitFor()
  await Promise.all([win.app.waitForEvent('close'), confirm.click()])
  await win.close()
  for (let restart = 0; restart < 2; restart++) {
    win = await openBook(book)
    const restored = await win.snapshot()
    if (!restart) assert.equal(restored.backup.status, 'restored')
    assert.deepEqual(restored.life.story, before.life.story)
    assert.deepEqual(restored.life.items, before.life.items)
    assert.deepEqual(restored.life.outings, before.life.outings)
    await win.close()
  }
} finally { await win.close() }
console.log('Verified first meeting, schedule, page change, revisit, restore over newer index and restart.')
const annual = execFileSync(process.execPath, ['docs/research/evidence/world-life-bytes-20261213.mjs'],
  { cwd: root, encoding: 'utf8' }).trim().split(/\r?\n/).map(JSON.parse).at(-1)
assert.equal(annual.trips, 365)
assert.equal(annual.actualDeltaBytes, annual.stateBytes)
const report = { synthetic: true, firstMeeting: true, schedule: true, crossDayRevisit: true, cacheExcluded: true,
  restoredEarlierBook: true, restart: true, annual, lifeBytes: annual.stateBytes + annual.checkpointBytes }
await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n')
console.log(JSON.stringify(report))
