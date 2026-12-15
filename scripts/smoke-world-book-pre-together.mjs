// Optional compatibility check. Both programs use the SAME synthetic profile,
// never the daily installation, a trial, a user archive or a remote provider.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readFile, rename } from 'node:fs/promises'
import { join } from 'node:path'
import { newBook, openBook } from './world-book-fixture.mjs'
import { tool, turn } from './world-book-turn.mjs'

const previous = process.env.LCA_PREVIOUS_RELEASE_DIR
assert.ok(previous, 'Set LCA_PREVIOUS_RELEASE_DIR to a worldbook.8 build directory')
const receipt = JSON.parse(await readFile(join(previous, 'build-receipt.json'), 'utf8'))
assert.equal(receipt.appVersion, '1.2.0-worldbook.8')
assert.equal(receipt.asarSha256, '8fbd14ecc5d8d6a535aa562833f6aed3a0c8c879bc667d7f3e73ace90519fb10')
const current = process.env.LCA_TEST_EXECUTABLE
const old = join(previous, 'win-unpacked', 'LoveCollegeAgent.exe')
assert.notEqual(current, old)
const hash = createHash('sha256')
for await (const chunk of createReadStream(join(previous, 'win-unpacked', 'resources', 'app.asar'))) hash.update(chunk)
assert.equal(hash.digest('hex'), receipt.asarSha256)
const book = await newBook()
let original
process.env.LCA_TEST_EXECUTABLE = old
try {
  const win = await openBook(book)
  try {
    assert.equal(await win.app.evaluate(({ app }) => app.getVersion()), receipt.appVersion)
    await win.send({ type: 'life.propose', place: 'lca.place.swing' })
    const plan = (await win.snapshot()).life.outings.at(-1)
    await win.send({ type: 'life.depart', outingId: plan.id })
    original = (await win.snapshot()).life.outings.at(-1)
    assert.equal(original.status, 'away')
    assert.equal(original.attendance, undefined)
  } finally { await win.close() }
} finally {
  if (current) process.env.LCA_TEST_EXECUTABLE = current
  else delete process.env.LCA_TEST_EXECUTABLE
}
let win = await openBook(book)
try {
  assert.notEqual(await win.app.evaluate(({ app }) => app.getVersion()), receipt.appVersion)
  const trip = async () => (await win.snapshot()).life.outings.at(-1)
  assert.deepEqual(await trip(), original)
  await turn(book, win, '我在家里给你发消息呢。', [], '听到了。')
  assert.deepEqual(await trip(), original)
  const result = await turn(book, win, '我想和你一起走走。', [tool('life_outing', { action: 'propose', party: 'together' })], '那你来找我吗？')
  const target = result.match(/trip-[a-f0-9]{20}/)?.[0]
  assert.ok(target)
  await turn(book, win, '我到了。', [tool('life_outing', { action: 'join', target })], '走吧。')
  const joined = await trip()
  assert.deepEqual(joined.visit, original.visit)
  assert.equal(joined.attendance[0].arrival, 'join')
  assert.deepEqual(joined.attendance[0].witnessedIds, [])
  await win.close()
  await rename(join(book.profile, 'world-index'), join(book.data, 'pre-together-index'))
  win = await openBook(book)
  const reopened = await trip()
  assert.equal(reopened.status, 'away')
  assert.equal(reopened.attendance[0].end, 'disconnect')
  assert.deepEqual(reopened.visit, original.visit)
  assert.deepEqual(reopened.attendance[0].witnessedIds, [])
  console.log('PASS worldbook.8 active outing → new book reader, remote chat, mid-trip join, restart and index rebuild')
} finally { await win.close() }
