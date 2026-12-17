import type { SceneGate } from './scene-gate'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { z } from 'zod'
import { directory, regular } from '../backup/paths'
import { managedArtifactsRuntimePath, retiredLegacyRuntimePath, sameHistoryOwner, readExtensionHistory, readHistoryArtifact, type HistoryOwner } from '../extensions/history'
import { ARTIFACT_CHUNK_BYTES, sceneReceiptSchema, artifactDescriptorSchema, artifactHostReplySchema, artifactHostRequestSchema, artifactOfferSchema, artifactPortRequestSchema, artifactProviderCommandSchema, artifactProviderInputSchema, artifactProvidersViewSchema, artifactTaskRequestSchema, artifactTaskStateSchema, artifactUserReadRequestSchema,
  type ArtifactCacheKey, type ArtifactDescriptor, type ArtifactFallback, type ArtifactHostRequest, type ArtifactHostReply, type ArtifactOffer, type ArtifactPortReply, type ArtifactPortRequest, type ArtifactProviderBinding, type ArtifactProviderCommand, type ArtifactProviderDeclaration, type ArtifactProviderInput, type ArtifactProviderSelection, type ArtifactProvidersView, type ArtifactReservation, type ArtifactTaskRequest, type ArtifactTaskState, type ArtifactUserRead } from '../../shared/artifact-providers'
import type { ExtensionConversation, ExtensionError, ExtensionLifecycle, ExtensionScope, ExtensionSource } from '../../shared/extension-contract'
import type { Clock } from '../clock'
import type { ExtensionCallContext } from '../extensions/ports'
import { extensionDigest } from '../../../dsh/lca-bridge/v2-files.js'
import type { ArtifactBudget } from './budget'
import { openArtifactFacts } from './facts'
import { artifactFactSchema, type ArtifactFact } from './ledger'
import { ArtifactFailure, createManagedArtifactStore, offerForStoredArtifact, MANAGED_ARTIFACT_MIME } from './managed-store'

const same = (a: unknown, b: unknown) => extensionDigest(a) === extensionDigest(b)
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
const providerKey = (scope: ExtensionScope, value: Pick<ArtifactProviderBinding, 'id' | 'bindingId'>) => extensionDigest([scope, value.bindingId, value.id])
const selectedKey = (scope: ExtensionScope, kind: ArtifactProviderSelection['kind']) => extensionDigest([scope, kind])
const stable = ({ instance: _instance, ...binding }: ArtifactProviderBinding) => { void _instance; return binding }
const terminal = (state: ArtifactTaskState) => ['ready', 'failed', 'cancelled'].includes(state.status)
const errorCode = (error: unknown): ExtensionError => error instanceof ArtifactFailure ? error.code : 'unavailable'
type Provider = { scope: ExtensionScope; declaration: ArtifactProviderDeclaration; binding: ArtifactProviderBinding; withdrawn: boolean }
export type ArtifactHostExecutor = (input: { taskId: string; request: ArtifactTaskRequest; input: ArtifactProviderInput; deadlineAtMs: number }) => Promise<
  | { kind: 'ready' | 'candidate'; mime: ArtifactOffer['mime']; title?: string; bytes: Buffer }
  | { kind: 'failed'; error: ExtensionError; effect?: 'none' | 'possible' }
>
type HostProvider = { declaration: ArtifactProviderDeclaration; binding: ArtifactProviderBinding; execute: ArtifactHostExecutor; withdrawn: boolean }
const hostKey = (value: Pick<ArtifactProviderBinding, 'id' | 'bindingId'>) => extensionDigest(['host', value.bindingId, value.id])
type Task = Extract<ArtifactFact, { kind: 'task' }>
type SceneRecovery = { gate: SceneGate; valid(): boolean }
type SceneRecoveryResolver = (request: ArtifactTaskRequest) => SceneRecovery | undefined
type Stored = { descriptor: ArtifactDescriptor; hidden: boolean; historical?: boolean }
type Permit = { scope: ExtensionScope; conversation: ExtensionConversation | null; input: ArtifactProviderInput; sources: ExtensionSource[]; usage: ArtifactDescriptor['usage']; expires: number; valid(): boolean }
/** Opaque in-process object identity. It is never serialized or accepted over IPC. */
export type ArtifactInputPermit = Readonly<{ id: string }>

/** Publish a complete validated fact chain. The ready directory can finish either rename after a crash. */
export function openRuntimeFacts<T>(dataDir: string, path: string, schema: z.ZodType<T>, legacy: string | null,
  migrate: (rows: readonly T[]) => readonly T[]) {
  directory(dataDir, dirname(join(dataDir, path)))
  const root = directory(dataDir, join(dataDir, path))
  const facts = join(root, 'facts.jsonl'), identity = join(root, 'facts-identity.json')
  const ready = join(root, '.legacy-facts-ready')
  if (legacy && !existsSync(facts) && !existsSync(identity) && !existsSync(ready)
    && (existsSync(join(legacy, 'facts.jsonl')) || existsSync(join(legacy, 'facts-identity.json')))) {
    const rows = migrate(openArtifactFacts(legacy, 'facts', schema).records())
    const temp = mkdtempSync(join(root, '.legacy-facts-'))
    const seed = openArtifactFacts(temp, 'facts', schema)
    for (const row of rows) seed.append(row)
    renameSync(temp, ready)
  }
  if (!existsSync(facts) && existsSync(ready)) {
    directory(dataDir, ready)
    const stagedIdentity = join(ready, 'facts-identity.json'), stagedFacts = join(ready, 'facts.jsonl')
    if (existsSync(stagedIdentity) && existsSync(identity)) throw new ArtifactFailure('unavailable')
    if (existsSync(stagedIdentity)) renameSync(regular(dataDir, stagedIdentity, 1024), identity)
    if (existsSync(stagedFacts)) renameSync(regular(dataDir, stagedFacts, 32 * 1024 * 1024), facts)
    rmdirSync(ready)
  }
  return openArtifactFacts(root, 'facts', schema)
}

