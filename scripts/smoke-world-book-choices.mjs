// Real schedule and private saves in an isolated ordinary book. Only the
// chooser, relaunch and clock are controlled. No model or external workspace.
import assert from 'node:assert/strict'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import JSZip from 'jszip'
import { newBook, openBook, root } from './world-book-fixture.mjs'
import { openSettings } from './runtime-env.mjs'

const output = join(root, 'test-results/world-book/11')
await mkdir(output, { recursive: true })
const day = 86400000, start = Date.parse('2026-01-14T10:00:00+08:00')
const book = await newBook()
const earlier = join(book.data, 'offer.lca-save'), later = join(book.data, 'after.lca-save')
const setTime = offset => writeFile(join(book.profile, 'clock.json'), JSON.stringify({ nowMs: start + offset * day, frozen: true, rate: 1 }))
const facts = ({ life }) => ({ people: life.people, choices: life.choices, outings: life.outings, items: life.items, decisions: life.decisions })
async function visit(win) {
  await win.send({ type: 'life.propose', place: 'lca.place.bookstore' })
  const plan = (await win.snapshot()).life.outings.at(-1)
  assert.equal(plan.status, 'proposed')
  await win.send({ type: 'life.depart', outingId: plan.id })
  await win.send({ type: 'developer.clock', nowMs: plan.returnsAtMs, frozen: true })
  return facts(await win.until(s => s.life.outings.at(-1)?.status === 'returned', 'meeting'))
}

async function save(win, file) {
  await win.app.evaluate(({ dialog }, path) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: path }) }, file)
  await win.send({ type: 'backup.export' })
  await win.until(s => s.backup.status === 'exported', 'export')
  const zip = await JSZip.loadAsync(await readFile(file), { checkCRC32: true })
  const rows = []
  for (const path of Object.keys(zip.files).filter(p => p.startsWith('journals/') && p.endsWith('.jsonl'))) {
    rows.push(...(await zip.file(path).async('string')).trim().split('\n').map(JSON.parse))
  }
  return rows.filter(row => row.type === 'life/delta' && row.patch.outings.some(o => o.visit?.choice))
}

async function restore(file, expected) {
  const win = await openBook(book)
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
    await Promise.all([win.app.waitForEvent('close'), confirm.click()])
  } finally { await win.close() }
  for (let i = 0; i < 2; i++) {
    await setTime(200)
    const restored = await openBook(book)
    try {
      const state = await restored.snapshot()
      if (!i) assert.equal(state.backup.status, 'restored')
      assert.deepEqual(facts(state), expected)
    } finally { await restored.close() }
  }
  console.log('Verified restore and repeat start with', expected.choices?.length ?? 0, 'choices')
}

async function checkSheet(win, expected) {
  await win.page.getByRole('navigation', { name: '书签' }).getByRole('button', { name: '日程', exact: true }).click()
  await win.page.getByText('后来，她为什么去了那里', { exact: true }).click({ timeout: 5000 })
  const sheet = win.page.locator('details.book-choices[open]')
  const sections = sheet.locator('section')
  assert.equal(await sections.count(), expected.length)
  for (const [index, step] of expected.entries()) {
    const section = sections.nth(index)
    assert.equal(await section.locator('time').getAttribute('datetime'), step.dayKey)
    const text = await section.innerText()
    assert.ok(text.includes(step.reason) && text.includes(step.finding))
    assert.doesNotMatch(text, /person:|event:|sessionId|undefined|null|\d+:\d+/)
  }
  assert.ok(await sheet.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
  await sheet.screenshot({ path: join(output, 'choices.png') })
}

await setTime(0)
let win = await openBook(book)
let first, before, after, intervalBytes
try {
  first = await visit(win)
  assert.equal(first.people[1].latest.label, '翻图鉴的来客')
  await win.close()
  await setTime(35)
  win = await openBook(book)
  assert.deepEqual(facts(await win.snapshot()), first)
  before = await visit(win)
  assert.equal(before.people[1].id, first.people[1].id)
  assert.ok(before.people[1].latest.text.includes('小展'))
  assert.equal(before.choices, undefined)
  assert.deepEqual(await save(win, earlier), [])
  await win.close()
  await setTime(100)
  win = await openBook(book)
  after = facts(await win.snapshot())
  const trips = after.outings.slice(2)
  assert.deepEqual(after.outings.slice(0, 2), before.outings)
  assert.deepEqual(trips.map(t => t.visit.choice.kind), ['exhibit', 'leaves', 'compare', 'buds'])
  assert.deepEqual(trips.map(t => t.visit.events[0].finding.kind), ['guided', 'curious', 'friends', 'buds'])
  assert.deepEqual(after.people[0], before.people[0])
  assert.equal(after.people[1].id, first.people[1].id)
  assert.equal(after.people[1].latest.label, '一起画叶子的朋友')
  for (const [i, trip] of trips.entries()) {
    assert.equal(trip.offline, true)
    assert.equal(trip.visit.choice.causeEventId, after.outings[i + 1].visit.events[0].id)
    const decision = after.decisions.find(row => row.id === trip.visit.decisionId)
    assert.equal(decision.invitation, null)
    assert.equal(decision.explanation, trip.visit.choice.reason)
  }
  const rows = await save(win, later)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].calendar.kind, 'gap')
  assert.deepEqual(rows[0].patch.outings, trips)
  intervalBytes = Buffer.byteLength(JSON.stringify(rows[0]) + '\n')
  await checkSheet(win, after.choices)
  await win.close()
  await rename(join(book.profile, 'world-index'), join(book.data, 'old-index'))
  win = await openBook(book)
  assert.deepEqual(facts(await win.snapshot()), after)
  console.log('Verified four linked autonomous choices, actual sheet, archive and cold index')
} finally { await win.close() }

await restore(earlier, before)
await restore(later, after)
const report = { synthetic: true, ordinaryBook: true, firstDay: first.people[1].first.dayKey,
  offerDay: before.people[1].latest.dayKey, daysSinceFirst: 100, daysSinceOffer: 65, intervalRows: 1, intervalBytes,
  choices: after.choices, stableIdentity: true, keeperUnchanged: true, rebuiltIndex: true, restores: 2,
  startsPerRestore: 2, earlierSaveOmitsChoices: true, screen: 'choices.png' }
await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n')
console.log('Recorded', intervalBytes, 'bytes in the interval')
