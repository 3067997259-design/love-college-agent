// Synthetic conversations through the real DSH bridge. No configured provider.
import assert from 'node:assert/strict'
import { mkdir, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { openSettings } from './runtime-env.mjs'
import { newBook, openBook, root, start } from './world-book-fixture.mjs'
import { tool, turn } from './world-book-turn.mjs'

const dir = join(root, 'test-results/world-book/14')
await mkdir(dir, { recursive: true })
let book = await newBook()
let win = await openBook(book)
const swing = 'lca.place.swing'
const minute = 60_000
const latest = async () => (await win.snapshot()).life.outings.at(-1)
const chat = (message, steps, answer) => turn(book, win, message, steps, answer)
const walk = (message, args, answer) => chat(message, [tool('life_outing', args)], answer)
const ref = output => {
  const value = output.match(/trip-[a-f0-9]{20}/)?.[0]
  assert.ok(value, 'missing current travel reference: ' + output.slice(0, 150))
  return value
}
const set = async nowMs => win.send({ type: 'developer.clock', nowMs, frozen: true })
const recall = async (observer, kind, q) =>
  chat(q, [tool('life_recall', { mode: 'latest', observer, kind })], '查过这次' + kind + '的记录了。')
const away = async () => {
  const { life } = await win.snapshot()
  assert.equal(life.locationId, swing)
  assert.equal(life.outings.at(-1).status, 'away')
}
const together = () => win.page.locator('.away-caption[data-together="true"]')
const schedule = () => win.page.getByRole('navigation', { name: '书签' }).getByRole('button', { name: '日程', exact: true }).click()

try {
  await set(start + minute)
  const plan = ref(await walk('我们要不要一起去荡秋千？', { action: 'propose', place: swing, party: 'together' }, '我也想去。要现在出发吗？'))
  assert.equal((await latest()).status, 'proposed')
  assert.equal((await latest()).attendance, undefined)
  assert.equal((await win.snapshot()).life.locationId, 'room')
  const trip = ref(await walk('好呀，一起出发。', { action: 'depart', target: plan, party: 'together' }, '走吧。'))
  assert.notEqual(plan, trip)
  await away()
  const first = await latest()
  assert.equal(first.attendance[0].arrival, 'departure')
  assert.ok(first.attendance[0].witnessedIds.length > 0)
  await together().waitFor({ timeout: 6000 })
  assert.match(await together().innerText(), /一起去了/)
  await win.page.locator('.away-art').evaluate(img => img.decode(), undefined, { timeout: 5000 })
  await win.page.waitForFunction(() => {
    const scene = document.querySelector('.away-scene')
    return scene && Number(getComputedStyle(scene).opacity) > 0.99
  }, undefined, { timeout: 7000 })
  await win.page.screenshot({ path: join(dir, 'walking.png') })

  await set(first.startsAtMs + 4 * minute)
  await chat('风吹过来的时候好舒服。', [], '再坐一会儿吧。')
  await away()
  assert.deepEqual(await latest(), first)
  await chat('顺手帮我想个两字标题。', [], '听风。')
  await away()
  assert.deepEqual(await latest(), first)

  const solo = ref(await walk('我先走，你再坐一会儿。', { action: 'leave', target: trip }, '待会儿见。'))
  await away()
  assert.notEqual(solo, trip)
  assert.equal((await latest()).attendance[0].end, 'leave')
  await together().waitFor({ state: 'detached', timeout: 6000 })
  await set(first.acquiredAtMs + minute)
  const observed = (await win.until(s => s.life.outings.at(-1)?.visit?.events.length, 'solo event')).life.outings.at(-1).visit.events[0]
  assert.ok(!(await latest()).attendance[0].witnessedIds.includes(observed.id))
  const back = ref(await walk('我又回到秋千边了，和你一起坐坐。', { action: 'join', target: solo }, '我给你挪个位置。'))
  assert.notEqual(back, solo)
  assert.deepEqual((await latest()).attendance[1].witnessedIds, [])
  await together().waitFor({ timeout: 6000 })
  assert.match(await together().innerText(), /会合了/)
  const stale = await walk('先别急着走。', { action: 'return', target: trip }, '再坐坐。')
  assert.match(stale, /false/)
  await away()
  await walk('我们一块回去吧。', { action: 'return', target: back }, '到家了。')
  const finished = await latest()
  assert.deepEqual(finished.attendance.map(a => a.end), ['leave', 'return'])
  assert.equal(finished.status, 'cut_short')
  assert.equal((await win.snapshot()).life.locationId, 'room')
  await chat('给我看看刚才那处秋千的插图。', [tool('life_scene', { action: 'show', place: swing })], '翻到这页了。')
  const postcard = win.page.getByRole('complementary', { name: '翻看旧景' })
  await postcard.locator('img').evaluate(img => img.decode(), undefined, { timeout: 6000 })
  assert.equal((await win.snapshot()).life.locationId, 'room')
  assert.deepEqual(await latest(), finished)
  await win.page.screenshot({ path: join(dir, 'preview.png') })
  await postcard.getByRole('button', { name: '收起旧景' }).click()
  await postcard.waitFor({ state: 'detached', timeout: 3000 })
  await win.close()
  await rename(join(book.profile, 'world-index'), join(book.data, 'before-rebuild'))
  win = await openBook(book)
  assert.deepEqual(await latest(), finished)
  assert.equal((await win.snapshot()).life.preview, undefined)
  const detail = await recall('together', 'detail', '刚才一起看到了什么？')
  assert.ok(first.visit.details.some(fact => detail.includes(fact.id)))
  const missed = await recall('together', 'event', '我离开时的事情是一起看到的吗？')
  assert.ok(missed.includes('false') && !missed.includes(observed.id))
  const own = await recall('taozi', 'event', '你自己看到了什么？')
  assert.ok(own.includes(observed.id))
  await schedule()
  const history = win.page.locator('.travel-together')
  await history.locator('summary').click({ timeout: 5000 })
  const text = await history.innerText()
  for (const label of ['一起出发', '你先离开了', '中途会合', '一起回来']) assert.ok(text.includes(label))
  assert.ok(!text.includes(observed.text))
  assert.doesNotMatch(text, /outing:|person:|sessionId|undefined|null|trip-/)
  assert.ok(await history.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
  await history.screenshot({ path: join(dir, 'history.png') })
  console.log('PASS together: plan, departure, two chats, leave, solo event, rejoin, stale return, home, preview, rebuild, recall, schedule')
} finally { await win.close() }

// The original failure was a message to her while she was already on an
// autonomous walk. It needs its own test, independent of an invitation.
book = await newBook()
win = await openBook(book)
const archive = join(book.data, 'walking.lca-save')
let exportedId, departed, joinedAt
try {
  for (const minutes of [240, 270, 300, 330, 360, 390, 420]) {
    await set(start + minutes * minute)
    if ((await latest())?.status === 'away') break
  }
  departed = await latest()
  assert.equal(departed?.status, 'away')
  assert.equal(departed.attendance, undefined)
  const location = (await win.snapshot()).life.locationId
  assert.notEqual(location, 'room')
  await chat('那边的景色一定很美。', [], '我再逛一会儿。')
  assert.deepEqual(await latest(), departed)
  assert.equal((await win.snapshot()).life.locationId, location)
  const lookup = await walk('要不要一起走一段？', { action: 'propose', party: 'together' }, '我已经在外面了，你来吗？')
  assert.deepEqual(await latest(), departed)
  await walk('嗯，我来找你。', { action: 'join', target: ref(lookup) }, '我们从这里开始走。')
  const active = await latest()
  assert.equal(active.attendance[0].arrival, 'join')
  assert.deepEqual(active.attendance[0].witnessedIds, [])
  joinedAt = active.attendance[0].joinedAtMs
  await win.app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }) }, archive)
  await win.send({ type: 'backup.export' })
  exportedId = (await win.until(s => s.backup.status === 'exported', 'export walking book')).backup.archiveId
  assert.ok(exportedId)
  assert.deepEqual(await latest(), active)
  console.log('PASS autonomous walk, remote chat, explicit arrival, live archive export')
} finally { await win.close() }

