import { describe, expect, it } from 'vitest'
import { extensionHostReplySchema } from '../../src/shared/extension-ports'

const operation = { operationId: 'op', requestHash: 'a'.repeat(64), bindingId: 'binding', outcome: 'committed', effect: 'confirmed', error: null, atMs: 1000, externalReceiptId: 'receipt', versions: [] }
const publications = [{ method: 'decisions.withdraw', payload: { id: 'decision', version: 1 } }]
describe('choice follow-up publication contract', () => {
  it('keeps old receipts valid and allows bounded read-only updates after a terminal receipt', () => {
    expect(extensionHostReplySchema.parse({ kind: 'operation', operation })).toEqual({ kind: 'operation', operation })
    expect(extensionHostReplySchema.parse({ kind: 'operation', operation, publications })).toEqual({ kind: 'operation', operation, publications })
  })
  it('rejects unsettled effects, arbitrary service calls, events and private content', () => {
    expect(extensionHostReplySchema.safeParse({ kind: 'operation', operation: { ...operation, outcome: 'outcome_unknown', effect: 'possible', error: 'outcome-unknown' }, publications }).success).toBe(false)
    for (const method of ['service.call', 'decisions.resolve', 'originals.read', 'events.publish', 'providers.register']) {
      expect(extensionHostReplySchema.safeParse({ kind: 'operation', operation, publications: [{ method, payload: {} }] }).success).toBe(false)
    }
    expect(extensionHostReplySchema.safeParse({ kind: 'operation', operation, publications, originalText: 'private' }).success).toBe(false)
    expect(extensionHostReplySchema.safeParse({ kind: 'operation', operation, publications: Array(33).fill(publications[0]) }).success).toBe(false)
  })
})
