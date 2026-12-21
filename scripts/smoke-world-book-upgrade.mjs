// One continuous upgrade, witnessed visit, withdrawal and two independent restores.
// No installed application, live account, external provider or model-generated fact.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { newBook, openBook, root } from './world-book-fixture.mjs'
import { journals, owner, replayServer } from './world-book-replay.mjs'
import { account, recall, turn } from './world-book-turn.mjs'

const day = 86400000
const anchor = Date.parse('2026-08-13T10:00:00+08:00')
const old = anchor - 100 * day, end = anchor + 100 * day
const key = ms => new Date(ms).toISOString().slice(0, 10)
const oldPage = key(old) + '.jsonl'
const source = await newBook()
const dir = join(root, 'test-results/world-book/upgrade', source.code)
await mkdir(dir, { recursive: true })
const clockAt = (book, nowMs) => writeFile(join(book.profile, 'clock.json'), JSON.stringify({ nowMs, frozen: true, rate: 1 }))
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const view = ({ life }) => ({ outings: life.outings, items: life.items, people: life.people, story: life.story, interludes: life.interludes })

// Only touch these synthetic journals while Electron is closed.
async function withStore(book, at, run) {
  const server = await replayServer()
  const load = name => server.ssrLoadModule('/src/main/' + name + '.ts')
  try {
    const { createManualClock } = await load('clock/index')
    const { openSessionStore } = await load('store/session')
    const clock = createManualClock(at), store = openSessionStore(book.profile, owner, clock)
    try { return await run({ clock, store, load }) } finally { store.close() }
  } finally { await server.close() }
}
async function seed(book, legacy) {
  await withStore(book, old, ({ store }) => {
    if (legacy) store.append({ type: 'life/state', view: {
      dayKey: key(old), locationId: 'room', settledUntilMs: old, agenda: [], items: [], userSchedule: 'auto',
      outings: [{ id: 'old', place: 'bookstore', startsAtMs: old - 3600000, returnsAtMs: old,
        acquiredAtMs: old - 1000, status: 'returned', item: null, settledAtMs: old, offline: false }],
    } })
  })
  const bytes = await readFile(join(journals(book.profile), oldPage))
  const file = join(dir, legacy ? 'legacy.jsonl' : 'empty.jsonl')
  await writeFile(file, bytes, { flag: 'wx' })
  assert.deepEqual(await readFile(file), bytes)
  return sha(bytes)
}

async function crease(book, id) {
  return withStore(book, end, async ({ store, clock, load }) => {
    const { createScheduler } = await load('scheduler/index')
    const { createLife } = await load('life/service')
    const scheduler = createScheduler(clock)
    try {
      const life = createLife({ store, clock, scheduler, working: () => false, changed() {}, emit() { assert.fail('unexpected work') } })
      try {
        scheduler.cancel('life.settle')
        assert.equal(life.recordBookmarkCrease(id), true)
        assert.equal(life.recordBookmarkCrease(id), false)
      } finally { life.close() }
    } finally { scheduler.dispose() }
  })
}

const empty = await seed(await newBook(), false)
const legacy = await seed(source, true)
await writeFile(join(dir, 'inputs.json'), JSON.stringify({ empty, legacy }, null, 2) + '\n')
await clockAt(source, anchor)
let win = await openBook(source)
try {
  const { life } = await win.snapshot()
  assert.equal(life.settledUntilMs, anchor)
  assert.deepEqual(life.outings.map(o => o.id), ['old'])
  assert.equal(life.story, undefined)
  assert.equal(life.interludes?.length ?? 0, 0)
  const backup = join(source.profile, 'backups', 'life-v1', basename(journals(source.profile)))
  const copies = await readdir(backup)
  assert.equal(copies.length, 1)
  assert.equal(sha(await readFile(join(backup, copies[0], oldPage))), legacy)
  console.log('Preserved the old page without filling the pre-upgrade gap')
} finally { await win.close() }

await clockAt(source, end)
win = await openBook(source)
let paper, event, original
try {
  original = view(await win.snapshot())
  const trips = original.outings.slice(1)
  assert.deepEqual(trips.map(o => o.visit?.story?.kind), ['road', 'meeting', 'revisit'])
  assert.ok(trips.every(o => o.offline && o.status === 'returned'))
  event = original.story.latest.id
  paper = original.items.find(item => item.instance?.eventId === original.story.firstMeeting.id)
  assert.ok(paper && !paper.crease && paper.acquiredAtMs < end)
  assert.ok(original.people?.length && original.interludes.length === 1)
} finally { await win.close() }

