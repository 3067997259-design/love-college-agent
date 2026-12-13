// Real Electron, isolated synthetic profiles and a frozen clock. No provider.
import assert from 'node:assert/strict'
import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import JSZip from 'jszip'
import { newBook, openBook, root, start } from './world-book-fixture.mjs'
import { openSettings } from './runtime-env.mjs'

const output = join(root, 'test-results/world-book/09')
await mkdir(output, { recursive: true })
const day = 86400000, end = start + 100 * day
const book = await newBook()
const early = join(book.data, 'before.lca-save'), late = join(book.data, 'after.lca-save')
const setTime = nowMs => writeFile(join(book.profile, 'clock.json'), JSON.stringify({ nowMs, frozen: true, rate: 1 }))
const facts = ({ life }) => ({ outings: life.outings, items: life.items, story: life.story })
const step = (win, nowMs) => win.send({ type: 'developer.clock', nowMs, frozen: true })
async function meet(win) {
  await win.send({ type: 'life.propose', place: 'lca.place.bookstore' })
  const plan = (await win.snapshot()).life.outings.at(-1)
  assert.equal(plan.status, 'proposed')
  await win.send({ type: 'life.depart', outingId: plan.id })
  await step(win, plan.returnsAtMs)
  const state = await win.until(s => s.life.story?.pending === 'revisit' && s.life.outings[0].status === 'returned', 'meeting')
  assert.equal(state.life.bookLab, undefined)
  return facts(state)
}
async function save(win, file) {
  await win.app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }) }, file)
  await win.send({ type: 'backup.export' })
  await win.until(s => s.backup.status === 'exported', 'export')
  const zip = await JSZip.loadAsync(await readFile(file), { checkCRC32: true })
  const names = Object.keys(zip.files)
  assert.ok(!names.some(name => name.includes('world-index') || name.endsWith('.pending')))
  const rows = []
  for (const path of names.filter(path => path.startsWith('journals/') && path.endsWith('.jsonl')).sort()) {
    rows.push(...(await zip.file(path).async('string')).trim().split('\n').map(JSON.parse))
  }
  const notices = rows.filter(row => row.type === 'inbox/event' && row.source === 'autonomous' && row.id.endsWith(':return'))
  assert.equal(notices.length, 1, 'only the foreground return should post a notice')
  const notice = JSON.parse(notices[0].text)
  assert.equal(notices[0].id, notice.fictionalOuting.id + ':return')
  assert.equal(notice.fictionalOuting.status, 'returned')
  assert.equal(notice.actualWorkWhileOffline, false)
  return rows.filter(row => row.type === 'life/delta' && row.calendar?.kind === 'gap')
}
async function restore(win, file, now, expected) {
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
  for (let i = 0; i < 2; i++) {
    await setTime(now)
    const reopened = await openBook(book)
    try {
      const state = await reopened.snapshot()
      if (!i) assert.equal(state.backup.status, 'restored')
      assert.equal(state.life.settledUntilMs, now)
      assert.deepEqual(facts(state), expected)
    } finally { await reopened.close() }
  }
}

let win = await openBook(book)
try {
  const before = await meet(win)
  assert.equal((await save(win, early)).length, 0)
  await win.close()
  await setTime(end)
  win = await openBook(book)
  const after = facts(await win.snapshot())
  assert.equal(after.outings.length, 2)
  assert.equal(after.outings[1].offline, true)
  assert.equal(after.outings[1].visit.story.causeId, before.story.firstMeeting.id)
  assert.equal(after.outings[1].visit.story.kind, 'revisit')
  assert.deepEqual(after.items, before.items)
  assert.deepEqual(after.story.firstMeeting, before.story.firstMeeting)
  const gaps = await save(win, late)
  assert.equal(gaps.length, 1)
  assert.equal(gaps[0].calendar.fromMs, after.outings[0].returnsAtMs)
  assert.equal(gaps[0].patch.settledUntilMs, end)
  assert.deepEqual(gaps[0].patch.outings, [after.outings[1]])
  await win.close()
  const index = join(book.profile, 'world-index')
  await rename(index, join(book.data, 'original-index'))
  win = await openBook(book)
  assert.deepEqual(facts(await win.snapshot()), after)
  assert.ok((await readdir(index)).some(name => name.endsWith('.sqlite')))
  await restore(win, early, end, { ...before, story: { ...before.story, pending: null } })
  win = await openBook(book)
  await restore(win, late, end + 100 * day, after)
  console.log('Verified both saves, two restores, index rebuild and repeat starts.')
  const awake = await newBook()
  win = await openBook(awake)
  assert.deepEqual(await meet(win), before)
  // The return notification is a real foreground turn in this fixture.
  // Wait for the same idle point as the cold-start control before suspending.
  assert.equal((await save(win, join(awake.data, 'before.lca-save'))).length, 0)
  await win.app.evaluate(({ powerMonitor }) => { powerMonitor.emit('suspend') })
  await step(win, end)
  assert.equal((await win.snapshot()).life.outings.length, 1)
  await win.app.evaluate(({ powerMonitor }) => { powerMonitor.emit('resume'); powerMonitor.emit('resume') })
  const resumed = await win.until(s => s.life.outings.length === 2, 'resume')
  assert.deepEqual(facts(resumed), after)
  const report = { synthetic: true, days: 100, intervalRows: gaps.length, intervalBytes: Buffer.byteLength(JSON.stringify(gaps[0]) + '\n'),
    offlineVisits: after.outings.filter(o => o.offline).length, meeting: after.story.firstMeeting.id,
    revisit: after.story.latest.id, cacheRebuilt: true, restores: 2, startsPerRestore: 2, simulatedResumeMatches: true }
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n')
  console.log(JSON.stringify(report))
} finally { await win.close() }
