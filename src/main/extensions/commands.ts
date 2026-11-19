import { randomUUID } from 'node:crypto'
import type { Clock } from '../clock'
import type {
  ExtensionCodeManifest, ExtensionConversation, ExtensionError,
  ExtensionInstance, ExtensionOperationReceipt, ExtensionScope,
} from '../../shared/extension-contract'
import type {
  ExtensionChoiceProof, ExtensionFollowup, ExtensionHostReply,
  ExtensionHostRequest, ExtensionPresentation,
} from '../../shared/extension-ports'
import { extensionHostReplySchema } from '../../shared/extension-ports'
import {
  extensionCommandArgsSchema,
  type ExtensionCommandArgs, type ExtensionCommandDeclaration,
  type ExtensionCommandView, type ExtensionSheetView,
} from '../../shared/extension-views'
import { extensionDigest } from '../../../dsh/lca-bridge/v2-files.js'
import { sameCallContext, type ExtensionCallContext } from './ports'
import type { ExtensionFact, ExtensionFactBinding } from './ledger'

export interface ExtensionInstalledPackage {
  bindingId: string
  instance: ExtensionInstance
  manifest: ExtensionCodeManifest
  root?: string
  enabledIntent?: boolean
}

const same = (a: unknown, b: unknown) => extensionDigest(a) === extensionDigest(b)
const key = (binding: ExtensionFactBinding, id: string) => extensionDigest([binding.scope, binding.instance.pluginId, binding.bindingId, id])
const terminal = (receipt: ExtensionOperationReceipt) => ['committed', 'rejected', 'cancelled'].includes(receipt.outcome)

type Invocation = Extract<ExtensionFact, { type: 'command-invocation' }>
type CommandToken = {
  client: string
  binding: ExtensionFactBinding
  command: ExtensionCommandDeclaration
  conversation: ExtensionConversation
  expires: number
}
type ConfirmPending = {
  client: string
  binding: ExtensionFactBinding
  command: ExtensionCommandDeclaration
  args: ExtensionCommandArgs
  presentation: ExtensionPresentation
  conversation: ExtensionConversation
  expires: number
}

function validateArgs(command: ExtensionCommandDeclaration, raw: unknown): ExtensionCommandArgs {
  const parsed = extensionCommandArgsSchema.safeParse(raw ?? {})
  if (!parsed.success) throw new Error('invalid')
  const args = parsed.data
  const fields = command.argsSchema ?? []
  const allowed = new Set(fields.map(field => field.key))
  for (const argKey of Object.keys(args)) {
    if (!allowed.has(argKey)) throw new Error('invalid')
  }
  for (const field of fields) {
    const value = args[field.key]
    if (value === undefined) {
      if (field.required) throw new Error('invalid')
      continue
    }
    if (field.type === 'string') {
      if (typeof value !== 'string' || value.length > field.maxLength || (field.required && value.length < 1)) throw new Error('invalid')
    } else if (field.type === 'boolean') {
      if (typeof value !== 'boolean') throw new Error('invalid')
    } else if (field.type === 'integer') {
      if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < field.min || value > field.max) throw new Error('invalid')
    } else if (field.type === 'choice') {
      if (typeof value !== 'string' || !field.options.includes(value)) throw new Error('invalid')
    }
  }
  return args
}

