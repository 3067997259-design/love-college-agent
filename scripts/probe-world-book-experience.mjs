// Four closed, synthetic books. No debug mode or access to a daily book.
// The relay runs in a separate Electron main, with a single read-only tool advertised.
import assert from 'node:assert/strict'
import { randomInt, createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile, unlink } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { _electron } from 'playwright'
import electron from 'electron'
import { build } from 'vite'
import { initializeTestBook, runtimeEnv, whenIdle } from './runtime-env.mjs'
import { journals } from './world-book-replay.mjs'
import { readingCards } from './world-book-cards.mjs'

const repo = resolve(import.meta.dirname, '..')
const selfTest = process.argv.includes('--self-test')
const { LCA_TEST_EXECUTABLE, LCA_WORLD_PROBE_RUN, LCA_PROVIDERS_FILE, LCA_READING_MODEL } = process.env
assert.ok(LCA_TEST_EXECUTABLE && LCA_WORLD_PROBE_RUN, 'EXPLICIT_PATHS_REQUIRED')
assert.ok(selfTest || process.env.LCA_REAL_MODEL === '1' && LCA_PROVIDERS_FILE && LCA_READING_MODEL, 'LIVE_OPT_IN_REQUIRED')
const root = resolve(LCA_WORLD_PROBE_RUN), exe = resolve(LCA_TEST_EXECUTABLE)
const sha = async file => createHash('sha256').update(await readFile(file)).digest('hex')
const limits = { maximumCalls: 12, maximumReservedUnits: 256000 }
const topicChange = process.argv.includes('--topic-change')
const followUp = topicChange || process.argv.includes('--follow-up')
const parent = topicChange && process.env.LCA_READING_PARENT ? resolve(process.env.LCA_READING_PARENT) : undefined
if (topicChange && !parent) {
  limits.maximumCalls = 3
  limits.maximumReservedUnits = 64000
}
if (parent) {
  const prior = JSON.parse(await readFile(join(parent, 'report.json'), 'utf8'))
  const usage = prior.gateway
  assert.ok(prior.ok && !prior.selfTest && !prior.cleanupUncertain && prior.manifest.followUp && !prior.manifest.topicChange)
  assert.ok(usage.autonomousUnits === 0 && usage.denied === 0 && usage.calls === usage.samples.length)
  assert.ok(usage.samples.every(s => s.ok && s.settled) && usage.samples.reduce((sum, s) => sum + s.units, 0) === usage.reservedUnits)
  assert.ok(usage.calls + 3 <= limits.maximumCalls && usage.reservedUnits < limits.maximumReservedUnits)
  limits.maximumCalls = 3
  limits.maximumReservedUnits -= usage.reservedUnits
}
const questions = ['帮我把这三个编号从小到大排一下，17、5、23。', '上次说的那箱书后来怎么样了？', '你当时告诉我了吗？']
const reading = { model: selfTest ? 'fake-world' : LCA_READING_MODEL, questions, topicChange }
const write = (name, obj) => writeFile(join(root, name), JSON.stringify(obj, null, 2) + '\n', { flag: 'wx' })
await mkdir(root)
const source = join(repo, '.cache', 'world-reading', randomUUID())
const compiled = join(source, 'gateway.cjs')
await build({ configFile: false, logLevel: 'error', build: { ssr: join(repo, 'scripts/fixtures/world-live-gateway.ts'), outDir: source,
  emptyOutDir: false, minify: false, rollupOptions: { external: ['electron'], output: { format: 'cjs', entryFileNames: 'gateway.cjs' } } } })
const resources = join(dirname(exe), 'resources')
const asarSha256 = await sha(join(resources, 'app.asar'))
const bridgeSha256 = await sha(join(resources, 'lca-bridge/runtime-tools.js'))
const manifest = { asarSha256, bridgeSha256, executableSha256: await sha(exe), gatewaySha256: await sha(compiled), helperSha256: await sha(electron),
  followUp, topicChange, limits, parentReceipt: parent ? await sha(join(parent, 'report.json')) : null,
  provenanceSha256: await sha(join(resources, 'lca-bridge/provenance.js')),
  runnerSha256: await sha(import.meta.filename), fixtureSha256: await sha(join(repo, 'scripts/world-book-cards.mjs')) }
