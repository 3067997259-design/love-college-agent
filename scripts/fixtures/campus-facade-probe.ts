// Real Cordis + main-owned Python facade, using only loopback model and temporary backend data.
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { copyFileSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { systemClock as clock } from '../../src/main/clock'
import { openJournal } from '../../src/main/journal/file'
import { projectJournal } from '../../src/main/journal/projection'
import type { SessionStore } from '../../src/main/store/session'
import { createDshExecution } from '../../src/main/dsh/execution'
import { prepareDshProfile } from '../../src/main/dsh/host'
import { dshRoutes } from '../../src/main/dsh/routes'
import { createExtensions } from '../../src/main/dsh/extensions'
import { readExtensionCatalog } from '../../src/main/dsh/extension-catalog'
import { createExtensionPorts } from '../../src/main/extensions/ports'
import { extensionTools } from '../../src/main/extensions/tools'
import { createTaskModelPorts } from '../../src/main/model/task-ports'
import { openResourceMutex } from '../../src/main/resources/sqlite-mutex'
import { openArtifactBudget } from '../../src/main/artifacts/budget'
import { createArtifactHub } from '../../src/main/artifacts/hub'
import type { ProviderSlot } from '../../src/main/config/providers'
import type { AppCommand } from '../../src/shared'

const [, , root, repo, python, backend] = process.argv
if (!root || !repo || !python || !backend) throw new Error('explicit synthetic roots required')
const dataDir = join(root, 'data'), workspace = join(root, 'work'), user = join(root, 'user'), dshRoot = join(repo, 'dsh/runtime')
for (const path of [dataDir, workspace, user, join(user, 'AppData/Roaming'), join(user, 'AppData/Local')]) mkdirSync(path, { recursive: true })
Object.assign(process.env, { USERPROFILE: user, APPDATA: join(user, 'AppData/Roaming'), LOCALAPPDATA: join(user, 'AppData/Local'), LCA_DSH_NODE: process.execPath,
  Path: `${process.env.SystemRoot}\\System32;${process.env.SystemRoot}`, NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost' })
const owner = { userId: 'synthetic-owner', characterId: 'synthetic-character' }, journal = openJournal(dataDir, owner, clock)
const store: SessionStore = { scope: journal.scope, records: journal.records, projection: () => projectJournal(journal.records()), append: journal.append, close: journal.close }
const mutex = openResourceMutex(join(root, 'resources')), budget = openArtifactBudget({ root: join(root, 'resources'), clock, atomic: mutex.atomic })
let chosen: string | null = null, chosenConfig: string | null = null
const checks: string[] = [], requests: unknown[] = []
const approvals: string[] = []
type Json = Record<string, unknown>
const object = (value: unknown): Json => { assert.ok(value !== null && typeof value === 'object' && !Array.isArray(value)); return value as Json }
const rows = (value: unknown): Json[] => { assert.ok(Array.isArray(value)); return value.map(object) }
type Step = (replies: Json[]) => { name: string; args: unknown }
let steps: Step[] = [], replies: Json[] = [], marker = ''
const contents = (value: unknown): string => typeof value === 'string' ? value : Array.isArray(value) ? value.map(row => row.text ?? '').join('') : JSON.stringify(value)
const server = createServer((request, response) => {
  let body = ''; request.on('data', chunk => { body += chunk }); request.on('end', () => {
    if (request.method !== 'POST' || !request.url?.endsWith('/chat/completions')) { response.writeHead(404).end(); return }
    const input = JSON.parse(body); requests.push(input)
    const messages = input.messages as { role: string; content: unknown }[], userIndex = messages.findLastIndex(message => message.role === 'user')
    const extraction = input.model === 'privacy'
    const current = contents(messages[userIndex]?.content)
    let tool: ReturnType<Step> | undefined
    if (!extraction && current.includes(marker)) {
      replies = messages.slice(userIndex + 1).filter(message => message.role === 'tool').map(message => {
        const text = contents(message.content)
        try { return JSON.parse(text) as Json } catch { return { unparsed: text } }
      })
      tool = steps[replies.length]?.(replies)
    }
    const base = { id: randomUUID(), object: 'chat.completion.chunk', created: 0, model: input.model }
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    const emit = (choices: unknown[], extra = {}) => response.write('data: ' + JSON.stringify({ ...base, choices, ...extra }) + '\n\n')
    emit([{ index: 0, delta: tool ? { role: 'assistant', content: null, tool_calls: [{ index: 0, id: randomUUID(), type: 'function', function: { name: tool.name, arguments: JSON.stringify(tool.args) } }] }
      : { role: 'assistant', content: extraction ? JSON.stringify({ summary: '合成作业在 2030-01-02 截止。', facts: ['2030-01-02'] }) : '合成回合完成。' }, finish_reason: null }])
    emit([{ index: 0, delta: {}, finish_reason: tool ? 'tool_calls' : 'stop' }]); emit([], { usage: { prompt_tokens: 20, completion_tokens: 12, total_tokens: 32 } }); response.end('data: [DONE]\n\n')
  })
})
await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
const address = server.address(); assert.ok(address && typeof address !== 'string')
const provider = { base_url: `http://127.0.0.1:${address.port}/v1`, api_key: 'synthetic-key', model: 'chat' }
const taskModels = createTaskModelPorts(new Map<ProviderSlot, typeof provider>([['chat', provider], ['privacy', { ...provider, model: 'privacy' }]]), clock, store)
const execution = createDshExecution({ store, clock, dataDir, dshRoot, bridge: join(repo, 'dsh/lca-bridge'), guardedRoots: [dataDir], routes: dshRoutes(provider, provider, {}),
  source: 'fake', project: () => workspace, persona: () => 'Synthetic acceptance.', suffix: () => '', tools: () => ports ? extensionTools(ports, execution.extensionConversation) : [],
  ask: async (question, choices) => { approvals.push(question); return choices.includes('允许这一次') ? '允许这一次' : null },
  changed: () => {}, extensionCall: (input, context) => ports.publish(input, context), artifactCall: (input, context) => hub.publish(input, context),
  extensionChanged: states => { extensions?.lifecycle(states); ports?.lifecycle(states); hub?.lifecycle(states) },
  disconnected: () => { ports?.disconnected(); hub?.disconnected() }, successfulInputs: ids => ports.succeeded(ids), serviceInputs: bindingId => ports.successfulInputs(bindingId) })
const { profile } = prepareDshProfile({ dataDir, dshRoot, bridge: join(repo, 'dsh/lca-bridge') })
writeFileSync(join(profile, '.npmrc'), 'registry=http://127.0.0.1:9/\nfetch-retries=0\nmanage-package-manager-versions=false\n')
const scope = () => { const value = readExtensionCatalog(dataDir); return value.owner ? { owner: { ...value.owner, dataRootId: value.dataRootId, profileId: value.profileId }, projectId: null, worldId: null } : null }
const ports = createExtensionPorts({ dataDir, clock, scope, conversation: execution.extensionConversation, quiet: () => false, blocked: () => false, deliveryBusy: () => execution.busy(), changed: () => {}, safeText: value => value,
  artifact: (input, context) => hub.publish(input, context),
  request: execution.requestExtension, deliver: execution.deliverExtension, cancelDelivery: execution.cancelExtension, retireSources: () => execution.cancelExtension(), privacy: () => ({ route: 'isolated', model: taskModels.extension }) })
const hub = createArtifactHub({ dataDir, clock, budget, scope, conversation: execution.extensionConversation, blocked: () => false, quiet: () => false, safeText: value => value, changed: () => {},
  sourceAllowed: (ownerScope, source) => ports.sourceCurrent(ownerScope, source), fallbackAllowed: () => false, request: execution.requestArtifact })
const extensions = createExtensions({ dataDir, dshRoot, clock, choose: async () => chosen, chooseConfig: async () => chosenConfig, approve: async () => true, changed: () => {}, withRuntime: execution.withExtensions })
const wait = (ms: number) => new Promise(resolve => clock.after(ms, () => resolve(undefined)))
const until = async (check: () => boolean, label: string, ms = 20000) => { const end = clock.nowMs() + ms; while (clock.nowMs() < end) { if (check()) return; await wait(25) } throw new Error(label) }
const record = (name: string) => { checks.push(name); writeFileSync(join(root, 'progress.json'), JSON.stringify({ checks, ports: ports.view(), artifacts: hub.view() }, null, 2)); console.log(name) }
const run = async (body: Record<string, unknown>) => { assert.equal(extensions.dispatch({ protocolVersion: 1, epoch: 'test', requestId: randomUUID(), ...body } as AppCommand), undefined); await extensions.idle() }
const item = () => extensions.view().items.find(item => item.id === 'lca-campus-assistant')!
const change = (type: string) => run({ type, extensionId: item().id, expectedRevision: item().revision, fingerprint: item().source.fingerprint })
const tool = (method: string, input: unknown, operationId = randomUUID()): Step => () => ({ name: 'lca_campus_facade', args: { method, input, operationId } })
const chat = async (next: Step[]): Promise<Json[]> => {
  marker = 'SYNTHETIC_CAMPUS_' + randomUUID(); steps = next; replies = []
  execution.send(marker, randomUUID(), 'test'); await execution.prepared(); await until(() => !execution.busy(), 'campus chat did not settle', 45000)
  writeFileSync(join(root, 'last-tool-replies.json'), JSON.stringify(replies, null, 2))
  assert.equal(replies.length, next.length, 'scripted tool sequence did not complete'); return replies
}
const call = async (method: string, input: unknown, operationId = randomUUID()) => {
  const result = (await chat([tool(method, input, operationId)]))[0]; assert.equal(result.kind, 'result', JSON.stringify(result)); return object(result.value)
}
const choose = async (id: string, option: string) => {
  const entry = ports.view('book:synthetic').decisions.find(entry => entry.decision.id === id)!; assert.ok(entry)
  assert.equal(ports.decisionChoose(entry.viewToken, 'book:synthetic', option), 'not-presented')
  assert.equal(ports.decisionPresented(entry.viewToken, 'book:synthetic'), undefined)
  assert.equal(ports.decisionChoose(entry.viewToken, 'book:synthetic', option), undefined)
  await until(() => { const row = ports.view().decisions.find(row => row.decision.id === id); return row?.operation?.outcome === 'committed' && row.state === 'settled' }, 'exact choice did not commit')
  return ports.view().decisions.find(row => row.decision.id === id)!.operation!
}
const timeout = clock.after(180000, () => { console.error('CAMPUS_FACADE_TIMEOUT', root); void execution.close(); server.close(); process.exitCode = 1 })
try {
  await chat([]); record('core-chat-without-campus-plugin')
  chosen = join(repo, 'plugin-packages/campus-assistant'); await run({ type: 'extension.pick' }); const proposal = extensions.view().proposal!; assert.ok(proposal)
  await run({ type: 'extension.install', proposalId: proposal.id, fingerprint: proposal.fingerprint }); assert.equal(extensions.view().operations.at(-1)?.outcome, 'succeeded')
  const fixture = JSON.parse(readFileSync(join(root, 'backend/fixture.json'), 'utf8'))
  const before = createHash('sha256').update(readFileSync(fixture.database)).digest('hex')
  const entry = join(repo, 'scripts/fixtures/campus-backend.py')
  chosenConfig = join(root, 'service-config.json')
  writeFileSync(chosenConfig, JSON.stringify({ config: fixture.values, service: { command: python, args: ['-B', entry, '--serve', fixture.config, backend], cwd: repo,
    files: [python, entry].map(path => ({ path, sha256: createHash('sha256').update(readFileSync(path)).digest('hex') })) } }))
  await run({ type: 'extension.binding.configure', instanceId: item().bridge!.instance.instanceId, expectedRevision: item().revision })
  await change('extension.enable'); await run({ type: 'extension.restart' })
  assert.equal(item().bridge?.phase, 'active', JSON.stringify(item())); assert.equal(ports.view().originals.length, 0)
  assert.equal(createHash('sha256').update(readFileSync(fixture.database)).digest('hex'), before); record('actual-cordis-python-enable-is-handshake-only')
  const described = (await chat([tool('describe', {})]))[0]; assert.equal(described.kind, 'description'); assert.equal(object(object(described.description).identity).providerId, 'student-hub')
  const page = await call('refresh', { kinds: ['evidence'], page_size: 10, page_token: null }); assert.deepEqual(page.warnings, [])
  const evidence = object(object(rows(object(page.page).records)[0].value).ref), original = ports.view().originals[0]; assert.ok(original.available)
  const content = { title: 'Synthetic assignment', item_type: 'task', course: null, source_ids: ['synthetic'], deadline: null, desired_finish: null, event_start: null, event_end: null, timezone: 'Asia/Shanghai', location: null, all_day: false, calendar_role: 'advisory', hard_deadline: false, estimated_minutes: 25, priority: 2, not_before: null, planned_start: null, planned_end: null }
  const triaged = await chat([() => ({ name: 'lca_extract_extension_source', args: { bindingId: original.bindingId, originalId: original.original.id } }), previous => {
    const citation = object(previous[0].citation)
    return tool('triage.submit', { params: { proposals: [{ client_key: 'candidate', target: null, operation: 'create', content, citations: [{ inputId: citation.id }] }] }, expected: [{ kind: 'evidence', id: evidence.id, version: evidence.version }] })(previous)
  }]); assert.equal(object(triaged[1].value).status, 'committed')
  assert.ok(!JSON.stringify(triaged).includes('CAMPUS_PRIVATE_SYNTHETIC_ORIGINAL')); assert.ok(approvals.length > 0); record('successful-private-extraction-qualifies-exact-triage-without-original-tool-leak')
  await call('refresh', { kinds: ['item', 'review'], page_size: 20, page_token: null }); const review = ports.view().decisions.find(row => row.decision.id.startsWith('review:'))!
  await choose(review.decision.id, review.decision.options[0].key); record('main-issued-exact-choice-commits-backend-review')
  const task = await call('items.get', { id: rows(object(triaged[1].value).result_refs).find(ref => ref.kind === 'item')!.id })
  const timetable = (await call('timetable.describe', {})).ref
  const window = { start: '2030-01-01T00:00:00+00:00', end: '2030-01-01T04:00:00+00:00', timezone: 'Asia/Shanghai' }
  const planned = await call('planning.propose', { params: { window, availability: [window], items: [task.ref], timetable, max_session_minutes: 50, min_session_minutes: 25, break_minutes: 10, buffer_percent: 20, default_estimated_minutes: 60, deadline_buffer_minutes: 60 }, expected: [task.ref, timetable] })
  const plan = await call('planning.get', { id: rows(planned.result_refs)[0].id })
  await call('action.prepare', { action: 'planning.accept', params: { plan: plan.ref, inputs_hash: plan.inputs_hash }, expected: [plan.ref] })
  const planCard = ports.view().decisions.find(row => row.decision.title === '接受这版计划')!
  await choose(planCard.decision.id, 'execute'); assert.equal((await call('planning.get', { id: object(plan.ref).id })).state, 'accepted'); record('full-plan-proposal-and-exact-version-acceptance')
  await call('action.prepare', { action: 'exports.prepare', params: { mime: 'text/markdown', window, sources: [task.ref] }, expected: [task.ref] })
  const exportCard = ports.view().decisions.find(row => row.decision.title === '生成本地校园文件')!
  const exported = await choose(exportCard.decision.id, 'execute')
  assert.equal(hub.view().artifacts.length, 1, 'choice follow-up must import the exact export without another model turn')
  await call('exports.offer', { operationId: exported.operationId }); assert.equal(hub.view().artifacts.length, 1)
  const artifact = hub.view().artifacts[0].descriptor; assert.equal(artifact.mime, 'text/markdown'); assert.ok(artifact.bytes > 0); record('exact-export-bytes-imported-through-main-artifact-port')
  writeFileSync(join(root, 'backend/crash-service.fixture'), 'synthetic owned service only')
  await until(() => item().bridge?.phase === 'failed', 'backend crash was not exposed')
  assert.ok(ports.view().originals.every(row => !row.available)); assert.equal(hub.view().artifacts.length, 1); await chat([])
  record('crashed-backend-retires-cache-preserves-local-file-and-core-chat')
  await change('extension.disable'); assert.ok(ports.view().originals.every(row => !row.available)); await chat([]); record('disabled-campus-cache-is-historical-and-core-chat-continues')
  const vanished = join(root, 'selected-test-python.exe'); copyFileSync(python, vanished)
  writeFileSync(chosenConfig, JSON.stringify({ config: fixture.values, service: { command: vanished, args: ['-B', entry, '--serve', fixture.config, backend], cwd: repo,
    files: [vanished, entry].map(path => ({ path, sha256: createHash('sha256').update(readFileSync(path)).digest('hex') })) } }))
  await run({ type: 'extension.binding.configure', instanceId: item().bridge!.instance.instanceId, expectedRevision: item().revision })
  // Only the exact fixture executable created above is removed; no recursive cleanup.
  unlinkSync(vanished)
  await change('extension.enable'); await run({ type: 'extension.restart' }); assert.equal(item().bridge?.phase, 'failed')
  await chat([]); assert.ok(ports.view().originals.every(row => !row.available)); record('missing-python-fails-only-campus-and-does-not-block-core')
  writeFileSync(join(root, 'result.json'), JSON.stringify({ checks, artifacts: hub.view(), requestCount: requests.length }, null, 2))
} catch (error) {
  writeFileSync(join(root, 'failure.json'), JSON.stringify({ message: error instanceof Error ? error.message : String(error), checks, replies, extensions: extensions.view(), ports: ports.view(), requests }, null, 2)); throw error
} finally { timeout(); extensions.close(); ports.close(); hub.close(); await execution.close(); store.close(); mutex.close(); server.close() }
