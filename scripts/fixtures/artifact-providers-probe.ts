import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { systemClock as clock } from '../../src/main/clock'
import { openResourceMutex } from '../../src/main/resources/sqlite-mutex'
import { openArtifactBudget } from '../../src/main/artifacts/budget'
import { ArtifactFailure } from '../../src/main/artifacts/managed-store'
import { createArtifactHub, type ArtifactHub } from '../../src/main/artifacts/hub'
import { startDshHost, prepareDshProfile, type DshHost, type DshHostOptions } from '../../src/main/dsh/host'
import { createExtensions, type ExtensionsService } from '../../src/main/dsh/extensions'
import { readExtensionCatalog } from '../../src/main/dsh/extension-catalog'
import type { AppCommand } from '../../src/shared'
import type { ArtifactProviderCommand, ArtifactProviderSelection } from '../../src/shared/artifact-providers'
import { artifactProviderPackage } from './artifact-provider-package.mjs'

const [, , root, repo, mode] = process.argv
if (!root || !repo) throw new Error('isolated root required')
if (mode === '--budget-child') {
  const resourceRoot = join(root, 'cross-budget'), mutex = openResourceMutex(resourceRoot)
  try {
    const budget = openArtifactBudget({ root: resourceRoot, clock, atomic: mutex.atomic })
    await new Promise<void>((resolve, reject) => {
      const cancel = clock.after(15000, () => reject(new Error('barrier-timeout')))
      process.once('message', value => { cancel(); if (value === 'go') resolve(); else reject(new Error('invalid-barrier')) })
      process.send?.('ready')
    })
    const reservation = budget.reserve(randomUUID()); budget.charge(reservation.id)
    console.log(JSON.stringify({ outcome: 'admitted', reservationId: reservation.id })); process.exitCode = 0
  } catch (error) {
    const exhausted = error instanceof ArtifactFailure && error.code === 'quota-exhausted'
    console.log(JSON.stringify({ outcome: exhausted ? 'quota-exhausted' : 'unexpected-failure' })); process.exitCode = exhausted ? 2 : 3
  } finally { mutex.close(); process.disconnect?.() }
} else {
  const dataDir = join(root, 'data'), workspace = join(root, 'work'), user = join(root, 'user'), dshRoot = join(repo, 'dsh/runtime'), resourceRoot = join(root, 'resources')
  for (const directory of [dataDir, workspace, user, join(user, 'AppData/Roaming'), join(user, 'AppData/Local')]) mkdirSync(directory, { recursive: true })
  Object.assign(process.env, { USERPROFILE: user, APPDATA: join(user, 'AppData/Roaming'), LOCALAPPDATA: join(user, 'AppData/Local'), LCA_DSH_NODE: process.execPath, Path: `${process.env.SystemRoot}\\System32;${process.env.SystemRoot}` })
  const mutex = openResourceMutex(resourceRoot), budget = openArtifactBudget({ root: resourceRoot, clock, atomic: mutex.atomic })
  budget.configure({ dailyCalls: 12, dailyMaximum: null })
  let host: DshHost | undefined, hub: ArtifactHub, chosen: string | null = null
  const checks: string[] = [], transportMethods: string[] = []
  const options: DshHostOptions = { dataDir, dshRoot, bridge: join(repo, 'dsh/lca-bridge'), workspace, clock, routes: null, guardedRoots: [dataDir], extensionOwner: { userId: 'synthetic-owner', characterId: 'synthetic-character' }, persona: '', tools: [],
    onExtensionChanged: states => { extensions?.lifecycle(states); hub?.lifecycle(states) }, onArtifactCall: (input, context) => hub.publish(input, context),
    onEvent: event => { if (event.t === 'host-unavailable') { extensions?.disconnected(); hub?.disconnected() } }, onCall: async () => { throw new Error('NO_MODEL_TOOLS') }, onApproval: async () => 'rejected' }
  const { profile, home } = prepareDshProfile(options)
  writeFileSync(join(profile, '.npmrc'), 'registry=http://127.0.0.1:9/\nfetch-retries=0\nmanage-package-manager-versions=false\n')
  const scope = () => { const catalog = readExtensionCatalog(dataDir); return catalog.owner ? { owner: { ...catalog.owner, profileId: catalog.profileId, dataRootId: catalog.dataRootId }, worldId: null, projectId: null } : null }
  const conversation = { sessionId: 'synthetic-session', revision: 'initial', turnId: 'idle' }
  const hubOptions: Parameters<typeof createArtifactHub>[0] = { dataDir, clock, budget, scope, conversation: () => conversation, blocked: () => false, quiet: () => false, safeText: text => text, changed: () => {}, sourceAllowed: () => false, fallbackAllowed: id => id === 'synthetic-static',
    request: async input => { transportMethods.push(input.method); const result = await host!.extensions({ action: 'bridge', input: { action: 'artifact-request', request: input } }); return result.bridge?.artifactReply ?? { kind: 'error', error: result.bridge?.error ?? 'unavailable' } } }
  hub = createArtifactHub(hubOptions)
  const start = async () => { host = startDshHost(options); await host.started; return host }
  const restart = async () => { await host?.close(); host = undefined; return start() }
  const extensions: ExtensionsService = createExtensions({ dataDir, dshRoot, clock, choose: async () => chosen, changed: () => {}, approve: async () => true,
    withRuntime: async job => job({ host: host?.available() ? host : await start(), restart }) })
  const wait = (ms: number) => new Promise<void>(resolve => clock.after(ms, resolve))
  const until = async (check: () => boolean, label: string) => { const deadline = clock.nowMs() + 15000; while (clock.nowMs() < deadline) { if (check()) return; await wait(25) } throw new Error(label) }
  const record = (label: string) => { checks.push(label); console.log(label); writeFileSync(join(root, 'progress.json'), JSON.stringify({ checks, view: hub.view(), transportMethods }, null, 2)) }
  const run = async (body: Record<string, unknown>) => { assert.equal(extensions.dispatch({ protocolVersion: 1, epoch: 'synthetic', requestId: randomUUID(), ...body } as AppCommand), undefined); await extensions.idle() }
  const change = (id: string, type: string) => { const item = extensions.view().items.find(item => item.id === id)!; return run({ type, extensionId: id, expectedRevision: item.revision, fingerprint: item.source.fingerprint }) }
  const alpha = 'synthetic-artifact-files', beta = 'synthetic-artifact-images'
  const select = (kind: ArtifactProviderSelection['kind']) => { const view = hub.view(), row = view.providers.find(item => item.declaration.kinds.includes(kind))!; assert.equal(hub.command({ type: 'provider.select', kind, provider: row.binding, expectedRevision: view.selections.find(item => item.kind === kind)?.revision ?? 0 }, 'book:1'), undefined) }
  const generate = (kind: 'file' | 'image', text: string, visitId = 'visit-one') => hub.start(hub.issueInput({ scope: scope()!, conversation, text, sources: [], usage: kind === 'image' ? 'illustration' : 'deliverable', valid: () => true }), {
    kind, mime: kind === 'image' ? 'image/png' : 'text/markdown', maximumBytes: 1048576, timeoutMs: 10000, cache: { namespace: 'document', parametersHash: 'a'.repeat(64), visitId: null }, fallback: kind === 'image' ? { kind: 'builtin', assetId: 'synthetic-static' } : { kind: 'none' },
    // This generic provider probe has no world authority. Exact visit-key isolation is tested by the host units/IM03.
    ...(!visitId ? { cache: null } : {}),
  })
  const starts = () => [alpha, beta].reduce((count, name) => { const file = join(home, name + '-tasks.jsonl'); return count + (existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).length : 0) }, 0)
  const timeout = clock.after(180000, () => { console.error('ARTIFACT_PROBE_TIMEOUT', root); void host?.close(); process.exitCode = 1 })
  try {
    const crossRoot = join(root, 'cross-budget'), cross = openResourceMutex(crossRoot)
    openArtifactBudget({ root: crossRoot, clock, atomic: cross.atomic }).configure({ dailyCalls: 1, dailyMaximum: null })
    cross.close()
    const competitors = [1, 2].map(index => {
      const child = spawn(process.execPath, [process.argv[1], root, repo, '--budget-child'], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'], env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } }); let output = ''
      child.stdout!.on('data', bytes => { output += bytes }); child.stderr!.on('data', bytes => { output += bytes })
      const done = new Promise<number | null>(resolve => child.once('exit', code => { writeFileSync(join(root, `budget-child-${index}.txt`), output); resolve(code) }))
      const ready = new Promise<void>((resolve, reject) => {
        const cancel = clock.after(15000, () => reject(new Error('budget child not ready')))
        child.once('message', value => { cancel(); if (value === 'ready') resolve(); else reject(new Error('invalid child handshake')) })
        child.once('error', error => { cancel(); reject(error) }); child.once('exit', () => { cancel(); reject(new Error('child exited before barrier')) })
      })
      return { child, ready, done }
    })
    try {
      await Promise.all(competitors.map(value => value.ready))
      for (const value of competitors) value.child.send('go')
      assert.deepEqual((await Promise.all(competitors.map(value => value.done))).sort(), [0, 2])
    } finally { for (const value of competitors) if (value.child.exitCode === null) value.child.kill() }
    const reopened = openResourceMutex(crossRoot)
    try {
      // Reopening verifies the entire hash chain and reservation transitions.
      const verified = openArtifactBudget({ root: crossRoot, clock, atomic: reopened.atomic })
      assert.equal(verified.policy().dailyCalls, 1)
      const rows = readFileSync(join(crossRoot, 'usage.jsonl'), 'utf8').trim().split('\n').slice(1).map(line => JSON.parse(line).data)
      assert.deepEqual(rows.map(row => row.kind === 'policy' ? 'policy' : row.reservation.state), ['policy', 'reserved', 'charged'])
      assert.equal(verified.get(rows[2].reservation.id)?.state, 'charged')
      assert.throws(() => verified.reserve(randomUUID()), error => error instanceof ArtifactFailure && error.code === 'quota-exhausted')
    } finally { reopened.close() }
    record('native-cross-process-barrier-quota-once-and-reopened-chain-valid')
    for (const [name, kind] of [[alpha, 'file'], [beta, 'image']] as const) {
      chosen = artifactProviderPackage(root, name, kind, clock.nowMs(), repo); await run({ type: 'extension.pick' }); const proposal = extensions.view().proposal!; assert.ok(proposal)
      await run({ type: 'extension.install', proposalId: proposal.id, fingerprint: proposal.fingerprint }); assert.equal(extensions.view().operations.at(-1)?.outcome, 'succeeded')
      await change(name, 'extension.enable')
    }
    assert.equal(starts(), 0); await run({ type: 'extension.restart' }); await until(() => hub.view().providers.filter(item => item.available).length === 2, 'providers did not register')
    await until(() => hub.view().artifacts.length === 1, 'local import did not verify'); assert.equal(starts(), 0); record('real-cordis-two-provider-registration-and-file-import-without-generation')
    select('file'); select('image')
    const document = await generate('file', 'PRIVATE SYNTHETIC FILE INPUT'), image = await generate('image', 'PRIVATE SYNTHETIC IMAGE INPUT')
    assert.ok(document.artifact); assert.equal(image.artifact?.mime, 'image/png'); assert.equal(starts(), 2); record('file-and-png-generated-through-private-production-transport')
    const view = hub.view('book:1'), token = view.artifacts.find(item => item.descriptor.ref.id === image.artifact!.ref.id)!.viewToken!
    assert.equal(hub.readUser({ viewToken: token, offset: 0 }, 'book:2').ok, false); assert.equal(hub.readUser({ viewToken: token, offset: 0 }, 'book:1').ok, true)
    assert.ok(!JSON.stringify(view).includes('PRIVATE SYNTHETIC')); assert.ok(!JSON.stringify(hub.records()).includes('PRIVATE SYNTHETIC')); record('book-token-isolation-and-no-private-input-in-facts-or-snapshot')
    const cached = await generate('image', 'PRIVATE SYNTHETIC IMAGE INPUT'); assert.equal(cached.cached, true); assert.equal(starts(), 2); record('verified-cache-does-not-dispatch-again')
    const lost = await generate('image', 'PRIVATE SYNTHETIC LOSE_REPLY', '')
    const unknown = hub.view().tasks.find(item => item.id === lost.taskId)!; assert.equal(unknown.status, 'outcome_unknown'); assert.equal(unknown.reservation.state, 'uncertain')
    const before = starts(); assert.equal(hub.command({ type: 'provider.task.reconcile', taskId: unknown.id, expectedRevision: unknown.revision }, 'book:1'), undefined)
    await until(() => hub.view().tasks.find(item => item.id === unknown.id)?.status === 'ready', 'lost reply did not reconcile'); assert.equal(starts(), before); record('lost-start-reply-reconciles-original-operation-without-new-charge-or-start')
    const pending = await generate('file', 'PRIVATE SYNTHETIC PENDING', ''), task = hub.view().tasks.find(item => item.id === pending.taskId)!
    assert.equal(task.status, 'pending'); const cancel: ArtifactProviderCommand = { type: 'provider.task.cancel', taskId: task.id, expectedRevision: task.revision }
    assert.equal(hub.command(cancel, 'book:1'), undefined); assert.equal(hub.command(cancel, 'book:2'), 'stale-version')
    await until(() => hub.view().tasks.find(item => item.id === task.id)?.status === 'cancelled', 'cancel not confirmed')
    assert.equal(hub.view().tasks.find(item => item.id === task.id)?.reservation.state, 'charged'); record('two-client-cancel-is-once-and-does-not-refund-sent-task')
    await change(beta, 'extension.disable'); assert.equal(hub.view().providers.find(item => item.binding.instance.pluginId === beta)?.available, false)
    assert.equal(hub.readUser({ viewToken: token, offset: 0 }, 'book:1').ok, true); record('disable-revokes-provider-but-preserves-verified-user-file')
    await change(beta, 'extension.enable'); await run({ type: 'extension.restart' }); await until(() => hub.view().providers.filter(item => item.available).length === 2, 'new generation not ready')
    assert.equal((await generate('image', 'PRIVATE SYNTHETIC IMAGE INPUT')).cached, true); assert.equal(starts(), before + 1); record('restart-rebinds-selection-and-reuses-verified-stable-cache')
    const pendingRestart = await generate('image', 'PRIVATE SYNTHETIC PENDING RESTART', '')
    hub.close(); await host?.close(); host = undefined; hub = createArtifactHub(hubOptions)
    assert.equal(hub.view().tasks.find(item => item.id === pendingRestart.taskId)?.status, 'outcome_unknown')
    const beforeRestart = starts(); await start(); await until(() => hub.view().providers.filter(item => item.available).length === 2, 'cold generation not ready'); assert.equal(starts(), beforeRestart)
    const old = hub.view().tasks.find(item => item.id === pendingRestart.taskId)!
    assert.equal(hub.command({ type: 'provider.task.reconcile', taskId: old.id, expectedRevision: old.revision }, 'book:1'), undefined)
    await until(() => hub.view().tasks.find(item => item.id === old.id)?.status === 'ready', 'cold recovery not reconciled'); assert.equal(starts(), beforeRestart); record('cold-restart-never-replays-start-and-queries-under-fresh-lease')
    writeFileSync(join(root, 'evidence.json'), JSON.stringify({ checks, transportMethods, starts: starts(), modelRequests: 0, externalServiceRequests: 0, electron: process.versions.electron, runtime: '0.2.2-rc.1' }, null, 2))
    console.log(JSON.stringify({ root, checks: checks.length, starts: starts(), modelRequests: 0, externalServiceRequests: 0 }))
  } catch (error) { writeFileSync(join(root, 'failure.json'), JSON.stringify({ message: error instanceof Error ? error.message : String(error), checks, view: hub.view(), extensions: extensions.view() }, null, 2)); console.error('ARTIFACT_PROBE_FAILED', root); throw error }
  finally { timeout(); hub.close(); extensions.close(); await host?.close(); mutex.close() }
}
