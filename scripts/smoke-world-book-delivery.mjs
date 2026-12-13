// Synthetic account, real Electron -> local DSH -> tool -> delivered reply.
// The developer endpoint is created only inside this test's fresh profile.
import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { newBook, openBook, start } from './world-book-fixture.mjs'

const book = await newBook()
const dir = 'test-results/world-book/13'
await mkdir(dir, { recursive: true })
const account = '我又去了旧书店，店主把约好的那箱旧书搬到了窗边。'
const end = start + 100 * 86400000
const tool = (name, args) => ({ text: '', toolCalls: [{ id: 'query', name, arguments: JSON.stringify(args) }], delayMs: 0 })
const recall = observer => tool('life_recall', { mode: 'latest', kind: 'revisit', inInterlude: true, observer })
async function turn(win, question, steps, reply) {
  const config = JSON.parse(await readFile(join(book.profile, 'debug-connection.json'), 'utf8'))
  const client = new Client({ name: 'reunion-smoke', version: '1.0.0' })
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(config.url), { requestInit: { headers: { Authorization: 'Bearer ' + config.token } } }))
    const script = [...steps, { text: reply, toolCalls: [], delayMs: 0 }]
    const result = await client.callTool({ name: 'set_fake_model', arguments: { script } })
    assert.ok(!result.isError)
    const previous = (await win.snapshot()).task?.id
    await win.send({ type: 'message.send', text: question })
    const state = await win.until(s => s.task && s.task.id !== previous && ['completed', 'failed'].includes(s.task.status), 'DSH completion')
    assert.equal(state.task.status, 'completed')
    assert.ok(state.messages.some(m => m.role === 'assistant' && m.text === reply))
    const context = await client.callTool({ name: 'get_context', arguments: {} })
    assert.ok(!context.isError)
    const latest = JSON.parse(context.content[0].text).findLast(m => m.role === 'tool')
    assert.ok(latest, 'no tool response')
    const output = JSON.stringify(latest.content)
    assert.ok(!output.includes('Error:') && !output.includes('lifeFactIds'), 'tool failed or leaked internal evidence')
    return output
  } finally { await client.close() }
}

let win = await openBook(book)
try {
  await win.send({ type: 'life.propose', place: 'lca.place.bookstore' })
  const plan = (await win.snapshot()).life.outings.at(-1)
  await win.send({ type: 'life.depart', outingId: plan.id })
  await win.send({ type: 'developer.clock', nowMs: plan.returnsAtMs, frozen: true })
  await win.until(s => s.life.story?.pending === 'revisit', 'meeting')
  await win.close()
  await writeFile(join(book.profile, 'clock.json'), JSON.stringify({ nowMs: end, frozen: true, rate: 1 }))
  win = await openBook(book)
  const life = (await win.snapshot()).life
  const event = life.story.latest.id
  assert.equal(life.story.latest.dayOnly, true)
  await turn(win, '今天是工作日。', [tool('life_schedule', { schedule: 'work' })], '好，今天留在房间里。')
  assert.equal((await win.snapshot()).life.userSchedule, 'work')
  const before = await turn(win, '之前和我说过赴约的事吗？', [recall('shared')], '我还没跟你讲过。')
  assert.ok(before.includes('known') && /known[^a-z]{1,10}false/.test(before), 'shared should be unknown')
  const history = await turn(win, '后来你去看那箱旧书了吗？', [recall('taozi')], account)
  assert.ok(history.includes('retelling') && history.includes(event) && history.includes(account), 'missing verified observation')
  await win.close()
  win = await openBook(book)
  const after = await turn(win, '那次回来以后你和我说过吗？', [recall('shared')], '说过啦。')
  assert.ok(after.includes('sharedDay') && after.includes('2026-04-15') && after.includes(event), 'missing delivered evidence')
  assert.deepEqual((await win.snapshot()).life.interludes, life.interludes)
  await writeFile(join(dir, 'delivery.json'), JSON.stringify({ synthetic: true, localDsh: true, actualProjectWork: false,
    scheduleChanged: true, unknownBefore: true, retellingOffered: true, sharedAfterRestart: true, pagesUnchanged: true }, null, 2) + '\n')
  console.log('Verified local scripted DSH schedule and shared recall across restart')
} finally { await win.close() }
