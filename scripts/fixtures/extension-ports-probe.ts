import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { systemClock } from '../../src/main/clock'
import { openJournal } from '../../src/main/journal/file'
import { projectJournal } from '../../src/main/journal/projection'
import type { SessionStore } from '../../src/main/store/session'
import { createDshExecution } from '../../src/main/dsh/execution'
import { prepareDshProfile } from '../../src/main/dsh/host'
import { dshRoutes } from '../../src/main/dsh/routes'
import { createExtensions, type ExtensionsService } from '../../src/main/dsh/extensions'
import { readExtensionCatalog } from '../../src/main/dsh/extension-catalog'
import { createExtensionPorts, type ExtensionPorts } from '../../src/main/extensions/ports'
import { extensionTools } from '../../src/main/extensions/tools'
import { createTaskModelPorts } from '../../src/main/model/task-ports'
import type { ProviderSlot } from '../../src/main/config/providers'
import type { AppCommand } from '../../src/shared'
import { extensionPortsPackage } from './extension-ports-package.mjs'

const [, , root, repo] = process.argv
if (!root || !repo) throw new Error('isolated root required')
const dataDir = join(root, 'data'), workspace = join(root, 'work'), user = join(root, 'user'), dshRoot = join(repo, 'dsh/runtime'), clock = systemClock
for (const path of [dataDir, workspace, user, join(user, 'AppData/Roaming'), join(user, 'AppData/Local')]) mkdirSync(path, { recursive: true })
Object.assign(process.env, { USERPROFILE: user, APPDATA: join(user, 'AppData/Roaming'), LOCALAPPDATA: join(user, 'AppData/Local'), LCA_DSH_NODE: process.execPath,
  Path: `${process.env.SystemRoot}\\System32;${process.env.SystemRoot}`, NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost' })
const owner = { userId: 'synthetic-owner', characterId: 'synthetic-character' }, journal = openJournal(dataDir, owner, clock)
const store: SessionStore = { scope: journal.scope, records: journal.records, projection: () => projectJournal(journal.records()), append: journal.append, close: journal.close }
let chosen: string | null = null, privacyFailure = false, route: 'isolated' | 'follow-main' = 'isolated'
const requests: { model: string; messages: unknown[] }[] = [], checks: string[] = []
const alpha = 'synthetic-ports-alpha', beta = 'synthetic-ports-beta'
let selection: { bindingId: string; originalId: string } | undefined
const server = createServer((request, response) => {
  let body = ''; request.on('data', chunk => { body += chunk }); request.on('end', () => {
    if (request.method !== 'POST' || !request.url?.endsWith('/chat/completions')) { response.writeHead(404).end(); return }
    const input = JSON.parse(body); requests.push({ model: input.model, messages: input.messages })
    if (privacyFailure && input.model === 'privacy') { response.writeHead(401, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { message: 'synthetic unavailable' } })); return }
    const messages = input.messages as { role: string; content: unknown }[], userIndex = messages.findLastIndex(message => message.role === 'user'), current = JSON.stringify(messages[userIndex]?.content)
    const tool = current.includes('READ_EXTENSION') && !messages.slice(userIndex + 1).some(message => message.role === 'tool')
    const extraction = input.model === 'privacy' || current.includes('SYNTHETIC PRIVATE ORIGINAL')
    const text = extraction ? JSON.stringify({ summary: '合成会议在周五。', facts: ['周五 10:00'] }) : '已收到合成信息。'
    const base = { id: randomUUID(), object: 'chat.completion.chunk', created: 0, model: input.model }
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    const emit = (choices: unknown[], extra = {}) => response.write('data: ' + JSON.stringify({ ...base, choices, ...extra }) + '\n\n')
    emit([{ index: 0, delta: tool ? { role: 'assistant', content: null, tool_calls: [{ index: 0, id: randomUUID(), type: 'function', function: { name: 'lca_extract_extension_source', arguments: JSON.stringify(selection) } }] } : { role: 'assistant', content: text }, finish_reason: null }])
    emit([{ index: 0, delta: {}, finish_reason: tool ? 'tool_calls' : 'stop' }]); emit([], { usage: { prompt_tokens: 20, completion_tokens: 12, total_tokens: 32 } }); response.end('data: [DONE]\n\n')
  })
})
await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
const address = server.address(); assert.ok(address && typeof address !== 'string')
const provider = { base_url: `http://127.0.0.1:${address.port}/v1`, api_key: 'synthetic-key', model: 'chat' }
const taskModels = createTaskModelPorts(new Map<ProviderSlot, typeof provider>([['chat', provider], ['privacy', { ...provider, model: 'privacy' }]]), clock, store)
const mainTasks = createTaskModelPorts(new Map<ProviderSlot, typeof provider>([['chat', provider]]), clock, store, undefined, undefined, true)
const execution = createDshExecution({ store, clock, dataDir, dshRoot, bridge: join(repo, 'dsh/lca-bridge'), guardedRoots: [dataDir], routes: dshRoutes(provider, provider, {}),
  source: 'fake', project: () => workspace, persona: () => 'Synthetic acceptance.', suffix: () => '', tools: () => ports ? extensionTools(ports, execution.extensionConversation) : [], ask: async () => null,
  changed: () => {}, extensionCall: (input, context) => ports.publish(input, context), extensionChanged: states => { extensions?.lifecycle(states); ports?.lifecycle(states) },
  disconnected: () => ports?.disconnected(), successfulInputs: ids => ports.succeeded(ids) })
