import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'

const contract = JSON.parse(readFileSync(new URL('./contracts.json', import.meta.url), 'utf8'))
const capabilities = ['tools', 'service.describe', 'service.read', 'originals.provide', 'decisions.publish', 'decisions.resolve', 'artifacts.publish', 'records.publish', 'schedules.publish', 'commands.handle']
const methods = Object.keys(contract.methods)
const canonical = value => JSON.stringify(sort(value))
const sort = value => Array.isArray(value) ? value.map(sort) : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(key => [key, sort(value[key])])) : value
const output = { schema: {}, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] }

async function publishPublications(api, publications, signal) {
  const receipts = []
  for (const publication of publications ?? []) {
    if (signal?.aborted || api.signal.aborted) return { aborted: true, receipts }
    const submission = { ...publication, conversation: null, operationId: 'extension.publish.' + createHash('sha256').update(canonical(publication)).digest('hex') }
    const receipt = publication.method === 'artifacts.offer' ? await api.artifacts.call(submission) : await api.call(submission)
    receipts.push({ method: publication.method, id: publication.payload.id ?? publication.payload.cursor ?? null, receipt })
  }
  return { aborted: false, receipts }
}

export const inject = ['lca', 'tools']
export function apply(ctx) {
  const activeByBinding = new Map()
  const commandReceipts = new Map()

  ctx.lca.register({
    prepare() { return { protocolVersion: 1, packageId: 'campus-assistant', packageVersion: '2.0.0', supportedCapabilities: capabilities } },
    activate(api) {
      activeByBinding.set(api.bindingId, api)
      // Enabling performs only the main-owned handshake. No refresh, import,
      // subscription, background scan, automatic grant or model invocation.
      api.stage('tools', () => ctx.tools.register({
        name: 'lca_campus_facade_help', description: 'Read the exact input contract for a campus method. Capabilities are negotiated by lca_campus_facade describe. Originals, choices and artifact bytes use the book host, never this tool.',
        parameters: { type: 'object', properties: { method: { type: 'string', enum: methods } }, required: ['method'], additionalProperties: false }, output,
        execute: ({ method }) => ({ method, input: contract.methods[method], definitions: contract.definitions, notes: contract.notes }),
      }))
      api.stage('tools', () => ctx.tools.register({
        // The lca_ family carries plugin provenance in LCA's existing DSH source
        // retirement policy, including metadata returned by this external service.
        name: 'lca_campus_facade',
        description: 'Read the independent campus backend or prepare a versioned proposal. Start with describe and help. refresh publishes complete typed records, source health, bounded originals and reviews; follow every page token and check every publication receipt. planning.get displays the selected plan, all gaps and assumptions; accepted blocks can propose a core focus session. action.prepare only publishes an exact user choice; it does not scan, confirm, change courses or export. Use operation.get to reconcile uncertainty, never repeat a write. Returned publications are host submission receipts, not delivery completion. No original text or private grants are returned.',
        parameters: { type: 'object', properties: { method: { type: 'string', enum: ['describe', ...methods] }, input: { type: 'object' }, operationId: { type: 'string', minLength: 1, maxLength: 200, pattern: '^[a-zA-Z0-9][a-zA-Z0-9_.:@/-]*$' } }, required: ['method', 'input', 'operationId'], additionalProperties: false }, output,
        execute: async ({ method, input, operationId }, execution) => {
          if (execution.signal?.aborted || api.signal.aborted) return { kind: 'error', error: 'cancelled', operationId }
          try {
            const result = await api.services.call(method === 'describe' ? { method: 'service.describe', operationId, payload: {} }
              : { method: 'service.call', operationId, payload: { name: method, input } })
            if (result.kind !== 'result') return { ...result, operationId }
            const publications = !Array.isArray(result.value) && result.value && typeof result.value === 'object' ? result.value.publications : undefined
            const value = publications ? Object.fromEntries(Object.entries(result.value).filter(([key]) => key !== 'publications')) : result.value
            const published = await publishPublications(api, publications, execution.signal)
            if (published.aborted) return { kind: 'error', error: 'cancelled', operationId, publications: published.receipts }
            return { kind: 'result', operationId, value, publications: published.receipts }
          } catch {
            // The operation may have committed before the IPC reply was lost.
            return { kind: 'error', error: 'outcome-unknown', operationId }
          }
        },
      }))
    },
    async request(input, signal) {
      if (input.method === 'operations.reconcile') {
        const saved = commandReceipts.get(input.bindingId + ':' + input.payload.operationId)
        if (!saved || saved.operation.requestHash !== input.payload.requestHash) return { kind: 'error', error: 'not-found' }
        return saved
      }
      if (input.method !== 'commands.invoke') return { kind: 'error', error: 'unsupported-capability' }
      const api = activeByBinding.get(input.bindingId)
      if (!api || api.signal.aborted || signal?.aborted) return { kind: 'error', error: 'stale-generation' }

      const receiptKey = input.bindingId + ':' + input.operationId
      const existing = commandReceipts.get(receiptKey)
      if (existing) {
        return existing.operation.requestHash === input.requestHash ? existing : { kind: 'error', error: 'idempotency-conflict' }
      }

      const saveReceipt = (outcome, error = null) => {
        const reply = {
          kind: 'operation',
          operation: {
            operationId: input.operationId,
            requestHash: input.requestHash,
            bindingId: input.bindingId,
            outcome,
            effect: outcome === 'committed' ? 'confirmed' : outcome === 'outcome_unknown' ? 'possible' : 'none',
            error,
            atMs: Math.max(0, Math.trunc(Date.now())),
            externalReceiptId: null,
            versions: [],
          },
        }
        commandReceipts.set(receiptKey, reply)
        if (commandReceipts.size > 256) commandReceipts.delete(commandReceipts.keys().next().value)
        return reply
      }

      try {
        const commandId = input.payload.commandId
        if (commandId === 'campus-assistant.refresh') {
          const first = await api.services.call({
            method: 'service.call',
            operationId: input.operationId + '.items',
            payload: { name: 'refresh', input: { kinds: ['item', 'review', 'course'], page_size: 20, page_token: null } },
          })
          if (first.kind !== 'result') return saveReceipt('rejected', first.error ?? 'unavailable')
          await publishPublications(api, first.value?.publications, signal)

          const second = await api.services.call({
            method: 'service.call',
            operationId: input.operationId + '.evidence',
            payload: { name: 'refresh', input: { kinds: ['evidence'], page_size: 20, page_token: null } },
          })
          if (second.kind === 'result') await publishPublications(api, second.value?.publications, signal)
          return saveReceipt('committed')
        }

        if (commandId === 'campus-assistant.scan.prepare') {
          let sourceIds = []
          try { sourceIds = JSON.parse(api.config['source-ids'] ?? '[]') } catch { sourceIds = [] }
          if (!Array.isArray(sourceIds) || sourceIds.length === 0) return saveReceipt('rejected', 'invalid')
          const scopes = sourceIds.map(id => ({ source_id: String(id), course_ids: [], registry_only: false }))
          const prepared = await api.services.call({
            method: 'service.call',
            operationId: input.operationId,
            payload: { name: 'action.prepare', input: { action: 'scans.start', params: { scopes, limit: 20 }, expected: [] } },
          })
          if (prepared.kind !== 'result') return saveReceipt('rejected', prepared.error ?? 'unavailable')
          await publishPublications(api, prepared.value?.publications, signal)
          return saveReceipt('committed')
        }

        return { kind: 'error', error: 'unsupported-capability' }
      } catch {
        return saveReceipt('outcome_unknown', 'outcome-unknown')
      }
    },
  })
}
