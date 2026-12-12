import { spawn } from 'node:child_process'
import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, realpathSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { canonicalJson, extensionDigest } from '../../../dsh/lca-bridge/v2-files.js'
import type { Clock } from '../clock'
import type { ExtensionConversation, ExtensionError } from '../../shared/extension-contract'
import type { ExtensionRuntimeBinding } from '../../shared/extension-runtime'
import { extensionServiceControlSchema, extensionServiceDescriptionSchema, extensionServiceFrameReplySchema,
  extensionServiceFrameSchema, SERVICE_FRAME_BYTES } from '../../shared/extension-services'
import type { ExtensionServiceReply, ExtensionServiceLaunch } from '../../shared/extension-services'
import type { z } from 'zod'
import type { ExtensionSourceInput } from '../../shared/extension-ports'

type Reply = z.infer<typeof extensionServiceFrameReplySchema>
type Control = z.infer<typeof extensionServiceControlSchema>
const inherited = ['SystemRoot', 'SYSTEMDRIVE', 'WINDIR', 'Path', 'PATH', 'TEMP', 'TMP', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'ProgramData']
export class ServiceNotDispatched extends Error {
  constructor(readonly code: 'busy' | 'unavailable') { super(code) }
}

/** A single independent local service, not another model executor. One frame in flight; no retry. */
export function startExtensionService(options: { dataDir: string; clock: Clock; binding: ExtensionRuntimeBinding;
  launch: ExtensionServiceLaunch; fault(error: ExtensionError): void }) {
  const { binding, clock } = options, key = randomBytes(32), env: Record<string, string> = {}
  for (const name of inherited) if (process.env[name]) env[name] = process.env[name]!
  const root = join(options.dataDir, 'extension-services'), state = join(root, extensionDigest([binding.lease.scope.owner, binding.lease.bindingId]))
  for (const directory of [options.dataDir, root, state]) {
    mkdirSync(directory, { recursive: true })
    if (!lstatSync(directory).isDirectory() || lstatSync(directory).isSymbolicLink() || realpathSync.native(directory).toLowerCase() !== resolve(directory).toLowerCase()) throw new Error('invalid')
  }
  Object.assign(env, { LCA_SERVICE_CONTROL_KEY: key.toString('hex'), LCA_SERVICE_STATE_DIR: state, PYTHONIOENCODING: 'utf-8', PYTHONDONTWRITEBYTECODE: '1' })
  if (/^electron(?:\.exe)?$/i.test(basename(options.launch.command)) || process.versions.electron && resolve(options.launch.command).toLowerCase() === resolve(process.execPath).toLowerCase()) env.ELECTRON_RUN_AS_NODE = '1'
  const child = spawn(options.launch.command, options.launch.args, { cwd: options.launch.cwd, env, windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'pipe'] })
  // The service may quote credentials or originals in diagnostics. Consume without forwarding.
  child.stderr.resume()
  let ended = false, busy = false, buffer = Buffer.alloc(0), stopKill: (() => void) | undefined
  let waiting: { id: string; accept(reply: Reply): void; reject(error: Error): void; cancel(): void } | undefined
  const stop = (error?: ExtensionError) => {
    if (ended) return
    ended = true; key.fill(0); buffer = Buffer.alloc(0)
    waiting?.cancel(); waiting?.reject(new Error(error ?? 'lease-revoked')); waiting = undefined
    child.stdin.end()
    stopKill = clock.after(1000, () => { if (child.exitCode === null) child.kill() })
    if (error) options.fault(error)
  }
  child.once('error', () => stop('unavailable'))
  child.stdin.on('error', () => stop('unavailable'))
  child.once('exit', () => { stopKill?.(); if (!ended) stop('unavailable'); stopKill?.() })
  child.stdout.on('data', (chunk: Buffer) => {
    if (ended) return
    if (buffer.length + chunk.length > SERVICE_FRAME_BYTES + 1) { stop('invalid'); return }
    buffer = Buffer.concat([buffer, chunk])
    const end = buffer.indexOf(10)
    if (end < 0) return
    if (end !== buffer.length - 1 || !waiting) { stop('invalid'); return }
    try {
      const raw = new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, end)), value: unknown = JSON.parse(raw)
      // Canonical responses reject duplicate keys, alternate encodings and ambiguous numeric forms.
      if (canonicalJson(value) !== raw) throw new Error('invalid')
      const reply = extensionServiceFrameReplySchema.parse(value)
      if (reply.id !== waiting.id) throw new Error('invalid')
      const pending = waiting; waiting = undefined; buffer = Buffer.alloc(0); pending.cancel(); pending.accept(reply)
      // A lost backend identity or binding must retire cached projections even if
      // the process is still alive. Reconnection requires a new explicit enable.
      if ('reply' in reply && reply.reply.kind === 'error' && ['scope-mismatch', 'lease-revoked', 'unavailable'].includes(reply.reply.error)) stop(reply.reply.error)
    } catch { stop('invalid') }
  })
  const frame = (raw: unknown): Promise<Reply> => {
    if (ended || waiting) return Promise.reject(new Error(ended ? 'unavailable' : 'busy'))
    const value = extensionServiceFrameSchema.parse(raw), bytes = Buffer.from(canonicalJson(value) + '\n')
    if (bytes.length > SERVICE_FRAME_BYTES + 1) return Promise.reject(new Error('invalid'))
    return new Promise((accept, reject) => {
      waiting = { id: value.id, accept, reject, cancel: clock.after(4000, () => stop('timeout')) }
      child.stdin.write(bytes)
    })
  }
  const control = (input: Control) => {
    const body = { kind: 'control' as const, id: randomUUID(), expiresAtMs: clock.nowMs() + 55_000, control: extensionServiceControlSchema.parse(input) }
    return frame({ ...body, mac: createHmac('sha256', key).update(canonicalJson(body)).digest('hex') })
  }
  const serial = async <T>(action: () => Promise<T>): Promise<T> => {
    if (busy || ended) throw new ServiceNotDispatched(ended ? 'unavailable' : 'busy')
    busy = true
    try { return await action() } finally { busy = false }
  }
  return {
    stop: () => stop(), alive: () => !ended,
    async open() {
      return serial(async () => {
        const reply = await control({ kind: 'open', bindingId: binding.lease.bindingId, scope: binding.lease.scope, config: binding.config, sessionId: randomUUID() })
        if (reply.kind !== 'service' || reply.reply.kind !== 'description') throw new Error(reply.kind === 'service' && reply.reply.kind === 'error' ? reply.reply.error : 'invalid')
        const description = extensionServiceDescriptionSchema.parse(reply.reply.description)
        if (extensionDigest(description.methods) !== extensionDigest(binding.manifest.service?.methods)) throw new Error('unsupported-capability')
        return description
      })
    },
    async call(name: string, input: unknown, operationId: string, conversation: ExtensionConversation | null, inputs: ExtensionSourceInput[] = []): Promise<ExtensionServiceReply> {
      return serial(async () => {
        const acknowledged = await control({ kind: 'conversation', conversation, inputs })
        if (acknowledged.kind !== 'ack') throw new Error('invalid')
        const result = await frame({ kind: 'call', id: randomUUID(), name, input, operationId })
        if (result.kind !== 'service') throw new Error('invalid')
        return result.reply
      })
    },
    host: (input: Extract<Control, { kind: 'port' | 'artifact' }>) => serial(() => control(input)),
  }
}
