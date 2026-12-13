import assert from 'node:assert/strict'
import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { openSettings } from './runtime-env.mjs'
import { newBook, openBook, root } from './world-book-fixture.mjs'
import { journals, runReplay, round } from './world-book-replay.mjs'

const out = join(root, 'test-results/world-book/06')
await mkdir(out, { recursive: true })
const { runs, samples, annual, verifyIndex } = await runReplay()
const screens = []
for (const { mode, day, book, target, originalImage } of samples) {
  const win = await openBook(book)
  try {
    const snap = await win.snapshot()
    const item = snap.life.items.find(row => row.id === target.id)
    assert.deepEqual(item?.instance, target.instance)
    assert.equal(item.crease?.corner, day >= 64 ? 'bottom-right' : undefined)
    assert.equal(snap.life.story.firstMeeting.id, target.instance.eventId)
    const old = snap.worldScenes.items.find(scene => scene.visitId === target.outingId)
    assert.equal(old.bookmark.paper, 'grey-punched')
    assert.equal(old.daypart, 'day')
    assert.equal(old.artifact?.sha256 ?? null, originalImage)
    assert.equal(old.status, mode === 'normal' ? 'ready' : 'static-fallback')
    await win.page.getByRole('navigation', { name: '书签' }).getByRole('button', { name: '礼物', exact: true }).click()
    const card = win.page.locator('[data-souvenir-id="' + target.id + '"]')
    await card.getByRole('button', { name: '看拿到那天' }).click({ timeout: 5000 })
    const now = card.locator(':scope > [data-paper="grey-punched"]')
    assert.equal(await now.locator('[data-crease="bottom-right"]').count(), day >= 64 ? 1 : 0)
    assert.equal(await now.getAttribute('data-daypart'), day === 100 ? 'night' : 'day')
    const original = card.locator('[data-visit-vignette]')
    assert.equal(await original.getAttribute('data-visit-vignette'), target.outingId)
    const image = original.locator('img[data-vignette-source="' + (mode === 'normal' ? 'generated' : 'static-fallback') + '"]')
    await image.waitFor({ state: 'visible', timeout: 6000 })
    await image.evaluate(img => img.decode())
    assert.equal(await original.locator('[data-crease]').count(), 0)
    assert.equal(await original.locator('button').count(), 0)
    if (mode !== 'normal') assert.equal(await original.locator('[data-paper="grey-punched"]').count(), 1)
    const name = mode + '-day-' + day + '.png'
    await card.screenshot({ path: join(out, name), timeout: 8000 })
    screens.push(name)
    console.log('Verified', name)
  } finally { await win.close() }
}

// Measure complete Electron readiness, including renderer and onboarding in
// the isolated profile. No stopwatch threshold depends on a particular host.
const report = { synthetic: true, paidCalls: 0, realProvider: false, installedPackage: false,
  seed: '2026-03-09', runs, screens, annual: { ...annual.metrics } }
const year = report.annual
const source = annual.book
const archive = join(source.data, 'year.lca-save')
const target = await newBook()
await writeFile(join(target.profile, 'clock.json'), JSON.stringify({ nowMs: annual.now, frozen: true, rate: 1 }))
const elapsed = from => round(performance.now() - from)
const verifySnapshot = async win => {
  const { life } = await win.snapshot()
  assert.deepEqual(life.items, annual.facts.items)
  assert.deepEqual(life.outings, annual.facts.outings)
  assert.equal(life.story.firstMeeting.id, annual.meeting.id)
  return { retainedOutings: life.outings.length, retainedItems: life.items.length }
}
let from = performance.now()
let win = await openBook(source)
try {
  year.freshIndexStartupMs = elapsed(from)
  console.log('Fresh index Electron ready', year.freshIndexStartupMs)
  Object.assign(year, await verifySnapshot(win))
  await win.close()
  year.query = verifyIndex(source.profile)
  console.log('Annual journal and index ready', year.query)
  const index = join(source.profile, 'world-index')
  year.indexBytes = (await Promise.all((await readdir(index)).map(async name => (await stat(join(index, name))).size))).reduce((a, b) => a + b, 0)
  year.pageBytes = [...annual.pages.values()].reduce((size, bytes) => size + bytes.length, 0)
  from = performance.now()
  win = await openBook(source)
  year.existingIndexStartupMs = elapsed(from)
  await verifySnapshot(win)
  console.log('365-day book open, lookup verified', year)
  await win.app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }) }, archive)
  from = performance.now()
  await win.send({ type: 'backup.export' })
  const exported = (await win.until(s => s.backup.status === 'exported', 'annual export')).backup
  year.exportMs = elapsed(from)
  year.archiveBytes = (await stat(archive)).size
  assert.equal(exported.capacity.archiveBytes, year.archiveBytes)
  year.formatVersion = exported.capacity.formatVersion
  const active = [...annual.pages.keys()].at(-1)
  const activeBytes = await readFile(join(journals(source.profile), active))
  assert.ok(activeBytes.subarray(0, annual.pages.get(active).length).equals(annual.pages.get(active)))
  await win.close()
  console.log('Exported year', year.archiveBytes)

  win = await openBook(target)
  assert.equal((await win.snapshot()).life.items.length, 0)
  await win.app.evaluate(({ dialog, app }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
    app.relaunch = () => {}
  }, archive)
  await openSettings(win.page)
  from = performance.now()
  await win.send({ type: 'backup.import' })
  const preview = (await win.until(s => s.backup.status === 'awaiting-confirmation', 'annual import')).backup
  year.stageMs = elapsed(from)
  assert.equal(preview.incoming.pageCount, 365)
  const confirm = win.page.getByRole('alertdialog', { name: '恢复私人存档确认' }).getByRole('button', { name: '备份当前数据并恢复' })
  from = performance.now()
  await Promise.all([win.app.waitForEvent('close', { timeout: 90000 }), confirm.click()])
  await win.close()
  win = await openBook(target)
  year.restoreAndRestartMs = elapsed(from)
  console.log('Restored year', year.restoreAndRestartMs)
  const restored = (await win.snapshot()).backup
  assert.equal(restored.status, 'restored')
  assert.equal(restored.archiveId, exported.archiveId)
  assert.ok((await stat(join(target.profile, 'backups', 'pre-restore-' + restored.safetyBackupId + '.lca-save'))).size > 0)
  await verifySnapshot(win)
  await win.close()
  const files = await readdir(journals(target.profile))
  assert.deepEqual(files.sort(), [...annual.pages.keys()].sort())
  for (const [name, expected] of annual.pages) {
    const actual = await readFile(join(journals(target.profile), name))
    if (name === active) assert.ok(actual.subarray(0, activeBytes.length).equals(activeBytes))
    else assert.ok(actual.equals(expected), name)
  }
  year.identicalClosedPages = files.length - 1
  year.activePrefixPreserved = true
  year.restoredQuery = verifyIndex(target.profile)
  win = await openBook(target)
  await verifySnapshot(win)
  year.secondRestart = true
} finally { await win.close() }
await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n')
console.log('Verified all three hundred-day histories, five screen captures and the year archive.', year)
