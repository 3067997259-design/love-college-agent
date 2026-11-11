import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { startDshHost, prepareDshProfile, type DshHost } from '../../src/main/dsh/host'
import { createExtensions, type ExtensionsService, type ExtensionRuntime } from '../../src/main/dsh/extensions'
import { readExtensionCatalog } from '../../src/main/dsh/extension-catalog'
import { systemClock } from '../../src/main/clock'
import type { AppCommand } from '../../src/shared'
import type { ExtensionCodeManifest } from '../../src/shared/extension-contract'

const [, , root, repo] = process.argv
if (!root || !repo) throw new Error('isolated root required')
const dataDir = join(root, 'data'), workspace = join(root, 'work'), user = join(root, 'user'), dshRoot = join(repo, 'dsh/runtime')
for (const directory of [dataDir, workspace, user, join(user, 'AppData/Roaming'), join(user, 'AppData/Local')]) mkdirSync(directory, { recursive: true })
Object.assign(process.env, { USERPROFILE: user, APPDATA: join(user, 'AppData/Roaming'), LOCALAPPDATA: join(user, 'AppData/Local'), LCA_DSH_NODE: process.execPath,
  Path: `${process.env.SystemRoot}\\System32;${process.env.SystemRoot}` })
const options = { dataDir, dshRoot, bridge: join(repo, 'dsh/lca-bridge'), workspace, clock: systemClock, routes: null, guardedRoots: [dataDir],
  extensionOwner: { userId: 'synthetic-owner', characterId: 'synthetic-character' }, persona: '', tools: [],
  onExtensionChanged: (states: Parameters<ExtensionsService['lifecycle']>[0]) => service?.lifecycle(states),
  onEvent: () => {}, onCall: async () => { throw new Error('no model tools') }, onApproval: async () => 'rejected' as const }