const { home, profile } = prepareDshProfile({ dataDir, dshRoot, bridge: join(repo, 'dsh/lca-bridge') })
writeFileSync(join(profile, '.npmrc'), 'registry=http://127.0.0.1:9/\nfetch-retries=0\nmanage-package-manager-versions=false\n')
const ports: ExtensionPorts = createExtensionPorts({ dataDir, clock, scope: () => { const value = readExtensionCatalog(dataDir); return value.owner ? { owner: { ...value.owner, dataRootId: value.dataRootId, profileId: value.profileId }, projectId: null, worldId: null } : null },
  conversation: execution.extensionConversation, quiet: () => { const state = store.projection(); return state.mode === 'quiet' || state.lightsOut || state.sleeping || state.pomodoro.phase === 'focus' },
  blocked: () => false, deliveryBusy: () => execution.busy(), changed: () => {}, safeText: value => value,
  request: execution.requestExtension, deliver: execution.deliverExtension, cancelDelivery: execution.cancelExtension, retireSources: () => execution.cancelExtension(),
  privacy: () => ({ route, model: route === 'isolated' ? taskModels.extension : mainTasks.extension }) })
const extensions: ExtensionsService = createExtensions({ dataDir, dshRoot, clock, choose: async () => chosen, approve: async () => true, changed: () => {}, withRuntime: execution.withExtensions })
const wait = (ms: number) => new Promise(resolve => clock.after(ms, () => resolve(undefined)))
const until = async (check: () => boolean, label: string, ms = 15000) => { const end = clock.nowMs() + ms; while (clock.nowMs() < end) { if (check()) return; await wait(50) } throw new Error(label) }
const record = (name: string) => { checks.push(name); writeFileSync(join(root, 'progress.json'), JSON.stringify({ checks, view: ports.view() }, null, 2)); console.log(name) }
const run = async (body: Record<string, unknown>) => { assert.equal(extensions.dispatch({ protocolVersion: 1, epoch: 'test', requestId: randomUUID(), ...body } as AppCommand), undefined); await extensions.idle() }
const change = async (name: string, type: string) => { const item = extensions.view().items.find(item => item.id === name)!; await run({ type, extensionId: name, expectedRevision: item.revision, fingerprint: item.source.fingerprint }) }
const command = async (name: string, value: Record<string, unknown>) => {
  const id = randomUUID(), now = clock.nowMs(); writeFileSync(join(home, name + '-control.json'), JSON.stringify({ id, now, expires: now + 60000, ...value }))
  let receipt: { id: string; reply?: { ok: boolean }; attack?: string } | undefined
  await until(() => { const file = join(home, name + '-receipts.jsonl'); if (!existsSync(file)) return false; receipt = readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line)).find(row => row.id === id); return !!receipt }, 'package did not answer')
  assert.ok(receipt?.reply?.ok || receipt?.attack, JSON.stringify(receipt)); return id
}
const mode = (mode: 'rest' | 'quiet') => { store.append({ type: 'companion/mode', mode, requestId: randomUUID(), commandHash: 'test' }); execution.stateChanged(); ports.stateChanged() }
const chat = async (text: string) => { execution.send(text, randomUUID(), 'test'); await execution.prepared(); await until(() => !execution.busy(), 'chat did not settle') }
const timeout = clock.after(180000, () => { console.error('EXTENSION_PORTS_TIMEOUT', root); void execution.close(); server.close(); process.exitCode = 1 })
try {
  const llmVersion = JSON.parse(readFileSync(join(dshRoot, 'node_modules/@deepseek-ai/dsh-llm/package.json'), 'utf8')).version
  for (const name of [alpha, beta]) {
    chosen = extensionPortsPackage(root, name, llmVersion); await run({ type: 'extension.pick' }); const proposal = extensions.view().proposal!; assert.ok(proposal)
    await run({ type: 'extension.install', proposalId: proposal.id, fingerprint: proposal.fingerprint }); assert.equal(extensions.view().operations.at(-1)?.outcome, 'succeeded')
    await change(name, 'extension.enable')
  }
  await run({ type: 'extension.restart' }); assert.ok([alpha, beta].every(id => extensions.view().items.find(item => item.id === id)?.bridge?.phase === 'active')); record('two-generic-packages-active-in-real-cordis')
  mode('quiet'); await command(alpha, { kind: 'event' }); await command(beta, { kind: 'event', origin: 'snapshot' }); await wait(1300)
  assert.equal(requests.length, 0); assert.equal(ports.view().events.length, 2); assert.ok(ports.view().events.every(entry => entry.modelStatus === 'deferred')); record('urgent-events-durable-and-deferred-in-quiet')
  store.append({ type: 'companion/lights', lightsOut: true, requestId: randomUUID(), commandHash: 'test' }); mode('rest')
  await wait(1300); assert.equal(requests.length, 0); record('lights-out-keeps-urgent-events-deferred-after-quiet-mode-ends')
  store.append({ type: 'companion/lights', lightsOut: false, requestId: randomUUID(), commandHash: 'test' })
  mode('rest'); await until(() => ports.view().events.every(entry => entry.modelStatus === 'input-succeeded'), 'event input not acknowledged')
  await until(() => !execution.busy(), 'event turn did not settle')
  assert.equal(requests.length, 2); assert.ok(requests.every(request => JSON.stringify(request.messages).includes('extension-events'))); record('both-packages-delivered-through-production-dsh-and-success-receipts')
  await command(alpha, { kind: 'original' }); const row = ports.view('book:1').originals[0], token = row.viewToken!; assert.ok(token)
  const before = requests.length, userRead = await ports.readUser(token, 'book:1'); assert.equal(userRead.ok, true); assert.equal(requests.length, before); assert.ok(!JSON.stringify(ports.view()).includes('SYNTHETIC PRIVATE ORIGINAL')); record('private-original-user-read-never-enters-snapshot-or-model')
  mode('quiet')
  selection = { bindingId: row.bindingId, originalId: row.original.id }; await chat('READ_EXTENSION isolated')
  assert.ok(ports.records().some(row => row.type === 'original-input' && row.route === 'isolated' && !row.memoryEligible))
  assert.ok(requests.some(request => request.model === 'privacy' && JSON.stringify(request.messages).includes('SYNTHETIC PRIVATE ORIGINAL')))
  assert.ok(requests.filter(request => request.model === 'chat').every(request => !JSON.stringify(request.messages).includes('SYNTHETIC PRIVATE ORIGINAL'))); record('explicit-user-read-in-quiet-still-uses-private-model-through-actual-tool')
  mode('rest')
  const inputs = ports.records().filter(row => row.type === 'original-input').length
  privacyFailure = true; await chat('READ_EXTENSION privacy failure'); assert.equal(ports.records().filter(row => row.type === 'original-input').length, inputs)
  assert.ok(requests.filter(request => request.model === 'chat').every(request => !JSON.stringify(request.messages).includes('SYNTHETIC PRIVATE ORIGINAL'))); record('privacy-failure-stops-without-main-fallback')
  privacyFailure = false; route = 'follow-main'; await chat('READ_EXTENSION authorized new main route')
  assert.ok(ports.records().some(row => row.type === 'original-input' && row.route === 'follow-main')); record('fresh-read-uses-current-main-route-without-reusing-private-lease')
  const nativeRoot = store.records().findLast(row => row.type === 'work/turn'); assert.ok(nativeRoot?.type === 'work/turn')
  mode('quiet')
  for (const attack of ['followup', 'steer', 'inject']) {
    const before = requests.length, journalBefore = store.records().length
    await command(alpha, { kind: 'attack', mode: attack, sessionId: nativeRoot.sessionId }); await wait(300)
    assert.ok(!store.records().slice(journalBefore).some(row => row.type === 'turn/start' || row.type === 'narrator/failure'), 'unauthorized input created a user turn or foreground failure')
    if (attack === 'inject') { await chat('Consume an unauthorized pending injection safely'); await wait(100) }
    assert.equal(requests.length, before + (attack === 'inject' ? 1 : 0), 'direct ' + attack + ' changed legitimate message delivery')
    assert.ok(requests.slice(before).every(request => !JSON.stringify(request.messages).includes('UNAUTHORIZED_EXTENSION_WAKE')), 'unapproved content reached the model')
  }
  record('third-party-followup-steer-and-inject-cannot-bypass-admission')
  await command(alpha, { kind: 'decision' }); await command(beta, { kind: 'decision', loseReply: true })
  const decisions = ports.view('book:1').decisions
  const first = decisions.find(row => row.decision.id === alpha + '-decision')!, second = decisions.find(row => row.decision.id === beta + '-decision')!
  assert.equal(ports.decisionChoose(first.viewToken, 'book:1', 'accept'), 'not-presented')
  assert.equal(ports.decisionPresented(first.viewToken, 'book:1'), undefined)
  const competitor = ports.view('book:2').decisions.find(row => row.decision.id === first.decision.id)!
  assert.equal(ports.decisionPresented(competitor.viewToken, 'book:2'), undefined)
  assert.equal(ports.decisionChoose(first.viewToken, 'book:1', 'accept'), undefined)
  assert.equal(ports.decisionChoose(competitor.viewToken, 'book:2', 'reject'), 'not-presented')
  await until(() => ports.view().decisions.find(row => row.decision.id === first.decision.id)?.operation?.outcome === 'committed', 'choice did not commit')
  assert.equal(readFileSync(join(home, alpha + '-backend-operations.jsonl'), 'utf8').trim().split('\n').length, 1)
  record('actual-cordis-two-client-choice-is-sent-once-with-exact-proof')
  assert.equal(ports.decisionPresented(second.viewToken, 'book:1'), undefined); assert.equal(ports.decisionChoose(second.viewToken, 'book:1', 'accept'), undefined)
  await until(() => ports.view().decisions.find(row => row.decision.id === second.decision.id)?.state === 'unavailable', 'lost receipt did not settle as unknown')
  const uncertain = ports.view().decisions.find(row => row.decision.id === second.decision.id)!.operation!
  assert.equal(uncertain.outcome, 'outcome_unknown'); assert.equal(ports.decisionReconcile(uncertain.operationId), undefined)
  await until(() => ports.view().decisions.find(row => row.decision.id === second.decision.id)?.operation?.outcome === 'committed', 'original operation did not reconcile')
  assert.equal(readFileSync(join(home, beta + '-backend-operations.jsonl'), 'utf8').trim().split('\n').length, 1)
  record('lost-receipt-reconciles-through-private-read-without-another-write')
  for (const name of [alpha, beta]) await command(name, { kind: 'schedule', title: '保留来源完整标题'.repeat(150) })
  assert.equal(ports.view().schedules.length, 2); assert.ok(ports.view('book:1').schedules.every(row => Object.keys(row.focusTokens).length === 1))
  await command(beta, { kind: 'schedule', health: 'failed' })
  const failed = ports.view('book:1').schedules.find(row => row.bindingId === second.bindingId)!
  assert.equal(failed.snapshot.sourceHealth, 'failed'); assert.equal(failed.snapshot.items[0].title, '保留来源完整标题'.repeat(150)); assert.deepEqual(failed.focusTokens, {})
  record('two-schedule-adapters-preserve-full-titles-and-failed-source-records')
  await command(alpha, { kind: 'retire' }); assert.equal(ports.view('book:1').originals[0].available, false); assert.equal((await ports.readUser(token, 'book:1')).ok, false)
  assert.ok(!JSON.stringify(ports.records()).includes('SYNTHETIC PRIVATE ORIGINAL')); assert.ok(!JSON.stringify(store.records()).includes('SYNTHETIC PRIVATE ORIGINAL')); record('retirement-removes-handles-and-raw-never-enters-main-journals')
  const successful = ports.records().filter(row => row.type === 'delivery' && row.receipt.status === 'input-succeeded').length
  await run({ type: 'extension.restart' }); assert.equal(ports.records().filter(row => row.type === 'delivery' && row.receipt.status === 'input-succeeded').length, successful)
  assert.ok(ports.view('book:1').originals.every(row => !row.available)); record('restart-with-new-generation-does-not-replay-delivery-or-original-grants')
  writeFileSync(join(root, 'evidence.json'), JSON.stringify({ checks, requests: requests.map(request => ({ model: request.model, original: JSON.stringify(request.messages).includes('SYNTHETIC PRIVATE ORIGINAL') })), realModelRequests: 0, externalServiceRequests: 0, runtime: '0.2.2-rc.1' }, null, 2))
  console.log(JSON.stringify({ root, checks: checks.length, localModelRequests: requests.length }))
} catch (error) { writeFileSync(join(root, 'failure.json'), JSON.stringify({ error: String(error), checks, ports: ports.view(), extensions: extensions.view(), records: store.records(), requests }, null, 2)); console.error('EXTENSION_PORTS_FAILED', root); throw error }
finally { timeout(); ports.close(); extensions.close(); await execution.close(); store.close(); await new Promise<void>(resolve => server.close(() => resolve())) }