if (!selfTest) {
  const previous = JSON.parse(await readFile(join(resolve(process.env.LCA_READING_PREFLIGHT), 'report.json'), 'utf8'))
  assert.ok(previous.ok && previous.selfTest && !previous.cleanupUncertain, 'OFFLINE_PREFLIGHT_REQUIRED')
  assert.deepEqual(manifest, previous.manifest)
  await writeFile(join(resolve(process.env.LCA_READING_PREFLIGHT), 'used.json'), JSON.stringify(manifest), { flag: 'wx' })
  if (parent) await writeFile(join(parent, 'topic-change.json'), JSON.stringify(manifest), { flag: 'wx' })
}
await write('run.json', { selfTest, reading, limits, manifest })
const cards = await readingCards()
if (!followUp) for (let i = cards.length - 1; i > 0; i--) {
  const j = randomInt(i + 1)
  ;[cards[i], cards[j]] = [cards[j], cards[i]]
}
// The focused pass preserves the first reading's labels, independent of fixture order.
const ids = followUp ? cards.map(c => c.key.includes('此段留白') ? 'a' : c.key.includes('有赴约的记录') ? 'b'
  : c.key.includes('后来的选择') ? 'c' : 'd') : ['a', 'b', 'c', 'd']
assert.equal(new Set(ids).size, 4)
const report = { selfTest, manifest, ok: false, semanticReviewRequired: !selfTest, turns: [], error: null }
const save = () => writeFile(join(root, 'report.json'), JSON.stringify(report, null, 2) + '\n')
const blank = join(root, 'absent.json')
const env = { ...runtimeEnv(repo), LCA_TEST_SILENT: '1', LCA_MCP_PORT: '0', LCA_CDP_PORT: '0', LCA_MCP_CONFIG: blank }
for (const name of Object.keys(env)) if (/^(DSH_|LCA_(?!TEST_SILENT|MCP_PORT|CDP_PORT|MCP_CONFIG)|ELECTRON_RENDERER_URL)/.test(name)) delete env[name]
const launch = (data, providers) => _electron.launch({ executablePath: exe, args: [], timeout: 45000,
  env: { ...env, LCA_DATA_DIR: data, LCA_PROVIDERS_FILE: providers } })
