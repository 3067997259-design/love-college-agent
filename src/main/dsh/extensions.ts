import { createHash, randomUUID } from 'node:crypto'
import { appendFileSync, cpSync, existsSync, lstatSync, mkdirSync, readFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import type { AppCommand, ExtensionsView, ExtensionOperation, ExtensionProposal, ExtensionView, PublicErrorCode } from '../../shared'
import type { DshExtensionReply, DshExtensionRequest, DshExtensionResult } from '../../shared/dsh-extensions'
import type { Clock } from '../clock'
import { atomicJson } from '../../../dsh/lca-bridge/profile.js'
import { fingerprintDirectory } from '../../../dsh/lca-bridge/extension-files.js'
import { fingerprintExtensionArtifact } from '../../../dsh/lca-bridge/v2-files.js'
import type { DshExtensionPackageProof } from '../../shared/extension-runtime'
import type { ExtensionLifecycle } from '../../shared/extension-contract'
import { extensionLifecycleSchema } from '../../shared/extension-contract'
import { configureV2Package, forgetV2Package, inspectV2Candidate, readExtensionCatalog, rememberV2Package, setV2Enabled, v2InactiveView, verifyV2Installed } from './extension-catalog'

export interface ExtensionTransport { extensions(input: DshExtensionRequest): Promise<DshExtensionReply> }
export interface ExtensionRuntime {
  host: ExtensionTransport
  restart(): Promise<ExtensionTransport>
}
type Candidate = ExtensionProposal & { path: string; v2?: DshExtensionPackageProof }
type RecordBook = { version: 1; operations: ExtensionOperation[]; requests: Record<string, string>; pendingV2?: Record<string, DshExtensionPackageProof>; groups?: Record<string, string[]> }
const hash = (input: unknown) => createHash('sha256').update(JSON.stringify(input)).digest('hex')
const safeName = (name: unknown): name is string => typeof name === 'string' && /^(?:@[a-z0-9._-]+\/)?[a-z0-9._-]{1,100}$/.test(name)
const errorOf = (error?: DshExtensionResult['error']): PublicErrorCode => error === 'protected' ? 'permission-denied' : error === 'stale' ? 'stale-candidate' : error === 'invalid' ? 'unsupported-file' : 'configuration-failed'

export function createExtensions(options: {
  dataDir: string; clock: Clock; dshRoot?: string
  blocked?(): boolean
  choose(): Promise<string | null>
  chooseConfig?(): Promise<string | null>
  withRuntime<T>(job: (runtime: ExtensionRuntime) => Promise<T>): Promise<T>
  approve(input: { id: string; question: string; signal: AbortSignal }): Promise<boolean>
  changed(): void
}) {
  const file = join(options.dataDir, 'extensions.json')
  const saved: RecordBook = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) as RecordBook : { version: 1, operations: [], requests: {} }
  if (saved.version !== 1 || !Array.isArray(saved.operations) || !saved.requests || typeof saved.requests !== 'object' || Array.isArray(saved.requests)
    || Object.values(saved.requests).some((value) => typeof value !== 'string') || saved.operations.some((operation) => !operation || typeof operation.id !== 'string'
      || !Number.isSafeInteger(operation.revision) || !['pending', 'succeeded', 'cancelled', 'failed', 'unknown'].includes(operation.outcome)
      || !['preparing', 'awaiting-approval', 'running', 'cancelling', 'reconciling', 'settled'].includes(operation.phase))) throw new Error('LCA_EXTENSIONS_INVALID')
  for (const operation of saved.operations) if (operation.outcome === 'pending') {
    operation.outcome = ['preparing', 'awaiting-approval'].includes(operation.phase) ? 'cancelled' : 'unknown'
    operation.phase = 'settled'; operation.cancellable = false; operation.revision++
  }
  let items: ExtensionView[] = [], proposal: Candidate | null = null
  let status: ExtensionsView['status'] = 'unavailable', job: Promise<void> | null = null, closed = false
  let active: { operation: ExtensionOperation; abort: AbortController; host?: ExtensionTransport; sent: boolean } | null = null
  const notify = () => { if (!closed) options.changed() }
  const recorded = new Map<string, string>()
  const transportFingerprints = new Map<string, string>(), liveStates = new Map<string, ExtensionLifecycle>()
  const save = () => {
    mkdirSync(options.dataDir, { recursive: true })
    for (const operation of saved.operations) {
      const value = JSON.stringify(operation)
      if (recorded.get(operation.id) === value) continue
      appendFileSync(join(options.dataDir, 'extension-events.jsonl'), JSON.stringify({ id: randomUUID(), atMs: options.clock.nowMs(), operation }) + '\n', { mode: 0o600 })
      recorded.set(operation.id, value)
    }
    atomicJson(file, saved); notify()
  }
  save()
  const updateItems = (reply: DshExtensionReply) => {
    const catalog = readExtensionCatalog(options.dataDir)
    items = reply.items.map((item): ExtensionView => {
      const previous = items.find((old) => old.id === item.name)
      transportFingerprints.set(item.name, item.fingerprint)
      const v2 = catalog.packages.find((entry) => entry.manifest.dsh.package === item.name)
      const parsed = extensionLifecycleSchema.safeParse(item.bridge)
      const state = v2 && parsed.success && parsed.data.instance.instanceId === v2.instanceId && parsed.data.instance.pluginId === v2.manifest.id
        && parsed.data.instance.generation === v2.generation && parsed.data.fingerprint === v2.artifactFingerprint ? parsed.data : undefined
      if (state) liveStates.set(state.instance.instanceId, state)
      else if (v2) liveStates.delete(v2.instanceId) // A fresh process list must not inherit an old process's failure.
      const bridge = v2 ? state ?? v2InactiveView(v2) : undefined
      const value: ExtensionView = { id: item.name, revision: previous?.revision ?? 0, owner: 'dsh', kind: 'bundle', name: item.name,
        source: { kind: item.builtin ? 'builtin' : 'local', label: item.builtin ? '随应用提供' : '本地扩展', fingerprint: item.fingerprint }, version: item.version,
        scope: { kind: 'profile', projectId: null }, installation: item.builtin ? 'builtin' : item.installed ? 'installed' : 'absent', enabledIntent: item.enabled,
        applied: item.applied, protected: item.protected, restartReason: item.restartRequired ? 'enablement' : null, error: item.applied === 'failed' ? { code: 'configuration-failed', retryable: false } : null }
      if (v2 && bridge) {
        value.bridge = bridge; value.configSchema = v2.manifest.configSchema; value.enabledIntent = v2.enabledIntent
        value.source = { kind: 'local', label: v2.manifest.name, fingerprint: v2.artifactFingerprint }
        value.applied = bridge.phase === 'active' ? 'ready' : bridge.phase === 'failed' ? 'failed' : ['preparing', 'activating', 'stopping'].includes(bridge.phase) ? 'unknown' : 'disabled'
        value.error = bridge.error ? { code: 'configuration-failed', retryable: false } : null
        if (bridge.stop === 'restart-required' || v2.enabledIntent && !bridge.admitsCalls && !bridge.error) value.restartReason = 'enablement'
      }
      if (!previous || JSON.stringify(value) !== JSON.stringify(previous)) value.revision++
      return value
    })
    status = 'ready'
  }
  const finish = (operation: ExtensionOperation, result: DshExtensionResult) => {
    operation.outcome = result.outcome; operation.restartRequired = result.restartRequired
    operation.phase = result.outcome === 'pending' ? 'reconciling' : 'settled'; operation.cancellable = result.outcome === 'pending'; operation.revision++
    operation.error = result.error ? { code: errorOf(result.error), retryable: false } : null
    operation.pendingBuilds = result.pendingBuilds?.filter(safeName)
    save()
  }
  const consume = (operation: ExtensionOperation, reply: DshExtensionReply) => {
    // A second receipt for an already settled command must not reapply its intent after a later disable.
    if (!['pending', 'unknown'].includes(operation.outcome)) return
    const proof = saved.pendingV2?.[operation.id]
    if (proof && reply.operation?.outcome === 'succeeded') {
      if (!options.dshRoot || inspectV2Candidate(proof.root, options.dshRoot).artifact.sha256 !== proof.artifactFingerprint) throw new Error('EXTENSION_CHANGED')
      rememberV2Package(options.dataDir, proof); delete saved.pendingV2![operation.id]
    }
    if (operation.action === 'remove' && operation.extensionId && reply.operation?.outcome === 'succeeded') forgetV2Package(options.dataDir, operation.extensionId)
    if (operation.action === 'enable' && operation.extensionId && reply.operation?.outcome === 'succeeded') setV2Enabled(options.dataDir, operation.extensionId, true)
    updateItems(reply); if (reply.operation) finish(operation, reply.operation); else save()
  }
  const lifecycle = (states: ExtensionLifecycle[]) => {
    for (const state of states) liveStates.set(state.instance.instanceId, state)
    for (const item of items) {
      const state = item.bridge && liveStates.get(item.bridge.instance.instanceId)
      if (!state) continue
      item.bridge = structuredClone(state); item.revision++
      item.applied = state.phase === 'active' ? 'ready' : state.phase === 'failed' ? 'failed' : ['inactive', 'paused'].includes(state.phase) ? 'disabled' : 'unknown'
      item.error = state.error ? { code: 'configuration-failed', retryable: false } : null
      if (state.stop === 'restart-required') item.restartReason = 'enablement'
    }
    notify()
  }
  const launch = (work: () => Promise<void>) => {
    job = Promise.resolve() // Prevent a synchronous changed listener from starting a second operation.
    job = work().catch(() => {
      status = 'failed'
      if (active) finish(active.operation, { operationId: active.operation.id, outcome: active.sent ? 'unknown' : 'failed', restartRequired: false, error: 'unavailable' })
      else save()
    }).finally(() => { active = null; job = null; notify() })
  }
  const runMutation = async (operation: ExtensionOperation, candidate?: Candidate, expectedFingerprint?: string) => {
    const abort = new AbortController(); active = { operation, abort, sent: false }
    await options.withRuntime(async (runtime) => {
      if (closed || abort.signal.aborted) { finish(operation, { operationId: operation.id, outcome: 'cancelled', restartRequired: false }); return }
      active!.host = runtime.host
      // Obtain actual state before showing a concrete approval.
      updateItems(await runtime.host.extensions({ action: 'list' }))
      const item = items.find((item) => item.id === operation.extensionId)
      const managed = readExtensionCatalog(options.dataDir).packages.find((entry) => entry.manifest.dsh.package === item?.id)
      if (candidate?.v2) {
        const sameId = readExtensionCatalog(options.dataDir).packages.find((entry) => entry.manifest.id === candidate.v2!.manifest.id)
        if (sameId && sameId.manifest.dsh.package !== candidate.name || managed && managed.manifest.id !== candidate.v2.manifest.id) throw new Error('EXTENSION_ID_CONFLICT')
      }
      if (candidate?.v2 && item?.installation === 'installed' && (!managed || managed.enabledIntent || item.restartReason || item.applied === 'ready' || item.applied === 'unknown')) throw new Error('EXTENSION_UPGRADE_REQUIRES_STOP')
      if (operation.action !== 'install' && operation.action !== 'restart' && (!item || item.protected)) throw new Error('EXTENSION_PROTECTED')
      if (expectedFingerprint && item?.source.fingerprint !== expectedFingerprint) { finish(operation, { operationId: operation.id, outcome: 'failed', restartRequired: false, error: 'stale' }); return }
      operation.phase = 'awaiting-approval'; operation.revision++; save()
      const dependents = managed && operation.action === 'disable' ? setV2Enabled(options.dataDir, item!.id, false, false) : []
      const text = operation.action === 'install' ? `安装 ${candidate!.name} ${candidate!.version ?? ''}（本地来源，指纹 ${candidate!.fingerprint.slice(0, 12)}）？这是可信主机代码；${candidate!.v2 ? '本次离线安装，不运行构建脚本' : '构建脚本另行批准'}，安装后默认停用。`
        : operation.action === 'restart' ? '重启扩展运行时？这会停止仍在活动的协作者，并使已保存的扩展设置生效。'
          : `${{ enable: '启用', disable: '停用', remove: '移除', reconcile: '核对' }[operation.action]} ${item!.name} ${item!.version ?? ''}（指纹 ${item!.source.fingerprint.slice(0, 12)}）？${operation.action === 'enable' ? '扩展是可信主机代码；重启后生效。' : managed && operation.action === 'disable' ? `将依次撤下 ${dependents.join('、')}；若清理未确认，需要重启共用的扩展运行时。` : '运行中的扩展需重启后才停止。'}`
      if (!await options.approve({ id: operation.id, question: text, signal: abort.signal }) || abort.signal.aborted || closed) {
        finish(operation, { operationId: operation.id, outcome: 'cancelled', restartRequired: false }); return
      }
      if (candidate && (candidate.v2 ? fingerprintExtensionArtifact(candidate.v2.root).sha256 : fingerprintDirectory(candidate.path)) !== candidate.fingerprint) { finish(operation, { operationId: operation.id, outcome: 'failed', restartRequired: false, error: 'stale' }); return }
      if (managed && operation.action === 'enable') {
        if (!options.dshRoot || inspectV2Candidate(managed.root, options.dshRoot).artifact.sha256 !== managed.artifactFingerprint) throw new Error('EXTENSION_CHANGED')
        verifyV2Installed(options.dataDir, managed); setV2Enabled(options.dataDir, item!.id, true, false)
      }
      operation.phase = 'running'; operation.revision++; active!.sent = true; save()
      if (operation.action === 'restart') {
        runtime.host = await runtime.restart(); active!.host = runtime.host
        updateItems(await runtime.host.extensions({ action: 'list' }))
        finish(operation, { operationId: operation.id, outcome: 'succeeded', restartRequired: false }); return
      }
      if (managed && operation.action === 'disable') {
        setV2Enabled(options.dataDir, item!.id, false)
        let restartRequired = false
        saved.groups ??= {}; saved.groups[operation.id] = dependents.map(() => randomUUID()); save()
        for (const name of dependents) {
          const record = readExtensionCatalog(options.dataDir).packages.find((entry) => entry.manifest.dsh.package === name)!
          const state = liveStates.get(record.instanceId)
          if (state && state.stop !== 'disposed') {
            const reply = await runtime.host.extensions({ action: 'bridge', input: { action: 'revoke', instance: state.instance, reason: name === item!.id ? 'disable' : 'dependency' } })
            lifecycle(reply.bridge?.states ?? []); restartRequired ||= reply.bridge?.states.some((entry) => entry.stop === 'restart-required') ?? false
          }
        }
        // Profile composition is authoritative at next boot; each manager change gets its own durable id.
        for (const [index, name] of dependents.entries()) {
          updateItems(await runtime.host.extensions({ action: 'list' }))
          const reply = await runtime.host.extensions({ action: 'disable', operationId: saved.groups[operation.id][index], target: name, fingerprint: transportFingerprints.get(name)! })
          updateItems(reply)
          if (reply.operation?.outcome !== 'succeeded') { finish(operation, { operationId: operation.id, outcome: 'unknown', restartRequired: true, error: 'unavailable' }); return }
          restartRequired ||= reply.operation.restartRequired
        }
        finish(operation, { operationId: operation.id, outcome: 'succeeded', restartRequired }); return
      }
      if (candidate?.v2) { saved.pendingV2 ??= {}; saved.pendingV2[operation.id] = candidate.v2; save() }
      const request: DshExtensionRequest = candidate ? { action: 'install', operationId: operation.id, spec: `file:${candidate.path}`, fingerprint: candidate.v2?.adapterFingerprint ?? candidate.fingerprint, ...(candidate.v2 ? { v2: candidate.v2 } : {}) }
        : { action: operation.action as 'enable' | 'disable' | 'remove', operationId: operation.id, target: item!.id, fingerprint: transportFingerprints.get(item!.id)! }
      // A bounded wait never resends a mutation. Cancellation asks the same operation and waits for its receipt.
      const stop = options.clock.after(600_000, () => { abort.abort(); void runtime.host.extensions({ action: 'cancel', operationId: operation.id }).catch(() => {}) })
      try {
        const reply = await runtime.host.extensions(request)
        consume(operation, reply)
      } finally { stop() }
      if (candidate && !candidate.v2 && operation.pendingBuilds?.length && operation.outcome === 'failed' && !abort.signal.aborted && !closed) {
        // A definite build-blocked failure may be retried only after a new, exact script approval.
        const names = [...operation.pendingBuilds]
        const retry: ExtensionOperation = { ...operation, id: randomUUID(), revision: 1, phase: 'awaiting-approval', outcome: 'pending', error: null, pendingBuilds: names, cancellable: true }
        saved.operations.push(retry); active = { operation: retry, abort, host: runtime.host, sent: false }; save()
        if (!await options.approve({ id: retry.id, question: `允许 ${candidate.name} 的构建脚本：${names.join('、')}？本次批准仅绑定来源指纹 ${candidate.fingerprint.slice(0, 12)}，这些脚本会在主机运行。`, signal: abort.signal }) || abort.signal.aborted || closed) {
          finish(retry, { operationId: retry.id, outcome: 'cancelled', restartRequired: false }); return
        }
        retry.phase = 'running'; active.sent = true; retry.revision++; save()
        const stopRetry = options.clock.after(600_000, () => { abort.abort(); void runtime.host.extensions({ action: 'cancel', operationId: retry.id }).catch(() => {}) })
        try { consume(retry, await runtime.host.extensions({ action: 'install', operationId: retry.id, spec: `file:${candidate.path}`, fingerprint: candidate.fingerprint, approvedBuilds: names })) } finally { stopRetry() }
      }
    })
  }
  return {
    view: (): ExtensionsView => ({ status, items: structuredClone(items), operations: structuredClone(saved.operations), proposal: proposal ? { id: proposal.id, fingerprint: proposal.fingerprint, name: proposal.name, version: proposal.version, sourceLabel: proposal.sourceLabel, scope: proposal.scope, requiresBuildScripts: proposal.requiresBuildScripts } : null }),
    busy: () => job !== null,
    idle: async () => { await job },
    dispatch: (command: AppCommand): PublicErrorCode | undefined => {
      if (!command.type.startsWith('extension.') || closed) return 'unavailable'
      const signature = hash(command), prior = saved.requests[command.requestId]
      if (prior) return prior === signature ? undefined : 'invalid-command'
      if (command.type === 'extension.cancel') {
        const operation = saved.operations.find((item) => item.id === command.operationId)
        if (!operation || operation.revision !== command.expectedRevision) return 'stale-candidate'
        if (!active || active.operation.id !== operation.id || !operation.cancellable) return 'unavailable'
        saved.requests[command.requestId] = signature; active.abort.abort()
        if (active.sent) { operation.phase = 'cancelling'; operation.revision++; save(); void active.host?.extensions({ action: 'cancel', operationId: operation.id }).then((reply) => consume(operation, reply), () => finish(operation, { operationId: operation.id, outcome: 'unknown', restartRequired: false, error: 'unavailable' })) }
        return
      }
      if (job || options.blocked?.()) return 'unavailable'
      if (saved.operations.some((operation) => operation.outcome === 'unknown') && !['extension.refresh', 'extension.reconcile', 'extension.disable', 'extension.restart'].includes(command.type)) return 'unavailable'
      if (command.type === 'extension.binding.configure') {
        const item = items.find((entry) => entry.bridge?.instance.instanceId === command.instanceId)
        if (!item || item.revision !== command.expectedRevision) return 'stale-candidate'
        if (item.enabledIntent || item.bridge?.admitsCalls || item.bridge?.stop === 'restart-required' || item.bridge?.stop === 'pending' || !options.chooseConfig) return 'unavailable'
        saved.requests[command.requestId] = signature
        launch(async () => {
          status = 'reconciling'; save()
          const path = await options.chooseConfig!(); if (!path || closed) { status = 'ready'; save(); return }
          const stat = lstatSync(path)
          if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 128 * 1024) throw new Error('EXTENSION_CONFIG_INVALID')
          configureV2Package(options.dataDir, command.instanceId, JSON.parse(readFileSync(path, 'utf8')))
          await options.withRuntime(async ({ host }) => updateItems(await host.extensions({ action: 'list' }))); save()
        }); return
      }
      if (command.type === 'extension.pick') {
        saved.requests[command.requestId] = signature
        launch(async () => {
          const path = await options.choose(); if (!path || closed) return
          if (existsSync(join(path, 'lca.json'))) {
            if (!options.dshRoot) throw new Error('EXTENSION_RUNTIME_UNAVAILABLE')
            const inspected = inspectV2Candidate(path, options.dshRoot), id = randomUUID(), staged = join(options.dataDir, 'extension-candidates', id)
            mkdirSync(staged, { recursive: true }); cpSync(path, staged, { recursive: true, dereference: false })
            const copy = inspectV2Candidate(staged, options.dshRoot)
            if (copy.artifact.sha256 !== inspected.artifact.sha256) throw new Error('EXTENSION_CHANGED')
            const v2: DshExtensionPackageProof = { root: staged, manifest: copy.manifest, artifactFingerprint: copy.artifact.sha256, adapterFingerprint: copy.adapterFingerprint }
            proposal = { id, path: join(staged, copy.manifest.dsh.directory), v2, fingerprint: copy.artifact.sha256, name: copy.manifest.dsh.package, version: copy.manifest.version, sourceLabel: '本地 v2 完整目录副本', scope: { kind: 'profile', projectId: null }, requiresBuildScripts: false }
            status = 'ready'; save(); return
          }
          const fingerprint = fingerprintDirectory(path), meta = JSON.parse(readFileSync(join(path, 'package.json'), 'utf8')) as { name?: unknown; version?: unknown; scripts?: unknown; dsh?: { bundle?: unknown } }
          if (!safeName(meta.name) || meta.name.startsWith('@lca/') || meta.name.startsWith('@deepseek-ai/') || !meta.dsh?.bundle) throw new Error('EXTENSION_INVALID')
          const id = randomUUID(), staged = join(options.dataDir, 'extension-candidates', id)
          mkdirSync(staged, { recursive: true }); cpSync(path, staged, { recursive: true, filter: (source) => !['.git', 'node_modules'].includes(basename(source)) })
          if (fingerprintDirectory(staged) !== fingerprint) throw new Error('EXTENSION_CHANGED')
          proposal = { id, path: staged, fingerprint, name: meta.name, version: typeof meta.version === 'string' ? meta.version.slice(0, 50) : null, sourceLabel: '本地目录副本', scope: { kind: 'profile', projectId: null }, requiresBuildScripts: !!meta.scripts }
          status = 'ready'; save()
        }); return
      }
      if (command.type === 'extension.refresh' || command.type === 'extension.reconcile') {
        const operation = command.type === 'extension.reconcile' ? saved.operations.find((item) => item.id === command.operationId) : undefined
        if (command.type === 'extension.reconcile' && (!operation || operation.revision !== command.expectedRevision)) return 'stale-candidate'
        if (operation && !['pending', 'unknown'].includes(operation.outcome)) return 'invalid-command'
        saved.requests[command.requestId] = signature
        launch(async () => { status = 'reconciling'; save(); await options.withRuntime(async ({ host }) => {
          const group = operation && saved.groups?.[operation.id]
          if (operation && group) {
            const replies = await Promise.all(group.map((operationId) => host.extensions({ action: 'reconcile', operationId })))
            updateItems(await host.extensions({ action: 'list' }))
            finish(operation, { operationId: operation.id, outcome: replies.every((reply) => reply.operation?.outcome === 'succeeded') ? 'succeeded' : 'unknown', restartRequired: replies.some((reply) => reply.operation?.restartRequired) }); return
          }
          const reply = await host.extensions(operation ? { action: 'reconcile', operationId: operation.id } : { action: 'list' })
          if (operation) consume(operation, reply); else { updateItems(reply); save() }
        }) }); return
      }
      if (!['extension.install', 'extension.enable', 'extension.disable', 'extension.remove', 'extension.restart'].includes(command.type)) return 'invalid-command'
      let candidate: Candidate | undefined, target: ExtensionView | undefined
      if (command.type === 'extension.install') {
        if (!proposal || proposal.id !== command.proposalId || proposal.fingerprint !== command.fingerprint) return 'stale-candidate'
        candidate = proposal
      } else if (command.type !== 'extension.restart' && 'extensionId' in command && 'fingerprint' in command) {
        target = items.find((item) => item.id === command.extensionId)
        if (!target || target.revision !== command.expectedRevision || target.source.fingerprint !== command.fingerprint) return 'stale-candidate'
        if (target.protected) return 'permission-denied'
      }
      const operation: ExtensionOperation = { id: randomUUID(), extensionId: candidate?.name ?? target?.id ?? null, revision: 1, action: command.type.slice(10) as ExtensionOperation['action'], phase: 'preparing', cancellable: true, outcome: 'pending', restartRequired: false, error: null }
      saved.operations.push(operation); saved.requests[command.requestId] = signature; save()
      launch(() => runMutation(operation, candidate, target?.source.fingerprint)); return
    },
    lifecycle,
    disconnected: () => { status = 'unavailable'; liveStates.clear(); items = items.map((item) => ({ ...item, applied: 'unknown', revision: item.revision + 1,
      ...(item.bridge ? { bridge: { ...item.bridge, phase: 'failed', admitsCalls: false, error: 'unavailable', stop: 'restart-required' } as ExtensionLifecycle } : {}) })); notify() },
    close: () => { closed = true; active?.abort.abort(); if (active?.sent) void active.host?.extensions({ action: 'cancel', operationId: active.operation.id }).catch(() => {}) },
  }
}
export type ExtensionsService = ReturnType<typeof createExtensions>
