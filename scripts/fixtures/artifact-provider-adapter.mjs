// Local synthetic provider for the real Cordis acceptance. No model, network, user files or credentials.
import { randomUUID, createHash } from 'node:crypto'
import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

export const inject = ['lca']
export function apply(ctx) {
  const folder = dirname(fileURLToPath(import.meta.url)), spec = JSON.parse(readFileSync(join(folder, 'fixture.json'), 'utf8'))
  const bytes = readFileSync(join(folder, 'output.bin')), sha = value => createHash('sha256').update(value).digest('hex')
  const file = join(process.env.DSH_HOME, spec.name + '-tasks.jsonl'), receipts = join(process.env.DSH_HOME, spec.name + '-receipts.jsonl')
  const rows = () => existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) : []
  const log = row => appendFileSync(receipts, JSON.stringify(row) + '\n')
  const offer = (now, id = 'output') => ({ id, version: 1, title: spec.kind === 'image' ? '合成 PNG 插图' : '合成本地 Markdown', mime: spec.mime, bytes: bytes.length, sha256: sha(bytes), sources: [], usage: spec.kind === 'image' ? 'illustration' : 'deliverable', worldEffect: 'none', createdAtMs: now, expiresAtMs: now + 600000 })
  ctx.lca.register({
    prepare() { return { protocolVersion: 1, packageId: spec.name, packageVersion: '1.0.0', supportedCapabilities: ['artifacts.publish', 'providers.register'] } },
    activate(api) {
      api.stage('subscriptions', () => {
        // Metadata publication runs once, after synchronous Cordis activation admission opens.
        queueMicrotask(async () => {
          try {
            const registered = await api.artifacts.call({ method: 'providers.register', operationId: randomUUID(), conversation: null, payload: { id: spec.kind + '-provider', version: 1, name: spec.kind === 'image' ? '本地合成图片' : '本地合成文件', kinds: [spec.kind], outputMimeTypes: [spec.mime], maxOutputBytes: 1048576, supportsStatus: true, supportsCancel: true, idempotency: 'operation-id' } })
            log({ kind: 'registered', registered, generation: api.instance.generation })
            if ((spec.kind === 'file' || spec.importImage) && registered.ok) log({ kind: 'imported', reply: await api.artifacts.call({ method: 'artifacts.offer', operationId: 'fixture-import-once', conversation: null, payload: offer(spec.now, 'imported-document') }) })
          } catch { log({ kind: 'activation-publication-failed' }) }
        })
        return () => {}
      })
    },
    async artifacts(input, signal) {
      if (signal.aborted) return { kind: 'error', error: 'lease-revoked' }
      if (input.method === 'artifacts.read') {
        const { grant, offset, maximumBytes } = input.payload, chunk = bytes.subarray(offset, offset + maximumBytes)
        return { kind: 'chunk', chunk: { grantId: grant.id, offerId: grant.offer.id, offset, bytes: chunk.length, totalBytes: bytes.length, sha256: sha(chunk), base64: chunk.toString('base64') } }
      }
      if (input.method === 'provider.start') {
        const r = input.payload.request, prior = rows().find(row => row.task.operationId === r.operationId)
        if (prior) return prior.task.requestHash === r.requestHash ? { kind: 'provider', result: { kind: 'output', task: prior.task, offer: prior.offer } } : { kind: 'error', error: 'idempotency-conflict' }
        const task = { taskId: r.id, generationId: r.generationId, operationId: r.operationId, requestHash: r.requestHash, upstreamTaskId: 'synthetic:' + r.id }, output = { ...offer(r.createdAtMs), sources: r.sources, usage: r.usage }
        appendFileSync(file, JSON.stringify({ task, offer: output, kind: 'start' }) + '\n')
        if (input.payload.input.kind === 'text' && input.payload.input.text.includes('LOSE_REPLY')) throw new Error('synthetic-receipt-loss')
        if (input.payload.input.kind === 'text' && input.payload.input.text.includes('PENDING')) return { kind: 'provider', result: { kind: 'pending', task } }
        return { kind: 'provider', result: { kind: 'output', task, offer: output } }
      }
      const row = rows().find(row => row.task.taskId === input.payload.taskId && row.task.generationId === input.payload.generationId && row.task.operationId === input.payload.operationId && row.task.requestHash === input.payload.requestHash)
      if (!row) return { kind: 'error', error: 'not-found' }
      log({ kind: input.method, taskId: row.task.taskId })
      return { kind: 'provider', result: input.method === 'provider.cancel' ? { kind: 'cancelled', task: row.task } : { kind: 'output', task: row.task, offer: row.offer } }
    },
  })
}
