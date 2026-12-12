import { createHmac } from 'node:crypto'
import { createInterface } from 'node:readline'
import { canonicalJson } from '../../dsh/lca-bridge/v2-files.js'

// Synthetic local service. Never imports a real backend, reads configuration or opens a network.
const key = Buffer.from(process.env.LCA_SERVICE_CONTROL_KEY, 'hex')
delete process.env.LCA_SERVICE_CONTROL_KEY
const methods = [{ name: 'records', effect: 'read' }, { name: 'propose', effect: 'proposal' }]
let opened = false
const used = new Set()
const reply = (value) => process.stdout.write(canonicalJson(value) + '\n')
createInterface({ input: process.stdin, crlfDelay: Infinity }).on('line', line => {
  const frame = JSON.parse(line)
  if (frame.kind === 'control') {
    const { mac, ...body } = frame
    if (used.has(frame.id) || createHmac('sha256', key).update(canonicalJson(body)).digest('hex') !== mac) { reply({ kind: 'service', id: frame.id, reply: { kind: 'error', error: 'permission-denied' } }); return }
    used.add(frame.id)
    if (frame.control.kind === 'open') {
      opened = true
      reply({ kind: 'service', id: frame.id, reply: { kind: 'description', description: { protocol: 'lca-service.v1', identity: { providerId: 'synthetic', instanceId: 'backend', datasetEpoch: 'dataset', accountScope: 'account' }, methods, capabilities: ['records'] } } })
    } else if (frame.control.kind === 'conversation') reply({ kind: 'ack', id: frame.id })
    else reply({ kind: frame.control.kind, id: frame.id, reply: { kind: 'error', error: 'not-found' } })
    return
  }
  if (!opened) { reply({ kind: 'service', id: frame.id, reply: { kind: 'error', error: 'inactive' } }); return }
  if (frame.input?.mode === 'hang') return
  if (frame.input?.mode === 'identity-lost') { reply({ kind: 'service', id: frame.id, reply: { kind: 'error', error: 'scope-mismatch' } }); return }
  if (frame.input?.mode === 'malformed') { process.stdout.write('{"kind":"ack","kind":"ack","id":' + JSON.stringify(frame.id) + '}\n'); return }
  if (frame.input?.mode === 'oversize') { process.stdout.write('x'.repeat(1_048_580)); return }
  if (frame.input?.mode === 'crash') { process.exitCode = 2; process.stdin.destroy(); return }
  reply({ kind: 'service', id: frame.id, reply: { kind: 'result', value: { opened, name: frame.name, operationId: frame.operationId, input: frame.input,
    inheritedSecret: !!process.env.SYNTHETIC_PARENT_PRIVATE_SECRET, controlKeyRemoved: !process.env.LCA_SERVICE_CONTROL_KEY } } })
})