book = await newBook()
await writeFile(join(book.profile, 'clock.json'), JSON.stringify({ nowMs: departed.returnsAtMs + 86400000, frozen: true, rate: 1 }))
win = await openBook(book)
try {
  await win.app.evaluate(({ dialog, app }, file) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] })
    app.relaunch = () => {}
  }, archive)
  await openSettings(win.page)
  await win.send({ type: 'backup.import' })
  await win.until(s => s.backup.status === 'awaiting-confirmation', 'archive preview')
  const confirm = win.page.getByRole('alertdialog', { name: '恢复私人存档确认' }).getByRole('button', { name: '备份当前数据并恢复' })
  await Promise.all([win.app.waitForEvent('close', { timeout: 90000 }), confirm.click({ timeout: 8000 })])
  await win.close()
  win = await openBook(book)
  const restored = await win.snapshot()
  assert.equal(restored.backup.status, 'restored')
  assert.equal(restored.backup.archiveId, exportedId)
  assert.ok(restored.backup.safetyBackupId)
  const old = restored.life.outings.find(o => o.id === departed.id)
  assert.equal(old.status, 'cut_short')
  assert.equal(old.attendance[0].end, 'disconnect')
  assert.equal(old.attendance[0].leftAtMs, joinedAt)
  assert.deepEqual(old.attendance[0].witnessedIds, [])
  assert.deepEqual(old.visit.events, departed.visit.events)
  assert.equal(restored.life.locationId, 'room')
  assert.ok(!restored.life.interludes?.length)
  assert.match(await recall('together', 'event', '之前会合以后有一起看到什么事吗？'), /false/)
  console.log('PASS independent restore, no synthetic shared return, no observations during the gap')
} finally { await win.close() }