// A controlled local observation through the same life service as the annual replay.
await crease(source, paper.id)
const expected = { ...original, items: original.items.map(item => item.id === paper.id
  ? { ...item, crease: { atMs: end, corner: 'bottom-right' } } : item) }

async function save(win, name) {
  const file = join(source.data, name + '.lca-save')
  await win.app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }) }, file)
  await win.send({ type: 'backup.export' })
  const { backup } = await win.until(s => s.backup.status === 'exported', 'export')
  assert.equal((await stat(file)).size, backup.capacity.archiveBytes)
  return { file, id: backup.archiveId }
}

win = await openBook(source)
let shared, withdrawn
try {
  assert.deepEqual(view(await win.snapshot()), expected)
  const question = '后来你去看那箱旧书了吗？'
  const history = await turn(source, win, question, [recall('taozi')], account)
  assert.ok(history.includes(event) && history.includes(account))
  shared = await save(win, 'shared')
  const state = await win.snapshot()
  const target = state.messages.find(m => m.role === 'user' && m.text === question)
  await win.send({ type: 'recontinue.preview', sessionId: state.scope.sessionId, messageId: target.id, revision: state.recontinue.revision })
  const waitFor = async phase => {
    const { recontinue } = await win.until(s => [phase, 'failed'].includes(s.recontinue.phase), phase)
    assert.equal(recontinue.phase, phase, recontinue.error)
    return recontinue
  }
  const { preview } = await waitFor('ready')
  await win.send({ type: 'recontinue.commit', previewId: preview.id })
  await waitFor('complete')
  assert.ok(!(await win.snapshot()).messages.some(m => m.text === account))
  withdrawn = await save(win, 'withdrawn')
  assert.notEqual(shared.id, withdrawn.id)
} finally { await win.close() }

async function restore(archive, known) {
  const target = await newBook()
  await clockAt(target, end + 100 * day)
  let opened = await openBook(target)
  try {
    await opened.app.evaluate(({ dialog, app }, path) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
      app.relaunch = () => {}
    }, archive.file)
    await opened.send({ type: 'backup.import' })
    const { backup } = await opened.until(s => s.backup.status === 'awaiting-confirmation', 'stage')
    await Promise.all([opened.app.waitForEvent('close'), opened.send({ type: 'backup.restore', restoreId: backup.restoreId })])
  } finally { await opened.close() }
  for (let i = 0; i < 2; i++) {
    opened = await openBook(target)
    try {
      const state = await opened.snapshot()
      if (!i) {
        assert.equal(state.backup.status, 'restored')
        assert.equal(state.backup.archiveId, archive.id)
      }
      assert.equal(state.life.settledUntilMs, end + 100 * day)
      assert.deepEqual(view(state), expected)
      assert.equal(sha(await readFile(join(journals(target.profile), oldPage))), legacy)
      if (i) {
        const result = await turn(target, opened, '那次回来以后你和我说过吗？', [recall('shared')], known ? '说过啦。' : '我还没跟你讲过。')
        if (known) assert.ok(result.includes(event) && result.includes('sharedDay') && result.includes(key(end)))
        else {
          assert.match(result, /known[^a-z]{1,10}false/)
          assert.ok(!result.includes(event))
          const own = await turn(target, opened, '你还记得那箱书吗？', [recall('taozi')], '我自己记得。')
          assert.ok(own.includes(event) && own.includes(account))
        }
      }
    } finally { await opened.close() }
  }
}
await restore(shared, true)
await restore(withdrawn, false)
await writeFile(join(dir, 'report.json'), JSON.stringify({ synthetic: true, localDsh: true, empty, legacy,
  preservedOldPage: true, noUpgradeBackfill: true, noRestoreBackfill: true, bookmarkThenCrease: true,
  restores: 2, startsPerRestore: 2, sharedBeforeWithdrawal: true, ownOnlyAfterWithdrawal: true }, null, 2) + '\n')
console.log('Verified nonempty upgrade, two cross-profile restores, identity, bookmark history and withdrawal')
