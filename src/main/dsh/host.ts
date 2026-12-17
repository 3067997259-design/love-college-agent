import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { prepareDshProfile } from '../../../dsh/lca-bridge/profile.js'
export { prepareDshProfile, dshCli } from '../../../dsh/lca-bridge/profile.js'
import type { DshExtensionRequest, DshExtensionReply } from '../../shared/dsh-extensions'
import type { Clock } from '../clock'
import type { DshRoutes } from './routes'
import { createDshIdentities } from './identity'
import type { DshApprovalScope, DshOrigin, DshConversationState, DshProbeResult, DshRootPolicy } from '../../shared/dsh-protocol'
import type { DshCollaborationRequest, DshCollaborationReply } from '../../shared/dsh-protocol'
import { collaborationViewSchema } from './collaboration'
import { memberStepsSchema } from './member-steps'
import type { AgentTarget } from '../../shared/collaboration'
import { z } from 'zod'
import type { RootCompactionOutcome } from '../../shared/continuity'
import type { RecontinueFork, RecontinuePlan } from '../../shared/recontinue'
import { CAPABILITY_LEVELS } from '../config/model-capabilities'
import type { ResolvedModelCapabilities } from '../../shared/model-capabilities'
import { prepareV2Boot, quarantineV2Instance } from './extension-catalog'
import { IMPLEMENTED_EXTENSION_CAPABILITIES } from './extension-package'
import { EXTENSION_ERRORS, extensionLifecycleSchema } from '../../shared/extension-contract'
import type { ExtensionCapability, ExtensionLifecycle, ExtensionScope } from '../../shared/extension-contract'
import { extensionPortReplySchema, extensionPortRequestSchema } from '../../shared/extension-ports'
import type { ExtensionPortReply, ExtensionPortRequest } from '../../shared/extension-ports'
import { extensionRuntimeControlSchema, extensionRuntimeReplySchema } from '../../shared/extension-runtime'
import type { ExtensionRuntimeBinding } from '../../shared/extension-runtime'
import { extensionDigest } from '../../../dsh/lca-bridge/v2-files.js'
import type { ExtensionCallContext } from '../extensions/ports'
import { artifactPortReplySchema, artifactPortRequestSchema } from '../../shared/artifact-providers'
import type { ArtifactPortReply, ArtifactPortRequest } from '../../shared/artifact-providers'
import { extensionServiceReplySchema, extensionServiceRequestSchema } from '../../shared/extension-services'
import type { ExtensionServiceReply } from '../../shared/extension-services'
import { readServiceLaunch } from '../extensions/service-config'
import { ServiceNotDispatched, startExtensionService } from '../extensions/service-transport'

/**
 * DSH host launcher (spike). Runs the forked DSH runtime as an Electron-Node child with LCA's `lca`
 * profile and talks to its lca-bridge plugin over the IPC channel. Main supplies credentials through
 * the child environment only; the child gets an explicit environment, never main's whole one.
 */
export type DshEvent = { t: string; sessionId?: string; [key: string]: unknown }
export type DshTool = { name: string; description: string; parameters: Record<string, unknown>; source?: DshSource | null }
/** Third-party content kinds, as in D2's `turn/degraded`. */
export type DshSource = 'mail' | 'document' | 'web' | 'mcp' | 'plugin' | 'member'
const SOURCES: readonly DshSource[] = ['mail', 'document', 'web', 'mcp', 'plugin', 'member']
export const dshSources = (value: unknown): DshSource[] => Array.isArray(value) ? SOURCES.filter((source) => value.includes(source)) : []
const clip = (max: number) => z.string().transform((value) => value.slice(0, max))
/** A connection test answer from the bridge; provider text is kept but bounded. */
const probedSchema = z.object({
  ok: z.boolean(), durationMs: z.number().int().min(0).max(600_000),
  route: z.object({ provider: clip(256), model: clip(256) }).nullable().optional(),
  failure: z.object({ code: clip(80), message: clip(4000), status: z.number().int().min(100).max(599).optional(), requestId: clip(200).optional() }).optional(),
})
/**
 * `degraded`: third-party content is in her context, so this approval may not create or apply standing grants.
 * `trust`: the OS sandbox cannot run commands in her project; asks whether to trust the project instead.
 */
export type DshApproval = DshApprovalScope & { signal: AbortSignal; sessionId: string; origin: DshOrigin; toolName: string; callId: string | null; reason: string | null; kind: 'risky' | 'escalation' | 'degraded' | 'trust'; command: string | null; subject: string | null; degraded: DshSource[] | null }
export interface DshHostOptions {
  /** Only the dedicated local dialogue fixture installs this callback. Main
   * checks the speaker and charges each step before the transport receives it. */
  bindSyntheticDialogue?(run: (line: string, signal: AbortSignal) => Promise<string | null>): void
  /** Real time: it only times out a stalled shutdown. */
  clock: Clock; dshRoot: string; dataDir: string; bridge: string; workspace: string
  /** Her chat and work models (routes.ts); null keeps DSH's own default model. */
  routes: DshRoutes | null; guardedRoots: readonly string[]
  /** Main-selected owner, independent of a model, plugin or renderer claim. */
  extensionOwner?: { userId: string; characterId: string }
  onExtensionChanged?(states: ExtensionLifecycle[]): void
  onExtensionActivated?(binding: ExtensionRuntimeBinding, context: ExtensionCallContext): void
  onExtensionCall?(request: ExtensionPortRequest, context: ExtensionCallContext): Promise<ExtensionPortReply>
  onArtifactCall?(request: ArtifactPortRequest, context: ExtensionCallContext): Promise<ArtifactPortReply>
  /** Main-owned conversation. An adapter cannot select a retired turn for a service proposal. */
  serviceConversation?(): import('../../shared/extension-contract').ExtensionConversation | null
  serviceInputs?(bindingId: string): import('../../shared/extension-ports').ExtensionSourceInput[]
  persona: string; suffix?: string; tools: readonly DshTool[]
  onEvent(event: DshEvent): void
  /** Before each model step of her family: may it run (resource ledger)? */
  onAdmit?(input: { sessionId: string; bucket: 'work' | 'autonomous'; role: 'chat' | 'work'; units: number }): boolean
  onState?(input: { sessionId: string; state: unknown }): boolean
  /** `source` marks a result carrying third-party content; the bridge then degrades the turn. */
  onCall(name: string, args: unknown, sessionId: string, callId: string): Promise<{ value: unknown; source: DshSource | null }>
  onApproval(request: DshApproval): Promise<'allowed-once' | 'rejected'>
  /**
   * Her questions to you (DSH ask_user_question) as DSH sent them. Answers, one per question, or why there are none
   * (a short English reason she reads). The signal aborts when DSH withdraws the question (her turn stopped).
   */
  onQuestion?(request: { sessionId: string; callId: string | null; questions: unknown; signal: AbortSignal }): Promise<{ answers: unknown[] } | { error: string }>
}

