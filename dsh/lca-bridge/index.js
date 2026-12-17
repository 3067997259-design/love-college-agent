// lca-bridge: lets the LCA main process drive DSH agents over the Node IPC channel it opened.
// It contributes her persona per agent, exposes LCA's own tools, forwards session activity for the
// book UI, and sends every approval to LCA. Out-of-tree plugin: DSH imports resolve through the
// profile runtime, so it shares the installation's single Cordis instance.
import { randomUUID } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import { installModelSelection } from '@deepseek-ai/dsh-agent'
import { Service } from '@deepseek-ai/cordis'
import { buildForkSeed, SessionLogOffset } from '@deepseek-ai/dsh-session'
import { planRecontinue } from './recontinue.js'
import { contentReply } from './content.js'
import { SessionPersistenceNotFoundError } from '@deepseek-ai/dsh-session-persistence'
import { brandString } from '@deepseek-ai/dsh-brand'
import { ReasoningEffortId, createUserMessage } from '@deepseek-ai/dsh-llm'
import { DELEGATION, HANDOFF_FEEDBACK, TRUST_FEEDBACK, createLineage, gatedWhileDegraded, handoffOf, isRisky, parseRoutes, sameModel, sandboxDenied, sourceOf, subjectOf } from './policy.js'
import { createFamilySafety } from './family.js'
import { createExtensionAdapter } from './extensions.js'
import { createExtensionBridge } from './v2-service.js'
import { createInputGate } from './input-gate.js'
import { createSkillCatalog } from './skills.js'
import { createCollaboration } from './collaboration.js'
import { validState, stateReply, statePrompt, WORK_CONTINUATION } from './state.js'
import { captureWorkFile, commandObservation } from './work-evidence.js'

export const name = 'lca-bridge'
export const inject = ['agents', 'agentDefaultModel', 'sessions', 'systemPrompt', 'tools', 'approval', 'llm', 'sessionProjections', 'pluginManager', 'profileContext', 'skills', 'agentTeams', 'subagents', 'compaction', 'loader']

const CLIP = 4000
const SOURCES = new Set(['mail', 'document', 'web', 'mcp', 'plugin', 'member'])

