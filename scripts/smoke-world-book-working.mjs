// Real wall clock and ordinary profile. Run during local fictional outing
// hours (08:00–21:00 UTC+8). Two synthetic roles, loopback HTTP only.
import assert from 'node:assert/strict'
import { randomUUID, createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, readFile } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { _electron } from 'playwright'
import electronPath from 'electron'
import { electronLaunchTarget, initializeTestBook, runtimeEnv, testDataRoot } from './runtime-env.mjs'

const root = resolve(import.meta.dirname, '..')
const parent = testDataRoot(root)
await mkdir(parent, { recursive: true })
const data = await mkdtemp(join(parent, 'work-on-walk-'))
const env = { ...runtimeEnv(root), LCA_DATA_DIR: data, LCA_PROVIDERS_FILE: join(data, 'local.json'),
  LCA_MCP_CONFIG: join(data, 'absent.json'), LCA_BOOTH: '0', LCA_CDP_PORT: '0', LCA_MCP_PORT: '0' }
const text = '今天的小标题是听风。', file = 'breeze.txt'
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
let instance, step = 0, ref, held, proof, failure
const reply = (res, model, value) => {
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  const chunk = (delta, finish_reason = null) => res.write('data: ' + JSON.stringify({
    id: randomUUID(), object: 'chat.completion.chunk', created: 0, model, choices: [{ index: 0, delta, finish_reason }],
  }) + '\n\n')
  chunk(value.tool ? { role: 'assistant', content: null, tool_calls: [{ index: 0, id: randomUUID(), type: 'function',
    function: { name: value.tool, arguments: JSON.stringify(value.args) } }] } : { role: 'assistant', content: value.text })
  chunk({}, value.tool ? 'tool_calls' : 'stop')
  res.end('data: [DONE]\n\n')
}
const server = createServer((req, res) => {
  let body = ''
  req.on('data', part => { body += part })
  req.on('end', () => {
    try {
      const { model, messages, tools } = JSON.parse(body)
      if (!tools?.length) { res.writeHead(503).end(); return }
      const answer = value => reply(res, model, value)
      if (model === 'work-script') {
        step++
        if (step === 1) return answer({ tool: 'write', args: { file_path: file, content: text } })
        if (step === 2) return answer({ tool: 'lca_inspect_current_work', args: {} })
        if (step === 3) {
          const result = messages.findLast(m => m.role === 'tool')?.content
          const observed = JSON.parse(typeof result === 'string' ? result : result[0].text)
          proof = observed.evidence.find(e => e.kind === 'artifact' && e.status === 'passed' && e.relativePath === file)
          assert.ok(proof)
          held = () => answer({ tool: 'lca_finish_work', args: {
            expectedObjectiveRevision: observed.identity.objectiveRevision, evidenceIds: [proof.id],
            outcome: 'completed', explanation: '已写入标题。', unresolved: [], nextStep: null,
          } })
          return
        }
        return answer({ text: '写入步骤结束。' })
      }
      const latest = messages.findLastIndex(m => m.role === 'user' && /\[\[(PLAN|GO|TALK|WORK)\]\]/.test(JSON.stringify(m.content)))
      // The world projection can also quote the running task. Only the last
      // synthetic user marker chooses this reply.
      const marker = JSON.stringify(messages[latest]?.content ?? '').match(/\[\[(PLAN|GO|TALK|WORK)\]\]/g)?.at(-1)
      const result = messages.slice(latest + 1).findLast(m => m.role === 'tool')
      if (!result && marker === '[[PLAN]]') return answer({ tool: 'lca_life_outing', args: { action: 'propose', place: 'lca.place.swing', party: 'together' } })
      if (result && marker === '[[PLAN]]') ref = JSON.stringify(result.content).match(/trip-[0-9a-f]{20}/)?.[0]
      if (!result && marker === '[[GO]]') return answer({ tool: 'lca_life_outing', args: { action: 'depart', party: 'together', target: ref } })
      if (!result && marker === '[[WORK]]') return answer({ tool: 'lca_start_work', args: { objective: '写入标题。', acceptance: [] } })
      return answer({ text: marker === '[[TALK]]' ? '就在这里再聊一会儿。' : '嗯。' })
    } catch (error) { failure = error; res.writeHead(500).end() }
  })
})
await new Promise(done => server.listen(0, '127.0.0.1', done))
try {
  instance = await _electron.launch({ ...electronLaunchTarget(root, electronPath), env, timeout: 30000 })
  const page = await instance.firstWindow()
  await initializeTestBook(page)
  const view = () => page.evaluate(() => window.lca.getSnapshot())
  const send = async command => {
    const ack = await page.evaluate(async body => window.lca.dispatch({ ...body, protocolVersion: 1,
      requestId: crypto.randomUUID(), epoch: (await window.lca.getSnapshot()).epoch }), command)
    assert.equal(ack.status, 'accepted', command.type + ' ' + (ack.error?.code ?? ''))
  }
  const until = async (ok, message) => {
    for (let i = 0; i < 300; i++) {
      if (failure) throw failure
      const state = await view()
      if (ok(state)) return state
      await new Promise(done => setTimeout(done, 100))
    }
    throw Error(message)
  }
  const chat = async message => {
    const previous = (await view()).task?.id
    await send({ type: 'message.send', text: message })
    return until(s => s.task && s.task.id !== previous && s.task.status === 'completed', 'chat during work')
  }
  const desk = (await view()).work.current
  const child = relative(data, desk.path)
  assert.ok(desk.desk && child && !child.startsWith('..') && !isAbsolute(child))
  for (const slot of ['chat', 'work']) {
    await send({ type: 'models.provider.save', slot, baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1', model: slot + '-script', apiKey: 'loopback-fixture' })
    await until(s => s.modelSettings.status === 'saved' && s.modelSettings.configuredSlots.includes(slot), 'model slot')
  }
  await send({ type: 'mode.set', mode: 'rest' })
  await chat('[[PLAN]] 想一起去秋千那边走走吗？')
  assert.ok(ref, 'No plan. Check the daily outing window (08:00–21:00 UTC+8).')
  const start = await chat('[[GO]] 一起去吧。')
  const trip = start.life.outings.at(-1)
  assert.match(await page.locator('.project-chip-button').innerText(), /工作文件夹/)
  assert.equal(trip.status, 'away')
  assert.equal(trip.attendance[0].end, null)
  const unchanged = state => {
    assert.equal(state.life.locationId, 'lca.place.swing')
    assert.deepEqual(state.life.outings.at(-1), trip)
    assert.equal(state.continuousWorks.items.length, 1)
  }
  unchanged(await chat('[[WORK]] 请创建一项工作，把“' + text + '”写进 ' + file + '。'))
  unchanged(await until(s => held && s.continuousWorks.items[0]?.status === 'running', 'waiting for work evidence'))
  const conversation = await chat('[[TALK]] 风吹得挺舒服的。')
  unchanged(conversation)
  assert.ok(conversation.messages.some(m => m.text === '就在这里再聊一会儿。'))
  held()
  const finished = await until(s => s.continuousWorks.items[0]?.status === 'completed', 'verified completion')
  unchanged(finished)
  assert.ok(finished.continuousWorks.items[0].checkpointId)
  const actual = await readFile(join(desk.path, file))
  assert.equal(actual.toString('utf8').trim(), text)
  assert.equal(sha(actual), proof.afterHash)
  console.log('PASS ordinary book: outing, local worker, parallel conversation, verified file and checkpoint, unchanged presence and return time')
} finally {
  server.closeAllConnections()
  await instance?.close()
  server.close()
}