const { profile, home } = prepareDshProfile(options)
writeFileSync(join(profile, '.npmrc'), 'registry=http://127.0.0.1:9/\nfetch-retries=0\nmanage-package-manager-versions=false\n')
const eventFile = join(home, 'synthetic-v2-events.jsonl')
const events = (): { id: string; kind: string; tools: string[]; generation?: number }[] => existsSync(eventFile) ? readFileSync(eventFile, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)) : []
const packageSource = (id: string, version = '1.0.0', dependencies: ExtensionCodeManifest['dependencies'] = []) => {
  const path = join(root, `${id}-${version}`), adapter = join(path, 'adapter'); mkdirSync(adapter, { recursive: true })
  const manifest: ExtensionCodeManifest = { lca: 2, id, name: id, version, uses: ['tools'], hostApi: { major: 1, minimumMinor: 0 }, dsh: { directory: 'adapter', package: id, engine: '0.2.2-rc.1' }, capabilities: { required: ['tools'], optional: [] }, dependencies, exclusiveSlots: [],
    configSchema: [{ key: 'fail', label: '合成失败', type: 'boolean', required: true }, { key: 'stall', label: '合成清理等待', type: 'boolean', required: false }, { key: 'token', label: '合成凭据', type: 'string', required: true, secret: true, maxLength: 100 }], dataSchemaVersion: 1 }
  writeFileSync(join(path, 'lca.json'), JSON.stringify(manifest))
  writeFileSync(join(adapter, 'package.json'), JSON.stringify({ name: id, version, type: 'module', main: './index.js', engines: { dsh: '0.2.2-rc.1' }, dsh: { bundle: { patch: './cordis.patch.yml' } } }))
  writeFileSync(join(adapter, 'cordis.patch.yml'), JSON.stringify([{ insert: [{ id: id + ':lca', name: id }] }]))
  writeFileSync(join(adapter, 'index.js'), `import {appendFileSync} from 'node:fs'; import {join} from 'node:path';
const id=${JSON.stringify(id)}, version=${JSON.stringify(version)}, name=id.replaceAll('-','_')+'_tool';
export const inject=['lca','tools'];
export function apply(ctx) {
 const log=(kind,extra={})=>appendFileSync(join(process.env.DSH_HOME,'synthetic-v2-events.jsonl'),JSON.stringify({id,kind,tools:ctx.tools.schemas().map(x=>x.name).filter(x=>x.startsWith('synthetic_')),...extra})+'\\n');
 log('module');
 ctx.lca.register({prepare({config}) {if(config.token!=='synthetic-private-value') throw new Error('invalid'); log('prepare'); return {protocolVersion:1,packageId:id,packageVersion:version,supportedCapabilities:['tools']};},
 activate(api) {
  log('activate',{generation:api.instance.generation});
  api.stage('tools',()=>{const dispose=ctx.tools.register({name,description:'synthetic lifecycle evidence',parameters:{type:'object',properties:{}},output:{schema:{},render:()=>[]},execute:async()=>({synthetic:true})});log('registered');return async()=>{if(api.config.stall) await new Promise(()=>{});dispose();log('disposed');};});
  if(api.config.fail) api.stage('tools',()=>{throw new Error('synthetic-partial-failure');});
 }});
}
`)
  writeFileSync(join(path, 'asset.txt'), 'synthetic full-artifact asset')
  return path
}
const alpha = 'synthetic-alpha', beta = 'synthetic-beta', a = packageSource(alpha), b = packageSource(beta, '1.0.0', [{ id: alpha, version: '1.0.0' }])
const checks: string[] = [], approvals: string[] = [], timings: { check: string; elapsedMs: number }[] = [], began = performance.now()
let host: DshHost | undefined, service: ExtensionsService, chosen: string | null = null, chosenConfig: string | null = null, dropEnableReceipt = false
const start = async () => { host = startDshHost(options); await host.started; return host }
const restart = async () => { await host?.close(); host = undefined; return start() }
const serviceOptions = { dataDir, dshRoot, clock: systemClock, choose: async () => chosen, chooseConfig: async () => chosenConfig,
  withRuntime: async <T>(job: (runtime: ExtensionRuntime) => Promise<T>) => {
    const actual = host?.available() ? host : await start()
    return job({ host: { extensions: async (input) => { const reply = await actual.extensions(input); if (dropEnableReceipt && input.action === 'enable') { dropEnableReceipt = false; throw new Error('synthetic-receipt-loss') }; return reply } }, restart })
  },
  approve: async ({ question }) => { approvals.push(question); return true }, changed: () => {} } satisfies Parameters<typeof createExtensions>[0]