export function createExtensionCommands(options: {
  clock: Clock
  scope(): ExtensionScope | null
  conversation(): ExtensionConversation
  blocked(): boolean
  context(binding: ExtensionFactBinding, allowNewGeneration?: boolean): ExtensionCallContext | undefined
  append(fact: ExtensionFact): void
  request(input: ExtensionHostRequest): Promise<ExtensionHostReply>
  changed(): void
  safeText(text: string): string
  updates?(publications: ExtensionFollowup[], operationId: string, auth: ExtensionCallContext, current: () => boolean): Promise<void>
}) {
  const { clock } = options
  const invocations = new Map<string, Invocation>()
  const receipts = new Map<string, ExtensionOperationReceipt>()
  const latestByCommand = new Map<string, string>()
  const tokens = new Map<string, CommandToken>()
  const confirms = new Map<string, ConfirmPending>()
  const running = new Set<string>()
  const runningCommands = new Set<string>()

  const scoped = (binding: ExtensionFactBinding) => same(binding.scope, options.scope())

  const prune = () => {
    const now = clock.nowMs(), conversation = options.conversation()
    for (const [id, entry] of tokens) {
      if (entry.expires <= now || !same(entry.conversation, conversation) || !options.context(entry.binding)) tokens.delete(id)
    }
    for (const [id, entry] of confirms) {
      if (entry.expires <= now || !same(entry.conversation, conversation) || !options.context(entry.binding)) confirms.delete(id)
    }
  }

  const saveReceipt = (inv: Invocation, receipt: ExtensionOperationReceipt) => {
    options.append({ type: 'command-operation', binding: inv.binding, receipt, receivedAtMs: clock.nowMs() })
  }

  const acceptReply = (inv: Invocation, raw: ExtensionHostReply) => {
    const reply = extensionHostReplySchema.safeParse(raw)
    if (!reply.success) return
    if (reply.data.kind === 'error') {
      if (inv.effect === 'read') {
        const old = receipts.get(key(inv.binding, inv.receipt.operationId))!
        if (!terminal(old)) {
          saveReceipt(inv, { ...inv.receipt, outcome: 'rejected', effect: 'none', error: reply.data.error, atMs: clock.nowMs() })
        }
      }
      return
    }
    if (reply.data.kind !== 'operation') return
    const receipt = reply.data.operation
    if (options.safeText(JSON.stringify(receipt)) !== JSON.stringify(receipt)) return
    if (receipt.operationId !== inv.receipt.operationId || receipt.requestHash !== inv.receipt.requestHash || receipt.bindingId !== inv.binding.bindingId) return
    const old = receipts.get(key(inv.binding, receipt.operationId))!
    if (terminal(old) && !same(old, receipt)) return
    saveReceipt(inv, receipt)
    return reply.data.publications ?? []
  }

  const dispatchToAdapter = (
    binding: ExtensionFactBinding,
    command: ExtensionCommandDeclaration,
    args: ExtensionCommandArgs,
    conversation: ExtensionConversation,
    auth: ExtensionCallContext,
    presentation: ExtensionPresentation | null,
  ): ExtensionError | undefined => {
    const cmdKey = key(binding, command.id)
    if (runningCommands.has(cmdKey)) return 'busy'
    const priorOpKey = latestByCommand.get(cmdKey)
    const priorReceipt = priorOpKey ? receipts.get(priorOpKey) : undefined
    if (command.effect !== 'read' && priorReceipt && !terminal(priorReceipt)) return 'conflict'

    const operationId = randomUUID(), now = clock.nowMs()
    const requestHash = extensionDigest({
      protocolVersion: 1,
      pluginId: binding.instance.pluginId,
      bindingId: binding.bindingId,
      method: 'commands.invoke',
      conversation,
      payload: {
        commandId: command.id,
        effect: command.effect,
        args,
        ...(presentation ? { optionKey: 'approve' } : {}),
      },
    })
    const proof: ExtensionChoiceProof | null = presentation ? {
      id: randomUUID(),
      presentation,
      optionKey: 'approve',
      operationId,
      requestHash,
      chosenAtMs: now,
      expiresAtMs: now + 60_000,
    } : null

    const inv: Invocation = {
      type: 'command-invocation',
      binding,
      commandId: command.id,
      effect: command.effect,
      args,
      presentationId: presentation?.id ?? null,
      conversation,
      receipt: {
        operationId,
        requestHash,
        bindingId: binding.bindingId,
        outcome: 'outcome_unknown',
        effect: 'possible',
        error: 'outcome-unknown',
        atMs: now,
        externalReceiptId: null,
        versions: [],
      },
    }
    options.append(inv)
    const opKey = key(binding, operationId)
    running.add(opKey); runningCommands.add(cmdKey); options.changed()

    void (async () => {
      try {
        if (!sameCallContext(options.context(binding), auth) || !same(conversation, options.conversation()) || options.blocked()) {
          saveReceipt(inv, { ...inv.receipt, outcome: 'cancelled', effect: 'none', error: 'cancelled', atMs: clock.nowMs() })
          return
        }
        const reply = await options.request({
          protocolVersion: 1,
          instance: auth.lease.instance,
          bindingId: auth.lease.bindingId,
          capabilityLease: auth.lease.id,
          operationId,
          requestHash,
          conversation,
          method: 'commands.invoke',
          payload: { commandId: command.id, effect: command.effect, args, proof },
        })
        const current = () => sameCallContext(options.context(binding), auth) && same(conversation, options.conversation()) && !options.blocked()
        if (current()) {
          const publications = acceptReply(inv, reply)
          if (publications?.length) await options.updates?.(publications, operationId, auth, current)
        }
      } catch {
        /* Preserve outcome_unknown so writes/proposals are reconciled, never blindly repeated. */
      } finally {
        running.delete(opKey); runningCommands.delete(cmdKey); options.changed()
      }
    })()
    return undefined
  }

  return {
    apply(fact: ExtensionFact) {
      if (fact.type === 'command-invocation') {
        const opKey = key(fact.binding, fact.receipt.operationId)
        invocations.set(opKey, fact)
        receipts.set(opKey, fact.receipt)
        latestByCommand.set(key(fact.binding, fact.commandId), opKey)
      }
      if (fact.type === 'command-operation') {
        receipts.set(key(fact.binding, fact.receipt.operationId), fact.receipt)
      }
    },
    busy: () => running.size > 0,
    view(client: string | undefined, packages: readonly ExtensionInstalledPackage[]): { sheets: ExtensionSheetView[]; commands: ExtensionCommandView[] } {
      prune()
      const scope = options.scope()
      if (!scope) return { sheets: [], commands: [] }
      const sheets: ExtensionSheetView[] = []
      const commands: ExtensionCommandView[] = []
      const conversation = options.conversation()

      for (const pkg of packages) {
        if (pkg.enabledIntent === false) continue
        const binding: ExtensionFactBinding = { instance: pkg.instance, bindingId: pkg.bindingId, scope }
        const auth = options.context(binding)
        const active = !!auth && !options.blocked()
        for (const sheet of pkg.manifest.views?.sheets ?? []) {
          sheets.push({
            bindingId: pkg.bindingId,
            pluginId: pkg.manifest.id,
            pluginName: pkg.manifest.name,
            declaration: structuredClone(sheet),
            available: !!auth,
          })
        }
        for (const command of pkg.manifest.commands ?? []) {
          const cmdKey = key(binding, command.id)
          const lastOpKey = latestByCommand.get(cmdKey)
          const lastOperation = lastOpKey ? structuredClone(receipts.get(lastOpKey) ?? null) : null
          const blockedByUncertain = command.effect !== 'read' && !!lastOperation && !terminal(lastOperation)
          const canInvoke = active && !!auth?.lease.capabilities.includes('commands.handle') && !runningCommands.has(cmdKey) && !blockedByUncertain

          let viewToken: string | null = null
          if (client && canInvoke) {
            const existing = [...tokens].find(([, entry]) => entry.client === client && same(entry.binding, binding) && entry.command.id === command.id)
            if (existing) viewToken = existing[0]
            else if (tokens.size < 2048) {
              viewToken = randomUUID()
              tokens.set(viewToken, { client, binding, command: structuredClone(command), conversation, expires: clock.nowMs() + 300_000 })
            }
          }
          const pendingConfirm = client
            ? [...confirms].find(([, entry]) => entry.client === client && same(entry.binding, binding) && entry.command.id === command.id)?.[0] ?? null
            : null

          commands.push({
            bindingId: pkg.bindingId,
            pluginId: pkg.manifest.id,
            command: structuredClone(command),
            available: canInvoke,
            viewToken,
            confirmToken: pendingConfirm,
            lastOperation,
          })
        }
      }
      return { sheets, commands }
    },
    invoke(viewToken: unknown, rawArgs: unknown, client: string): ExtensionError | undefined {
      prune()
      const found = typeof viewToken === 'string' ? tokens.get(viewToken) : undefined
      if (!found || found.client !== client || options.blocked() || !same(found.conversation, options.conversation())) return 'not-presented'
      const auth = options.context(found.binding)
      if (!auth?.lease.capabilities.includes('commands.handle')) return 'permission-denied'
      let args: ExtensionCommandArgs
      try { args = validateArgs(found.command, rawArgs) } catch { return 'invalid' }

      if (found.command.effect === 'write-confirm') {
        const cmdKey = key(found.binding, found.command.id)
        if (runningCommands.has(cmdKey)) return 'busy'
        const priorOpKey = latestByCommand.get(cmdKey)
        const priorReceipt = priorOpKey ? receipts.get(priorOpKey) : undefined
        if (priorReceipt && !terminal(priorReceipt)) return 'conflict'
        for (const [id, entry] of confirms) {
          if (entry.client === client && same(entry.binding, found.binding) && entry.command.id === found.command.id) confirms.delete(id)
        }
        if (confirms.size >= 512) return 'quota-exhausted'
        const now = clock.nowMs()
        const confirmId = randomUUID()
        const presentation: ExtensionPresentation = {
          id: randomUUID(),
          bindingId: found.binding.bindingId,
          decisionId: found.command.id,
          version: 1,
          optionsHash: extensionDigest({ commandId: found.command.id, confirmPrompt: found.command.confirmPrompt, args }),
          clientId: client,
          viewToken: viewToken as string,
          conversation: found.conversation,
          presentedAtMs: now,
        }
        confirms.set(confirmId, {
          client,
          binding: found.binding,
          command: found.command,
          args,
          presentation,
          conversation: found.conversation,
          expires: now + 60_000,
        })
        return undefined
      }
      return dispatchToAdapter(found.binding, found.command, args, found.conversation, auth, null)
    },
    confirm(confirmToken: unknown, approve: boolean, client: string): ExtensionError | undefined {
      prune()
      const id = typeof confirmToken === 'string' ? confirmToken : ''
      const pending = id ? confirms.get(id) : undefined
      if (!pending || pending.client !== client || options.blocked() || !same(pending.conversation, options.conversation())) return 'not-presented'
      confirms.delete(id)
      if (!approve) return undefined
      const auth = options.context(pending.binding)
      if (!auth?.lease.capabilities.includes('commands.handle')) return 'permission-denied'
      return dispatchToAdapter(pending.binding, pending.command, pending.args, pending.conversation, auth, pending.presentation)
    },
    reconcile(operationId: string): ExtensionError | undefined {
      const row = [...invocations].find(([, inv]) => scoped(inv.binding) && inv.receipt.operationId === operationId)
      if (!row || options.blocked()) return 'unavailable'
      const [opKey, inv] = row, auth = options.context(inv.binding, true)
      if (!auth || (!auth.lease.capabilities.includes('service.read') && !auth.lease.capabilities.includes('commands.handle'))) return 'permission-denied'
      if (running.has(opKey)) return 'busy'
      if (terminal(receipts.get(opKey)!)) return undefined
      const conversation = options.conversation(), payload = { operationId, requestHash: inv.receipt.requestHash }
      const requestHash = extensionDigest({
        protocolVersion: 1,
        pluginId: auth.lease.instance.pluginId,
        bindingId: auth.lease.bindingId,
        method: 'operations.reconcile',
        conversation,
        payload,
      })
      running.add(opKey); options.changed()
      void options.request({
        protocolVersion: 1,
        instance: auth.lease.instance,
        bindingId: auth.lease.bindingId,
        capabilityLease: auth.lease.id,
        operationId: randomUUID(),
        requestHash,
        conversation,
        method: 'operations.reconcile',
        payload,
      }).then(async reply => {
        const current = () => sameCallContext(options.context(inv.binding, true), auth) && same(conversation, options.conversation()) && !options.blocked()
        if (current()) {
          const publications = acceptReply(inv, reply)
          if (publications?.length) await options.updates?.(publications, operationId, auth, current)
        }
      }).catch(() => {}).finally(() => { running.delete(opKey); options.changed() })
      return undefined
    },
    retireConversation() { tokens.clear(); confirms.clear() },
    releaseClient(client: string) {
      for (const [id, entry] of tokens) if (entry.client === client) tokens.delete(id)
      for (const [id, entry] of confirms) if (entry.client === client) confirms.delete(id)
    },
  }
}
