// Actual pinned Cordis/Loader, synthetic in-process resources. Full DSH installation is a separate gate.
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context, Service } from '../dsh/runtime/node_modules/@deepseek-ai/cordis/lib/index.js'
import Loader from '../dsh/runtime/node_modules/@deepseek-ai/cordis-plugin-loader/lib/index.js'
import { createExtensionBridge } from '../dsh/lca-bridge/v2-service.js'

const root = mkdtempSync(join(tmpdir(), 'lca-v2-cordis-')), checks = []
const ctx = new Context()
const loaderFiber = ctx.plugin(Loader, { baseUrl: pathToFileURL(join(root, 'host.mjs')).href }); await loaderFiber.await()
globalThis.lcaCordisFixture = { active: new Set(), prepared: 0, activations: 0, order: [], apis: new Map(), pending: new Map() }
const fixture = globalThis.lcaCordisFixture
const bridge = createExtensionBridge(ctx, Service, { call: async () => new Promise((done) => fixture.pending.set('call', done)), watchdogMs: 200, affectedSessions: () => 3 })
const body = `export const inject = ['lca'];
export function apply(ctx) {
 const state=globalThis.lcaCordisFixture;
 ctx.lca.register({
  prepare({config}) { state.prepared++; return {protocolVersion:1, packageId:config.id, packageVersion:'1.0.0', supportedCapabilities:['tools']}; },
  request(_request, signal) { return new Promise(resolve => signal.addEventListener('abort', () => setImmediate(() => resolve({kind:'error', error:'cancelled'})), {once:true})); },
  async activate(api) {
   state.activations++; state.apis.set(api.config.id,api);
   api.stage('tools',()=>{state.active.add(api.config.id); return async()=>{ if(api.config.stall) await new Promise(done=>state.pending.set('dispose',done)); state.active.delete(api.config.id); state.order.push(api.config.id); }});
   if(api.config.fail) api.stage('tools',()=>{throw new Error('synthetic staged failure');});
  }
 });
}
`
const binding = (id, generation, mode = {}) => {
  const instance = { pluginId: id, instanceId: id + '-instance', generation }
  const config = { id, fail: false, stall: false, ...mode }
  return { manifest: { lca: 2, id, name: id, version: '1.0.0', uses: ['tools'], hostApi: { major: 1, minimumMinor: 0 },
    dsh: { directory: 'adapter', package: id, engine: '0.2.2-rc.1' }, capabilities: { required: ['tools'], optional: [] }, dependencies: [], exclusiveSlots: [],
    configSchema: [{ key: 'id', type: 'string', label: '标识', required: true, secret: false, maxLength: 120 }, { key: 'fail', type: 'boolean', label: '失败', required: true }, { key: 'stall', type: 'boolean', label: '等待', required: true }], dataSchemaVersion: 1 },
    artifactFingerprint: 'a'.repeat(64), adapterFingerprint: 'b'.repeat(64), instance, config,
    lease: { id: id + '-lease-' + generation, bindingId: id + '-binding', instance, phase: 'prepare', capabilities: [], authorities: [], issuedAtMs: 1, expiresAtMs: 1000000,
      scope: { owner: { userId: 'fixture', characterId: 'fixture', profileId: 'fixture', dataRootId: 'fixture' }, worldId: null, projectId: null } } }
}
const activate = async (value) => {
  const prepared = await bridge.control({ action: 'prepare', binding: value }); assert.equal(prepared.error, null, JSON.stringify(prepared))
  return bridge.control({ action: 'activate', binding: { ...value, lease: { ...value.lease, phase: 'active', capabilities: ['tools'] } } })
}
try {
  for (const name of ['synthetic-alpha', 'synthetic-beta', 'synthetic-gamma']) {
    const directory = join(root, 'node_modules', name); mkdirSync(directory, { recursive: true })
    writeFileSync(join(directory, 'package.json'), JSON.stringify({ name, version: '1.0.0', type: 'module', main: './index.js' }))
    writeFileSync(join(directory, 'index.js'), body)
    await ctx.loader.create({ id: name + ':lca', name })
  }
  await ctx.loader.await()
  const loaded = [...ctx.loader.entries()].map((entry) => ({ name: entry.options.name, phase: entry.fiber?.state, error: entry.fiber?._error?.message, cause: entry.fiber?._error?.cause }))
  writeFileSync(join(root, 'loader.json'), JSON.stringify({ loaded, logs: ctx.logger.buffer }, null, 2))
  if (loaded.some((entry) => entry.phase !== 2)) console.error('CORDIS_LOADER', JSON.stringify({ root, loaded, logs: ctx.logger.buffer }))
  assert.equal(fixture.prepared, 0); assert.equal(fixture.active.size, 0)
  let value = binding('synthetic-alpha', 1)
  assert.equal((await activate(value)).error, null); assert.equal(fixture.active.size, 1)
  await activate(value); assert.equal(fixture.activations, 1); assert.equal(fixture.prepared, 1)
  checks.push('real-cordis-caller-and-idempotent-activation')
  const beta = binding('synthetic-beta', 1, { fail: true })
  const failed = await activate(beta); assert.equal(failed.error, 'internal'); assert.equal(fixture.active.has(beta.instance.pluginId), false)
  assert.equal(failed.states.find((row) => row.instance.pluginId === beta.instance.pluginId).resources.tools, 0)
  checks.push('staged-partial-publication-rolls-back')
  const gamma = binding('synthetic-gamma', 1); assert.equal((await activate(gamma)).error, null)
  const abortable = bridge.control({ action: 'request', request: { instance: gamma.instance, capabilityLease: gamma.lease.id, bindingId: gamma.lease.bindingId, method: 'operations.reconcile' } })
  await new Promise(done => setImmediate(done))
  const stoppedGamma = await bridge.control({ action: 'revoke', instance: gamma.instance, reason: 'disable' })
  assert.equal(stoppedGamma.states.find(row => row.instance.pluginId === 'synthetic-gamma').stop, 'disposed')
  assert.equal((await abortable).error, 'stale-generation')
  checks.push('abort-aware-call-settles-before-leak-check')
  const api = fixture.apis.get('synthetic-alpha')
  const late = api.call({ operationId: 'op-1', method: 'operations.get', payload: { operationId: 'old-operation' }, conversation: null }).catch((error) => error.message)
  const revoked = await bridge.control({ action: 'revoke', instance: value.instance, reason: 'disable' })
  assert.equal(revoked.states.find((row) => row.instance.pluginId === 'synthetic-alpha').admitsCalls, false)
  fixture.pending.get('call')({ ok: false, error: 'not-found' }); assert.equal(await late, 'timeout')
  await assert.rejects(() => api.call({ operationId: 'op-2', method: 'operations.get', payload: { operationId: 'old-operation' }, conversation: null }), /stale-generation/)
  checks.push('revoke-first-and-reject-late-result')
  // The in-flight call made complete shutdown uncertain; a new generation needs the DSH recycle.
  assert.equal((await bridge.control({ action: 'prepare', binding: binding('synthetic-alpha', 2) })).error, 'timeout')
  checks.push('uncertain-stop-requires-shared-runtime-recycle')
  value = binding('synthetic-beta', 2, { stall: true })
  assert.equal((await activate(value)).error, null)
  const stalled = await bridge.control({ action: 'revoke', instance: value.instance, reason: 'disable' })
  const state = stalled.states.find((row) => row.instance.pluginId === 'synthetic-beta')
  assert.equal(state.stop, 'restart-required'); assert.equal(state.affectedSessions, 3)
  fixture.pending.get('dispose')(); await new Promise((done) => setImmediate(done))
  checks.push('bounded-cleanup-timeout-reports-affected-sessions')
  writeFileSync(join(root, 'evidence.json'), JSON.stringify({ checks, modelRequests: 0, runtime: 'Cordis 4.1.0', scope: 'real Cordis loader; synthetic resources; no DSH package-manager acceptance' }, null, 2))
  console.log(JSON.stringify({ root: resolve(root), checks }, null, 2))
} finally {
  for (const done of fixture.pending.values()) done({ ok: false, error: 'unavailable' })
  await bridge.close(); await loaderFiber.dispose(); delete globalThis.lcaCordisFixture
}