service = createExtensions(serviceOptions)
const command = (body: Record<string, unknown>) => ({ protocolVersion: 1, epoch: 'synthetic', requestId: randomUUID(), ...body }) as AppCommand
const run = async (body: Record<string, unknown>) => { const input = command(body); assert.equal(service.dispatch(input), undefined); await service.idle(); return input }
const item = (id: string) => service.view().items.find((entry) => entry.id === id)!
const last = () => service.view().operations.at(-1)!
const change = (id: string, type: string) => run({ type, extensionId: id, expectedRevision: item(id).revision, fingerprint: item(id).source.fingerprint })
const configure = async (id: string, fail = false, stall = false) => {
  chosenConfig = join(root, `${id}-config.json`); writeFileSync(chosenConfig, JSON.stringify({ fail, stall, token: 'synthetic-private-value' }))
  await run({ type: 'extension.binding.configure', instanceId: item(id).bridge!.instance.instanceId, expectedRevision: item(id).revision })
  assert.equal(service.view().status, 'ready')
}
const install = async (path: string) => {
  chosen = path; await run({ type: 'extension.pick' }); assert.equal(service.view().status, 'ready')
  const proposal = service.view().proposal!; assert.ok(proposal)
  await run({ type: 'extension.install', proposalId: proposal.id, fingerprint: proposal.fingerprint })
  assert.equal(last().outcome, 'succeeded', JSON.stringify(last()))
}
const record = (name: string) => { checks.push(name); timings.push({ check: name, elapsedMs: Math.round(performance.now() - began) }); writeFileSync(join(root, 'progress.json'), JSON.stringify({ checks, timings, view: service.view(), events: events() }, null, 2)); console.log(JSON.stringify(timings.at(-1))) }
const hashes = () => {
  const entries: { file: string; sha256: string }[] = []
  const visit = (path: string) => {
    const stat = lstatSync(path)
    if (stat.isSymbolicLink()) { entries.push({ file: relative(repo, path), sha256: createHash('sha256').update(readlinkSync(path)).digest('hex') }); return }
    if (stat.isDirectory()) { for (const name of readdirSync(path).sort()) visit(join(path, name)); return }
    if (stat.isFile()) entries.push({ file: relative(repo, path), sha256: createHash('sha256').update(readFileSync(path)).digest('hex') })
  }
  for (const name of ['src', 'out', 'dsh/runtime', 'dsh/lca-bridge', 'package.json', 'pnpm-lock.yaml']) if (existsSync(join(repo, name))) visit(join(repo, name))
  return entries
}
// Whole-suite budget includes repeated package-manager discovery and the intentional
// stalled-cleanup case. Production boot/request/disposal watchdogs remain unchanged.
const timeout = setTimeout(() => { console.error('V2_PROBE_TIMEOUT', root); void host?.close(); process.exitCode = 1 }, 360_000)
try {
  const before = hashes(); writeFileSync(join(root, 'program-hashes-before.json'), JSON.stringify(before))
  await run({ type: 'extension.refresh' }); await install(a); await install(b)
  assert.equal(events().length, 0); assert.equal(item(alpha).bridge?.phase, 'inactive'); record('two-packages-installed-offline-disabled-without-execution')
  await change(alpha, 'extension.enable'); assert.equal(last().outcome, 'failed'); assert.equal(events().length, 0)
  await configure(alpha); await configure(beta)
  await change(beta, 'extension.enable'); assert.equal(last().outcome, 'failed'); assert.equal(events().length, 0); record('missing-config-and-dependency-refused-before-code')
  dropEnableReceipt = true; await change(alpha, 'extension.enable'); assert.equal(last().outcome, 'unknown')
  const operationCount = Object.keys(JSON.parse(readFileSync(join(profile, 'lca-extension-operations.json'), 'utf8')).operations).length
  assert.equal(readExtensionCatalog(dataDir).packages.find((entry) => entry.manifest.id === alpha)?.enabledIntent, false)
  service.close(); service = createExtensions(serviceOptions)
  await run({ type: 'extension.reconcile', operationId: last().id, expectedRevision: last().revision })
  assert.equal(last().outcome, 'succeeded'); assert.equal(item(alpha).enabledIntent, true)
  assert.equal(Object.keys(JSON.parse(readFileSync(join(profile, 'lca-extension-operations.json'), 'utf8')).operations).length, operationCount); record('lost-enable-receipt-reconciles-intent-without-replay')
  await change(beta, 'extension.enable'); assert.equal(last().outcome, 'succeeded'); assert.equal(events().length, 0)
  await run({ type: 'extension.restart' }); assert.equal(last().outcome, 'succeeded', JSON.stringify(last()))
  assert.equal(item(alpha).bridge?.phase, 'active'); assert.equal(item(beta).bridge?.phase, 'active')
  assert.deepEqual(events().filter((row) => row.kind === 'activate').map((row) => row.id), [alpha, beta])
  assert.equal(item(alpha).bridge?.resources.tools, 1); assert.equal(item(beta).bridge?.resources.tools, 1)
  assert.ok(!JSON.stringify(service.view()).includes('synthetic-private-value')); assert.ok(!JSON.stringify(service.view()).includes(root)); record('actual-cordis-contributions-dependency-order-and-private-config')
  const generation = item(alpha).bridge!.instance
  await change(alpha, 'extension.enable'); assert.equal(last().outcome, 'succeeded')
  assert.equal(events().filter((row) => row.kind === 'activate').length, 2); record('duplicate-enable-does-not-register-again')
  await change(alpha, 'extension.disable'); assert.equal(last().outcome, 'succeeded', JSON.stringify(last()))
  assert.deepEqual(events().filter((row) => row.kind === 'disposed').slice(-2).map((row) => row.id), [beta, alpha])
  assert.deepEqual(events().at(-1)?.tools, []); assert.equal(item(alpha).bridge?.resources.tools, 0); assert.equal(item(beta).enabledIntent, false); record('dependent-consumers-disposed-before-provider')
  await run({ type: 'extension.restart' }); await configure(beta, true)
  await change(alpha, 'extension.enable'); await change(beta, 'extension.enable'); await run({ type: 'extension.restart' })
  assert.equal(item(alpha).bridge?.phase, 'active'); assert.equal(item(beta).bridge?.phase, 'failed')
  assert.equal(item(beta).bridge?.resources.tools, 0); assert.ok(!events().at(-1)?.tools.includes('synthetic_beta_tool')); record('partial-activation-rolls-back-real-tools')
  const betaActivations = events().filter((entry) => entry.id === beta && entry.kind === 'activate').length
  assert.equal(readExtensionCatalog(dataDir).packages.find((entry) => entry.manifest.id === beta)?.quarantined, true)
  await run({ type: 'extension.restart' }); assert.equal(last().outcome, 'succeeded')
  assert.equal(events().filter((entry) => entry.id === beta && entry.kind === 'activate').length, betaActivations)
  assert.equal(item(beta).enabledIntent, true); assert.equal(item(beta).bridge?.phase, 'failed'); record('failed-startup-quarantine-does-not-retry')
  const stale = await host!.extensions({ action: 'bridge', input: { action: 'revoke', instance: generation, reason: 'disable' } })
  assert.deepEqual(stale.items, []) // Private bridge replies do not trigger plugin inventory discovery.
  assert.equal(stale.bridge?.error, 'stale-generation'); assert.equal(item(alpha).bridge?.phase, 'active'); record('cold-restart-rejects-old-generation')
  await change(alpha, 'extension.disable'); await run({ type: 'extension.restart' })
  await configure(beta, false, true); await change(alpha, 'extension.enable'); await change(beta, 'extension.enable'); await run({ type: 'extension.restart' })
  assert.equal(item(beta).bridge?.phase, 'active')
  await change(alpha, 'extension.disable')
  assert.equal(item(beta).bridge?.stop, 'restart-required'); assert.equal(item(beta).bridge?.admitsCalls, false); assert.equal(item(beta).bridge?.affectedSessions, 0)
  await run({ type: 'extension.restart' }); assert.equal(last().outcome, 'succeeded'); assert.equal(item(beta).bridge?.phase, 'inactive'); assert.equal(item(beta).bridge?.resources.tools, 0); record('uncertain-cleanup-recovers-by-recycling-shared-dsh')
  await install(packageSource(alpha, '1.1.0'))
  assert.equal(readExtensionCatalog(dataDir).packages.find((entry) => entry.manifest.id === alpha)?.manifest.version, '1.1.0')
  assert.equal(item(alpha).enabledIntent, false); record('disabled-package-upgrade-through-official-manager')
  await change(beta, 'extension.remove'); assert.equal(last().outcome, 'succeeded', JSON.stringify(last()))
  await change(alpha, 'extension.remove'); assert.equal(last().outcome, 'succeeded', JSON.stringify(last()))
  await run({ type: 'extension.restart' }); assert.equal(service.view().items.some((entry) => [alpha, beta].includes(entry.id)), false)
  const after = hashes(); assert.deepEqual(after, before); writeFileSync(join(root, 'program-hashes-after.json'), JSON.stringify(after)); record('uninstall-preserves-all-lca-and-dsh-program-bytes')
  writeFileSync(join(root, 'evidence.json'), JSON.stringify({ checks, timings, programFiles: before.length, approvals: approvals.length, modelRequests: 0, externalServiceRequests: 0, electron: process.versions.electron, runtime: '0.2.2-rc.1' }, null, 2))
  console.log(JSON.stringify({ root, checks: checks.length, programFiles: before.length, modelRequests: 0 }))
} catch (error) {
  writeFileSync(join(root, 'failure.json'), JSON.stringify({ message: error instanceof Error ? error.message : String(error), view: service.view(), events: events() }, null, 2))
  console.error('V2_PROBE_FAILED', root); throw error
} finally { clearTimeout(timeout); service.close(); await host?.close() }