export function createArtifactHub(options: {
  dataDir: string; clock: Clock; budget: ArtifactBudget; scope(): ExtensionScope | null; conversation(): ExtensionConversation
  historyOwner?(): HistoryOwner
  worldAllowed?(worldId: string): boolean
  worldScope?(worldId: string): ExtensionScope | null
  hasHistoricalBytes?(descriptor: ArtifactDescriptor): boolean
  readHistoricalBytes?(descriptor: ArtifactDescriptor): Buffer | null
  blocked(): boolean; quiet(): boolean; safeText(text: string): string; changed(): void
  sourceAllowed(scope: ExtensionScope, source: ExtensionSource, purpose: 'new-use' | 'stored-read'): boolean
  fallbackAllowed(assetId: string, scope?: ExtensionScope): boolean
  request(input: ArtifactHostRequest): Promise<ArtifactHostReply>
}) {
  const { clock, budget } = options
  let ledger: ReturnType<typeof openArtifactFacts<ArtifactFact>> | undefined, store: ReturnType<typeof createManagedArtifactStore> | undefined
  const initialOwner = options.historyOwner?.() ?? options.scope()?.owner
  const runtimeOwner = initialOwner && { userId: initialOwner.userId, characterId: initialOwner.characterId }
  const currentScope = () => {
    const scope = options.scope()
    return scope && runtimeOwner && !sameHistoryOwner(scope.owner, runtimeOwner) ? null : scope
  }
  const path = runtimeOwner ? managedArtifactsRuntimePath(runtimeOwner) : 'managed-artifacts'
  const reserveIntent = join(options.dataDir, path, 'pending-reserve.json')
  const legacy = runtimeOwner && !existsSync(join(options.dataDir, retiredLegacyRuntimePath(runtimeOwner))) ? join(options.dataDir, 'managed-artifacts') : null
  try {
    const ownerStore = createManagedArtifactStore(options.dataDir, undefined, runtimeOwner)
    store = ownerStore
    ledger = openRuntimeFacts(options.dataDir, path, artifactFactSchema, legacy, rows => {
      const owned = rows.filter(row => {
        const scope = row.kind === 'artifact' ? row.descriptor.scope : row.kind === 'task' ? row.request.scope : row.scope
        return sameHistoryOwner(scope.owner, runtimeOwner!)
      })
      for (const row of owned) {
        if (row.kind !== 'artifact') continue
        const descriptor = row.descriptor, blob = join(legacy!, 'blobs', descriptor.ref.sha256 + '.blob')
        if (existsSync(blob)) ownerStore.write(offerForStoredArtifact(descriptor), readFileSync(regular(options.dataDir, blob, descriptor.bytes)))
      }
      return owned
    })
  } catch { /* Preserve failed storage and expose no new authority. */ }
  const providers = new Map<string, Provider>(), selections = new Map<string, ArtifactProviderSelection>(), tasks = new Map<string, Task>(), artifacts = new Map<string, Stored>()
  const publications = new Map<string, Extract<ArtifactFact, { kind: 'publication' }>>(), offers = new Map<string, ArtifactOffer>(), active = new Map<string, ExtensionCallContext>()
  const importing = new Set<string>()
  const importFailures = new Map<string, ExtensionError>()
  const tokens = new Map<string, { client: string; id: string; scope: ExtensionScope; expires: number; hidden: boolean }>()
  const permits = new WeakMap<ArtifactInputPermit, Permit>(), running = new Set<string>(), timers = new Map<string, () => void>()
  const sceneGates = new Map<string, SceneGate>()
  let sceneRecovery: SceneRecoveryResolver | undefined
  const validity = new Map<string, () => boolean>()
  const readSnapshots = new Map<string, { bytes: Buffer; nextOffset: number }>()
  let closed = !ledger || !store, revision = 0, imports = 0
  let viewScope: { value: ExtensionScope | null } | undefined
  const hostProviders = new Map<string, HostProvider>()
  const overriddenTasks = new Set<string>()
  const baseScope = () => (viewScope ? viewScope.value : currentScope())
  const scoped = (scope: ExtensionScope) => {
    if (runtimeOwner && !sameHistoryOwner(scope.owner, runtimeOwner)) return false
    const base = baseScope()
    if (base && same(scope, base)) return true
    if (scope.worldId !== null && options.worldAllowed?.(scope.worldId)) {
      const expected = options.worldScope?.(scope.worldId) ?? (base ? { ...base, worldId: scope.worldId } : null)
      return !!expected && same(scope, expected)
    }
    return false
  }
  const belongs = (entry: Stored) => entry.historical ? entry.descriptor.scope.owner.userId === options.historyOwner?.().userId
    && entry.descriptor.scope.owner.characterId === options.historyOwner?.().characterId : scoped(entry.descriptor.scope)
  const isScene = (scope: ExtensionScope, usage: ArtifactOffer['usage'], mime: ArtifactOffer['mime']) =>
    scope.worldId !== null && usage === 'illustration' && mime === 'image/png'
  const verified = ({ scope, usage, mime, origin, ref }: ArtifactDescriptor) => {
    if (!isScene(scope, usage, mime)) return true
    return origin.kind === 'provider' && origin.sceneReceipt?.imageHash === ref.sha256 &&
      origin.sceneReceipt.requestHash === origin.requestHash
  }
  const readable = (entry: Stored) => verified(entry.descriptor) && belongs(entry) && (!!entry.historical || sourcesAllowed(entry.descriptor.scope, entry.descriptor.sources, 'stored-read'))
  const sourcesAllowed = (scope: ExtensionScope, sources: ExtensionSource[], purpose: 'new-use' | 'stored-read' = 'new-use') => sources.every(source => options.sourceAllowed(scope, source, purpose))
  const publicationKey = (scope: ExtensionScope, request: Pick<ArtifactPortRequest, 'bindingId' | 'operationId'>) => extensionDigest([scope, request.bindingId, request.operationId])
  const apply = (row: ArtifactFact) => {
    revision++
    if (row.kind === 'publication') {
      publications.set(publicationKey(row.scope, row.request), row)
      const input = row.request
      if (input.method === 'providers.register') providers.set(providerKey(row.scope, { id: input.payload.id, bindingId: input.bindingId }), { scope: row.scope, declaration: input.payload, binding: { id: input.payload.id, version: input.payload.version, bindingId: input.bindingId, instance: input.instance }, withdrawn: false })
      if (input.method === 'providers.withdraw') { const entry = providers.get(providerKey(row.scope, { id: input.payload.id, bindingId: input.bindingId })); if (entry) entry.withdrawn = true }
      if (input.method === 'artifacts.offer') offers.set(providerKey(row.scope, { id: input.payload.id, bindingId: input.bindingId }), input.payload)
    }
    if (row.kind === 'selection') selections.set(selectedKey(row.scope, row.selection.kind), row.selection)
    if (row.kind === 'task') {
      const old = tasks.get(row.state.id)
      if (row.state.id !== row.request.id || row.state.generationId !== row.request.generationId || !same(row.state.provider, row.request.selection.provider)
        || row.locator.taskId !== row.request.id || row.locator.generationId !== row.request.generationId || row.locator.operationId !== row.request.operationId || row.locator.requestHash !== row.request.requestHash
        || old && (!same(old.request, row.request) || row.state.revision !== old.state.revision + 1) || !old && row.state.revision !== 1) throw new ArtifactFailure('integrity-mismatch')
      if (terminal(row.state) || row.state.waitEnded === 'superseded') overriddenTasks.delete(row.state.id)
      tasks.set(row.state.id, row)
    }
    if (row.kind === 'artifact') { if (artifacts.has(row.descriptor.ref.id)) throw new ArtifactFailure('idempotency-conflict'); artifacts.set(row.descriptor.ref.id, { descriptor: row.descriptor, hidden: false }) }
    if (row.kind === 'visibility') { const entry = artifacts.get(row.id); if (!entry || !same(entry.descriptor.scope, row.scope)) throw new ArtifactFailure('scope-mismatch'); entry.hidden = row.hidden }
    if (row.kind === 'import-failure') importFailures.set(publicationKey(row.scope, row), row.error)
  }
  const failClosed = () => {
    if (!closed) revision++
    closed = true; tokens.clear(); readSnapshots.clear(); for (const stop of timers.values()) stop(); timers.clear(); validity.clear(); sceneGates.clear()
  }
  const append = (row: ArtifactFact) => { try { if (closed || !ledger) throw new ArtifactFailure('unavailable'); ledger.append(row); apply(row) } catch (error) { failClosed(); throw error } }
  try { for (const row of ledger?.records() ?? []) apply(row) } catch { failClosed() }
  try { const owner = options.historyOwner?.(); if (owner) for (const row of readExtensionHistory(options.dataDir, owner).artifacts) {
    const existing = artifacts.get(row.descriptor.ref.id)
    // A local pre-restore ledger may still describe this immutable file while
    // its source is unavailable. The restored copy grants user viewing only.
    if (!existing || !readable(existing) && same(existing.descriptor.ref, row.descriptor.ref)) {
      artifacts.set(row.descriptor.ref.id, { ...row, hidden: row.hidden || !!existing?.hidden, historical: true })
    }
  } } catch { /* A damaged read-only archive cannot grant access or disable core services. */ }
  const context = (scope: ExtensionScope, binding: ArtifactProviderBinding, allowNewInstance = false) => {
    const auth = active.get(binding.bindingId)
    return !closed && scoped(scope) && auth?.current() && auth.lease.phase === 'active' && auth.lease.bindingId === binding.bindingId && same(auth.lease.scope, scope)
      && (allowNewInstance ? auth.lease.instance.pluginId === binding.instance.pluginId : same(auth.lease.instance, binding.instance)) ? auth : undefined
  }
  const available = (entry: Provider) => !entry.withdrawn && !!context(entry.scope, entry.binding) && ['artifacts.publish', 'providers.register'].every(capability => (active.get(entry.binding.bindingId)?.lease.capabilities as readonly string[] | undefined)?.includes(capability))
  const selectionFor = (scope: ExtensionScope, kind: ArtifactProviderSelection['kind']) => selections.get(selectedKey(scope, kind))
  const updateTask = (entry: Task, patch: Partial<ArtifactTaskState>, locator = entry.locator) => {
    const state = artifactTaskStateSchema.parse({ ...entry.state, ...patch, revision: entry.state.revision + 1, updatedAtMs: Math.max(entry.state.updatedAtMs, clock.nowMs()) })
    const next: Task = { ...entry, state, locator }
    append(next)
    if (terminal(state) || state.status === 'outcome_unknown') sceneGates.delete(state.id)
    return next
  }
  const endWait = (entry: Task, reason: ArtifactTaskState['waitEnded']) => {
    if (terminal(entry.state) || entry.state.status === 'outcome_unknown') return entry
    timers.get(entry.state.id)?.(); timers.delete(entry.state.id)
    const reservation = budget.get(entry.state.reservation.id)
    if (!reservation || reservation.ledgerId !== entry.state.reservation.ledgerId) throw new ArtifactFailure('unavailable')
    if (entry.state.attemptedAtMs === null && ['reserved', 'released'].includes(reservation.state)) { validity.delete(entry.state.id); return updateTask(entry, { status: 'cancelled', reservation: budget.release(reservation.id), waitEnded: reason, error: 'cancelled' }) }
    return updateTask(entry, { status: 'outcome_unknown', attemptedAtMs: entry.state.attemptedAtMs ?? clock.nowMs(), reservation: budget.uncertain(reservation.id), waitEnded: reason, error: 'outcome-unknown' })
  }
  const resolveProviderScope = (scope: ExtensionScope, binding: ArtifactProviderBinding) => {
    if (providers.has(providerKey(scope, binding))) return scope
    if (scope.worldId !== null) {
      const parent = { ...scope, worldId: null }
      if (providers.has(providerKey(parent, binding))) return parent
    }
    return scope
  }
  const taskReason = (entry: Task): ArtifactTaskState['waitEnded'] | null => {
    if (!scoped(entry.request.scope)) return 'disabled'
    const host = hostProviders.get(hostKey(entry.state.provider))
    if (host) {
      if (host.withdrawn || !same(host.binding, entry.state.provider)) return 'disabled'
    } else {
      const pScope = resolveProviderScope(entry.request.scope, entry.state.provider)
      if (!context(pScope, entry.state.provider)) return 'disabled'
      const provider = providers.get(providerKey(pScope, entry.state.provider))
      if (!provider || !available(provider) || !same(provider.binding, entry.state.provider)) return 'disabled'
      if (!overriddenTasks.has(entry.state.id) && !same(selectionFor(entry.request.scope, entry.request.selection.kind), entry.request.selection)) return 'superseded'
    }
    if (!sourcesAllowed(entry.request.scope, entry.request.sources)) return 'source-retired'
    if (entry.request.conversation && !same(entry.request.conversation, options.conversation()) || validity.has(entry.state.id) && !validity.get(entry.state.id)!()) return 'superseded'
    if (clock.nowMs() >= entry.request.deadlineAtMs) return 'timeout'
    if (options.blocked()) return 'disabled'
    return null
  }
  const invalidate = () => {
    if (closed) return
    try {
      for (const entry of tasks.values()) if (!terminal(entry.state) && entry.state.status !== 'outcome_unknown') { const reason = taskReason(entry); if (reason) endWait(entry, reason) }
      for (const [id, token] of tokens) { const entry = artifacts.get(token.id); if (token.expires <= clock.nowMs() || !entry || !belongs(entry)) tokens.delete(id) }
      for (const id of readSnapshots.keys()) { const token = tokens.get(id), entry = token && artifacts.get(token.id); if (!entry || !readable(entry)) readSnapshots.delete(id) }
    } catch { failClosed() }
  }
  // Restart never replays a start. Even a crash between budget charge and task fsync is unknown.
  if (!closed) try {
    if (existsSync(reserveIntent)) {
      const { taskId } = JSON.parse(readFileSync(regular(options.dataDir, reserveIntent, 1024), 'utf8'))
      if (typeof taskId !== 'string') throw new ArtifactFailure('unavailable')
      if (!tasks.has(taskId)) {
        const reservation = budget.getByTaskId(taskId)
        if (reservation?.ledgerId === budget.id && reservation.state === 'reserved') budget.release(reservation.id)
      }
      unlinkSync(reserveIntent)
    }
    for (const entry of tasks.values()) {
      const reservation = budget.get(entry.state.reservation.id)
      if (!reservation || reservation.ledgerId !== entry.state.reservation.ledgerId || terminal(entry.state) && !same(reservation, entry.state.reservation)) throw new ArtifactFailure('unavailable')
      if (terminal(entry.state)) continue
      if (entry.request.scope.worldId !== null && !selectionFor(entry.request.scope, entry.request.selection.kind)
        && !['superseded', 'source-retired'].includes(entry.state.waitEnded)) overriddenTasks.add(entry.state.id)
      if (entry.state.status !== 'outcome_unknown') endWait(entry, 'disabled')
      else if (reservation.state !== 'uncertain') updateTask(entry, { reservation: budget.uncertain(reservation.id) })
    }
  } catch { failClosed() }
  const timedRequest = async (input: ArtifactHostRequest, expires: number) => {
    if (expires <= clock.nowMs()) throw new ArtifactFailure('timeout')
    let stop: (() => void) | undefined
    try { return artifactHostReplySchema.parse(await Promise.race([options.request(artifactHostRequestSchema.parse(input)), new Promise<never>((_, reject) => { stop = clock.after(Math.min(10_000, expires - clock.nowMs()), () => reject(new ArtifactFailure('timeout'))) })])) } finally { stop?.() }
  }
  const envelope = (auth: ExtensionCallContext, method: ArtifactHostRequest['method'] | ArtifactPortRequest['method'], payload: unknown, conversation: ExtensionConversation | null) => ({ protocolVersion: 1 as const, instance: auth.lease.instance, bindingId: auth.lease.bindingId, capabilityLease: auth.lease.id, operationId: randomUUID(), conversation,
    requestHash: extensionDigest({ protocolVersion: 1, pluginId: auth.lease.instance.pluginId, bindingId: auth.lease.bindingId, method, conversation, payload }) })
  const fetchOffer = async (offer: ArtifactOffer, auth: ExtensionCallContext, current: () => boolean) => {
    if (!(MANAGED_ARTIFACT_MIME as readonly string[]).includes(offer.mime)) throw new ArtifactFailure('unsupported-capability')
    if (!current() || !auth.lease.capabilities.includes('artifacts.publish')) throw new ArtifactFailure('lease-revoked')
    if (offer.expiresAtMs <= clock.nowMs() || offer.createdAtMs > clock.nowMs() + 60000 || offer.expiresAtMs > clock.nowMs() + 24 * 3600000) throw new ArtifactFailure('expired')
    const grant = { id: randomUUID(), offer, scope: auth.lease.scope, bindingId: auth.lease.bindingId, instance: auth.lease.instance, maximumBytes: offer.bytes, expiresAtMs: Math.min(offer.expiresAtMs, clock.nowMs() + 60000) }
    const bytes = Buffer.alloc(offer.bytes)
    for (let offset = 0; offset < bytes.length;) {
      if (!current()) throw new ArtifactFailure('lease-revoked')
      const payload = { grant, offset, maximumBytes: Math.min(ARTIFACT_CHUNK_BYTES, bytes.length - offset) }
      const reply = await timedRequest({ ...envelope(auth, 'artifacts.read', payload, null), method: 'artifacts.read', payload }, grant.expiresAtMs)
      if (!current() || clock.nowMs() >= grant.expiresAtMs) throw new ArtifactFailure('lease-revoked')
      if (reply.kind !== 'chunk') throw new ArtifactFailure(reply.kind === 'error' ? reply.error : 'invalid')
      const chunk = reply.chunk, buffer = Buffer.from(chunk.base64, 'base64')
      if (chunk.grantId !== grant.id || chunk.offerId !== offer.id || chunk.offset !== offset || chunk.totalBytes !== bytes.length || chunk.bytes !== payload.maximumBytes || buffer.length !== chunk.bytes || hash(buffer) !== chunk.sha256) throw new ArtifactFailure('integrity-mismatch')
      buffer.copy(bytes, offset); offset += buffer.length
    }
    if (!current()) throw new ArtifactFailure('lease-revoked')
    if (hash(bytes) !== offer.sha256) throw new ArtifactFailure('integrity-mismatch')
    return bytes
  }
  const inspectScene = async (bytes: Buffer, request: ArtifactTaskRequest, recovery?: { gate: SceneGate; deadline: number }) => {
    if (!isScene(request.scope, request.usage, request.output.mime)) return { bytes, sceneReceipt: undefined }
    const deadline = recovery?.deadline ?? request.deadlineAtMs
    const gate = recovery?.gate ?? sceneGates.get(request.id)
    if (!gate || clock.nowMs() >= deadline) return
    const approved = await gate(bytes, request, deadline)
    if (!approved || request.cache?.namespace !== 'world-scene') return
    const receipt = sceneReceiptSchema.parse(approved.receipt)
    if (receipt.requestHash !== request.requestHash || receipt.imageHash !== hash(approved.bytes)
      || receipt.visitId !== request.cache.visitId || receipt.briefHash !== request.cache.parametersHash
      || approved.bytes.length > request.output.maximumBytes || clock.nowMs() >= deadline) return
    return { bytes: approved.bytes, sceneReceipt: receipt }
  }
  const persistArtifact = (offer: ArtifactOffer, scope: ExtensionScope, origin: ArtifactDescriptor['origin']) => {
    const descriptor = artifactDescriptorSchema.parse({ ref: { id: randomUUID(), sha256: offer.sha256 }, title: offer.title, mime: offer.mime, bytes: offer.bytes, scope, sources: offer.sources, usage: offer.usage, worldEffect: 'none', createdAtMs: clock.nowMs(), origin })
    if (artifacts.size >= 4096 || options.safeText(JSON.stringify(descriptor)) !== JSON.stringify(descriptor)) throw new ArtifactFailure('quota-exhausted')
    append({ kind: 'artifact', descriptor }); return descriptor
  }
  const publish = async (raw: ArtifactPortRequest, auth: ExtensionCallContext): Promise<ArtifactPortReply> => {
    const parsed = artifactPortRequestSchema.safeParse(raw)
    if (closed) return { ok: false, error: 'unavailable' }
    if (!parsed.success) return { ok: false, error: 'invalid' }
    const input = parsed.data, scope = auth.lease.scope
    const base = baseScope()
    if (!auth.current() || auth.lease.phase !== 'active' || !base || !same(scope, base) || input.capabilityLease !== auth.lease.id || input.bindingId !== auth.lease.bindingId || !same(input.instance, auth.lease.instance)) return { ok: false, error: 'scope-mismatch' }
    if (input.conversation && !same(input.conversation, options.conversation())) return { ok: false, error: 'stale-conversation' }
    const capability = input.method === 'artifacts.offer' ? 'artifacts.publish' : 'providers.register'
    if (!auth.lease.capabilities.includes(capability)) return { ok: false, error: 'permission-denied' }
    if (input.requestHash !== envelope(auth, input.method, input.payload, input.conversation).requestHash) return { ok: false, error: 'integrity-mismatch' }
    if (options.safeText(JSON.stringify(input.payload)) !== JSON.stringify(input.payload)) return { ok: false, error: 'invalid' }
    active.set(input.bindingId, auth)
    const pubKey = publicationKey(scope, input), prior = publications.get(pubKey), status = input.method === 'providers.register' ? 'registered' : input.method === 'providers.withdraw' ? 'withdrawn' : 'offered'
    if (prior) {
      if (prior.request.requestHash !== input.requestHash) return { ok: false, error: 'idempotency-conflict' }
      const failure = importFailures.get(pubKey)
      if (failure) return { ok: false, error: failure }
      if (importing.has(pubKey)) return { ok: false, error: 'busy' }
      const imported = input.method !== 'artifacts.offer' || [...artifacts.values()].some(({ descriptor }) => same(scope, descriptor.scope)
        && descriptor.origin.kind === 'import' && descriptor.origin.bindingId === input.bindingId && descriptor.origin.operationId === input.operationId)
      if (imported) return { ok: true, operationId: input.operationId, requestHash: input.requestHash, status }
    }
    if (!prior && publications.size >= 8192) return { ok: false, error: 'quota-exhausted' }
    const id = providerKey(scope, { id: input.payload.id, bindingId: input.bindingId })
    if (input.method === 'artifacts.offer') {
      if (imports + running.size >= 2 || artifacts.size >= 4096) return { ok: false, error: 'busy' }
      if (input.payload.sources.some(source => source.bindingId !== input.bindingId) || !sourcesAllowed(scope, input.payload.sources)) return { ok: false, error: 'source-retired' }
      if (input.payload.expiresAtMs <= clock.nowMs() || input.payload.expiresAtMs > clock.nowMs() + 24 * 3600000) return { ok: false, error: 'expired' }
      const old = offers.get(id); if (old && (old.version > input.payload.version || old.version === input.payload.version && !same(old, input.payload))) return { ok: false, error: 'stale-version' }
    } else {
      const old = providers.get(id)
      if (input.method === 'providers.register') {
        if (!auth.lease.capabilities.includes('artifacts.publish') || input.payload.outputMimeTypes.some(mime => !(MANAGED_ARTIFACT_MIME as readonly string[]).includes(mime))) return { ok: false, error: 'unsupported-capability' }
        if (!old && [...providers.values()].filter(entry => same(entry.scope, scope)).length >= 128) return { ok: false, error: 'quota-exhausted' }
        if (old && (old.declaration.version > input.payload.version || old.declaration.version === input.payload.version && !same(old.declaration, input.payload))) return { ok: false, error: 'stale-version' }
      } else if (!old || old.declaration.version !== input.payload.version) return { ok: false, error: 'stale-version' }
    }
    try {
      const { capabilityLease: _lease, ...request } = input; void _lease
      if (!prior) append({ kind: 'publication', scope, request, atMs: clock.nowMs() })
      if (input.method === 'providers.register') {
        const provider = providers.get(id)!
        for (const kind of provider.declaration.kinds) { const selection = selectionFor(scope, kind)
          if (selection?.provider && same(stable(selection.provider), stable(provider.binding)) && !same(selection.provider.instance, provider.binding.instance)) append({ kind: 'selection', scope, selection: { ...selection, revision: selection.revision + 1, provider: provider.binding }, atMs: clock.nowMs() })
        }
      }
      if (input.method === 'artifacts.offer') importing.add(pubKey)
      invalidate(); options.changed()
      if (input.method === 'artifacts.offer') {
        imports++
        try {
          const current = () => !closed && !options.blocked() && auth.current() && scoped(scope) && sourcesAllowed(scope, input.payload.sources) && same(offers.get(id), input.payload)
          if (isScene(scope, input.payload.usage, input.payload.mime)) throw new ArtifactFailure('permission-denied')
          const bytes = await fetchOffer(input.payload, auth, current)
          if (!current()) throw new ArtifactFailure('lease-revoked')
          store!.write(input.payload, bytes)
          if (!current()) throw new ArtifactFailure('lease-revoked')
          persistArtifact(input.payload, scope, { kind: 'import', bindingId: input.bindingId, instance: input.instance, operationId: input.operationId })
        } catch (error) { append({ kind: 'import-failure', scope, bindingId: input.bindingId, operationId: input.operationId, error: errorCode(error), atMs: clock.nowMs() }); return { ok: false, error: errorCode(error) } } finally { importing.delete(pubKey); imports--; options.changed() }
      }
      return { ok: true, operationId: input.operationId, requestHash: input.requestHash, status }
    } catch (error) { return { ok: false, error: errorCode(error) } }
  }
  const acceptResult = async (id: string, reply: ArtifactHostReply, auth: ExtensionCallContext, current: () => boolean, recovery?: { gate: SceneGate; deadline: number }) => {
    let entry = tasks.get(id)!
    if (!current()) return
    if (reply.kind !== 'provider') { endWait(entry, 'timeout'); return }
    const result = reply.result, locator = result.task
    if (locator.taskId !== id || locator.generationId !== entry.request.generationId || locator.operationId !== entry.request.operationId || locator.requestHash !== entry.request.requestHash || entry.locator.upstreamTaskId !== null && locator.upstreamTaskId !== entry.locator.upstreamTaskId) { endWait(entry, 'timeout'); return }
    if (result.kind === 'pending') {
      if (entry.state.status !== 'outcome_unknown') updateTask(entry, { status: 'pending', reservation: budget.charge(entry.state.reservation.id) }, locator)
      else if (!same(entry.locator, locator)) updateTask(entry, {}, locator)
      return
    }
    if (result.kind === 'failed' && result.effect === 'possible') { endWait(entry, 'timeout'); return }
    if (result.kind === 'cancelled' || result.kind === 'failed') {
      updateTask(entry, { status: result.kind === 'cancelled' ? 'cancelled' : 'failed', error: result.kind === 'cancelled' ? 'cancelled' : result.error, reservation: budget.charge(entry.state.reservation.id) }, locator)
    } else {
      const offer = result.offer
      if (offer.mime !== entry.request.output.mime || offer.bytes > entry.request.output.maximumBytes || offer.usage !== entry.request.usage || !same(offer.sources, entry.request.sources) || options.safeText(JSON.stringify(offer)) !== JSON.stringify(offer)) throw new ArtifactFailure('integrity-mismatch')
      // No image is read or adopted after the original wait without a domain reviewer.
      if (!recovery && entry.state.status === 'outcome_unknown' && isScene(entry.request.scope, entry.request.usage, entry.request.output.mime)) return
      const candidate = await fetchOffer(offer, auth, current)
      if (!current()) return
      const approved = await inspectScene(candidate, entry.request, recovery)
      if (!current()) return
      entry = tasks.get(id)!
      if (!approved) {
        if (recovery) return // An inconclusive recovery does not establish an invalid original result.
        updateTask(entry, { status: 'failed', error: 'invalid', reservation: budget.charge(entry.state.reservation.id) }, locator)
      } else {
        const checked = { ...offer, sha256: hash(approved.bytes), bytes: approved.bytes.length }
        store!.write(checked, approved.bytes)
        const descriptor = persistArtifact(checked, entry.request.scope, { kind: 'provider', provider: entry.state.provider,
          taskId: id, generationId: entry.request.generationId, requestHash: entry.request.requestHash,
          ...(approved.sceneReceipt ? { sceneReceipt: approved.sceneReceipt } : {}) })
        updateTask(entry, { status: 'ready', reservation: budget.charge(entry.state.reservation.id), output: descriptor.ref, error: null }, locator)
      }
    }
    timers.get(id)?.(); timers.delete(id); validity.delete(id)
  }
  const fallbackValid = (value: ArtifactFallback, scope: ExtensionScope) => value.kind === 'none' || value.kind === 'builtin' && options.fallbackAllowed(value.assetId, scope)
    || value.kind === 'artifact' && (() => { const entry = artifacts.get(value.artifact.id); return !!entry && !entry.historical && !entry.hidden && same(entry.descriptor.scope, scope) && same(entry.descriptor.ref, value.artifact) && sourcesAllowed(scope, entry.descriptor.sources) && entry.descriptor.mime === 'image/png' && !!store?.read(value.artifact.sha256) })()
  const service = {
    publish,
    /** Main-owned resolver; not available to extension requests or IPC. */
    bindSceneRecovery(resolve: SceneRecoveryResolver) {
      sceneRecovery = resolve
      return () => { if (sceneRecovery === resolve) sceneRecovery = undefined }
    },
    /** Only a main-owned domain compiler calls this with its current authorization predicate. */
    issueInput(input: { scope: ExtensionScope; conversation: ExtensionConversation | null; text: string; sources: ExtensionSource[]; usage: ArtifactDescriptor['usage']; valid(): boolean }): ArtifactInputPermit {
      if (closed || options.blocked() || !scoped(input.scope) || !input.valid() || input.conversation && !same(input.conversation, options.conversation()) || !sourcesAllowed(input.scope, input.sources)) throw new ArtifactFailure('permission-denied')
      const permit = Object.freeze({ id: randomUUID() }), value = artifactProviderInputSchema.parse({ kind: 'text', text: input.text, references: [], inputGrantId: permit.id })
      permits.set(permit, { ...input, input: value, expires: clock.nowMs() + 60000 }); return permit
    },
    async start(permit: ArtifactInputPermit, settings: { kind: ArtifactProviderSelection['kind']; mime: ArtifactOffer['mime']; maximumBytes: number; maximumCost?: ArtifactReservation['maximum']; timeoutMs: number; cache: Omit<ArtifactCacheKey, 'scope' | 'provider' | 'inputHash'> | null; fallback: ArtifactFallback; bypassCache?: boolean; providerOverride?: ArtifactProviderBinding; sceneGate?: SceneGate }): Promise<{ taskId: string | null; artifact: ArtifactDescriptor | null; cached: boolean }> {
      invalidate(); const input = permits.get(permit); permits.delete(permit)
      if (!input || closed || options.blocked() || !input.valid() || !scoped(input.scope) || input.expires <= clock.nowMs() || input.conversation && !same(input.conversation, options.conversation()) || !sourcesAllowed(input.scope, input.sources)) throw new ArtifactFailure('permission-denied')
      if (options.quiet()) throw new ArtifactFailure('rhythm-deferred')
      if ([...tasks.values()].filter(entry => ['reserved', 'submitting', 'pending'].includes(entry.state.status)).length + imports >= 2 || running.size + imports >= 2 || tasks.size >= 4096) throw new ArtifactFailure('busy')
      if (isScene(input.scope, input.usage, settings.mime) && (!settings.sceneGate || settings.cache?.namespace !== 'world-scene')) throw new ArtifactFailure('permission-denied')
      const override = settings.providerOverride ?? null
      const selection = override ? { kind: settings.kind, revision: 1, provider: override } : selectionFor(input.scope, settings.kind)
      const binding = selection?.provider ?? null
      const host = binding ? hostProviders.get(hostKey(binding)) : undefined
      const extScope = binding && !host ? resolveProviderScope(input.scope, binding) : input.scope
      const provider = binding && !host ? providers.get(providerKey(extScope, binding)) : undefined
      const auth = binding && !host ? context(extScope, binding) : undefined
      if (host) {
        if (!selection || !binding || host.withdrawn || !same(binding, host.binding) || !host.declaration.kinds.includes(settings.kind)) throw new ArtifactFailure('inactive')
        if (!host.declaration.outputMimeTypes.includes(settings.mime) || settings.maximumBytes > host.declaration.maxOutputBytes || !fallbackValid(settings.fallback, input.scope) || input.usage === 'deliverable' && settings.fallback.kind !== 'none') throw new ArtifactFailure('unsupported-capability')
      } else {
        if (!selection || !binding || !provider || !auth || !available(provider) || !same(binding, provider.binding) || !provider.declaration.kinds.includes(settings.kind)) throw new ArtifactFailure('inactive')
        if (!provider.declaration.outputMimeTypes.includes(settings.mime) || settings.maximumBytes > provider.declaration.maxOutputBytes || !fallbackValid(settings.fallback, input.scope) || input.usage === 'deliverable' && settings.fallback.kind !== 'none') throw new ArtifactFailure('unsupported-capability')
      }
      const { inputGrantId: _grant, ...semanticInput } = input.input; void _grant
      const inputHash = extensionDigest(semanticInput), cache = settings.cache ? { ...settings.cache, scope: input.scope, provider: stable(binding), inputHash } : null
      if (cache && !settings.bypassCache) for (const entry of [...tasks.values()].reverse()) {
        const stored = entry.state.output && artifacts.get(entry.state.output.id)
        if (entry.state.status === 'ready' && same(entry.request.cache, cache) && stored && readable(stored) && !stored.hidden && entry.request.usage === input.usage && same(entry.request.sources, input.sources) && entry.request.output.mime === settings.mime && stored.descriptor.bytes <= settings.maximumBytes && sourcesAllowed(input.scope, stored.descriptor.sources)) {
          try { store!.read(stored.descriptor.ref.sha256); return { taskId: null, artifact: stored.descriptor, cached: true } } catch { /* Corrupt/missing bytes are never a cache hit. */ }
        }
      }
      const id = randomUUID(), generationId = randomUUID(), operationId = randomUUID()
      const makeRequest = (reservation: ArtifactReservation) => {
        const now = clock.nowMs()
        const base = { id, generationId, operationId, scope: input.scope, conversation: input.conversation, selection, inputHash, sources: input.sources, usage: input.usage, worldEffect: 'none' as const,
          output: { mime: settings.mime, maximumBytes: settings.maximumBytes }, reservation, createdAtMs: now, deadlineAtMs: now + settings.timeoutMs, cache, fallback: settings.fallback }
        const requestHash = extensionDigest({ protocolVersion: 1, pluginId: binding.instance.pluginId, bindingId: binding.bindingId, method: 'provider.start', conversation: input.conversation, payload: base })
        return artifactTaskRequestSchema.parse({ ...base, requestHash })
      }
      // Validate the complete shape before touching the durable quota. This dry
      // reservation is never persisted or used as execution authority.
      const previewAt = clock.nowMs()
      makeRequest({ id: randomUUID(), ledgerId: budget.id, taskId: id, dayKey: clock.iso(previewAt + 8 * 3600000).slice(0, 10), calls: 1,
        maximum: settings.maximumCost ?? null, state: 'reserved', atMs: previewAt })
      directory(options.dataDir, dirname(reserveIntent))
      const tempIntent = reserveIntent + '.' + id
      writeFileSync(tempIntent, JSON.stringify({ taskId: id }), { flag: 'wx', flush: true })
      renameSync(tempIntent, reserveIntent)
      let entry: Task | undefined
      try {
        const reservation = budget.reserve(id, settings.maximumCost ?? null)
        const request = makeRequest(reservation), now = request.createdAtMs, requestHash = request.requestHash
        const locator = { taskId: id, generationId: request.generationId, operationId: request.operationId, requestHash, upstreamTaskId: null }
        if (override && !host) overriddenTasks.add(id)
        const pending: Task = { kind: 'task', request, locator, state: artifactTaskStateSchema.parse({ id, generationId: request.generationId, revision: 1, provider: binding, status: 'reserved', attemptedAtMs: null, createdAtMs: now, updatedAtMs: now, reservation, output: null, waitEnded: 'none', error: null, fallback: settings.fallback }) }
        append(pending); entry = pending; unlinkSync(reserveIntent); validity.set(id, input.valid)
        if (settings.sceneGate) sceneGates.set(id, settings.sceneGate)
        if (taskReason(entry)) { endWait(entry, taskReason(entry)!); return { taskId: id, artifact: null, cached: false } }
        const charged = budget.charge(reservation.id)
        entry = updateTask(entry, { status: 'submitting', attemptedAtMs: clock.nowMs(), reservation: charged })
        timers.set(id, clock.after(Math.max(0, request.deadlineAtMs - clock.nowMs()), () => { try { const latest = tasks.get(id); if (latest) endWait(latest, 'timeout'); options.changed() } catch { failClosed() } }))
        running.add(id); options.changed()
        if (host) {
          let stopTimer: (() => void) | undefined
          const outcome = await Promise.race([
            host.execute({ taskId: id, request, input: input.input, deadlineAtMs: request.deadlineAtMs }),
            new Promise<never>((_, reject) => { stopTimer = clock.after(Math.max(0, request.deadlineAtMs - clock.nowMs()), () => reject(new ArtifactFailure('timeout'))) }),
          ]).finally(() => stopTimer?.())
          invalidate()
          const latest = tasks.get(id)
          if (!closed && latest && !terminal(latest.state) && latest.state.status !== 'outcome_unknown' && !taskReason(latest)) {
            if (outcome.kind === 'failed') {
              timers.get(id)?.(); timers.delete(id); validity.delete(id)
              if (outcome.effect === 'possible') endWait(latest, 'timeout')
              else updateTask(latest, { status: 'failed', error: outcome.error, reservation: budget.charge(latest.state.reservation.id) }, latest.locator)
            } else {
              const approved = outcome.mime === request.output.mime && outcome.bytes.length > 0 &&
                outcome.bytes.length <= request.output.maximumBytes &&
                (outcome.kind !== 'candidate' || isScene(request.scope, request.usage, request.output.mime))
                ? await inspectScene(outcome.bytes, request).catch(() => undefined) : undefined
              invalidate()
              if (closed || tasks.get(id) !== latest || taskReason(latest)) return { taskId: id, artifact: null, cached: false }
              if (!approved && isScene(request.scope, request.usage, request.output.mime)) {
                timers.get(id)?.(); timers.delete(id); validity.delete(id)
                updateTask(latest, { status: 'failed', error: 'invalid', reservation: budget.charge(latest.state.reservation.id) })
              } else if (!approved) {
                endWait(latest, 'disabled')
              } else {
                const bytes = approved.bytes
                const nowMs = clock.nowMs()
                const offer = artifactOfferSchema.parse({
                  id: randomUUID(),
                  version: 1,
                  title: options.safeText((outcome.title ?? 'scene').slice(0, 120)) || 'scene',
                  mime: outcome.mime,
                  bytes: bytes.byteLength,
                  sha256: hash(bytes),
                  sources: input.sources,
                  usage: input.usage,
                  worldEffect: 'none',
                  createdAtMs: nowMs,
                  expiresAtMs: nowMs + 60_000,
                })
                try {
                  store!.write(offer, bytes)
                  const descriptor = persistArtifact(offer, request.scope, { kind: 'provider', provider: binding, taskId: id, generationId: request.generationId, requestHash,
                    ...(approved.sceneReceipt ? { sceneReceipt: approved.sceneReceipt } : {}) })
                  timers.get(id)?.(); timers.delete(id); validity.delete(id)
                  updateTask(latest, { status: 'ready', reservation: budget.charge(latest.state.reservation.id), output: descriptor.ref, error: null }, latest.locator)
                } catch (writeError) {
                  timers.get(id)?.(); timers.delete(id); validity.delete(id)
                  updateTask(latest, { status: 'failed', error: errorCode(writeError), reservation: budget.charge(latest.state.reservation.id) }, latest.locator)
                }
              }
            }
          }
        } else {
          const current = () => { invalidate(); const latest = tasks.get(id); return !closed && !!latest && !terminal(latest.state) && latest.state.status !== 'outcome_unknown' && !taskReason(latest) && auth!.current() }
          const reply = await timedRequest({ protocolVersion: 1, instance: binding.instance, bindingId: binding.bindingId, capabilityLease: auth!.lease.id, operationId: request.operationId, requestHash, conversation: input.conversation, method: 'provider.start', payload: { request, input: input.input } }, request.deadlineAtMs)
          await acceptResult(id, reply, auth!, current)
        }
      } catch (error) {
        if (entry && !closed) { try { endWait(tasks.get(id)!, errorCode(error) === 'timeout' ? 'timeout' : 'disabled') } catch { failClosed() } }
        else if (!entry) {
          try {
            const reservation = budget.getByTaskId(id)
            if (reservation?.state === 'reserved') budget.release(reservation.id)
            unlinkSync(reserveIntent)
          } catch (cleanupError) { failClosed(); throw cleanupError }
          overriddenTasks.delete(id)
          throw error
        }
      } finally { running.delete(id); options.changed() }
      const output = tasks.get(id)?.state.output
      return { taskId: id, artifact: output ? artifacts.get(output.id)?.descriptor ?? null : null, cached: false }
    },
    command(raw: ArtifactProviderCommand, client: string): ExtensionError | undefined {
      invalidate(); const parsed = artifactProviderCommandSchema.safeParse(raw), scope = currentScope()
      if (!parsed.success) return 'invalid'
      if (closed) return 'unavailable'
      if (options.blocked() || !client.startsWith('book:')) return 'permission-denied'
      const command = parsed.data
      try {
        if (command.type === 'provider.select') {
          if (!scope) return 'unavailable'
          const prior = selectionFor(scope, command.kind)
          if ((prior?.revision ?? 0) !== command.expectedRevision) return 'stale-version'
          if (command.provider) { const entry = providers.get(providerKey(scope, command.provider)); if (!entry || !same(entry.binding, command.provider) || !available(entry) || !entry.declaration.kinds.includes(command.kind)) return 'inactive' }
          append({ kind: 'selection', scope, selection: { kind: command.kind, revision: (prior?.revision ?? 0) + 1, provider: command.provider }, atMs: clock.nowMs() }); invalidate(); options.changed(); return
        }
        if (command.type === 'artifact.hide' || command.type === 'artifact.show') {
          const token = tokens.get(command.viewToken), entry = token && artifacts.get(token.id)
          if (!token || token.client !== client || token.expires <= clock.nowMs() || !scoped(token.scope) || !entry || entry.historical || entry.hidden !== token.hidden) return 'permission-denied'
          append({ kind: 'visibility', scope: token.scope, id: entry.descriptor.ref.id, hidden: command.type === 'artifact.hide', atMs: clock.nowMs() })
          for (const [id, value] of tokens) if (value.id === entry.descriptor.ref.id) tokens.delete(id)
          options.changed(); return
        }
        let entry = tasks.get(command.taskId)
        if (!entry || !scoped(entry.request.scope)) return 'not-found'
        if (entry.state.revision !== command.expectedRevision) return 'stale-version'
        if (terminal(entry.state)) return 'conflict'
        if (entry.state.waitEnded === 'source-retired') return 'source-retired'
        if (entry.state.waitEnded === 'superseded' || entry.request.conversation && !same(entry.request.conversation, options.conversation()) || validity.has(entry.state.id) && !validity.get(entry.state.id)!()) return 'stale-conversation'
        if (command.type === 'provider.task.cancel') { entry = endWait(entry, 'cancelled'); options.changed() }
        if (terminal(entry.state)) return
        if (running.has(command.taskId)) return command.type === 'provider.task.cancel' ? undefined : 'busy'
        if (running.size + imports >= 2) return 'busy'
        if (hostProviders.get(hostKey(entry.state.provider))) return 'unsupported-capability'
        const pScope = resolveProviderScope(entry.request.scope, entry.state.provider)
        const provider = providers.get(providerKey(pScope, entry.state.provider)), auth = context(pScope, entry.state.provider, true), selection = selectionFor(entry.request.scope, entry.request.selection.kind)
        const selectionValid = overriddenTasks.has(entry.state.id) || (!!selection?.provider && same(stable(selection.provider), stable(entry.state.provider)))
        if (!provider || !available(provider) || !auth || !same(stable(provider.binding), stable(entry.state.provider)) || !selectionValid || !sourcesAllowed(entry.request.scope, entry.request.sources)) return 'inactive'
        const method = command.type === 'provider.task.cancel' ? 'provider.cancel' : 'provider.status'
        if (!(method === 'provider.cancel' ? provider.declaration.supportsCancel : provider.declaration.supportsStatus)) return 'unsupported-capability'
        const expected = entry.state.revision
        running.add(entry.state.id)
        const current = () => !closed && !options.blocked() && scoped(entry!.request.scope) && auth.current() && available(provider) && providers.get(providerKey(pScope, provider.binding)) === provider
          && tasks.get(command.taskId)?.state.revision === expected && sourcesAllowed(entry!.request.scope, entry!.request.sources) && (overriddenTasks.has(entry!.state.id) || same(selectionFor(entry!.request.scope, entry!.request.selection.kind), selection))
          && (!entry!.request.conversation || same(entry!.request.conversation, options.conversation())) && (!validity.has(command.taskId) || validity.get(command.taskId)!())
        const task = entry
        void (async () => {
          try {
            const scene = isScene(task.request.scope, task.request.usage, task.request.output.mime)
            const recovery = scene && task.state.status === 'outcome_unknown' && method === 'provider.status'
              && ['timeout', 'disabled'].includes(task.state.waitEnded) ? sceneRecovery?.(task.request) : undefined
            const payload = task.locator, reply = await timedRequest({ ...envelope(auth, method, payload, null), method, payload }, clock.nowMs() + 10_000)
            // Status uses the original locator. Only the local review gets a fresh deadline.
            const deadline = clock.nowMs() + 30_000
            await acceptResult(task.state.id, reply, auth,
              recovery ? () => current() && clock.nowMs() < deadline && recovery.valid() : current,
              recovery && { gate: recovery.gate, deadline })
          } catch { /* Preserve the existing pending/unknown fact. A query never resubmits or refunds it. */ }
          finally { running.delete(task.state.id); options.changed() }
        })()
      } catch (error) { return errorCode(error) }
    },
    issueViewToken(artifactId: string, client?: string): string | null {
      invalidate()
      const entry = artifacts.get(artifactId)
      if (closed || !client?.startsWith('book:') || options.blocked() || !entry || !readable(entry)) return null
      const existing = [...tokens].find(([, value]) => value.client === client && value.id === entry.descriptor.ref.id && value.hidden === entry.hidden && value.expires > clock.nowMs())?.[0]
      if (existing) return existing
      if (tokens.size >= 2048) return null
      const viewToken = randomUUID()
      tokens.set(viewToken, { client, id: entry.descriptor.ref.id, scope: entry.descriptor.scope, expires: clock.nowMs() + 300000, hidden: entry.hidden })
      return viewToken
    },
    artifactInfo(artifactId: string): { descriptor: ArtifactDescriptor; hidden: boolean; historical: boolean; available: boolean } | null {
      invalidate()
      const entry = artifacts.get(artifactId)
      if (!entry || !belongs(entry)) return null
      const blobPresent = entry.historical
        ? (options.hasHistoricalBytes ? options.hasHistoricalBytes(entry.descriptor) : true)
        : existsSync(join(options.dataDir, path, 'blobs', entry.descriptor.ref.sha256 + '.blob'))
      return { descriptor: entry.descriptor, hidden: entry.hidden, historical: !!entry.historical, available: !closed && readable(entry) && blobPresent }
    },
    registerHostProvider(declaration: ArtifactProviderDeclaration, execute: ArtifactHostExecutor, bindingId = 'lca-host'): ArtifactProviderBinding {
      const binding: ArtifactProviderBinding = {
        id: declaration.id,
        version: declaration.version,
        bindingId,
        instance: { pluginId: 'lca.host.image', instanceId: 'host-1', generation: 1 },
      }
      hostProviders.set(hostKey(binding), { declaration, binding, execute, withdrawn: false })
      invalidate(); options.changed()
      return binding
    },
    withdrawHostProvider(id: string, bindingId = 'lca-host') {
      const entry = hostProviders.get(hostKey({ id, bindingId }))
      if (entry && !entry.withdrawn) {
        entry.withdrawn = true
        invalidate(); options.changed()
      }
    },
    listHostProviders() {
      return [...hostProviders.values()].filter(entry => !entry.withdrawn).map(entry => ({ declaration: entry.declaration, binding: entry.binding, available: !closed }))
    },
    loadHistoricalArtifacts(entries: readonly { descriptor: ArtifactDescriptor; hidden: boolean }[]) {
      for (const item of entries) {
        const existing = artifacts.get(item.descriptor.ref.id)
        if (!existing || (!readable(existing) && same(existing.descriptor.ref, item.descriptor.ref))) {
          artifacts.set(item.descriptor.ref.id, { descriptor: item.descriptor, hidden: item.hidden || !!existing?.hidden, historical: true })
        }
      }
    },
    view(client?: string): ArtifactProvidersView {
      const previousScope = viewScope; viewScope = { value: currentScope() }
      try {
      invalidate(); const scope = viewScope.value, policy = (() => { try { return budget.policy() } catch { return { dailyCalls: 0, dailyMaximum: null } } })()
      const rows = [...artifacts.values()].filter(belongs).slice(-64).reverse().map(entry => {
        const available = !closed && readable(entry)
        let viewToken: string | null = null
        if (available && client?.startsWith('book:') && !options.blocked()) {
          viewToken = [...tokens].find(([, value]) => value.client === client && value.id === entry.descriptor.ref.id && value.hidden === entry.hidden && value.expires > clock.nowMs())?.[0] ?? null
          if (!viewToken && tokens.size < 2048) { viewToken = randomUUID(); tokens.set(viewToken, { client, id: entry.descriptor.ref.id, scope: entry.descriptor.scope, expires: clock.nowMs() + 300000, hidden: entry.hidden }) }
        }
        return { descriptor: entry.descriptor, available, hidden: entry.hidden, viewToken, ...(entry.historical ? { historical: true } : {}) }
      })
      const taskViews = [...tasks.values()].filter(entry => scoped(entry.request.scope)).slice(-64).reverse().map(({ state }): ArtifactTaskState => {
        if (!closed || terminal(state) || state.status === 'outcome_unknown') return state
        if (state.attemptedAtMs !== null) return { ...state, status: 'outcome_unknown', waitEnded: 'disabled', error: 'outcome-unknown', reservation: { ...state.reservation, state: 'uncertain' } }
        return { ...state, status: 'failed', waitEnded: 'disabled', error: 'unavailable', reservation: { ...state.reservation, state: 'released' } }
      })
      return artifactProvidersViewSchema.parse({ revision, policy, providers: [...providers.values()].filter(entry => scoped(entry.scope)).slice(-128).map(entry => ({ declaration: entry.declaration, binding: entry.binding, available: available(entry) })),
        selections: scope ? [...selections.entries()].filter(([id, value]) => id === selectedKey(scope, value.kind)).map(([, value]) => value) : [], tasks: taskViews, artifacts: rows })
      } finally { viewScope = previousScope }
    },
    readUser(raw: unknown, client: string): ArtifactUserRead {
      invalidate(); const parsed = artifactUserReadRequestSchema.safeParse(raw)
      if (!parsed.success) return { ok: false, error: 'invalid' }
      const { viewToken, offset } = parsed.data, token = tokens.get(viewToken), entry = token && artifacts.get(token.id)
      if (closed || options.blocked() || !token || token.client !== client || token.expires <= clock.nowMs() || !entry || entry.hidden || token.hidden || !readable(entry)) return { ok: false, error: 'permission-denied' }
      if (offset >= entry.descriptor.bytes) return { ok: false, error: 'invalid' }
      try {
        const saved = readSnapshots.get(viewToken)
        const bytes = offset !== 0 && saved?.nextOffset === offset ? saved.bytes
          : entry.historical ? (options.readHistoricalBytes?.(entry.descriptor) ?? readHistoryArtifact(options.dataDir, entry.descriptor)) : store!.read(entry.descriptor.ref.sha256)
        if (bytes.length !== entry.descriptor.bytes) return { ok: false, error: 'integrity-mismatch' }
        const nextOffset = Math.min(bytes.length, offset + ARTIFACT_CHUNK_BYTES)
        readSnapshots.delete(viewToken)
        if (nextOffset < bytes.length) {
          if (readSnapshots.size >= 2) readSnapshots.delete(readSnapshots.keys().next().value!)
          readSnapshots.set(viewToken, { bytes, nextOffset })
        }
        return { ok: true, ref: entry.descriptor.ref, mime: entry.descriptor.mime, offset, totalBytes: bytes.length, base64: bytes.subarray(offset, nextOffset).toString('base64') }
      } catch (error) { readSnapshots.delete(viewToken); return { ok: false, error: errorCode(error) } }
    },
    stateChanged() { invalidate(); options.changed() },
    lifecycle(states: readonly ExtensionLifecycle[]) { for (const [id, auth] of active) if (!states.some(state => same(state.instance, auth.lease.instance) && state.admitsCalls)) active.delete(id); invalidate(); options.changed() },
    disconnected() { active.clear(); invalidate(); options.changed() },
    retireConversation() { for (const id of validity.keys()) validity.set(id, () => false); tokens.clear(); readSnapshots.clear(); invalidate() },
    releaseClient(client: string) { for (const [id, value] of tokens) if (value.client === client) { tokens.delete(id); readSnapshots.delete(id) } },
    records: () => ledger?.records() ?? [],
    archiveArtifacts: () => [...artifacts.values()].filter(entry => readable(entry) && entry.descriptor.scope.worldId === null).map(({ descriptor, hidden }) => ({ descriptor, hidden })),
    archiveWorldArtifacts: () => [...artifacts.values()].filter(entry => readable(entry) && entry.descriptor.scope.worldId !== null).map(({ descriptor, hidden }) => ({ descriptor, hidden })),
    busy: () => imports > 0 || running.size > 0,
    close() { active.clear(); invalidate(); failClosed() },
  }
  return service
}
export type ArtifactHub = ReturnType<typeof createArtifactHub>
