import { randomUUID } from 'node:crypto'
import type { Clock } from '../clock'
import type { ExtensionConversation, ExtensionError, ExtensionOperationReceipt, ExtensionScope, ExtensionSource } from '../../shared/extension-contract'
import type { ExtensionDecision, ExtensionFocusLink, ExtensionFollowup, ExtensionHostReply, ExtensionHostRequest, ExtensionPortRequest, ExtensionPortsView, ExtensionPresentation, ExtensionScheduleItem, ExtensionScheduleSnapshot } from '../../shared/extension-ports'
import { extensionHostReplySchema } from '../../shared/extension-ports'
import { extensionDigest } from '../../../dsh/lca-bridge/v2-files.js'
import { sameCallContext, type ExtensionCallContext } from './ports'
import type { ExtensionFact, ExtensionFactBinding, ExtensionPublication } from './ledger'

const same = (a: unknown, b: unknown) => extensionDigest(a) === extensionDigest(b)
const key = (binding: ExtensionFactBinding, id: string) => extensionDigest([binding.scope, binding.instance.pluginId, binding.bindingId, id])
const optionsHash = (decision: ExtensionDecision) => { const { optionsHash: _hash, ...value } = decision; void _hash; return extensionDigest(value) }
const terminal = (receipt: ExtensionOperationReceipt) => ['committed', 'rejected', 'cancelled'].includes(receipt.outcome)
type DecisionEntry = { binding: ExtensionFactBinding; decision: ExtensionDecision }
type Choice = Extract<ExtensionFact, { type: 'decision-choice' }>
type ScheduleEntry = { binding: ExtensionFactBinding; snapshot: ExtensionScheduleSnapshot; lastAsOfMs: number }
type Token = { client: string; binding: ExtensionFactBinding; conversation: ExtensionConversation; expires: number; kind: 'decision' | 'focus'; key: string; version: number; shown?: ExtensionPresentation }

