// Normal product -> DSH -> local scripted HTTP. Tests projection, NOT model quality.
import assert from 'node:assert/strict'
import { randomUUID, createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdir, readFile, writeFile, readdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { _electron } from 'playwright'
import electronPath from 'electron'
import { runtimeEnv, testDataRoot, electronLaunchTarget, initializeTestBook } from './runtime-env.mjs'
import { assertWorldTrip, seedWorldReference } from './world-reference-fixture.mjs'
import { candidateFingerprint } from './continuity-candidate.mjs'

const root = resolve(import.meta.dirname, '..'), id = randomUUID()
const dataRoot = join(testDataRoot(root), 'world-reference-' + id)
const reportDir = resolve(process.env.LCA_CONTINUITY_RUN_DIR ?? 'test-results/continuity', 'world-' + id)
await mkdir(reportDir, { recursive: true })
const cases = JSON.parse(await readFile(join(root, 'tests/fixtures/world-reference-cases.json'), 'utf8'))
// Preserve the cross-midnight failure as a seventh, separate check. No new
// live-model case is added to the shared six-case fixture.
cases.push({ ...cases.find(c => c.id === 'cancelled'), id: 'prior-day-plan', elapsedMinutes: 1440, seedStatus: 'proposed' })
const report = { ok: false, source: candidateFingerprint(), mode: 'normal-product-scripted-http', realServices: false, responseQualityAccepted: false, cases: [] }
const save = () => writeFile(join(reportDir, 'report.json'), JSON.stringify(report, null, 2))
const requests = []
const server = createServer((request, response) => { void (async () => {
  let raw = ''; for await (const chunk of request) { raw += chunk; assert.ok(raw.length < 2_000_000) }
  const body = JSON.parse(raw); requests.push(body)
  const content = body.model === 'world-chat' ? 'WORLD_SYNTHETIC_REPLY' : '{"facts":[]}'
  response.writeHead(200, { 'Content-Type': 'text/event-stream' }).end('data: ' + JSON.stringify({ choices: [{ index: 0, delta: { content }, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n')
})().catch(() => { if (!response.headersSent) response.writeHead(500); response.end() }) })
await new Promise(done => server.listen(0, '127.0.0.1', done))
let instance, page
const snapshot = () => page.evaluate(() => window.lca.getSnapshot())
const send = body => page.evaluate(async body => { const s = await window.lca.getSnapshot(); return window.lca.dispatch({ ...body, epoch: s.epoch, protocolVersion: 1, requestId: crypto.randomUUID() }) }, body)
const textOf = content => typeof content === 'string' ? content : (content ?? []).map(part => part.text ?? '').join('\n')
const files = async folder => (await Promise.all((await readdir(folder, { withFileTypes: true })).map(async e => e.isDirectory() ? files(join(folder, e.name)) : [join(folder, e.name)]))).flat()
async function stop() { await instance?.close(); instance = undefined }
async function launch(env) { instance = await _electron.launch({ ...electronLaunchTarget(root, electronPath), env, timeout: 30_000 }); page = await instance.firstWindow(); await initializeTestBook(page) }
try {
  for (const scenario of cases) {
    const data = join(dataRoot, scenario.id); await mkdir(data, { recursive: true })
    const providers = join(data, 'synthetic-providers.json'), endpoint = 'http://127.0.0.1:' + server.address().port + '/v1'
    await writeFile(providers, JSON.stringify({ providers: Object.fromEntries(['chat', 'background'].map(slot => [slot, { base_url: endpoint, api_key: 'synthetic-world-only', model: 'world-' + slot }])) }))
    const env = { ...runtimeEnv(root), LCA_DATA_DIR: data, LCA_PROVIDERS_FILE: providers, LCA_MCP_PORT: '0', LCA_CDP_PORT: '0' }
    await launch(env); const initial = await snapshot(); assert.equal(initial.runtime.developer.mode, 'normal'); await stop()
    // Seed only this closed, fresh profile. No production mutation/debug API added.
    const journals = (await files(join(data, 'journals'))).filter(file => file.endsWith('.jsonl')).sort()
    const seeded = await seedWorldReference(journals.at(-1), { ...scenario, status: scenario.seedStatus ?? scenario.status },
      { sameDayPlan: scenario.status === 'proposed' })
    const outing = { ...seeded, status: scenario.status }
    await launch(env); const marker = 'WORLD_CASE_' + scenario.id
    assertWorldTrip(await snapshot(), outing)
    assert.equal((await send({ type: 'message.send', text: marker + ' 今天去海边了吗？带回东西了吗？' })).status, 'accepted')
    let completed = false
    for (let poll = 0; poll < 300; poll++) {
      const state = await snapshot()
      if (state.task?.status === 'completed') { completed = true; break }
      await new Promise(done => setTimeout(done, 100))
    }
    assert.ok(completed, 'PRODUCT_TURN_NOT_COMPLETE')
    const wire = requests.findLast(body => body.model === 'world-chat' && JSON.stringify(body.messages).includes(marker)); assert.ok(wire, 'PRODUCT_REQUEST_MISSING')
    const references = wire.messages.flatMap(message => { try { const ref = JSON.parse(textOf(message.content).split('\n\n')[0]); return ref.worldFacts ? [ref] : [] } catch { return [] } })
    assert.equal(references.length, 1, 'WORLD_REFERENCE_MISSING')
    const ref = references[0], facts = ref.worldFacts
    const { status: expectedStatus, group } = scenario
    assert.equal(facts[group].length, 1, 'EXPECTED_WORLD_GROUP_' + group)
    assert.equal(facts[group][0].status, expectedStatus)
    assert.equal(facts[group][0].broughtItems.length, scenario.hasItem ? 1 : 0)
    assert.equal(facts.ownedItemCount, scenario.hasItem ? 1 : 0)
    assert.equal(facts.items.length, scenario.hasItem ? 1 : 0)
    assert.ok(!Object.hasOwn(facts[group][0], 'item')); assert.ok(!Object.hasOwn(facts[group][0], 'acquiredAtMs'))
    assert.equal(facts[group][0].statusMeaning, scenario.meaning)
    if (expectedStatus === 'away') {
      assert.equal(facts.locationId, 'lca.place.coast')
      assert.equal(facts[group][0].togetherNow, false)
      assert.match(facts[group][0].travelRef, /^trip-[a-f0-9]{20}$/)
      assert.equal(facts.completedOutings.length, 0)
    }
    assert.match(ref.worldFactsNote, /时间经过.*不代表已经出行或返回/)
    assert.ok(ref.currentTime.local)
    assert.equal(ref.actualOfflineWork, false)
    assertWorldTrip(await snapshot(), outing)
    await writeFile(join(reportDir, scenario.id + '.json'), JSON.stringify({ reference: ref, expectedStatus, modelResponseIsSynthetic: true }, null, 2))
    report.cases.push({ id: scenario.id, ok: true, expectedStatus, seededStatus: seeded.status,
      plannedDurationMs: seeded.returnsAtMs - seeded.startsAtMs,
      referenceSha256: createHash('sha256').update(JSON.stringify(ref)).digest('hex') }); await save(); await stop()
  }
  assert.equal(candidateFingerprint(), report.source); report.ok = true
} catch (error) {
  report.error = error instanceof Error ? error.message : 'WORLD_SCENARIO_FAILED'; process.exitCode = 1
  await writeFile(join(reportDir, 'synthetic-requests.json'), JSON.stringify(requests, null, 2))
  if (page && !page.isClosed()) { const state = await snapshot(); report.lastTask = state.task; report.lastFailure = state.messages.findLast(message => message.role === 'assistant')?.failure }
}
finally { await stop(); server.closeAllConnections(); await new Promise(done => server.close(done)); await save() }
console.log(JSON.stringify({ ok: report.ok, reportDir, cases: report.cases, error: report.error }))