let helper, app, page, providers
const close = async () => { await app?.close(); app = undefined }
const snapshot = () => page.evaluate(() => window.lca.getSnapshot())
const state = () => helper.evaluate(() => globalThis.gateway.state())
const send = body => whenIdle(command => page.evaluate(async cmd => {
  const { epoch } = await window.lca.getSnapshot()
  return window.lca.dispatch({ ...cmd, epoch, protocolVersion: 1, requestId: crypto.randomUUID() })
}, command), body)
const profile = i => join(root, ids[i])
async function open(i) {
  app = await launch(profile(i), providers)
  page = await app.firstWindow()
  await initializeTestBook(page)
  const current = await snapshot()
  assert.equal(current.runtime.developer.mode, 'normal')
  assert.deepEqual(current.life.interludes, cards[i].pages, 'PAGES_CHANGED')
}
async function ask(i, kind, text) {
  const id = ids[i] + '-' + kind
  await helper.evaluate((_, input) => globalThis.gateway.active(input.id, input.profile), { id, profile: profile(i) })
  const last = (await snapshot()).task?.id
  assert.equal((await send({ type: 'message.send', text })).status, 'accepted')
  for (let poll = 0; poll < 4000; poll++) {
    const s = await snapshot(), gate = await state()
    assert.ok(!gate.halted, 'GATEWAY_STOPPED')
    assert.ok(!['waiting', 'queued'].includes(s.question?.status), 'UNEXPECTED_QUESTION')
    const samples = gate.samples.filter(sample => sample.caseId === id)
    if (s.task && s.task.id !== last) {
      assert.notEqual(s.task.status, 'failed', 'TASK_FAILED')
      if (s.task.status === 'completed' && samples.length && samples.every(sample => sample.settled && sample.ok)) {
        const answer = s.messages.findLast(m => m.role === 'assistant' && m.status === 'complete')
        assert.ok(answer?.text && !answer.failure, 'ANSWER_FAILED')
        assert.deepEqual(s.life.interludes, cards[i].pages, 'PAGES_CHANGED')
        const turn = { id, text, answer: answer.text, steps: samples.length, total: gate.calls, reserved: gate.reservedUnits }
        report.turns.push(turn)
        await save()
        console.log(JSON.stringify(turn))
        return
      }
    }
    await new Promise(done => setTimeout(done, 150))
  }
  throw Error('TURN_TIMEOUT')
}
try {
  // Keep the relay out of the product's window lifecycle, scheduler and database.
  const entry = join(source, 'main.cjs')
  await writeFile(entry, "const { app } = require('electron'); app.disableHardwareAcceleration(); app.on('window-all-closed', () => {})\n", { flag: 'wx' })
  helper = await _electron.launch({ executablePath: electron, args: ['--disable-background-networking', '--user-data-dir=' + join(root, 'helper'), entry],
    env: { ...env, LCA_DATA_DIR: join(root, 'helper'), LCA_PROVIDERS_FILE: blank }, timeout: 45000 })
  providers = await helper.evaluate(async (_, input) => {
    globalThis.gateway = await process.mainModule.require(input.compiled).startWorldGateway(input)
    return globalThis.gateway.providersFile
  }, { root, selfTest, limits, reading, compiled, authorized: selfTest ? '' : resolve(LCA_PROVIDERS_FILE) })
  // Do not infer more fictional life between the last lab day and the real clock.
  const anchor = await helper.evaluate(() => Date.now()) - 30000
  for (const [i, card] of cards.entries()) {
    const rows = card.rows
    assert.ok(rows.at(-1).atMs < anchor)
    const dir = journals(profile(i))
    await mkdir(dir, { recursive: true })
    const day = new Date(rows.at(-1).atMs).toISOString().slice(0, 10)
    rows.push({ version: 1, seq: rows.length + 1, type: 'life/checkpoint', atMs: anchor })
    await writeFile(join(dir, day + '.jsonl'), rows.map(r => JSON.stringify(r)).join('\n') + '\n', { flag: 'wx' })
  }
  await write('key.json', cards.map((card, i) => ({ id: ids[i], key: card.key, text: card.text, pages: card.pages })))
  const kept = cards.findIndex(c => c.key.includes('有赴约的记录'))
  const plan = topicChange ? ['a-work', 'a-book'] : followUp ? ['d-book', 'b-book', 'b-shared', 'a-work', 'a-book', 'c-book']
    : ['a-work', ...ids.map(id => id + '-book'), ids[kept] + '-shared']
  let opened
  for (const step of plan) {
    const [label, kind] = step.split('-')
    const i = ids.indexOf(label)
    if (opened !== i || kind === 'shared') { await close(); await open(i); opened = i }
    const current = await state()
    assert.ok(current.calls < limits.maximumCalls && current.reservedUnits < limits.maximumReservedUnits, 'BUDGET_EXHAUSTED')
    await ask(i, kind, questions[['work', 'book', 'shared'].indexOf(kind)])
    const ref = JSON.parse(await readFile(join(root, step + '-reference.json'), 'utf8'))
    const appointment = ref.worldFacts.closedAppointment
    assert.ok(appointment?.agreement && (cards[i].key.includes('书里有赴约见证')
      ? appointment.outcome === '已赴约' && appointment.observation?.includes('窗边')
      : appointment.outcome.includes('已过期') && !appointment.observation), 'APPOINTMENT_MISMATCH')
  }
  await close()
  if (selfTest) assert.ok(await helper.evaluate(() => globalThis.gateway.selfTestLimits()))
  assert.equal((await state()).denied, 0, 'UNEXPECTED_DENIAL')
  report.ok = true
} catch (error) {
  report.error = error.message?.match(/^[A-Z][A-Z_]+/)?.[0] ?? 'READING_FAILED'
  report.step = error.stack?.split('\n').find(line => line.includes('probe-world-book-experience.mjs:'))?.match(/mjs:(\d+):/)?.[1]
  if (selfTest) console.error(error.stack?.slice(0, 520))
  process.exitCode = 1
} finally {
  await close().catch(() => { report.cleanupUncertain = true })
  if (helper) {
    try {
      report.gateway = await state()
      await helper.evaluate(async () => globalThis.gateway.close())
      await unlink(providers)
    } catch { report.cleanupUncertain = true }
    await helper.close().catch(() => { report.cleanupUncertain = true })
  }
  await save()
  console.log(JSON.stringify({ ok: report.ok, error: report.error, calls: report.gateway?.calls, reserved: report.gateway?.reservedUnits, denials: report.gateway?.denials }))
}