/** Main-owned choices and schedule projections. No adapter code, model calls or implicit retries. */
export function createExtensionInteractions(options: {
  clock: Clock; scope(): ExtensionScope | null; conversation(): ExtensionConversation; blocked(): boolean
  context(binding: ExtensionFactBinding, allowNewGeneration?: boolean): ExtensionCallContext | undefined
  retired(binding: ExtensionFactBinding, sources: ExtensionSource[]): boolean
  append(fact: ExtensionFact): void; request(input: ExtensionHostRequest): Promise<ExtensionHostReply>; changed(): void
  safeText(text: string): string
  updates?(publications: ExtensionFollowup[], operationId: string, auth: ExtensionCallContext, current: () => boolean): Promise<void>
  focus?(link: ExtensionFocusLink): ExtensionError | undefined
  retireFocus?(): void
}) {
  const { clock } = options
  const decisions = new Map<string, DecisionEntry>(), withdrawn = new Map<string, number>(), schedules = new Map<string, ScheduleEntry>()
  const versions = new Map<string, { version: number; digest: string | null; confirmed: boolean }>(), cursors = new Map<string, string>()
  const choices = new Map<string, Choice>(), receipts = new Map<string, ExtensionOperationReceipt>(), tokens = new Map<string, Token>(), running = new Set<string>()
  const scoped = (binding: ExtensionFactBinding) => same(binding.scope, options.scope())
  const available = (entry: DecisionEntry) => !!options.context(entry.binding) && scoped(entry.binding) && entry.decision.expiresAtMs > clock.nowMs()
    && (withdrawn.get(key(entry.binding, entry.decision.id)) ?? 0) < entry.decision.version && !options.retired(entry.binding, [entry.decision.source])
  const operationFor = (entry: DecisionEntry) => {
    const rows = [...choices].filter(([, choice]) => key(choice.binding, choice.decision.id) === key(entry.binding, entry.decision.id))
    return rows.findLast(([id]) => !terminal(receipts.get(id)!)) ?? rows.findLast(([, choice]) => choice.decision.version === entry.decision.version)
  }
  const state = (entry: DecisionEntry): ExtensionPortsView['decisions'][number]['state'] => {
    const operation = operationFor(entry)
    if (operation && running.has(operation[0])) return 'submitting'
    if (operation) return terminal(receipts.get(operation[0])!) ? 'settled' : 'unavailable'
    if (entry.decision.expiresAtMs <= clock.nowMs() || (withdrawn.get(key(entry.binding, entry.decision.id)) ?? 0) >= entry.decision.version || options.retired(entry.binding, [entry.decision.source])) return 'stale'
    return available(entry) ? 'pending' : 'unavailable'
  }
  const validFocus = (entry: ScheduleEntry, item: ExtensionScheduleItem) => !!options.context(entry.binding) && scoped(entry.binding) && entry.snapshot.sourceHealth === 'ready'
    && item.kind === 'block' && item.state === 'confirmed' && item.time.kind === 'interval' && item.time.endsAtMs > clock.nowMs() && !options.retired(entry.binding, [item.source])
  const tokenFor = (client: string | undefined, kind: Token['kind'], id: string, version: number, binding: ExtensionFactBinding) => {
    if (!client || options.blocked()) return null
    const conversation = options.conversation()
    for (const [value, token] of tokens) if (token.expires <= clock.nowMs() || !same(token.conversation, conversation) || !options.context(token.binding)) tokens.delete(value)
    const existing = [...tokens].find(([, token]) => token.client === client && token.kind === kind && token.key === id && token.version === version && same(token.binding, binding))
    if (existing) return existing[0]
    if (tokens.size >= 2048) return null
    const value = randomUUID(); tokens.set(value, { client, kind, key: id, version, binding, conversation, expires: clock.nowMs() + 300000 }); return value
  }
  const token = (value: unknown, client: string, kind: Token['kind']) => {
    const found = typeof value === 'string' ? tokens.get(value) : undefined
    return found && found.client === client && found.kind === kind && found.expires > clock.nowMs() && same(found.conversation, options.conversation())
      && !options.blocked() && options.context(found.binding) ? found : undefined
  }
  const saveReceipt = (choice: Choice, receipt: ExtensionOperationReceipt) => options.append({ type: 'decision-operation', binding: choice.binding, receipt, receivedAtMs: clock.nowMs() })
  const acceptReply = (choice: Choice, raw: ExtensionHostReply) => {
    const reply = extensionHostReplySchema.safeParse(raw)
    if (!reply.success || reply.data.kind !== 'operation') return
    const receipt = reply.data.operation
    if (options.safeText(JSON.stringify(receipt)) !== JSON.stringify(receipt)) return
    if (receipt.operationId !== choice.receipt.operationId || receipt.requestHash !== choice.receipt.requestHash || receipt.bindingId !== choice.binding.bindingId) return
    const old = receipts.get(key(choice.binding, receipt.operationId))!
    if (terminal(old) && !same(old, receipt)) return
    saveReceipt(choice, receipt)
    return reply.data.publications ?? []
  }
  const apply = (fact: ExtensionFact) => {
    if (fact.type === 'publication') {
      const value = fact.publication, binding = fact.binding
      if (value.kind === 'decision') decisions.set(key(binding, value.decision.id), { binding, decision: value.decision })
      if (value.kind === 'decision-withdraw') withdrawn.set(key(binding, value.decision.id), Math.max(withdrawn.get(key(binding, value.decision.id)) ?? 0, value.decision.version))
      if (value.kind === 'schedule') {
        const id = key(binding, 'schedule'), old = schedules.get(id), input = value.snapshot
        cursors.set(key(binding, input.cursor), extensionDigest(input))
        const items = new Map((input.complete ? [] : old?.snapshot.items ?? []).map(item => [item.id, item]))
        if (input.sourceHealth === 'ready') {
          for (const item of input.items) { items.set(item.id, item); versions.set(key(binding, item.id), { version: item.version, digest: extensionDigest(item), confirmed: item.state === 'confirmed' || !!versions.get(key(binding, item.id))?.confirmed }) }
          for (const item of input.tombstones) { items.delete(item.id); versions.set(key(binding, item.id), { version: item.version, digest: null, confirmed: !!versions.get(key(binding, item.id))?.confirmed }) }
        }
        schedules.set(id, { binding, lastAsOfMs: input.asOfMs, snapshot: { ...input, complete: true, previousCursor: null,
          ...(input.sourceHealth !== 'ready' && old ? { window: old.snapshot.window, asOfMs: old.snapshot.asOfMs } : {}),
          items: input.sourceHealth === 'ready' ? [...items.values()] : old?.snapshot.items ?? [], tombstones: [] } })
      }
    }
    if (fact.type === 'decision-choice') { const id = key(fact.binding, fact.receipt.operationId); choices.set(id, fact); receipts.set(id, fact.receipt) }
    if (fact.type === 'decision-operation') receipts.set(key(fact.binding, fact.receipt.operationId), fact.receipt)
  }
  const prepare = (binding: ExtensionFactBinding, input: ExtensionPortRequest): { publication: ExtensionPublication } | { error: ExtensionError } | null => {
    if (input.method === 'decisions.publish') {
      const decision = input.payload, id = key(binding, decision.id), old = decisions.get(id)
      if (decision.source.bindingId !== binding.bindingId) return { error: 'scope-mismatch' }
      if (optionsHash(decision) !== decision.optionsHash) return { error: 'integrity-mismatch' }
      if (decision.expiresAtMs <= clock.nowMs() || decision.expiresAtMs > clock.nowMs() + 86400000) return { error: 'expired' }
      if (options.retired(binding, [decision.source])) return { error: 'source-retired' }
      if ((withdrawn.get(id) ?? 0) >= decision.version || old && (old.decision.version > decision.version || old.decision.version === decision.version && !same(old.decision, decision))) return { error: 'stale-version' }
      if (!old && [...decisions.values()].filter(entry => scoped(entry.binding) && state(entry) === 'pending').length >= 128) return { error: 'quota-exhausted' }
      return { publication: { kind: 'decision', decision } }
    }
    if (input.method === 'decisions.withdraw') {
      const old = decisions.get(key(binding, input.payload.id))
      if (old && old.decision.version > input.payload.version) return { error: 'stale-version' }
      return { publication: { kind: 'decision-withdraw', decision: input.payload } }
    }
    if (input.method === 'schedules.publish') {
      const snapshot = input.payload, previousEntry = schedules.get(key(binding, 'schedule')), previous = previousEntry?.snapshot
      const cursor = cursors.get(key(binding, snapshot.cursor))
      if (cursor && cursor !== extensionDigest(snapshot)) return { error: 'idempotency-conflict' }
      if (cursor && previous?.cursor !== snapshot.cursor) return { error: 'stale-version' }
      if (snapshot.asOfMs > clock.nowMs() + 60000 || previousEntry && snapshot.asOfMs < previousEntry.lastAsOfMs) return { error: 'stale-version' }
      if (!snapshot.complete && (!previous || previous.sourceHealth !== 'ready' || previous.cursor !== snapshot.previousCursor || !same(previous.window, snapshot.window))) return { error: 'stale-version' }
      for (const item of snapshot.items) {
        if (item.source.bindingId !== binding.bindingId) return { error: 'scope-mismatch' }
        if (options.retired(binding, [item.source])) return { error: 'source-retired' }
        const known = versions.get(key(binding, item.id))
        if (known && (known.version > item.version || known.version === item.version && known.digest !== extensionDigest(item))) return { error: 'stale-version' }
        if (item.state === 'proposed' && known?.confirmed) return { error: 'conflict' }
        if (item.replaces?.id === item.id) return { error: 'invalid' }
      }
      for (const item of snapshot.tombstones) { const known = versions.get(key(binding, item.id)); if (known && (item.version < known.version || item.version === known.version && known.digest !== null)) return { error: 'stale-version' } }
      const count = new Set([...(snapshot.complete ? [] : previous?.items.map(item => item.id) ?? []), ...snapshot.items.map(item => item.id)])
      for (const item of snapshot.tombstones) count.delete(item.id)
      if (count.size > 256) return { error: 'quota-exhausted' }
      return { publication: { kind: 'schedule', snapshot } }
    }
    return null
  }
  return {
    apply, prepare,
    busy: () => running.size > 0,
    view(client?: string): Pick<ExtensionPortsView, 'decisions' | 'schedules'> {
      return {
        decisions: [...decisions].filter(([, entry]) => scoped(entry.binding)).slice(-64).reverse().map(([id, entry]) => {
          const operation = operationFor(entry), current = state(entry)
          return { bindingId: entry.binding.bindingId, decision: entry.decision, state: current, operation: operation ? receipts.get(operation[0])! : null,
            viewToken: current === 'pending' ? tokenFor(client, 'decision', id, entry.decision.version, entry.binding) : null }
        }),
        schedules: [...schedules.values()].filter(entry => scoped(entry.binding)).slice(-16).map(entry => ({ bindingId: entry.binding.bindingId,
          snapshot: { ...entry.snapshot, sourceHealth: options.context(entry.binding) && !options.retired(entry.binding, entry.snapshot.items.map(item => item.source)) ? entry.snapshot.sourceHealth : 'stale' },
          focusTokens: Object.fromEntries(entry.snapshot.items.flatMap(item => { const token = validFocus(entry, item) ? tokenFor(client, 'focus', key(entry.binding, item.id), item.version, entry.binding) : null; return token ? [[item.id, token]] : [] })) })),
      }
    },
    presented(value: unknown, client: string): ExtensionError | undefined {
      const found = token(value, client, 'decision'), entry = found && decisions.get(found.key)
      if (!found || !entry || found.version !== entry.decision.version || state(entry) !== 'pending') return 'not-presented'
      if (found.shown) return
      const presentation: ExtensionPresentation = { id: randomUUID(), bindingId: entry.binding.bindingId, decisionId: entry.decision.id, version: entry.decision.version,
        optionsHash: entry.decision.optionsHash, clientId: client, viewToken: value as string, conversation: found.conversation, presentedAtMs: clock.nowMs() }
      options.append({ type: 'decision-presented', binding: entry.binding, decision: { id: entry.decision.id, version: entry.decision.version }, optionsHash: entry.decision.optionsHash,
        presentationId: presentation.id, clientId: client, conversation: found.conversation, atMs: clock.nowMs() })
      found.shown = presentation
    },
    choose(value: unknown, client: string, optionKey: string): ExtensionError | undefined {
      const found = token(value, client, 'decision'), entry = found && decisions.get(found.key)
      if (!found?.shown || !entry || found.version !== entry.decision.version || state(entry) !== 'pending' || !same(found.shown.optionsHash, entry.decision.optionsHash)) return 'not-presented'
      if (!entry.decision.options.some(option => option.key === optionKey)) return 'invalid'
      const auth = options.context(entry.binding)
      if (!auth?.lease.capabilities.includes('decisions.resolve')) return 'permission-denied'
      const operationId = randomUUID(), conversation = found.conversation, now = clock.nowMs(), { optionsHash: _hash, ...decision } = entry.decision; void _hash
      const requestHash = extensionDigest({ protocolVersion: 1, pluginId: entry.binding.instance.pluginId, bindingId: entry.binding.bindingId, method: 'decisions.resolve', conversation, payload: { decision, optionKey } })
      const proof = { id: randomUUID(), presentation: found.shown, optionKey, operationId, requestHash, chosenAtMs: now, expiresAtMs: Math.min(entry.decision.expiresAtMs, now + 60000) }
      const choice: Choice = { type: 'decision-choice', binding: entry.binding, decision: entry.decision, optionKey, presentationId: proof.presentation.id, conversation,
        receipt: { operationId, requestHash, bindingId: entry.binding.bindingId, outcome: 'outcome_unknown', effect: 'possible', error: 'outcome-unknown', atMs: now, externalReceiptId: null, versions: [] } }
      options.append(choice)
      const id = key(entry.binding, operationId); running.add(id); options.changed()
      void (async () => {
        try {
          if (!sameCallContext(options.context(entry.binding), auth) || !same(conversation, options.conversation()) || options.blocked() || !available(entry) || decisions.get(found.key) !== entry) {
            saveReceipt(choice, { ...choice.receipt, outcome: 'cancelled', effect: 'none', error: 'cancelled', atMs: clock.nowMs() }); return
          }
          const reply = await options.request({ protocolVersion: 1, instance: auth.lease.instance, bindingId: auth.lease.bindingId, capabilityLease: auth.lease.id, operationId, requestHash, conversation,
            method: 'decisions.resolve', payload: { decision: entry.decision, proof } })
          // A late response is not a new authorization. Retain uncertainty until an explicit read.
          const current = () => sameCallContext(options.context(entry.binding), auth) && same(conversation, options.conversation()) && !options.blocked()
          if (current() && available(entry) && decisions.get(found.key) === entry) {
            const publications = acceptReply(choice, reply)
            // A refreshed decision/source may invalidate the old card. Persist
            // its receipt BEFORE processing updates, so that cannot lose it.
            if (publications?.length) await options.updates?.(publications, operationId, auth, current)
          }
        } catch { /* Preserve outcome_unknown. Never submit another write. */ }
        finally { running.delete(id); options.changed() }
      })()
    },
    reconcile(operationId: string): ExtensionError | undefined {
      const row = [...choices].find(([, choice]) => scoped(choice.binding) && choice.receipt.operationId === operationId)
      if (!row || options.blocked()) return 'unavailable'
      const [id, choice] = row, auth = options.context(choice.binding, true)
      if (!auth?.lease.capabilities.includes('service.read')) return 'permission-denied'
      if (running.has(id)) return 'busy'
      if (terminal(receipts.get(id)!)) return
      const conversation = options.conversation(), payload = { operationId, requestHash: choice.receipt.requestHash }
      const requestHash = extensionDigest({ protocolVersion: 1, pluginId: auth.lease.instance.pluginId, bindingId: auth.lease.bindingId, method: 'operations.reconcile', conversation, payload })
      running.add(id); options.changed()
      void options.request({ protocolVersion: 1, instance: auth.lease.instance, bindingId: auth.lease.bindingId, capabilityLease: auth.lease.id, operationId: randomUUID(), requestHash, conversation, method: 'operations.reconcile', payload })
        .then(async reply => {
          const current = () => sameCallContext(options.context(choice.binding, true), auth) && same(conversation, options.conversation()) && !options.blocked()
          if (current()) { const publications = acceptReply(choice, reply); if (publications?.length) await options.updates?.(publications, operationId, auth, current) }
        })
        .catch(() => {}).finally(() => { running.delete(id); options.changed() })
    },
    focus(value: unknown, client: string): ExtensionError | undefined {
      const found = token(value, client, 'focus')
      if (!found) return 'not-presented'
      const entry = schedules.get(key(found.binding, 'schedule')), item = entry?.snapshot.items.find(item => key(found.binding, item.id) === found.key && item.version === found.version)
      if (!entry || !item || !validFocus(entry, item) || !item.planId || !item.blockId) return 'stale-version'
      if (!options.focus) return 'unavailable'
      const error = options.focus({ bindingId: entry.binding.bindingId, itemId: item.id, version: item.version, planId: item.planId, blockId: item.blockId, title: item.title })
      if (!error) for (const [value, other] of tokens) if (other.kind === 'focus' && other.key === found.key) tokens.delete(value)
      return error
    },
    focusCurrent(link: ExtensionFocusLink) {
      return !options.blocked() && [...schedules.values()].some(entry => entry.binding.bindingId === link.bindingId && entry.snapshot.items.some(item => item.id === link.itemId && item.version === link.version
        && item.planId === link.planId && item.blockId === link.blockId && item.title === link.title && validFocus(entry, item)))
    },
    retireConversation() { tokens.clear(); options.retireFocus?.() },
    releaseClient(client: string) { for (const [id, token] of tokens) if (token.client === client) tokens.delete(id) },
  }
}
