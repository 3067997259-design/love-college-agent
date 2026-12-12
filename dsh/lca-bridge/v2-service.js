import { clearTimeout, setTimeout } from 'node:timers'
import { extensionDigest } from './v2-files.js'

// Only watchdogs for IPC/cleanup use runtime time. Business scheduling remains in LCA Clock/Scheduler.
const bounded = (work, milliseconds) => new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('timeout')), milliseconds)
  Promise.resolve(work).then(resolve, reject).finally(() => clearTimeout(timer))
})
const copy = (value) => structuredClone(value)
const sameInstance = (a, b) => a?.pluginId === b?.pluginId && a?.instanceId === b?.instanceId && a?.generation === b?.generation
const errorCode = (error) => ['stale-generation', 'conflict', 'inactive', 'unsupported-capability', 'unsupported-version', 'invalid', 'timeout', 'unavailable'].includes(error?.message) ? error.message : 'internal'
const frozen = (value) => {
  if (value && typeof value === 'object') { for (const child of Object.values(value)) frozen(child); Object.freeze(value) }
  return value
}

/** A Cordis service backed by its calling fiber and child effects; no new code loader or execution loop. */
export function createExtensionBridge(ctx, Service, { call, artifactCall, serviceCall, changed = () => {}, watchdogMs = 5000, affectedSessions = () => 0 }) {
  const registrations = new Map(), entries = new Map()
  const snapshot = () => [...entries.values()].map((entry) => copy(entry.state))
  const notify = (entry) => { entry.state.revision++; changed(snapshot()) }
  const track = (entry, work) => {
    entry.state.resources.calls++; notify(entry)
    const pending = Promise.resolve().then(work).finally(() => { entry.inflight.delete(pending); entry.state.resources.calls--; notify(entry) })
    entry.inflight.add(pending); return pending
  }
  const assertCurrent = (entry, phase = 'active') => {
    if (entries.get(entry.binding.instance.instanceId) !== entry || entry.abort.signal.aborted) throw new Error('stale-generation')
    if (entry.state.phase !== phase) throw new Error('inactive')
  }
  const resourceAllowed = (entry, kind) => {
    if (!['tools', 'subscriptions', 'schedules', 'calls'].includes(kind) || entry.abort.signal.aborted) throw new Error('invalid')
    if (kind === 'tools' && !entry.binding.lease.capabilities.includes('tools')) throw new Error('unsupported-capability')
  }
  const own = (entry, kind, dispose) => {
    resourceAllowed(entry, kind)
    if (typeof dispose !== 'function') throw new Error('invalid')
    let task
    entry.state.resources[kind]++
    const cleanup = () => task ??= Promise.resolve().then(dispose).then(() => {
      entry.state.resources[kind]--; notify(entry)
    }, (error) => { entry.cleanupFailed = true; throw error })
    entry.cleanups.push(cleanup)
    return { dispose: cleanup }
  }
  const cleanup = async (entry) => {
    entry.abort.abort()
    for (const dispose of [...entry.cleanups].reverse()) {
      try { await dispose() } catch { entry.cleanupFailed = true }
    }
  }
  const revoke = async (entry) => {
    // Admission closes synchronously, before an await, callback or Cordis disposal.
    entry.state.admitsCalls = false; entry.state.enabledIntent = false; entry.state.phase = 'stopping'; entry.state.stop = 'pending'
    entry.abort.abort(); notify(entry)
    try {
      await bounded((async () => { await cleanup(entry); await entry.fiber?.dispose(); await Promise.allSettled([...entry.inflight]) })(), watchdogMs)
      if (entry.cleanupFailed || Object.values(entry.state.resources).some((count) => count !== 0)) throw new Error('timeout')
      entry.state.phase = 'inactive'; entry.state.stop = 'disposed'; entry.state.affectedSessions = 0
    } catch {
      entry.state.phase = 'failed'; entry.state.stop = 'restart-required'; entry.state.error = 'timeout'; entry.state.affectedSessions = affectedSessions()
    }
    notify(entry)
  }
  class LcaService extends Service {
    constructor() { super(ctx, 'lca') }
    register(adapter) {
      const owner = this.ctx, configured = owner.fiber.entry
      // Resolve the actual Cordis caller; a package never supplies its own id or scope.
      const packageName = configured?.options?.name
      if (!packageName || configured.options.id !== `${packageName}:lca`
        // Cordis traces fibers through proxies: compare the live registry uid, not proxy identity.
        || owner.fiber.uid === null || ![...ctx.loader.entries()].some((item) => item === configured && (!item.fiber || item.fiber.uid === owner.fiber.uid))
        || !adapter || typeof adapter.prepare !== 'function' || typeof adapter.activate !== 'function') throw new Error('invalid')
      if (registrations.has(packageName)) throw new Error('conflict')
      const registration = { owner, adapter, packageName }
      let disposed = false
      const dispose = async () => {
        if (disposed) return
        disposed = true; registrations.delete(packageName)
        for (const entry of entries.values()) if (entry.registration === registration) await revoke(entry)
      }
      owner.effect(() => { registrations.set(packageName, registration); return dispose })
      return { dispose }
    }
  }
  const service = new LcaService()
  const reply = (error = null, extra = {}) => ({ states: snapshot(), handshake: null, reply: null, error, ...extra })
  return {
    service,
    states: snapshot,
    stateForPackage: (name) => { const entry = [...entries.values()].find((item) => item.binding.manifest.dsh.package === name); return entry ? copy(entry.state) : undefined },
    async control(input) {
      try {
        if (input.action === 'inspect') return reply()
        if (input.action === 'revoke') {
          const entry = entries.get(input.instance.instanceId)
          if (!entry || !sameInstance(entry.state.instance, input.instance)) throw new Error('stale-generation')
          if (entry.state.stop !== 'disposed') await revoke(entry)
          return reply(entry.state.stop === 'restart-required' ? 'timeout' : null)
        }
        if (input.action === 'prepare') {
          const binding = copy(input.binding), previous = entries.get(binding.instance.instanceId)
          if (previous && previous.binding.instance.generation >= binding.instance.generation) {
            if (sameInstance(previous.binding.instance, binding.instance) && previous.prepared && !previous.abort.signal.aborted
              && previous.signature === extensionDigest([binding.manifest, binding.artifactFingerprint, binding.adapterFingerprint, binding.config, binding.lease.scope, binding.lease.bindingId])) return reply(null, { handshake: copy(previous.handshake) })
            throw new Error('stale-generation')
          }
          if (previous && !previous.abort.signal.aborted) await revoke(previous)
          if (previous?.state.stop === 'restart-required') throw new Error('timeout')
          const registration = registrations.get(binding.manifest.dsh.package)
          if (!registration) throw new Error('unavailable')
          const state = { instance: copy(binding.instance), revision: 1, fingerprint: binding.artifactFingerprint, enabledIntent: true, phase: 'preparing', admitsCalls: false, error: null, stop: 'not-requested', affectedSessions: 0, resources: { tools: 0, subscriptions: 0, schedules: 0, calls: 0 } }
          const entry = { binding, registration, state, abort: new AbortController(), cleanups: [], stages: [], inflight: new Set(), prepared: false, cleanupFailed: false,
            signature: extensionDigest([binding.manifest, binding.artifactFingerprint, binding.adapterFingerprint, binding.config, binding.lease.scope, binding.lease.bindingId]) }
          entries.set(binding.instance.instanceId, entry); notify(entry)
          try {
            const handshake = await bounded(registration.adapter.prepare({ config: frozen(copy(binding.config)), signal: entry.abort.signal }), watchdogMs)
            assertCurrent(entry, 'preparing')
            if (!handshake || handshake.protocolVersion !== 1 || handshake.packageId !== binding.manifest.id || handshake.packageVersion !== binding.manifest.version
              || !Array.isArray(handshake.supportedCapabilities) || binding.manifest.capabilities.required.some((capability) => !handshake.supportedCapabilities.includes(capability))) throw new Error('unsupported-capability')
            entry.handshake = { protocolVersion: 1, packageId: handshake.packageId, packageVersion: handshake.packageVersion, supportedCapabilities: [...handshake.supportedCapabilities] }
            entry.prepared = true
            return reply(null, { handshake: copy(entry.handshake) })
          } catch (error) {
            await revoke(entry); entry.state.phase = 'failed'; entry.state.error = errorCode(error); notify(entry)
            return reply(entry.state.error)
          }
        }
        if (input.action === 'activate') {
          const binding = copy(input.binding), entry = entries.get(binding.instance.instanceId)
          if (!entry || !entry.prepared || !sameInstance(entry.binding.instance, binding.instance)
            || entry.signature !== extensionDigest([binding.manifest, binding.artifactFingerprint, binding.adapterFingerprint, binding.config, binding.lease.scope, binding.lease.bindingId])) throw new Error('stale-generation')
          if (entry.state.phase === 'active' && entry.binding.lease.id === binding.lease.id) return reply()
          assertCurrent(entry, 'preparing')
          entry.binding = binding; entry.state.phase = 'activating'; notify(entry)
          try {
            entry.fiber = entry.registration.owner.plugin({ name: 'lca-extension-activation', apply(child) {
              child.effect(() => () => cleanup(entry))
              return entry.registration.adapter.activate({ instance: frozen(copy(binding.instance)), bindingId: binding.lease.bindingId, scope: frozen(copy(binding.lease.scope)), config: frozen(copy(binding.config)), signal: entry.abort.signal,
                services: serviceCall && binding.manifest.service?.protocol === 'stdio-v1' ? { async call(submission) {
                  assertCurrent(entry)
                  if (!['service.describe', 'service.call'].includes(submission.method) || !binding.lease.capabilities.includes(submission.method === 'service.describe' ? 'service.describe' : 'service.read')) throw new Error('unsupported-capability')
                  const envelope = { protocolVersion: 1, instance: copy(binding.instance), bindingId: binding.lease.bindingId, capabilityLease: binding.lease.id,
                    operationId: submission.operationId, conversation: null, method: submission.method, payload: submission.payload }
                  envelope.requestHash = extensionDigest({ protocolVersion: 1, pluginId: binding.instance.pluginId, bindingId: envelope.bindingId, method: envelope.method, conversation: null, payload: envelope.payload })
                  const value = await bounded(track(entry, () => serviceCall(envelope)), 9500); assertCurrent(entry); return value
                } } : undefined,
                artifacts: artifactCall ? { async call(submission) {
                  assertCurrent(entry)
                  const capability = submission.method === 'artifacts.offer' ? 'artifacts.publish' : ['providers.register', 'providers.withdraw'].includes(submission.method) ? 'providers.register' : null
                  if (!capability || !binding.lease.capabilities.includes(capability)) throw new Error('unsupported-capability')
                  const envelope = { protocolVersion: 1, instance: copy(binding.instance), bindingId: binding.lease.bindingId, capabilityLease: binding.lease.id,
                    operationId: submission.operationId, conversation: submission.conversation, method: submission.method, payload: submission.payload }
                  envelope.requestHash = extensionDigest({ protocolVersion: 1, pluginId: binding.instance.pluginId, bindingId: envelope.bindingId, method: envelope.method, conversation: envelope.conversation, payload: envelope.payload })
                  const value = await bounded(track(entry, () => artifactCall(envelope)), watchdogMs); assertCurrent(entry); return value
                } } : undefined,
                stage(kind, register) { assertCurrent(entry, 'activating'); resourceAllowed(entry, kind); if (typeof register !== 'function') throw new Error('invalid'); entry.stages.push({ kind, register }) },
                own(kind, dispose) { if (!['activating', 'active'].includes(entry.state.phase)) throw new Error('inactive'); return own(entry, kind, dispose) },
                async call(submission) {
                  assertCurrent(entry)
                  const envelope = { protocolVersion: 1, instance: copy(binding.instance), bindingId: binding.lease.bindingId, capabilityLease: binding.lease.id,
                    operationId: submission.operationId, conversation: submission.conversation, method: submission.method, payload: submission.payload }
                  envelope.requestHash = extensionDigest({ protocolVersion: 1, pluginId: binding.instance.pluginId, bindingId: envelope.bindingId, method: envelope.method, conversation: envelope.conversation, payload: envelope.payload })
                  const value = await bounded(track(entry, () => call(envelope)), watchdogMs); assertCurrent(entry); return value
                },
              })
            } })
            await bounded(entry.fiber.await(), watchdogMs)
            assertCurrent(entry, 'activating')
            // Synchronous publication cannot interleave another ordinary event-loop task halfway through.
            for (const stage of entry.stages) own(entry, stage.kind, stage.register())
            entry.stages = []; entry.state.phase = 'active'; entry.state.admitsCalls = true; notify(entry)
            return reply()
          } catch (error) {
            await revoke(entry); entry.state.phase = 'failed'; entry.state.error = errorCode(error); notify(entry)
            return reply(entry.state.error)
          }
        }
        if (input.action === 'request' || input.action === 'artifact-request') {
          const request = input.request, entry = entries.get(request.instance.instanceId)
          if (!entry || !sameInstance(entry.binding.instance, request.instance) || entry.binding.lease.id !== request.capabilityLease || entry.binding.lease.bindingId !== request.bindingId) throw new Error('stale-generation')
          assertCurrent(entry)
          const handler = input.action === 'artifact-request' ? entry.registration.adapter.artifacts : entry.registration.adapter.request
          if (!handler) throw new Error('unsupported-capability')
          if (input.action === 'artifact-request' && !entry.binding.lease.capabilities.includes(request.method === 'artifacts.read' ? 'artifacts.publish' : 'providers.register')) throw new Error('unsupported-capability')
          if (input.action === 'request' && request.method === 'commands.invoke' && !entry.binding.lease.capabilities.includes('commands.handle')) throw new Error('unsupported-capability')
          const value = await bounded(track(entry, () => handler.call(entry.registration.adapter, copy(request), entry.abort.signal)), watchdogMs)
          assertCurrent(entry); return reply(null, input.action === 'artifact-request' ? { artifactReply: value } : { reply: value })
        }
        throw new Error('invalid')
      } catch (error) { return reply(errorCode(error)) }
    },
    async close() { for (const entry of [...entries.values()].reverse()) if (!entry.abort.signal.aborted) await revoke(entry) },
  }
}