export function apply(ctx) {
  if (typeof process.send !== 'function') throw new Error('lca-bridge needs the IPC channel of its LCA parent')
  const send = (message) => { if (process.connected) { try { process.send(message, () => {}) } catch { /* the parent disconnected */ } } }
  const extensions = createExtensionAdapter(ctx)
  const skills = createSkillCatalog(ctx)
  const lcaSources = new Map() // LCA tool name -> the third-party source its results carry (mail, documents, plugins)
  const live = new Map() // root session id -> { handle, cwd }
  const inputGate = createInputGate()
  const extensionCalls = new Map(), artifactCalls = new Map(), serviceCalls = new Map()
  const extensionBridge = createExtensionBridge(ctx, Service, {
    affectedSessions: () => live.size,
    changed: (states) => send({ t: 'extension-lifecycle', states }),
    serviceCall: (request) => new Promise(done => {
      if (serviceCalls.size >= 16) { done({ kind: 'error', error: 'busy' }); return }
      const id = randomUUID(), timer = setTimeout(() => { serviceCalls.delete(id); done({ kind: 'error', error: 'timeout' }) }, 9000)
      serviceCalls.set(id, value => { clearTimeout(timer); serviceCalls.delete(id); done(value) })
      send({ t: 'service-port-call', id, request })
    }),
    artifactCall: (request) => new Promise(done => {
      if (artifactCalls.size >= 16) { done({ ok: false, error: 'busy' }); return }
      const id = randomUUID(), timer = setTimeout(() => { artifactCalls.delete(id); done({ ok: false, error: 'timeout' }) }, 5000)
      artifactCalls.set(id, value => { clearTimeout(timer); artifactCalls.delete(id); done(value) })
      send({ t: 'artifact-port-call', id, request })
    }),
    call: (request) => new Promise((done) => {
      if (extensionCalls.size >= 128) { done({ ok: false, error: 'busy' }); return }
      const id = randomUUID()
      // IPC watchdog only; no business wake-up is scheduled in DSH.
      const timer = setTimeout(() => { extensionCalls.delete(id); done({ ok: false, error: 'timeout' }) }, 5000)
      extensionCalls.set(id, (value) => { clearTimeout(timer); extensionCalls.delete(id); done(value) })
      send({ t: 'extension-port-call', id, request })
    }),
  })
  const extensionReply = (reply) => ({ ...reply, items: reply.items.map((item) => {
    const bridge = extensionBridge.stateForPackage(item.name)
    return bridge ? { ...item, bridge, applied: bridge.phase === 'active' ? 'ready' : bridge.phase === 'failed' ? 'failed' : 'disabled' } : item
  }) })
  const bindings = new Map() // root id -> main-issued project and runtime binding
  const registered = new Set()
  const registeredRoots = new Map(), rootPolicies = new Map(), rootTools = new Map()
  const workVersions = new Map(), readVersions = new Map(), stepVersions = new WeakMap()
  const workActions = new Map()
  const canonical = (path) => {
    let value = resolve(path)
    try { value = realpathSync.native(value) } catch { /* an unavailable project is rejected by main */ }
    return process.platform === 'win32' ? value.toLowerCase() : value
  }
  const calls = new Map()
  const compactions = new Map() // root id -> cancellation for its standalone maintenance
  const asked = new Map() // callId -> { kind, command } for approvals this plugin asked for
  const subjects = new Map() // callId -> short subject for an approval card (approval requests carry no arguments)
  const questions = new Map() // id -> { done, fail } for her questions waiting on your answer in the book
  const askCalls = new Map() // root session id -> callId of her ask_user_question in flight (the question request carries none)
  const turns = new Map() // root session id -> current DSH turn number
  // A turn LCA opened for an event (pomodoro, mail, her life) is short: capped at EVENT_STEPS unless you join in.
  const EVENT_STEPS = 6
  const eventStarts = new Map() // root session id -> event turns DSH has yet to begin
  const pendingTurnStarts = new Map() // publish a root turn only after inbox admission
  const rejectedInputTurns = new Set()
  const publishTurnStart = (root) => {
    const start = pendingTurnStarts.get(root)
    if (!start || rejectedInputTurns.has(root)) return
    pendingTurnStarts.delete(root)
    const queued = eventStarts.get(root) ?? 0
    if (queued > 0) { eventStarts.set(root, queued - 1); eventTurns.set(root, start.turn) } else eventTurns.delete(root)
    send(start)
  }
  const eventTurns = new Map() // root session id -> DSH turn number opened by an event
  const eventBudget = new Map() // the entire delegated family shares the autonomous step cap
  // LCA's resource ledger: every step of her family asks LCA first. A turn LCA opened for an event is admitted
  // against the autonomous allowance; your own turns are recorded there but never refused. The estimate is the
  // previous step's usage (input + output + a tenth of cache reads), or 16k before any usage is known.
  const admissions = new Map() // id -> settle(boolean)
  const lastUnits = new Map() // root session id -> units of its latest step
  const unitsOf = (usage) => Math.max(1, Math.round(Number(usage?.inputTokens ?? 0) + Number(usage?.outputTokens ?? 0) + Number(usage?.cacheReadTokens ?? 0) / 10))
  const admit = (root, role, origin) => new Promise((settle) => {
    const id = randomUUID(); admissions.set(id, settle)
    send({ t: 'admit', id, sessionId: root, origin, role, bucket: eventBudget.has(root) ? 'autonomous' : 'work', units: lastUnits.get(root) ?? 16_000 })
  })
  // LCA's private data (journals, connection settings) and the DSH home are never her working material.
  const guarded = (process.env.LCA_GUARDED_ROOTS ?? '').split(';').filter(Boolean).map((root) => resolve(root).toLowerCase())
  const lineage = createLineage((id) => bindings.has(id))
  const originOf = (agent, visiting = new Set()) => {
    const sid = lineage.sid(agent)
    if (!sid || visiting.has(sid)) return null
    visiting.add(sid)
    const parentSessionId = agent.session.header?.parentSession == null ? null : String(agent.session.header.parentSession)
    if (parentSessionId && !bindings.has(sid)) {
      const parent = ctx.agents.get(parentSessionId)
      if (parent) originOf(parent, visiting)
    }
    const rootSessionId = lineage.rootOf(agent), binding = bindings.get(rootSessionId)
    if (!binding || typeof agent.session.header?.cwd !== 'string' || canonical(agent.session.header.cwd) !== canonical(binding.cwd)) return null
    const origin = { ...binding, cwd: canonical(agent.session.header.cwd), rootSessionId, sessionId: sid, parentSessionId: sid === rootSessionId ? null : parentSessionId }
    if (!registered.has(sid)) {
      registered.add(sid); registeredRoots.set(sid, rootSessionId)
      if (parentSessionId && rootPolicies.get(rootSessionId)?.role === 'worker') {
        const parent = ctx.agents.get(parentSessionId)
        // A child inherits the version of the plan that created it, even if a
        // newer update reaches the root before the child starts its first step.
        stepVersions.set(agent, parent ? stepVersions.get(parent) ?? 0 : 0)
      }
      send({ t: 'member', origin })
    }
    return origin
  }
  let collaboration
  const safety = createFamilySafety(ctx, { originOf, send, onWaiting: (id, reason) => collaboration?.waiting(id, reason), sourceOf: (name) => sourceOf(name) ?? (lcaSources.has(name) ? lcaSources.get(name) : DELEGATION.has(name) && name !== 'spawn_teammate' ? 'member' : name.startsWith('lca_') ? 'plugin' : null) })
  collaboration = createCollaboration(ctx, { originOf, safety, send, roots: () => [...live.values()].map((entry) => entry.handle.agent),
    onHumanMessage: (root) => { eventBudget.delete(root); eventTurns.delete(root) } })
  const callKey = (agent, callId) => `${lineage.sid(agent)}:${String(callId)}`
  // Chat and work models; a thinking level the model does not offer is dropped (DSH would refuse the request).
  const routes = parseRoutes(process.env.LCA_DSH_ROUTES)
  const modelInfo = new Map() // `${provider}/${model}` -> adapter metadata, never a network probe
  const infoOf = (route) => {
    const key = `${route.provider}/${route.model}`
    if (!modelInfo.has(key)) modelInfo.set(key, ctx.llm.resolveModelInfo(route.provider, route.model).catch(() => null))
    return modelInfo.get(key)
  }
  const levelsOf = async (route) => (await infoOf(route))?.reasoning?.efforts.map((effort) => String(effort.id)) ?? null
  const capabilitiesOf = async (route) => {
    const info = await infoOf(route)
    if (!info) return undefined
    return { ...(info.context?.contextWindow ? { contextWindow: info.context.contextWindow } : {}),
      ...(info.defaultMaxTokens ? { maxOutputTokens: info.defaultMaxTokens } : {}),
      ...(info.inputModalities ? { inputModalities: info.inputModalities.filter((value) => ['text', 'image'].includes(value)) } : {}),
      reasoningLevels: info.reasoning?.efforts.map((effort) => String(effort.id)) ?? [] }
  }
  // The first sign of a reply proves the key, model and endpoint work; stop there instead of paying for the rest.
  // No session, no tools, no thinking level: the provider's default, as a fresh turn would get it.
  const PROBE_TIMEOUT_MS = 30_000
  // No session, tools, persona, history, extension or project prompt crosses
  // into a synthetic visitor's line. A tool-shaped answer is rejected whole.
  let speaker
  const speak = async ({ id, ref, line }) => {
    const route = routes?.chat
    const reply = value => send({ ...value, t: 'spoken', id, ref })
    if (process.env.LCA_SYNTHETIC_DIALOGUE !== '1' || route?.model !== 'lca-authority-scripted' ||
      speaker || typeof line !== 'string' || !line.trim() || line.length > 4096 || live.size) return reply({ failed: true })
    const abort = new AbortController()
    speaker = { abort, id }
    try {
      const messages = [{ role: 'user', content: [{ type: 'text', text: line }] }]
      let text = ''
      for await (const chunk of ctx.llm.stream({ provider: route.provider, model: route.model, messages, signal: abort.signal })) {
        if (abort.signal.aborted) break
        if (chunk.type === 'text-delta') text += chunk.text
        if (chunk.type === 'tool-call-delta' || chunk.type === 'tool-call' || text.length > 800) return reply({ text: null })
        if (chunk.type === 'finish') {
          if (['error', 'aborted'].includes(chunk.reason?.kind)) break
          return reply({ text: chunk.reason?.kind === 'stop' && text.trim() ? text.trim() : null })
        }
      }
      reply({ failed: true })
    } catch { reply({ failed: true }) }
    finally { abort.abort(); speaker = undefined }
  }
  const probeRoute = async (route) => {
    const abort = new AbortController(), started = Date.now()
    let received = false, timedOut = false, failure = null
    const timer = setTimeout(() => { timedOut = true; abort.abort() }, PROBE_TIMEOUT_MS)
    const failureOf = (value) => ({ code: String(value?.code ?? 'UNKNOWN'), message: String(value?.message ?? value ?? ''),
      ...(Number.isInteger(value?.status) ? { status: value.status } : {}), ...(typeof value?.requestId === 'string' ? { requestId: value.requestId } : {}) })
    try {
      const messages = [Object.freeze({ role: 'user', content: Object.freeze([Object.freeze({ type: 'text', text: 'Reply with OK only.' })]) })]
      for await (const chunk of ctx.llm.stream({ provider: route.provider, model: route.model, messages, signal: abort.signal })) {
        if (['block-start', 'text-delta', 'reasoning-delta', 'tool-call-delta'].includes(chunk.type)) { received = true; abort.abort(); break }
        if (chunk.type !== 'finish') continue
        if (chunk.reason?.kind === 'error') failure = failureOf(chunk.reason.failure)
        else if (chunk.reason?.kind === 'aborted' && !received) failure = timedOut ? { code: 'TIMEOUT', message: `No reply within ${PROBE_TIMEOUT_MS / 1000} s` } : failureOf(chunk.reason.failure ?? { code: 'ABORTED' })
        break
      }
    } catch (error) {
      if (!received) failure = timedOut ? { code: 'TIMEOUT', message: `No reply within ${PROBE_TIMEOUT_MS / 1000} s` } : failureOf(error)
    } finally { clearTimeout(timer) }
    return { ok: received || !failure, durationMs: Date.now() - started, route: { provider: route.provider, model: route.model }, ...(failure && !received ? { failure } : {}) }
  }
  const usable = async (route) => {
    const offered = route.effort ? await levelsOf(route) : null
    return { provider: route.provider, model: route.model, ...(route.effort && offered?.includes(route.effort) ? { effort: route.effort } : {}) }
  }
  // Checked once before sessions open (and after each level change), so a switch is synchronous: DSH
  // reads the selection when it assembles the next step, right after the tool call that switched it.
  let picked = null
  const pick = async () => { if (routes) picked = { chat: await usable(routes.chat), work: await usable(routes.work) } }
  const selectionOf = (route) => ({ provider: route.provider, model: route.model, ...(route.effort ? { reasoningEffort: ReasoningEffortId(route.effort) } : {}) })
  const models = new Map() // selected role for the next request
  const stepRole = new WeakMap() // model that authored the current tool batch
  const foregroundNative = new Set(['ask_user_question', 'read', 'read_image', 'glob', 'grep', 'working_directory', 'web_search', 'web_fetch', 'skill'])
  const states = new Map(), stateRequests = new Map(), stateReplies = new Map(), continued = new Set(), streamText = new Map()
  const choose = (sessionId, role) => {
    const entry = models.get(sessionId)
    if (!entry || !picked) return
    const lane = rootPolicies.get(sessionId)?.role
    if (lane) role = lane === 'worker' ? 'work' : 'chat'
    entry.role = role
    live.get(sessionId).handle.agent.model.select(selectionOf(picked[role]))
  }
  const updateState = (sessionId, state) => {
    if (!validState(state)) return
    states.set(sessionId, { mode: state.mode, token: state.token })
  }
  // Await main at DSH's existing step/stop boundaries, never create another agent loop.
  const settleState = async (agent, signal) => {
    const root = lineage.sid(agent), request = stateRequests.get(root)
    if (!request || !isRoot(agent)) return
    stateRequests.delete(root)
    if (signal.aborted || request.turn !== turns.get(root)) return
    const id = randomUUID()
    const ok = await new Promise((done) => {
      const finish = (ok) => { stateReplies.delete(id); signal.removeEventListener('abort', cancel); done(ok) }
      const cancel = () => finish(false)
      stateReplies.set(id, finish)
      signal.addEventListener('abort', cancel, { once: true })
      send({ t: 'state-request', id, sessionId: root, origin: originOf(agent), state: request.state })
    })
    if (signal.aborted) return
    if (!ok) { send({ t: 'state-notice', sessionId: root, reason: 'rejected' }); return }
    choose(root, request.state.mode === 'work' ? 'work' : 'chat')
    if (request.text) send({ t: 'message', sessionId: root, turn: request.turn, text: request.text, toolCalls: [] })
    if (!rootPolicies.has(root) && request.role === 'chat' && request.state.mode === 'work' && !continued.has(root)) {
      continued.add(root)
      send({ t: 'model', sessionId: root, role: 'work' })
      // A program-authored continuation, not another user authorization or turn.
      agent.inject(inputGate.authorize(root, createUserMessage({ content: [{ type: 'text', text: WORK_CONTINUATION }], source: { kind: 'lca-state' } })))
    }
  }
  let persona = ''
  let suffix = ''
  let toolDisposers = []

  const isRoot = (agent) => live.has(lineage.sid(agent))
  const texts = (blocks) => (blocks ?? []).filter((block) => block.type === 'text').map((block) => block.text).join('')
  const clip = (value) => (value.length > CLIP ? value.slice(0, CLIP) + '…' : value)
  const plain = (value) => JSON.parse(JSON.stringify(value ?? null))

  const registerLcaTools = (tools) => {
    for (const dispose of toolDisposers) dispose()
    lcaSources.clear()
    for (const tool of tools) lcaSources.set(tool.name, SOURCES.has(tool.source) ? tool.source : null)
    toolDisposers = tools.map((tool) => ctx.tools.register({
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
      output: { schema: {}, render: (_args, value) => [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }] },
      execute: (args, exec) => new Promise((done, fail) => {
        const origin = originOf(exec.agent)
        if (!origin) { fail(new Error('DSH_ORIGIN_UNAVAILABLE')); return }
        const id = randomUUID()
        const root = lineage.rootOf(exec.agent)
        const callId = String(exec.callId)
        calls.set(id, { done: (value, source) => { try { if (SOURCES.has(source)) safety.recordSource(exec, source); done(value) } catch { fail(new Error('LCA_SOURCE_RECORD_FAILED')) } }, fail })
        exec.signal?.addEventListener('abort', () => { if (calls.delete(id)) fail(new Error('cancelled')) }, { once: true })
        send({ t: 'lca-call', id, sessionId: root ?? lineage.sid(exec.agent), origin, callId, name: tool.name, args: plain(args) })
      }),
    }))
  }

  // Only LCA decides trust, and only for a project the user granted in the book.
  const presetOf = (session) => ctx.get('permissionPresets')?.current(session) ?? null

  const open = async ({ sessionId, cwd, trusted, binding, resume, required, policy, allowedTools, fork, persona: sessionPersona = persona, suffix: sessionSuffix = suffix }) => {
    if (binding?.protocolVersion !== 2 || !['runtimeId', 'projectId', 'cwd'].every((key) => typeof binding[key] === 'string' && binding[key]) || canonical(binding.cwd) !== canonical(cwd)) throw new Error('DSH_BINDING_REQUIRED')
    await ctx.get('loader')?.await()
    if (routes && !picked) await pick()
    const chat = picked ? selectionOf(picked.chat) : ctx.agentDefaultModel.currentSelection()
    const id = brandString(sessionId ?? `session-${randomUUID()}`)
    if (policy && !['foreground', 'worker'].includes(policy.role)) throw new Error('DSH_ROOT_POLICY_INVALID')
    if (policy?.role === 'worker' && (!policy.work?.workId || !Number.isSafeInteger(policy.work.generation))) throw new Error('DSH_WORK_IDENTITY_REQUIRED')
    if (policy) rootPolicies.set(String(id), structuredClone(policy))
    if (policy?.work) workVersions.set(String(id), policy.work.objectiveRevision)
    if (Array.isArray(allowedTools)) rootTools.set(String(id), new Set(allowedTools))
    const resident = live.get(String(id))
    if (resident && canonical(resident.cwd) !== canonical(cwd)) throw new Error('DSH_PROJECT_MISMATCH')
    bindings.set(String(id), { protocolVersion: 2, runtimeId: binding.runtimeId, projectId: binding.projectId, cwd: canonical(binding.cwd) })
    safety.bind(String(id), trusted)
    const setup = (agentCtx) => {
      installModelSelection(agentCtx)
      if (sessionPersona) agentCtx.systemPrompt.section({ name: 'deployment:persona-prefix', order: ctx.systemPrompt.getSectionOrder('DEPLOYMENT_PERSONA_PREFIX'), text: sessionPersona, interpolate: false })
      if (sessionSuffix) agentCtx.systemPrompt.section({ name: 'deployment:persona-suffix', order: ctx.systemPrompt.getSectionOrder('DEPLOYMENT_PERSONA_SUFFIX'), text: sessionSuffix, interpolate: false })
      agentCtx.systemPrompt.section({ name: 'deployment:lca-state', order: ctx.systemPrompt.getSectionOrder('DEPLOYMENT_PERSONA_SUFFIX') + 1,
        text: () => statePrompt(states.get(String(id)), models.get(String(id))?.role ?? 'chat', rootPolicies.get(String(id))?.role), interpolate: false })
    }
    const agentOptions = { ...chat }
    let seed
    if (fork) {
      const source = live.get(fork.sourceId)
      if (!source || canonical(source.cwd) !== canonical(cwd) || sessionId === fork.sourceId) throw new Error('RECONTINUE_SOURCE_MISMATCH')
      const plan = planRecontinue(source.handle.agent.session, fork.target)
      if (JSON.stringify(plan) !== JSON.stringify(fork.plan)) throw new Error('RECONTINUE_STALE')
      seed = plan.boundary === null ? [] : buildForkSeed(source.handle.agent.session.snapshotEvents(), plan.boundary)
    }
    const create = () => ctx.agents.create({ sessionId: id, meta: { cwd, ...(fork ? { parentSession: brandString(fork.sourceId), isSeeded: true } : {}) },
      ...(seed ? { seed, inheritedEventCount: SessionLogOffset(seed.length) } : {}), agentOptions, setup })
    // Project switching leaves inactive roots resident. Reuse their handle instead of asking DSH to
    // resume/create a duplicate session id. bind above retires grants without running any member.
    const handle = resident?.handle ?? (sessionId && resume !== false && ctx.get('sessionQuery')
      ? await ctx.agents.resume({ resumeSessionId: id, agentOptions, setup }).catch((error) => {
        // Corrupt/unreadable history is not an absent session. Keep its original
        // error and bytes; never mask it by trying to create the same identity.
        if (!(error instanceof SessionPersistenceNotFoundError) || required) throw error
        return create()
      })
      : await create())
    if (fork && (String(handle.agent.session.header.parentSession) !== fork.sourceId || handle.agent.session.inheritedEventCount !== seed.length ||
      JSON.stringify(handle.agent.session.snapshotEvents().slice(0, seed.length)) !== JSON.stringify(seed))) {
      await handle.dispose(); throw new Error('RECONTINUE_CHILD_MISMATCH')
    }
    if (fork && !await ctx.sessions.flush(handle.agent.session)) { await handle.dispose(); throw new Error('RECONTINUE_NOT_DURABLE') }
    live.set(String(id), { handle, cwd })
    if (!originOf(handle.agent)) { live.delete(String(id)); bindings.delete(String(id)); await handle.dispose(); throw new Error('DSH_PROJECT_MISMATCH') }
    models.set(String(id), { role: 'chat' })
    choose(String(id), 'chat')
    safety.ensure(handle.agent)
    collaboration.notify()
    return { sessionId: String(id), cwd, provider: chat.provider, model: chat.model, preset: presetOf(handle.agent.session) }
  }

  const agentOf = (sessionId) => {
    const entry = live.get(sessionId)
    if (!entry) throw new Error(`lca-bridge: no live session ${sessionId}`)
    return entry.handle.agent
  }

  // Graceful DSH disposal, then drop the IPC channel: an open channel keeps the process alive.
  let closing
  const shutdown = () => closing ??= (async () => {
    for (const done of extensionCalls.values()) done({ ok: false, error: 'unavailable' })
    await extensionBridge.close()
    collaboration.close()
    for (const [, entry] of live) await entry.handle.dispose().catch(() => {})
    live.clear()
    ctx.get('appExit')?.(0)
    if (process.connected) process.disconnect()
  })()

  // Policy layer for her whole family of agents: refuse LCA's private roots, ask before risky
  // commands, and while third-party content is in context ask before every write, command or fetch.
  ctx.on('tools/pre-execute', async (exec, next) => {
    const root = lineage.rootOf(exec.agent)
    if (!root || !originOf(exec.agent)) return { kind: 'deny', reason: 'LCA cannot verify this agent and project. Ask the user to start a new task.' }
    if (!safety.beforeTool(exec)) return { kind: 'deny', reason: 'This member activation is no longer authorized.' }
    const name = String(exec.name), lane = rootPolicies.get(root)?.role
    if (lane === 'worker' && (stepVersions.get(exec.agent) ?? 0) < (workVersions.get(root) ?? 0)) return { kind: 'deny', reason: 'The user changed this work. Read the pending decision update and re-evaluate this action before executing it.' }
    if (name.startsWith('lca_') && rootTools.has(root) && !rootTools.get(root).has(name)) return { kind: 'deny', reason: 'This tool is not available in this root.' }
    if (lane === 'foreground' && !name.startsWith('lca_') && !foregroundNative.has(name)) return { kind: 'deny', reason: 'Start or update a persistent work with lca_start_work / lca_update_work. This root remains available for conversation.' }
    // Runtime-wide plugin changes could remove this policy itself. Extension writes use LCA's main-owned adapter.
    if (String(exec.name) === 'plugin_manager' && !['list', 'inspect'].includes(exec.arguments?.action)) return { kind: 'deny', reason: 'Manage extensions through LCA settings.' }
    if (String(exec.name) === 'ask_user_question' && isRoot(exec.agent)) askCalls.set(root, String(exec.callId))
    const args = JSON.stringify(exec.arguments ?? {}).toLowerCase().replaceAll('\\\\', '\\')
    if (guarded.some((path) => args.includes(path) || args.includes(path.replaceAll('\\', '/')))) return { kind: 'deny', reason: 'This path is LCA private data; she does not work on it.' }
    if (lane === 'worker') {
      const file = ['write', 'edit'].includes(name) ? captureWorkFile(bindings.get(root).cwd, exec.arguments?.file_path ?? exec.arguments?.path) : null
      workActions.set(callKey(exec.agent, exec.callId), { root, version: stepVersions.get(exec.agent) ?? 0, file })
    }
    const model = models.get(root)
    const handoff = !lane && picked && (stepRole.get(exec.agent) ?? model?.role) === 'chat' && isRoot(exec.agent) && !sameModel(picked.chat, picked.work) ? handoffOf(String(exec.name)) : null
    if (handoff) {
      if (model?.role !== 'work') {
        choose(root, 'work')
        send({ t: 'model', sessionId: root, role: 'work' })
      }
      if (handoff === 'redo') { send({ t: 'handoff', sessionId: root, callId: String(exec.callId) }); return { kind: 'deny', reason: HANDOFF_FEEDBACK } }
    }
    const command = typeof exec.arguments?.command === 'string' ? exec.arguments.command : ''
    if (subjects.size > 512) subjects.clear()
    subjects.set(callKey(exec.agent, exec.callId), subjectOf(exec.arguments))
    if (isRisky(command)) {
      asked.set(callKey(exec.agent, exec.callId), { kind: 'risky', command })
      return { kind: 'ask', reason: `Risky command: ${command.slice(0, 200)}` }
    }
    if (safety.sources(exec.agent).length && gatedWhileDegraded(String(exec.name))) {
      asked.set(callKey(exec.agent, exec.callId), { kind: 'degraded', command: command || null })
      return { kind: 'ask', reason: 'Third-party content is in this turn; the user approves each write, command and fetch.' }
    }
    return next()
  }, { prepend: true })

  // The first time the OS sandbox cannot run a command in her project, ask the user about trusting
  // the project instead of letting her read the raw ACL error and set out to repair permissions.
  // Main serializes project decisions; a "not now" holds until revocation or runtime restart.
  const declined = new Set()
  const askTrust = async (root, exec, subject) => {
    const outcome = await safety.request(exec.agent, { toolName: String(exec.name), callId: String(exec.callId), reason: null, kind: 'trust', command: null, subject, degraded: null }, exec.signal)
    if (outcome === 'allowed-once') { safety.setTrust(root, true); send({ t: 'trusted', sessionId: root, preset: presetOf(exec.agent.session) }); return 'trusted' }
    if (outcome !== 'cancelled') declined.add(root)
    return 'declined'
  }
  const block = (text) => ({ kind: 'block', feedback: [{ type: 'text', text }] })

  // ACL feedback uses the executing member's sources, never only the lead's state.
  ctx.on('tools/post-execute', async (exec, result, next) => {
    const root = lineage.rootOf(exec.agent)
    if (root) {
      const action = workActions.get(callKey(exec.agent, exec.callId))
      workActions.delete(callKey(exec.agent, exec.callId))
      if (action && rootPolicies.get(root)?.role === 'worker') {
        const after = action.file ? captureWorkFile(bindings.get(root).cwd, action.file.relativePath) : null
        const command = commandObservation(String(exec.name), result)
        send({ t: 'work-evidence', sessionId: root, callId: String(exec.callId), origin: originOf(exec.agent),
          revision: action.version, kind: command?.kind ?? (action.file ? 'artifact' : 'tool'),
          status: command?.status ?? (result.isError ? 'failed' : after?.hash && after.hash !== action.file?.hash ? 'passed' : 'unverified'),
          relativePath: after?.relativePath ?? action.file?.relativePath ?? null, beforeHash: action.file?.hash ?? null,
          afterHash: after?.hash ?? null, bytes: after?.bytes ?? null, exitCode: command?.exitCode ?? null,
          restricted: safety.sources(exec.agent).length > 0 })
      }
      const subject = subjects.get(callKey(exec.agent, exec.callId)) ?? null
      subjects.delete(callKey(exec.agent, exec.callId))
      if (sandboxDenied(result)) {
        if (safety.sources(exec.agent).length) return block(TRUST_FEEDBACK.degraded)
        if (declined.has(root)) return block(TRUST_FEEDBACK.declined)
        if (presetOf(exec.agent.session) === 'lca-trusted') return block(TRUST_FEEDBACK.declined)
        return block(TRUST_FEEDBACK[await askTrust(root, exec, subject)])
      }
    }
    return next()
  })

  // Source retirement is installed by family.js around this admission hook.
  ctx.on('agent/pre-step', async (payload, next) => {
    const family = lineage.rootOf(payload.agent)
    const origin = originOf(payload.agent)
    if (!family || !origin) return { kind: 'reject' }
    if (!inputGate.filter(family, payload.messages ?? [], message => safety.acceptsIncoming(payload.agent, message))) {
      if (isRoot(payload.agent) && pendingTurnStarts.has(family)) rejectedInputTurns.add(family)
      return { kind: 'reject' }
    }
    if (isRoot(payload.agent)) publishTurnStart(family)
    if (rootPolicies.get(family)?.role === 'worker') {
      // pre-step receives the inbox messages claimed for THIS request, before
      // they enter the session surface. A newer IPC update cannot bless an old plan.
      const incoming = (payload.messages ?? []).map(message => message.source?.lcaWorkRevision).filter(Number.isSafeInteger)
      if (isRoot(payload.agent)) readVersions.set(family, Math.max(readVersions.get(family) ?? 0, ...incoming))
      stepVersions.set(payload.agent, isRoot(payload.agent) ? readVersions.get(family) ?? 0 : stepVersions.get(payload.agent) ?? readVersions.get(family) ?? 0)
    }
    await settleState(payload.agent, payload.signal)
    if (payload.signal?.aborted) return { kind: 'reject' }
    if (eventBudget.has(family)) {
      const remaining = eventBudget.get(family)
      if (remaining <= 0) { queueMicrotask(() => safety.cancel(family)); return { kind: 'reject' } }
      eventBudget.set(family, remaining - 1)
    }
    if (family && !payload.signal?.aborted) {
      const role = isRoot(payload.agent) ? models.get(family)?.role ?? 'chat' : 'work'
      if (!(await admit(family, role, origin))) return { kind: 'reject' }
      stepRole.set(payload.agent, role)
      collaboration.admitted(payload.agent, lastUnits.get(family) ?? 16_000)
    }
    const root = lineage.sid(payload.agent)
    if (live.has(root) && eventTurns.get(root) === payload.turn && payload.step > EVENT_STEPS) {
      eventTurns.delete(root)
      queueMicrotask(() => payload.agent.cancel({ kind: 'user' }))
    }
    return next()
  })

  ctx.on('agent/turn-stopping', ({ agent, signal }) => settleState(agent, signal))

  ctx.on('approval/request', async (request) => {
    const root = lineage.rootOf(request.agent)
    if (!root || !originOf(request.agent)) return 'rejected'
    const callId = request.callId ? String(request.callId) : null
    const key = callKey(request.agent, callId)
    const ask = asked.get(key) ?? null, subject = subjects.get(key) ?? null
    asked.delete(key)
    return safety.request(request.agent, { toolName: request.toolName, callId, reason: request.reason ?? null, kind: ask?.kind ?? 'escalation', command: ask?.command ?? null,
      subject, degraded: safety.sources(request.agent) }, request.signal)
  })

  // Her questions to you (DSH ask_user_question) are answered in the book, which may hold them while you focus. A
  // subagent's never reach you: DSH refuses them before this point. Declining answers every question as skipped.
  ctx.on('user-questions/request', async (request, next) => {
    const root = lineage.rootOf(request.agent)
    if (!root || !isRoot(request.agent)) return next()
    const id = randomUUID()
    const callId = askCalls.get(root) ?? null; askCalls.delete(root)
    send({ t: 'question', id, sessionId: root, origin: originOf(request.agent), callId, questions: plain(request.questions) })
    return await new Promise((done, fail) => {
      questions.set(id, { done, fail })
      request.signal?.addEventListener('abort', () => { if (questions.delete(id)) { send({ t: 'question-cancel', id }); fail(new Error('the question was withdrawn before the user answered')) } }, { once: true })
    })
  })

  ctx.on('agent/assistant-stream', ({ agent, frame }) => {
    if (!isRoot(agent)) return
    const root = lineage.sid(agent)
    if (frame.type === 'start') streamText.set(root, '')
    if (frame.type === 'chunk' && frame.chunk.type === 'text-delta' && frame.chunk.text) {
      const text = (streamText.get(root) ?? '') + frame.chunk.text; streamText.set(root, text)
      // Buffer JSON-shaped replies until validated; a broken stream must not reveal control tokens
      // or a provider's text-mode block protocol.
      if (!/^[[{]/.test(text.trimStart())) send({ t: 'delta', sessionId: root, text: frame.chunk.text })
    }
  })

  ctx.on('agent/error', ({ agent, error }) => {
    if (isRoot(agent)) {
      const root = lineage.sid(agent)
      if (rejectedInputTurns.has(root)) return
      publishTurnStart(root)
      send({ t: 'agent-error', sessionId: root, message: error instanceof Error ? error.message : String(error) })
    }
  })

  ctx.on('session/event', (session, event) => {
    const entry = [...live].find(([, value]) => value.handle.agent.session === session)
    if (!entry) return
    const sessionId = entry[0]
    const data = event.data
    // Surface replacements (compaction, pruning, retirement) rewrite history; they are not new activity.
    if (event.surfaceOp?.op === 'replace') return
    switch (event.type) {
      // Route selection is recorded before followup wakes DSH; session/event observers cannot append.
      case 'turn/start': {
        turns.set(sessionId, data.turn); stateRequests.delete(sessionId); continued.delete(sessionId); streamText.delete(sessionId)
        rejectedInputTurns.delete(sessionId)
        pendingTurnStarts.set(sessionId, { t: 'turn-start', sessionId, turn: data.turn, preset: presetOf(session), sourcePolicy: 2 })
        // An original you asked to see rides in this turn's opening message: the turn is degraded, and the next one retires it.
        break
      }
      case 'user/message': {
        send({ t: 'user-message', sessionId, kind: data.source?.kind ?? null, eventId: data.source?.lcaEventId ?? null, eventIds: data.source?.lcaEventIds ?? [], chars: texts(data.content).length }); break
      }
      case 'turn/end': {
        if (!rejectedInputTurns.has(sessionId)) { publishTurnStart(sessionId); send({ t: 'turn-end', sessionId, turn: data.turn, reason: plain(data.reason) }) }
        pendingTurnStarts.delete(sessionId); rejectedInputTurns.delete(sessionId); break
      }
      case 'assistant/message': {
        const toolCalls = (data.message.content ?? []).filter((block) => block.type === 'tool-call').map((block) => ({ id: String(block.id), name: block.name }))
        if (data.usage) lastUnits.set(sessionId, unitsOf(data.usage))
        // A provider that answers in its own block protocol leaves DSH with plain text. Thinking blocks
        // and text-mode tool calls are not conversation: say so instead of printing them as her words.
        const content = contentReply(texts(data.message.content))
        if (content.kind === 'protocol') {
          send({ t: 'state-notice', sessionId, reason: 'protocol', toolCalls: content.toolCalls })
          send({ t: 'message', sessionId, turn: data.turn, step: data.step, text: '', toolCalls, usage: plain(data.usage) })
          break
        }
        const reply = stateReply(content.text)
        if (reply.kind !== 'text') {
          const finish = data.stream?.findLast((entry) => entry.type === 'chunk' && entry.chunk.type === 'finish')?.chunk.reason
          if (reply.kind === 'state' && !toolCalls.length && finish?.kind === 'stop' && reply.state.token === states.get(sessionId)?.token) {
            stateRequests.set(sessionId, { state: reply.state, text: reply.text, role: models.get(sessionId)?.role ?? 'chat', turn: data.turn })
          } else send({ t: 'state-notice', sessionId, reason: 'invalid' })
        }
        // Usage belongs to the completed model step. Speech about a switch is shown only after main accepts it.
        send({ t: 'message', sessionId, turn: data.turn, step: data.step, text: reply.kind === 'text' ? reply.text : '', toolCalls, usage: plain(data.usage) })
        break
      }
      case 'tool/call': send({ t: 'tool-call', sessionId, callId: String(data.callId), name: data.name, args: clip(data.arguments) }); break
      case 'tool/result': {
        send({ t: 'tool-result', sessionId, callId: String(data.message.toolCallId), isError: !!data.message.isError })
        break
      }
      case 'system/message': send({ t: 'system', sessionId, chars: texts(data.content ?? data.message?.content).length }); break
      // DSH asks the model again after a transient failure (a cut stream, a busy server): that attempt's text is gone.
      case 'llm/retry-started': send({ t: 'retry', sessionId, turn: data.turn, step: data.step, retry: data.retry }); break
      default: break
    }
  })

  const onMessage = async (message) => {
    try {
      switch (message?.t) {
        case 'init':
          persona = message.persona ?? ''
          suffix = message.suffix ?? ''
          registerLcaTools(message.tools ?? [])
          await ctx.loader.await()
          send({ t: 'init-ok', tools: ctx.tools.schemas?.().map((tool) => tool.name) ?? null })
          break
        case 'extensions': {
          const input = message.input
          const bridgeReply = input.action === 'bridge' ? await extensionBridge.control(input.input) : null
          // Internal lifecycle/data replies do not need a plugin-manager inventory.
          // Its full discovery on every chunk/handshake can exhaust the boot deadline.
          // Management explicitly requests list after mutations; lifecycle has its own events.
          const value = bridgeReply ? { items: [], bridge: bridgeReply }
            : input.action === 'skills' ? { items: [], skills: await skills.snapshot(input.cwd) }
            : input.action === 'skill-inspect' ? { items: [], skills: await skills.inspect(input.directory) } : await extensions.request(input)
          send({ t: 'extensions', ref: message.ref, value: extensionReply(value) }); break
        }
        case 'extension-port-reply': extensionCalls.get(message.id)?.(message.value); break
        case 'artifact-port-reply': artifactCalls.get(message.id)?.(message.value); break
        case 'service-port-reply': serviceCalls.get(message.id)?.(message.value); break
        case 'collaboration': {
          const value = await collaboration.request(message.input)
          send({ t: 'collaboration-reply', ref: message.ref, ...value }); break
        }
        case 'member-steps': {
          const value = await collaboration.memberSteps(message.input)
          send({ t: 'member-steps-reply', ref: message.ref, value }); break
        }
        case 'tools':
          if (message.sessionId) rootTools.set(message.sessionId, new Set((message.tools ?? []).map(tool => tool.name)))
          else registerLcaTools(message.tools ?? [])
          break
        case 'open':
          // Capture each root's current card before awaiting loader/model/session setup.
          // Concurrent opens must not overwrite another root's pending prompt.
          send({ t: 'session', ref: message.ref, ...(await open(message)) }); break
        case 'recontinue-plan':
          send({ t: 'recontinue-plan', ref: message.ref, sessionId: message.sessionId, plan: planRecontinue(agentOf(message.sessionId).session, message.target) }); break
        case 'release': {
          const root = message.sessionId, entry = live.get(root)
          inputGate.clear(root); pendingTurnStarts.delete(root); rejectedInputTurns.delete(root); compactions.get(root)?.abort(); safety.cancel(root)
          if (entry) await entry.handle.dispose()
          live.delete(root); models.delete(root); rootPolicies.delete(root); rootTools.delete(root); bindings.delete(root)
          for (const [id, family] of registeredRoots) if (family === root) { registeredRoots.delete(id); registered.delete(id) }
          for (const [id, action] of workActions) if (action.root === root) workActions.delete(id)
          states.delete(root); stateRequests.delete(root); eventBudget.delete(root); eventStarts.delete(root); eventTurns.delete(root); workVersions.delete(root); readVersions.delete(root)
          collaboration.notify(); send({ t: 'released', ref: message.ref, sessionId: root }); break
        }
        case 'compact': {
          const root = message.sessionId
          let outcome = 'failed'
          const abort = new AbortController()
          try {
            const agent = agentOf(root)
            if (!live.has(root) || !isRoot(agent)) throw new Error('ROOT_REQUIRED')
            if (compactions.has(root)) { outcome = 'busy' }
            else {
              compactions.set(root, abort)
              if (!await admit(root, models.get(root)?.role ?? 'chat', originOf(agent))) throw new Error('BUDGET_REFUSED')
              const result = await ctx.compaction.compactNow(agent, abort.signal, message.operationId)
              outcome = result ? 'compacted' : 'no_range'
            }
          } catch (error) { outcome = error?.code === 'busy' ? 'busy' : 'failed' }
          finally { if (compactions.get(root) === abort) compactions.delete(root) }
          // Provider diagnostics and the summary itself remain in DSH's private log.
          send({ t: 'compacted', ref: message.ref, rootSessionId: root, outcome }); break
        }
        case 'compact-cancel': compactions.get(message.sessionId)?.abort(); break
        case 'send': {
          const agent = agentOf(message.sessionId)
          updateState(message.sessionId, message.state)
          // LCA's memory references (earlier days, recalled memories) ride in their own block before your words.
          // Some protocols join a message's text blocks into one string: a blank line keeps the reference apart from your words.
          const reference = typeof message.reference === 'string' && message.reference ? [{ type: 'text', text: message.reference + '\n\n' }] : []
          // A third-party original rides in this message (you asked to see it): the turn it opens is degraded.
          const degrade = Array.isArray(message.degrade) ? message.degrade.filter((source) => SOURCES.has(source)) : []
          const event = message.origin === 'event'
          // DSH 0.2.2 records model selection through agent.model. Choose before it prepares
          // the first step, outside a session/event callback. Steering keeps the active route.
          if (message.mode === 'followup') choose(message.sessionId, !event && states.get(message.sessionId)?.mode === 'work' ? 'work' : 'chat')
          const authorizationId = safety.begin(agent, message.mode === 'followup')
          const input = createUserMessage({ content: [...reference, { type: 'text', text: message.text }], source: { kind: event ? 'lca-event' : 'user', lcaProvenance: { authorizationId, sources: degrade }, ...(reference.length ? { lcaReferences: true } : {}), ...(typeof message.eventId === 'string' ? { lcaEventId: message.eventId } : {}), ...(Number.isSafeInteger(message.workRevision) ? { lcaWorkRevision: message.workRevision } : {}), ...(Array.isArray(message.eventIds) ? { lcaEventIds: message.eventIds } : {}) } })
          inputGate.authorize(message.sessionId, input)
          if (event && message.mode === 'followup') eventStarts.set(message.sessionId, (eventStarts.get(message.sessionId) ?? 0) + 1)
          if (event && message.mode === 'followup') eventBudget.set(message.sessionId, EVENT_STEPS)
          // You joined in: the turn is yours, no event cap.
          if (!event) { eventTurns.delete(message.sessionId); eventBudget.delete(message.sessionId) }
          if (message.mode === 'steer') agent.steer(input); else if (message.mode === 'inject') agent.inject(input); else agent.followup(input)
          if (message.ref) send({ t: 'delivered', ref: message.ref, sessionId: message.sessionId, eventId: message.eventId })
          break
        }
        case 'cancel': inputGate.clear(message.sessionId); compactions.get(message.sessionId)?.abort(); safety.cancel(message.sessionId); collaboration.notify(); break
        case 'state': updateState(message.sessionId, message.state); break
        case 'work-revision': if (Number.isSafeInteger(message.revision)) workVersions.set(message.sessionId, Math.max(workVersions.get(message.sessionId) ?? 0, message.revision)); break
        case 'state-answer': stateReplies.get(message.id)?.(message.ok === true); break
        case 'trust': { safety.setTrust(message.sessionId, true); send({ t: 'trusted', sessionId: message.sessionId, preset: presetOf(agentOf(message.sessionId).session) }); break }
        case 'untrust': { safety.setTrust(message.sessionId, false); declined.delete(message.sessionId); send({ t: 'trusted', sessionId: message.sessionId, preset: presetOf(agentOf(message.sessionId).session) }); break }
        case 'question-answer': {
          const entry = questions.get(message.id)
          if (!entry) break
          questions.delete(message.id)
          if (Array.isArray(message.answers)) entry.done({ answers: message.answers }); else entry.fail(new Error(String(message.error ?? 'the user did not answer')))
          break
        }
        case 'approval-answer': safety.answer(message.id, message.outcome); break
        case 'admit-answer': { const settle = admissions.get(message.id); if (settle) { admissions.delete(message.id); settle(message.ok !== false) } break }
        case 'lca-result': {
          const call = calls.get(message.id)
          if (!call) break
          calls.delete(message.id)
          if (message.ok) call.done(message.value ?? null, message.source ?? null); else call.fail(new Error(message.error ?? 'LCA tool failed'))
          break
        }
        // "Test connection" in the settings: one tiny request through the same adapter her turns use.
        case 'speaker': await speak(message); break
        case 'speaker-stop': if (speaker?.id === message.id) speaker?.abort.abort(); break
        case 'probe': {
          const route = routes?.[message.role === 'work' ? 'work' : 'chat']
          if (!route) { send({ t: 'probed', ref: message.ref, ok: false, durationMs: 0, route: null, failure: { code: 'NO_ROUTE', message: 'DSH has no model route for this role' } }); break }
          send({ t: 'probed', ref: message.ref, ...(await probeRoute(route)) }); break
        }
        // The thinking levels each role's model offers, for the book's settings; null when DSH cannot tell.
        case 'describe': send({ t: 'described', ref: message.ref, chat: routes ? await levelsOf(routes.chat) : null, work: routes ? await levelsOf(routes.work) : null,
          ...(routes ? { capabilities: { chat: await capabilitiesOf(routes.chat), work: await capabilitiesOf(routes.work) } } : {}) }); break
        // A new thinking level from the settings: the next step of every session uses it.
        case 'efforts': {
          if (!routes) break
          for (const role of ['chat', 'work']) {
            const effort = message.efforts?.[role]
            routes[role] = { provider: routes[role].provider, model: routes[role].model, ...(typeof effort === 'string' ? { effort } : {}) }
          }
          await pick()
          for (const [sessionId, entry] of models) choose(sessionId, entry.role)
          break
        }
        case 'shutdown': speaker?.abort.abort(); for (const abort of compactions.values()) abort.abort(); await shutdown(); break
        default: send({ t: 'error', ref: message?.ref, message: `unknown command ${String(message?.t)}` })
      }
    } catch (error) {
      send({ t: 'error', ref: message?.ref, message: error instanceof Error ? error.message : String(error) })
    }
  }
  process.on('message', onMessage)
  process.once('disconnect', () => { void shutdown() })
  ctx.effect(() => async () => { process.off('message', onMessage); for (const dispose of toolDisposers) dispose(); await extensionBridge.close() })
  send({ t: 'hello', pid: process.pid })
}