const INHERITED = ['SystemRoot', 'SYSTEMDRIVE', 'WINDIR', 'ComSpec', 'PATHEXT', 'Path', 'PATH', 'TEMP', 'TMP', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH',
  'APPDATA', 'LOCALAPPDATA', 'ProgramData', 'ProgramFiles', 'ProgramFiles(x86)', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'OS',
  'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'no_proxy', 'all_proxy']

export function matchesArtifactTaskScope(taskScope: ExtensionScope, leaseScope: ExtensionScope): boolean {
  const leaseHash = extensionDigest(leaseScope)
  return extensionDigest(taskScope) === leaseHash || (leaseScope.worldId === null && taskScope.worldId !== null
    && extensionDigest({ ...taskScope, worldId: null }) === leaseHash)
}

export function dependentInstancesForFault(grants: ReadonlyMap<string, ExtensionRuntimeBinding>, failedPluginId: string): ExtensionRuntimeBinding[] {
  const affected = new Set([failedPluginId]), dependents = new Set<ExtensionRuntimeBinding>()
  for (const pluginId of affected) {
    for (const binding of grants.values()) {
      if (binding.manifest.id !== failedPluginId && binding.manifest.dependencies.some(dep => dep.id === pluginId)) {
        dependents.add(binding)
        affected.add(binding.manifest.id)
      }
    }
  }
  return [...dependents]
}

export function startDshHost(options: DshHostOptions) {
  const boot = prepareV2Boot({ dataDir: options.dataDir, dshRoot: options.dshRoot, owner: options.extensionOwner, clock: options.clock })
  const { home, cli } = prepareDshProfile({ ...options, managedBundles: { all: boot.packages.map((item) => item.manifest.dsh.package), enabled: boot.bindings.map((item) => item.manifest.dsh.package) } })
  const extensionStates = new Map<string, ExtensionLifecycle>(), extensionGrants = new Map<string, ExtensionRuntimeBinding>()
  const extensionExpiries = new Map<string, () => void>()
  const services = new Map<string, { transport: ReturnType<typeof startExtensionService>; description?: Extract<ExtensionServiceReply, { kind: 'description' }>['description'] }>()
  const serviceFailures = new Map<string, import('../../shared/extension-contract').ExtensionError>()
  const serviceState = (state: ExtensionLifecycle): ExtensionLifecycle => {
    const error = serviceFailures.get(state.instance.instanceId)
    return error ? { ...state, phase: 'failed', admitsCalls: false, enabledIntent: true, error } : state
  }
  const withdrawExtensionGrant = (id: string) => { extensionGrants.delete(id); extensionExpiries.get(id)?.(); extensionExpiries.delete(id); services.get(id)?.transport.stop(); services.delete(id) }
  const quarantine = (binding: ExtensionRuntimeBinding, error: 'timeout' | 'unavailable') => {
    try { quarantineV2Instance(options.dataDir, binding.instance, error) }
    catch { console.error('EXTENSION_QUARANTINE_FAILED') }
  }
  mkdirSync(options.workspace, { recursive: true })
  const env: Record<string, string> = {}
  if (options.bindSyntheticDialogue) {
    if (options.tools.length || options.routes?.chat.model !== 'lca-authority-scripted' ||
      options.extensionOwner || boot.bindings.length || boot.packages.length) throw new Error('INVALID_DIALOGUE_HOST')
    env.LCA_SYNTHETIC_DIALOGUE = '1'
  }
  for (const key of INHERITED) if (process.env[key]) env[key] = process.env[key]!
  // DSH's native runtime hooks accept exact Electron builds only; LCA pins 44.7.0 to match. A system
  // Node can still host DSH for diagnosis (LCA_DSH_NODE).
  const runtime = process.env.LCA_DSH_NODE || process.execPath
  Object.assign(env, { DSH_HOME: home, DSH_TELEMETRY_DISABLED: '1', LCA_GUARDED_ROOTS: options.guardedRoots.join(';'), LCA_PNPM_CLI: join(options.dshRoot, 'node_modules', 'pnpm', 'bin', 'pnpm.cjs'), ...options.routes?.env,
    ELECTRON_RUN_AS_NODE: '1' })
  const child = spawn(runtime, [cli, '--profile', 'lca'], { cwd: options.workspace, env, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe', 'ipc'] })
  // Never echo the child's stderr: provider errors can quote request details.
  child.stderr?.resume()
  const waiting = new Map<string, { done(value: Record<string, unknown>): void; fail(error: Error): void }>()
  const identities = createDshIdentities()
  const revisions = new Map<string, number>(), inactive = new Set<string>()
  const invalidate = (root: string) => { revisions.set(root, (revisions.get(root) ?? 0) + 1); inactive.add(root); cancelApprovals(root) }
  // Her questions waiting on your answer: DSH may withdraw one (her turn stopped) before you answer.
  const asking = new Map<string, AbortController>()
  const approving = new Map<string, { root: string; abort: AbortController }>()
  const cancelApprovals = (root?: string) => {
    for (const [id, entry] of approving) if (!root || entry.root === root) { entry.abort.abort(); approving.delete(id) }
  }
  let ready!: () => void
  let failed!: (error: Error) => void
  const started = new Promise<void>((resolve, reject) => { ready = resolve; failed = reject })
  const stopStartup = options.clock.after(30_000, () => {
    for (const binding of boot.bindings) quarantine(binding, 'timeout')
    failed(new Error('DSH_STARTUP_TIMEOUT')); child.kill()
  })
  // A caller may close the host before awaiting its startup.
  void started.catch(() => {})
  let closed = false; let disconnected = false; let hasExited = false
  const unavailable = () => {
    const first = !disconnected
    disconnected = true
    identities.clear()
    for (const service of services.values()) service.transport.stop()
    services.clear(); extensionGrants.clear()
    for (const stop of extensionExpiries.values()) stop()
    extensionExpiries.clear()
    const error = new Error('DSH_HOST_EXITED')
    stopStartup()
    failed(error)
    for (const entry of waiting.values()) entry.fail(error)
    waiting.clear()
    for (const abort of asking.values()) abort.abort()
    asking.clear()
    cancelApprovals()
    if (first && !closed) { try { options.onEvent({ t: 'host-unavailable' }) } catch { /* main may already be closing */ } }
  }
  const exited = new Promise<number | null>((resolve) => {
    const finish = (code: number | null) => { hasExited = true; unavailable(); resolve(code) }
    child.once('exit', finish)
    // Windows can fail CreateProcess and leave a broken pipe without emitting
    // close. An absent pid proves no child started; a live IPC error does not.
    child.on('error', () => { unavailable(); if (child.pid === undefined) finish(null) })
    child.once('close', finish)
  })
  // ENOTCONN after a failed spawn must not become an uncaught Electron modal.
  // Discard the vendor-capable stderr contents; report only host unavailability.
  child.stderr?.on('error', unavailable)
  child.once('disconnect', unavailable)
  // connected can change between the check and send. The callback consumes asynchronous IPC errors too;
  // without it Node emits an unhandled 'error', which becomes a modal dialog in Electron's main process.
  const send = (command: Record<string, unknown>) => {
    if (closed || disconnected || !child.connected) { unavailable(); return false }
    try { child.send(command, (error) => { if (error) unavailable() }); return true }
    catch { unavailable(); return false }
  }
  // A handler that throws (the journal already closed while the app quits, a full disk) is logged, never an uncaught
  // exception: in Electron's main process that is a modal error dialog that also keeps the app from exiting.
  child.on('message', (raw) => { try { handle(raw as DshEvent) } catch { console.error('DSH_EVENT_NOT_HANDLED') } })
  const handle = (message: DshEvent) => {
    if (closed || disconnected) return
    if (message.t === 'extension-lifecycle') {
      const parsed = z.array(extensionLifecycleSchema).max(128).safeParse(message.states)
      if (!parsed.success) return
      for (const state of parsed.data) {
        const binding = boot.bindings.find((item) => item.instance.instanceId === state.instance.instanceId)
        if (!binding || binding.instance.pluginId !== state.instance.pluginId || binding.instance.generation !== state.instance.generation) continue
        const before = extensionStates.get(state.instance.instanceId)
        if (before && state.revision < before.revision) continue
        extensionStates.set(state.instance.instanceId, serviceState(state))
        if (state.stop !== 'not-requested' || ['inactive', 'failed'].includes(state.phase)) withdrawExtensionGrant(state.instance.instanceId)
      }
      options.onExtensionChanged?.(structuredClone([...extensionStates.values()])); return
    }
    if (message.t === 'extension-port-call') {
      const parsed = extensionPortRequestSchema.safeParse(message.request)
      const answer = (value: ExtensionPortReply) => send({ t: 'extension-port-reply', id: message.id, value })
      if (!parsed.success) { answer({ ok: false, error: 'invalid' }); return }
      const input = parsed.data
      const current = () => {
        const binding = extensionGrants.get(input.instance.instanceId)
        return binding && binding.instance.generation === input.instance.generation && binding.instance.pluginId === input.instance.pluginId
          && binding.lease.bindingId === input.bindingId && binding.lease.id === input.capabilityLease && binding.lease.expiresAtMs > options.clock.nowMs()
          && extensionStates.get(input.instance.instanceId)?.admitsCalls ? binding : undefined
      }
      const binding = current()
      if (!binding) { answer({ ok: false, error: 'lease-revoked' }); return }
      const required: Record<ExtensionPortRequest['method'], ExtensionCapability> = { 'events.publish': 'events.publish', 'originals.offer': 'originals.provide', 'originals.retire': 'originals.provide', 'decisions.publish': 'decisions.publish', 'decisions.withdraw': 'decisions.publish', 'schedules.publish': 'schedules.publish', 'records.publish': 'records.publish', 'world.presence.publish': 'world.publish', 'world.event.publish': 'world.publish', 'world.keepsake.offer': 'world.publish', 'operations.get': 'service.read' }
      const portAllowed = input.method === 'operations.get'
        ? binding.lease.capabilities.includes('service.read') || binding.lease.capabilities.includes('commands.handle')
        : binding.lease.capabilities.includes(required[input.method])
      if (!portAllowed || !options.onExtensionCall) { answer({ ok: false, error: 'unsupported-capability' }); return }
      if (input.requestHash !== extensionDigest({ protocolVersion: 1, pluginId: input.instance.pluginId, bindingId: input.bindingId, method: input.method, conversation: input.conversation, payload: input.payload })) { answer({ ok: false, error: 'integrity-mismatch' }); return }
      void options.onExtensionCall(input, { lease: structuredClone(binding.lease), current: () => current() === binding }).then((value) => {
        if (!current()) { answer({ ok: false, error: 'stale-generation' }); return }
        const reply = extensionPortReplySchema.safeParse(value); answer(reply.success ? reply.data : { ok: false, error: 'invalid' })
      }, () => answer({ ok: false, error: current() ? 'internal' : 'stale-generation' }))
      return
    }
    if (message.t === 'service-port-call') {
      const parsed = extensionServiceRequestSchema.safeParse(message.request)
      const answer = (value: ExtensionServiceReply) => send({ t: 'service-port-reply', id: message.id, value })
      if (!parsed.success) { answer({ kind: 'error', error: 'invalid' }); return }
      const input = parsed.data, binding = extensionGrants.get(input.instance.instanceId), service = services.get(input.instance.instanceId)
      const current = () => !!binding && extensionGrants.get(input.instance.instanceId) === binding
        && binding.lease.id === input.capabilityLease && binding.lease.bindingId === input.bindingId && extensionDigest(binding.instance) === extensionDigest(input.instance)
        && binding.lease.expiresAtMs > options.clock.nowMs() && !!extensionStates.get(input.instance.instanceId)?.admitsCalls && !!service?.transport.alive()
      if (!current()) { answer({ kind: 'error', error: 'lease-revoked' }); return }
      if (input.requestHash !== extensionDigest({ protocolVersion: 1, pluginId: input.instance.pluginId, bindingId: input.bindingId, method: input.method, conversation: null, payload: input.payload })) { answer({ kind: 'error', error: 'integrity-mismatch' }); return }
      const declared = input.method === 'service.call' ? binding!.manifest.service?.methods?.find(method => method.name === input.payload.name) : undefined
      if (!binding!.lease.capabilities.includes(input.method === 'service.describe' ? 'service.describe' : 'service.read')
        || input.method === 'service.call' && (!declared || declared.effect === 'proposal' && !binding!.manifest.service!.permissions.includes('write'))) { answer({ kind: 'error', error: 'unsupported-capability' }); return }
      if (input.method === 'service.describe') { answer(service!.description ? { kind: 'description', description: service!.description } : { kind: 'error', error: 'unavailable' }); return }
      void service!.transport.call(input.payload.name, input.payload.input, input.operationId, options.serviceConversation?.() ?? null, options.serviceInputs?.(input.bindingId) ?? []).then(value => {
        if (!current()) { answer({ kind: 'error', error: 'stale-generation' }); return }
        const reply = extensionServiceReplySchema.safeParse(value); answer(reply.success ? reply.data : { kind: 'error', error: 'invalid' })
      }, error => answer({ kind: 'error', error: error instanceof Error && EXTENSION_ERRORS.includes(error.message as typeof EXTENSION_ERRORS[number]) ? error.message as typeof EXTENSION_ERRORS[number] : 'unavailable' }))
      return
    }
    if (message.t === 'artifact-port-call') {
      const parsed = artifactPortRequestSchema.safeParse(message.request)
      const answer = (value: ArtifactPortReply) => send({ t: 'artifact-port-reply', id: message.id, value })
      if (!parsed.success) { answer({ ok: false, error: 'invalid' }); return }
      const input = parsed.data
      const current = () => {
        const binding = extensionGrants.get(input.instance.instanceId)
        return binding && binding.instance.generation === input.instance.generation && binding.instance.pluginId === input.instance.pluginId
          && binding.lease.bindingId === input.bindingId && binding.lease.id === input.capabilityLease && binding.lease.expiresAtMs > options.clock.nowMs()
          && extensionStates.get(input.instance.instanceId)?.admitsCalls ? binding : undefined
      }
      const binding = current(), required = input.method === 'artifacts.offer' ? 'artifacts.publish' : 'providers.register'
      if (!binding) { answer({ ok: false, error: 'lease-revoked' }); return }
      if (!binding.lease.capabilities.includes(required) || !options.onArtifactCall) { answer({ ok: false, error: 'unsupported-capability' }); return }
      if (input.requestHash !== extensionDigest({ protocolVersion: 1, pluginId: input.instance.pluginId, bindingId: input.bindingId, method: input.method, conversation: input.conversation, payload: input.payload })) { answer({ ok: false, error: 'integrity-mismatch' }); return }
      void options.onArtifactCall(input, { lease: structuredClone(binding.lease), current: () => current() === binding }).then(value => {
        if (!current()) { answer({ ok: false, error: 'stale-generation' }); return }
        const reply = artifactPortReplySchema.safeParse(value); answer(reply.success ? reply.data : { ok: false, error: 'invalid' })
      }, () => answer({ ok: false, error: current() ? 'internal' : 'stale-generation' }))
      return
    }
    if (message.t === 'family-policy') {
      const origin = identities.validate(message.origin)
      if (!origin || origin.parentSessionId !== null || !Number.isSafeInteger(message.revision) || Number(message.revision) < (revisions.get(origin.rootSessionId) ?? 0)) return
      if (Number(message.revision) !== revisions.get(origin.rootSessionId)) cancelApprovals(origin.rootSessionId)
      revisions.set(origin.rootSessionId, Number(message.revision))
      if (message.stopped === true) { inactive.add(origin.rootSessionId); cancelApprovals(origin.rootSessionId) } else if (message.stopped === false) inactive.delete(origin.rootSessionId)
      return
    }
    if (message.t === 'collaboration' || message.t === 'collaboration-reply') {
      if (!Array.isArray(message.origins) || message.origins.length > 512) return
      for (const input of message.origins) if (!identities.register(input)) return
      const parsed = collaborationViewSchema.safeParse(message.view)
      if (!parsed.success || parsed.data.runtimeId !== identities.runtimeId) return
      const view = parsed.data
      for (const member of view.members) {
        const known = identities.address(member.address.sessionId)
        if (!known || JSON.stringify(known) !== JSON.stringify(member.address) || known.projectId !== view.projectId) return
        identities.setRevision(known.sessionId, member.revision)
      }
      message = { t: message.t, sessionId: view.members.find((member) => member.mode === 'root')?.address.sessionId, ref: message.ref, view }
    }
    if (message.t === 'member') {
      const origin = identities.register(message.origin)
      if (origin) options.onEvent({ ...message, origin })
      return
    }
    // Requests from an old process, an unregistered member or a different project never reach
    // the ledger/tools/approval UI. Validate again when asynchronous answers are returned.
    const scoped = ['admit', 'lca-call', 'approval', 'question', 'state-request'].includes(message.t)
    const origin = scoped ? identities.validate(message.origin) : null
    const revision = origin ? revisions.get(origin.rootSessionId) : undefined
    const current = () => !!origin && !!identities.validate(origin) && !inactive.has(origin.rootSessionId) && revisions.get(origin.rootSessionId) === revision && !closed && !disconnected
    if (scoped && (!origin || origin.rootSessionId !== message.sessionId || inactive.has(origin.rootSessionId))) {
      if (message.t === 'admit') send({ t: 'admit-answer', id: message.id, ok: false })
      if (message.t === 'approval') send({ t: 'approval-answer', id: message.id, outcome: 'rejected' })
      if (message.t === 'lca-call') send({ t: 'lca-result', id: message.id, ok: false, error: 'DSH_ORIGIN_UNAVAILABLE' })
      if (message.t === 'question') send({ t: 'question-answer', id: message.id, error: 'This session is no longer available.' })
      if (message.t === 'state-request') send({ t: 'state-answer', id: message.id, ok: false })
      return
    }
    if (message.t === 'hello') send({ t: 'init', persona: options.persona, suffix: options.suffix ?? '', tools: options.tools })
    else if (message.t === 'init-ok') { stopStartup(); void bootExtensions().then(ready, (error) => { failed(error); child.kill() }) }
    else if (message.t === 'state-request') {
      let ok = false
      try { ok = current() && origin?.parentSessionId === null && (options.onState?.({ sessionId: String(message.sessionId), state: message.state }) ?? false) } catch { /* rejected */ }
      send({ t: 'state-answer', id: message.id, ok: ok && current() })
    }
    else if (message.t === 'admit') {
      let ok: boolean
      try { ok = options.onAdmit?.({ sessionId: String(message.sessionId), bucket: message.bucket === 'autonomous' ? 'autonomous' : 'work', role: message.role === 'work' ? 'work' : 'chat', units: Math.max(1, Math.min(20_000_000, Math.round(Number(message.units) || 16_000))) }) ?? true } catch { ok = false }
      send({ t: 'admit-answer', id: message.id, ok })
    }
    else if (message.t === 'lca-call') void options.onCall(String(message.name), message.args, String(message.sessionId), String(message.callId))
      .then((result) => { if (current()) send({ t: 'lca-result', id: message.id, ok: true, value: result.value, source: result.source }) }, (error: unknown) => { if (current()) send({ t: 'lca-result', id: message.id, ok: false, error: error instanceof Error ? error.message : 'LCA_TOOL_FAILED' }) })
    else if (message.t === 'approval') {
      const id = String(message.id)
      if (message.approvalId !== id || typeof message.activationId !== 'string' || !message.activationId || message.policyRevision !== revisions.get(origin!.rootSessionId) || approving.has(id)) {
        send({ t: 'approval-answer', id, outcome: 'rejected' }); return
      }
      const abort = new AbortController(); approving.set(id, { root: String(message.sessionId), abort })
      void options.onApproval({ approvalId: id, activationId: message.activationId, policyRevision: Number(message.policyRevision), signal: abort.signal,
      sessionId: String(message.sessionId), origin: origin!, toolName: String(message.toolName), callId: (message.callId as string | null) ?? null, reason: (message.reason as string | null) ?? null,
      kind: message.kind === 'risky' || message.kind === 'degraded' || message.kind === 'trust' ? message.kind : 'escalation', command: (message.command as string | null) ?? null, subject: typeof message.subject === 'string' ? message.subject : null,
      degraded: Array.isArray(message.degraded) ? dshSources(message.degraded) : null })
      .catch(() => 'rejected' as const).then((outcome) => { if (approving.delete(id) && !abort.signal.aborted && current()) send({ t: 'approval-answer', id, outcome }) })
    }
    else if (message.t === 'approval-cancel') { approving.get(String(message.id))?.abort.abort(); approving.delete(String(message.id)) }
    else if (message.t === 'question') {
      const abort = new AbortController(); asking.set(String(message.id), abort)
      const answered = options.onQuestion?.({ sessionId: String(message.sessionId), callId: typeof message.callId === 'string' ? message.callId : null, questions: message.questions, signal: abort.signal })
        ?? Promise.resolve({ error: 'questions are not available here' })
      void answered.catch(() => ({ error: 'the question could not be shown' })).then((result) => { if (asking.delete(String(message.id)) && current()) send({ t: 'question-answer', id: message.id, ...result }) })
    }
    else if (message.t === 'question-cancel') { asking.get(String(message.id))?.abort(); asking.delete(String(message.id)) }
    else if ((message.t === 'session' || message.t === 'recontinue-plan' || message.t === 'released' || message.t === 'delivered' || message.t === 'described' || message.t === 'probed' || message.t === 'spoken' || message.t === 'compacted' || message.t === 'extensions' || message.t === 'collaboration-reply' || message.t === 'member-steps-reply' || message.t === 'error') && typeof message.ref === 'string' && waiting.has(message.ref)) {
      const entry = waiting.get(message.ref)!; waiting.delete(message.ref)
      if (message.t === 'error') entry.fail(new Error(String(message.message))); else entry.done(message)
    }
    // On-demand details have no event/journal/snapshot consumer.
    if (message.t !== 'member-steps-reply' && message.t !== 'extensions' && message.t !== 'spoken') options.onEvent(message)
  }
  const request = (command: Record<string, unknown>, timeoutMs?: number) => new Promise<Record<string, unknown>>((done, fail) => {
    const ref = randomUUID()
    const stop = timeoutMs === undefined ? () => {} : options.clock.after(timeoutMs, () => { waiting.delete(ref); fail(new Error('DSH_REQUEST_TIMEOUT')) })
    waiting.set(ref, { done: (value) => { stop(); done(value) }, fail: (error) => { stop(); fail(error) } }); send({ ...command, ref })
  })
  const bootExtensions = async () => {
    const deadline = options.clock.nowMs() + 10_000, succeeded = new Set<string>()
    for (const initial of boot.bindings) {
      if (initial.manifest.dependencies.some((dependency) => !succeeded.has(dependency.id)) || options.clock.nowMs() >= deadline || closed || disconnected) continue
      try {
        if (initial.manifest.service?.protocol === 'stdio-v1') {
          const id = initial.instance.instanceId
          const transport = startExtensionService({ dataDir: options.dataDir, clock: options.clock, binding: initial,
            launch: readServiceLaunch(options.dataDir, initial.manifest, initial.config[initial.manifest.service.connectionKey]),
            fault: error => {
              const active = extensionGrants.has(id)
              const affected = [initial, ...dependentInstancesForFault(extensionGrants, initial.manifest.id)]
              if (!active) { withdrawExtensionGrant(id); return }
              quarantine(initial, 'unavailable')
              for (const binding of affected) {
                const instanceId = binding.instance.instanceId
                const reason = binding === initial ? error : 'unavailable'
                succeeded.delete(binding.manifest.id)
                withdrawExtensionGrant(instanceId)
                serviceFailures.set(instanceId, reason)
                const state = extensionStates.get(instanceId)
                if (state) extensionStates.set(instanceId, { ...state, revision: state.revision + 1, admitsCalls: false, phase: 'failed', error: reason })
                void request({ t: 'extensions', input: { action: 'bridge', input: { action: 'revoke', instance: binding.instance, reason: 'disconnect' } } }, 6000).catch(() => child.kill())
              }
              options.onExtensionChanged?.(structuredClone([...extensionStates.values()]))
            } })
          const service: { transport: typeof transport; description?: Extract<ExtensionServiceReply, { kind: 'description' }>['description'] } = { transport }
          services.set(id, service); service.description = await transport.open()
        }
        const prepared = await request({ t: 'extensions', input: { action: 'bridge', input: { action: 'prepare', binding: initial } } }, Math.min(5000, deadline - options.clock.nowMs()))
        const result = extensionRuntimeReplySchema.parse((prepared.value as DshExtensionReply).bridge)
        if (initial.manifest.dependencies.some(dep => !succeeded.has(dep.id)) || result.error || !result.handshake) throw new Error('EXTENSION_PREPARE_FAILED')
        const supported = initial.manifest.capabilities.required.concat(initial.manifest.capabilities.optional).filter((capability) => IMPLEMENTED_EXTENSION_CAPABILITIES.includes(capability) && result.handshake!.supportedCapabilities.includes(capability))
        const binding: ExtensionRuntimeBinding = { ...initial, lease: { ...initial.lease, id: randomUUID(), phase: 'active', capabilities: supported,
          authorities: supported.includes('events.publish') ? ['external-observation'] : [] } }
        // The active state event still gates admission while Cordis publishes contributions.
        extensionGrants.set(binding.instance.instanceId, binding)
        const activated = await request({ t: 'extensions', input: { action: 'bridge', input: { action: 'activate', binding } } }, Math.max(1, Math.min(5000, deadline - options.clock.nowMs())))
        const settled = extensionRuntimeReplySchema.parse((activated.value as DshExtensionReply).bridge)
        if (!extensionGrants.has(binding.instance.instanceId) || settled.error || !settled.states.some((state) => state.instance.instanceId === binding.instance.instanceId && state.phase === 'active')) throw new Error('EXTENSION_ACTIVATE_FAILED')
        extensionGrants.set(binding.instance.instanceId, binding); succeeded.add(binding.manifest.id)
        for (const state of settled.states) {
          const matched = boot.bindings.find((item) => item.instance.instanceId === state.instance.instanceId)
          if (!matched || matched.instance.pluginId !== state.instance.pluginId || matched.instance.generation !== state.instance.generation) continue
          const before = extensionStates.get(state.instance.instanceId)
          if (!before || state.revision >= before.revision) extensionStates.set(state.instance.instanceId, serviceState(state))
        }
        options.onExtensionChanged?.(structuredClone([...extensionStates.values()]))
        options.onExtensionActivated?.(binding, {
          lease: structuredClone(binding.lease),
          current: () => {
            const live = extensionGrants.get(binding.instance.instanceId)
            return live === binding && live.lease.expiresAtMs > options.clock.nowMs() && !!extensionStates.get(binding.instance.instanceId)?.admitsCalls
          },
        })
        extensionExpiries.set(binding.instance.instanceId, options.clock.after(Math.max(0, binding.lease.expiresAtMs - options.clock.nowMs()), () => {
          withdrawExtensionGrant(binding.instance.instanceId)
          void request({ t: 'extensions', input: { action: 'bridge', input: { action: 'revoke', instance: binding.instance, reason: 'disconnect' } } }, 6000).then((answer) => {
            const result = extensionRuntimeReplySchema.parse((answer.value as DshExtensionReply).bridge)
            if (!result.states.some((state) => state.instance.instanceId === binding.instance.instanceId && state.stop === 'disposed')) throw new Error('EXTENSION_STOP_UNCONFIRMED')
          }).catch(() => { quarantine(binding, 'timeout'); child.kill() })
        }))
      } catch {
        withdrawExtensionGrant(initial.instance.instanceId)
        quarantine(initial, 'unavailable')
        // A timed-out activation may still be running. Revoke once; an unconfirmed stop requires
        // recycling this shared process, never a blind activation retry or a false ready state.
        try {
          const revoked = await request({ t: 'extensions', input: { action: 'bridge', input: { action: 'revoke', instance: initial.instance, reason: 'disconnect' } } }, 6000)
          const stopped = extensionRuntimeReplySchema.parse((revoked.value as DshExtensionReply).bridge)
          const state = stopped.states.find((item) => item.instance.instanceId === initial.instance.instanceId)
          if (state && (state.stop !== 'disposed' || Object.values(state.resources).some((count) => count > 0))) throw new Error('EXTENSION_STOP_UNCONFIRMED')
        } catch (error) { quarantine(initial, 'timeout'); throw error }
      }
    }
  }
  let closing: Promise<number | null> | undefined
  options.bindSyntheticDialogue?.(async (line, signal) => {
    await started
    signal.throwIfAborted()
    const id = randomUUID()
    const abort = () => send({ t: 'speaker-stop', id })
    signal.addEventListener('abort', abort, { once: true })
    try {
      const answer = await request({ t: 'speaker', id, line }, 30_000)
      signal.throwIfAborted()
      if (answer.t !== 'spoken' || answer.id !== id || answer.failed) throw new Error('DSH_DIALOGUE_UNKNOWN')
      return typeof answer.text === 'string' && answer.text.length <= 800 ? answer.text : null
    } catch (error) { abort(); throw error }
    finally { signal.removeEventListener('abort', abort) }
  })
  return {
    started,
    available: () => !closed && !disconnected,
    recontinuePlan: async (sessionId: string, target: RecontinueFork['target']): Promise<RecontinuePlan> => {
      const root = identities.address(sessionId)
      if (!root || root.parentSessionId !== null) throw new Error('DSH_ORIGIN_UNAVAILABLE')
      const answer = await request({ t: 'recontinue-plan', sessionId, target }, 15_000)
      if (answer.sessionId !== sessionId) throw new Error('DSH_IDENTITY_CONFLICT')
      return z.object({ messageSeq: z.number().int().nonnegative(), boundary: z.number().int().nonnegative().nullable(),
        prefixDigest: z.string().regex(/^[a-f0-9]{64}$/), messageDigest: z.string().regex(/^[a-f0-9]{64}$/) }).parse(answer.plan)
    },
    compact: async (rootSessionId: string, operationId: string): Promise<{ rootSessionId: string; outcome: RootCompactionOutcome }> => {
      await started
      const root = identities.address(rootSessionId)
      if (!root || root.parentSessionId !== null) throw new Error('DSH_ORIGIN_UNAVAILABLE')
      try {
        const answer = await request({ t: 'compact', sessionId: rootSessionId, operationId }, 60_000)
        if (answer.rootSessionId !== rootSessionId) throw new Error('DSH_IDENTITY_CONFLICT')
        return { rootSessionId, outcome: z.enum(['compacted', 'no_range', 'busy', 'failed']).parse(answer.outcome) }
      } catch (error) { send({ t: 'compact-cancel', sessionId: rootSessionId }); throw error }
    },
    memberSteps: async (target: AgentTarget) => {
      await started
      const root = identities.address(target.address.rootSessionId)
      if (!root || root.parentSessionId !== null || target.address.sessionId === root.sessionId || !identities.acceptsTarget(target, root.projectId)) throw new Error('LCA_STALE_MEMBER')
      const answer = await request({ t: 'member-steps', input: { rootSessionId: root.sessionId, sessionId: target.address.sessionId } }, 10_000)
      if (!identities.acceptsTarget(target, root.projectId)) throw new Error('LCA_STALE_MEMBER')
      return memberStepsSchema.parse(answer.value)
    },
    collaboration: async (input: DshCollaborationRequest): Promise<DshCollaborationReply> => {
      await started
      const root = identities.address(input.rootSessionId)
      if (!root || root.parentSessionId !== null) throw new Error('DSH_ORIGIN_UNAVAILABLE')
      if (input.command.type !== 'agent.refresh' && (input.command.target.address.rootSessionId !== input.rootSessionId || (['agent.stop-family', 'team.task.update'].includes(input.command.type)
        ? JSON.stringify(input.command.target.address) !== JSON.stringify(root)
        : !identities.acceptsTarget(input.command.target, root.projectId)))) throw new Error('LCA_STALE_MEMBER')
      const answer = await request({ t: 'collaboration', input }, 30_000)
      return { view: collaborationViewSchema.parse(answer.view) }
    },
    extensions: async (input: DshExtensionRequest): Promise<DshExtensionReply> => {
      if (input.action === 'bridge' && input.input.action === 'revoke') {
        const identity = input.input.instance, current = extensionGrants.get(identity.instanceId)
        if (current && current.instance.generation === identity.generation && current.instance.pluginId === identity.pluginId) withdrawExtensionGrant(identity.instanceId)
      }
      await started
      if (input.action === 'bridge') {
        const control = extensionRuntimeControlSchema.parse(input.input)
        // Only the main boot handshake mints prepare/active grants. Ordinary management can observe/revoke/use them.
        if (control.action === 'prepare' || control.action === 'activate') return { items: [], bridge: { states: [...extensionStates.values()], handshake: null, reply: null, error: 'permission-denied' } }
        if (control.action === 'artifact-request') {
          const input = control.request, grant = extensionGrants.get(input.instance.instanceId)
          const reject = (error: import('../../shared/extension-contract').ExtensionError): DshExtensionReply => ({ items: [], bridge: { states: [...extensionStates.values()], handshake: null, reply: null, artifactReply: null, error } })
          if (!grant || grant.lease.id !== input.capabilityLease || grant.lease.bindingId !== input.bindingId || extensionDigest(grant.instance) !== extensionDigest(input.instance)
            || grant.lease.expiresAtMs <= options.clock.nowMs() || !extensionStates.get(input.instance.instanceId)?.admitsCalls) return reject('lease-revoked')
          if (!grant.lease.capabilities.includes(input.method === 'artifacts.read' ? 'artifacts.publish' : 'providers.register')) return reject('unsupported-capability')
          let payload: unknown = input.payload
          if (input.method === 'artifacts.read') {
            if (extensionDigest(input.payload.grant.scope) !== extensionDigest(grant.lease.scope)) return reject('scope-mismatch')
          } else if (input.method === 'provider.start') {
            const { requestHash: _hash, ...task } = input.payload.request; void _hash
            const { inputGrantId: _inputGrant, ...semanticInput } = input.payload.input; void _inputGrant
            if (!matchesArtifactTaskScope(task.scope, grant.lease.scope) || extensionDigest(semanticInput) !== task.inputHash) return reject('integrity-mismatch')
            payload = task
          }
          if (input.requestHash !== extensionDigest({ protocolVersion: 1, pluginId: input.instance.pluginId, bindingId: input.bindingId, method: input.method, conversation: input.conversation, payload })) return reject('integrity-mismatch')
          const service = services.get(input.instance.instanceId)
          if (grant.manifest.service?.protocol === 'stdio-v1') {
            if (!service) return reject('unavailable')
            let answer: Awaited<ReturnType<typeof service.transport.host>>
            try { answer = await service.transport.host({ kind: 'artifact', request: input }) }
            catch (error) {
              if (!(error instanceof ServiceNotDispatched)) throw error // Dispatched/unknown outcomes stay uncertain.
              if (input.method !== 'provider.start') return reject(error.code)
              const task = input.payload.request
              return { items: [], bridge: { states: [...extensionStates.values()], handshake: null, reply: null, error: null,
                artifactReply: { kind: 'provider', result: { kind: 'failed', effect: 'none', error: error.code,
                  task: { taskId: task.id, generationId: task.generationId, operationId: task.operationId, requestHash: task.requestHash, upstreamTaskId: null } } } } }
            }
            if (extensionGrants.get(input.instance.instanceId) !== grant || !extensionStates.get(input.instance.instanceId)?.admitsCalls || answer.kind !== 'artifact') return reject('lease-revoked')
            return { items: [], bridge: { states: [...extensionStates.values()], handshake: null, reply: null, artifactReply: answer.reply, error: null } }
          }
          const answer = await request({ t: 'extensions', input: { action: 'bridge', input: control } }, 10000)
          if (extensionGrants.get(input.instance.instanceId) !== grant || !extensionStates.get(input.instance.instanceId)?.admitsCalls || grant.lease.expiresAtMs <= options.clock.nowMs()) return reject('lease-revoked')
          const bridge = extensionRuntimeReplySchema.parse((answer.value as DshExtensionReply).bridge)
          if (bridge.reply !== null) return reject('invalid')
          return { items: [], bridge }
        }
        if (control.action === 'request') {
          const grant = extensionGrants.get(control.request.instance.instanceId)
          if (!grant || grant.lease.id !== control.request.capabilityLease || grant.instance.generation !== control.request.instance.generation
            || grant.instance.pluginId !== control.request.instance.pluginId || grant.lease.bindingId !== control.request.bindingId || grant.lease.expiresAtMs <= options.clock.nowMs()
            || !extensionStates.get(grant.instance.instanceId)?.admitsCalls) return { items: [], bridge: { states: [...extensionStates.values()], handshake: null, reply: null, error: 'lease-revoked' } }
          const input = control.request
          const allowed = input.method === 'originals.read'
            ? grant.lease.capabilities.includes('originals.provide')
            : input.method === 'decisions.resolve'
            ? grant.lease.capabilities.includes('decisions.resolve')
            : input.method === 'commands.invoke'
            ? grant.lease.capabilities.includes('commands.handle')
            : grant.lease.capabilities.includes('service.read') || grant.lease.capabilities.includes('commands.handle')
          if (!allowed) return { items: [], bridge: { states: [...extensionStates.values()], handshake: null, reply: null, error: 'unsupported-capability' } }
          let payload: unknown = input.payload
          if (input.method === 'originals.read') {
            const original = input.payload.grant
            if (extensionDigest(original.scope) !== extensionDigest(grant.lease.scope)) return { items: [], bridge: { states: [...extensionStates.values()], handshake: null, reply: null, error: 'permission-denied' } }
            payload = { source: original.original.source, purpose: original.purpose, route: original.route, start: input.payload.start, maxChars: original.maxChars }
          } else if (input.method === 'decisions.resolve') {
            const { optionsHash, ...decision } = input.payload.decision
            if (extensionDigest(decision) !== optionsHash) return { items: [], bridge: { states: [...extensionStates.values()], handshake: null, reply: null, error: 'integrity-mismatch' } }
            payload = { decision, optionKey: input.payload.proof.optionKey }
          } else if (input.method === 'commands.invoke') {
            const { proof, ...commandPayload } = input.payload
            if (proof && (proof.operationId !== input.operationId || proof.requestHash !== input.requestHash)) {
              return { items: [], bridge: { states: [...extensionStates.values()], handshake: null, reply: null, error: 'integrity-mismatch' } }
            }
            payload = { ...commandPayload, ...(proof ? { optionKey: proof.optionKey } : {}) }
          }
          const digest = extensionDigest({ protocolVersion: 1, pluginId: input.instance.pluginId, bindingId: input.bindingId, method: input.method, conversation: input.conversation,
            payload })
          // Original/choice expiry uses the application Clock in the owning ports service, not this process watchdog clock.
          if (digest !== input.requestHash) return { items: [], bridge: { states: [...extensionStates.values()], handshake: null, reply: null, error: 'permission-denied' } }
          const service = services.get(input.instance.instanceId)
          if (grant.manifest.service?.protocol === 'stdio-v1' && input.method !== 'commands.invoke') {
            let answer: Awaited<ReturnType<NonNullable<typeof service>['transport']['host']>> | undefined
            try { answer = await service?.transport.host({ kind: 'port', request: input }) }
            catch (error) {
              if (!(error instanceof ServiceNotDispatched)) throw error
              return { items: [], bridge: { states: [...extensionStates.values()], handshake: null, error: null,
                reply: input.method === 'decisions.resolve' ? { kind: 'operation', operation: { operationId: input.operationId,
                  requestHash: input.requestHash, bindingId: input.bindingId, outcome: 'rejected', effect: 'none', error: error.code,
                  atMs: input.payload.proof.chosenAtMs, externalReceiptId: null, versions: [] } } : { kind: 'error', error: error.code } } }
            }
            if (extensionGrants.get(input.instance.instanceId) !== grant || !extensionStates.get(input.instance.instanceId)?.admitsCalls || answer?.kind !== 'port') return { items: [], bridge: { states: [...extensionStates.values()], handshake: null, reply: null, error: 'lease-revoked' } }
            const fallthroughToAdapter = input.method === 'operations.reconcile'
              && grant.lease.capabilities.includes('commands.handle')
              && answer.reply.kind === 'error'
              && answer.reply.error === 'not-found'
            if (!fallthroughToAdapter) {
              return { items: [], bridge: { states: [...extensionStates.values()], handshake: null, reply: answer.reply, error: null } }
            }
          }
          const answer = await request({ t: 'extensions', input: { action: 'bridge', input: control } }, 10_000)
          if (extensionGrants.get(grant.instance.instanceId) !== grant || !extensionStates.get(grant.instance.instanceId)?.admitsCalls || grant.lease.expiresAtMs <= options.clock.nowMs()) return { items: [], bridge: { states: [...extensionStates.values()], handshake: null, reply: null, error: 'lease-revoked' } }
          const bridge = extensionRuntimeReplySchema.parse((answer.value as DshExtensionReply).bridge)
          if (bridge.artifactReply != null) return { items: [], bridge: { states: [...extensionStates.values()], handshake: null, reply: null, error: 'invalid' } }
          return { items: [], bridge }
        }
      }
      const answer = await request({ t: 'extensions', input }, input.action === 'bridge' ? 10_000 : ['list', 'skills', 'skill-inspect', 'cancel', 'reconcile'].includes(input.action) ? 30_000 : 660_000)
      const value = answer.value as unknown as DshExtensionReply
      if (input.action === 'disable' && value.operation?.outcome === 'succeeded') {
        const binding = boot.bindings.find(binding => binding.manifest.dsh.package === input.target)
        if (binding && serviceFailures.delete(binding.instance.instanceId)) {
          const state = extensionStates.get(binding.instance.instanceId)
          if (state) extensionStates.set(binding.instance.instanceId, { ...state, revision: state.revision + 1, enabledIntent: false,
            phase: state.stop === 'disposed' ? 'inactive' : 'stopping', admitsCalls: false, error: null })
          options.onExtensionChanged?.(structuredClone([...extensionStates.values()]))
        }
      }
      if (value.bridge) { value.bridge = extensionRuntimeReplySchema.parse(value.bridge); value.bridge.states = value.bridge.states.map(serviceState) }
      return value
    },
    /** `degraded`: the resumed session still holds third-party content LCA could not retire before a restart. */
    /** `persona` / `suffix`: her current card and profile (names change in onboarding after DSH starts). */
    open: async (cwd: string, sessionId?: string, trusted = false, degraded: readonly DshSource[] = [], persona?: { persona: string; suffix: string; policy?: DshRootPolicy; allowedTools?: readonly string[]; fork?: RecontinueFork; required?: boolean }) => {
      await started
      const id = sessionId ?? `session-${randomUUID()}`
      cancelApprovals(id)
      const binding = identities.reserveRoot(id, cwd)
      revisions.set(id, 0); inactive.delete(id)
      try {
        const answer = await request({ t: 'open', cwd, trusted, degraded, sessionId: id, resume: !!sessionId, binding, ...(persona ?? {}) }, 30_000)
        if (answer.sessionId !== id) throw new Error('DSH_IDENTITY_CONFLICT')
        if (answer.preset !== (trusted ? 'lca-trusted' : 'workspace-write')) {
          invalidate(id)
          send({ t: 'cancel', sessionId: id })
          throw new Error('DSH_PERMISSION_POLICY_MISMATCH')
        }
        return id
      } catch (error) { identities.forgetRoot(id); throw error }
    },
    /** Disposal acknowledges that this root and its family stopped. Other roots keep running. */
    release: async (sessionId: string) => {
      invalidate(sessionId)
      const result = await request({ t: 'release', sessionId }, 15_000)
      if (result.sessionId !== sessionId) throw new Error('DSH_IDENTITY_CONFLICT')
      identities.forgetRoot(sessionId); revisions.delete(sessionId); inactive.delete(sessionId)
    },
    /** Switch a live session to the `lca-trusted` preset after the user granted its project. */
    trust: (sessionId: string) => send({ t: 'trust', sessionId }),
    /** Back to the default sandbox preset after the user withdrew trust. */
    untrust: (sessionId: string) => { invalidate(sessionId); return send({ t: 'untrust', sessionId }) },
    /** `reference`: LCA's memory references, sent as their own block before your text. */
    /** `degrade`: the reference carries third-party originals that cannot be retired; the session stays degraded. */
    send: (sessionId: string, text: string, mode: 'followup' | 'steer' | 'inject' = 'followup', reference: string | null = null, origin: 'user' | 'event' = 'user', degrade: readonly DshSource[] = [], state?: DshConversationState, eventId?: string, workRevision?: number, eventIds?: readonly string[]) => {
      if (mode === 'followup' || inactive.has(sessionId)) invalidate(sessionId)
      inactive.delete(sessionId)
      return send({ t: 'send', sessionId, text, mode, origin, ...(reference ? { reference } : {}), ...(degrade.length ? { degrade } : {}), ...(state ? { state } : {}), ...(eventId ? { eventId } : {}), ...(workRevision ? { workRevision } : {}), ...(eventIds?.length ? { eventIds } : {}) })
    },
    state: (sessionId: string, state: DshConversationState) => send({ t: 'state', sessionId, state }),
    workRevision: (sessionId: string, revision: number) => send({ t: 'work-revision', sessionId, revision }),
    deliverWork: async (sessionId: string, input: { text: string; eventId: string; revision: number; mode: 'followup' | 'steer'; reference: string | null; state: DshConversationState }) => {
      if (input.mode === 'followup' || inactive.has(sessionId)) invalidate(sessionId)
      inactive.delete(sessionId)
      const answer = await request({ t: 'send', sessionId, origin: 'user', ...input, workRevision: input.revision }, 15_000)
      if (answer.sessionId !== sessionId || answer.eventId !== input.eventId) throw new Error('DSH_DELIVERY_MISMATCH')
    },
    cancel: (sessionId: string) => { invalidate(sessionId); return send({ t: 'cancel', sessionId }) },
    /** Replace her LCA tools (a plugin was enabled or disabled); the next step sees the new list. */
    tools: (tools: readonly DshTool[], sessionId?: string) => send({ t: 'tools', tools, ...(sessionId ? { sessionId } : {}) }),
    /** Thinking levels DSH can send for each role's model; null where it cannot tell. */
    describe: async () => {
      await started
      const answer = await request({ t: 'describe' })
      const levels = (value: unknown) => Array.isArray(value) ? value.filter((level): level is string => typeof level === 'string') : null
      const schema = z.object({ contextWindow: z.number().int().positive().max(100_000_000).optional(), maxOutputTokens: z.number().int().positive().max(100_000_000).optional(),
        inputModalities: z.array(z.enum(['text', 'image'])).max(2).optional(), reasoningLevels: z.array(z.enum(CAPABILITY_LEVELS)).max(7).optional() })
      const metadata = answer.capabilities as Record<string, unknown> | undefined
      const capabilities: { chat?: ResolvedModelCapabilities; work?: ResolvedModelCapabilities } = {}
      for (const role of ['chat', 'work'] as const) { const parsed = schema.safeParse(metadata?.[role]); if (parsed.success) capabilities[role] = parsed.data }
      return { chat: levels(answer.chat), work: levels(answer.work), ...(Object.keys(capabilities).length ? { capabilities } : {}) }
    },
    /** One connection test through DSH's own adapter for the role's route. The bridge stops waiting after 30 s. */
    probe: async (role: 'chat' | 'work'): Promise<DshProbeResult> => {
      await started
      const answer = probedSchema.parse(await request({ t: 'probe', role }, 45_000))
      return { ok: answer.ok, durationMs: answer.durationMs, route: answer.route ?? { provider: '', model: '' }, ...(answer.failure ? { failure: answer.failure } : {}) }
    },
    /** New thinking levels from the settings; they apply from each session's next step. */
    efforts: (efforts: { chat?: string; work?: string }) => send({ t: 'efforts', efforts }),
    close: () => closing ??= (async () => {
      send({ t: 'shutdown' }); closed = true; unavailable()
      const stop = hasExited ? () => {} : options.clock.after(10_000, () => child.kill())
      try { return await exited } finally { stop() }
    })(),
  }
}
export type DshHost = ReturnType<typeof startDshHost>
