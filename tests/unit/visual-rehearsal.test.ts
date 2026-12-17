import { describe, expect, it, vi } from 'vitest'
import { inspectRehearsal, rehearsalKit } from '../../scripts/fixtures/visual-rehearsal'
import { markedPng } from '../../src/main/developer/illustration-png'
import { digest } from '../../src/main/life/ledger'
import { qingxiBody } from '../../scripts/fixtures/visual-scenes'

const kit = rehearsalKit()
function example() {
  const keys = { id: '1'.repeat(32), release: 'V7' }, key = 'offline-example-017'
  const card = kit.cards.find(c => c.id === 'meeting')!
  const expected = { version: 'lca.v04-review/1', kitHash: kit.kitHash, caseId: card.id, expectedRelease: 'V7',
    expectedKeyHash: digest(key), expectedBodyHash: card.bodyHash, reportedActions: 2, maxActions: 2 }
  const order = { key, body: card.payload }
  const acceptance = { ...keys, key, state: 'queued', http: 202 }
  const status = { ...keys, state: 'delivered', http: 200, ok: true, ready: true }
  const bytes = markedPng(96, 60, 2, true)
  const picture = vi.fn(() => bytes)
  const delivery = { ...keys, state: 'delivered', http: 200, ok: true, width: 96, height: 60, sha256: digest(bytes), path: 'NEVER_OPEN_THIS_PATH' }
  return { expected, order, acceptance, status, delivery, picture }
}

describe('V04 offline preparation', () => {
  it('rebuilds immutable test cases without private paths, identities, commands or a wire body for unsupported scenes', () => {
    expect(rehearsalKit()).toEqual(kit)
    expect(kit.cards).toHaveLength(7)
    expect(kit.cards.filter(c => c.id === 'meeting').map(c => c.payload)).toEqual([qingxiBody])
    expect(kit.blocked.map(c => c.reason)).toEqual(['subjects', 'ambiguous', 'reference'])
    expect(kit.blocked.every(c => !('payload' in c))).toBe(true)
    expect(JSON.stringify(kit)).not.toMatch(/person:|:\/|PRIVATE_ONLY|Bearer|--submit|--id |@|v1\/renders|workspace|appearanceHash/)
    expect(kit.providerPermission).toBe(false)
    for (const card of kit.cards) {
      expect(card.bodyHash).toBe(digest(JSON.stringify(card.payload)))
      expect(card.bytes).toBe(Buffer.byteLength(JSON.stringify(card.payload)))
    }
  })
  it('checks a standalone saved record, status and binary without following the path or inferring cost', () => {
    const files = example(), result = inspectRehearsal(files, kit)
    expect(result).toMatchObject({ code: 'verified-files', width: 96, height: 60, release: 'V7',
      rawBytes: files.picture().length, originalHash: files.delivery.sha256, submit: false, mayAdopt: false, cost: null })
    expect(JSON.stringify(result)).not.toMatch(/NEVER_OPEN|offline-example|踮着脚尖/)
    expect(inspectRehearsal({ ...files, expected: { ...files.expected, reportedActions: null } }, kit).code).toBe('actions-unknown')
    expect(inspectRehearsal({ ...files, expected: { ...files.expected, reportedActions: 3 } }, kit).code).toBe('actions-over-budget')
    expect(inspectRehearsal({ ...files, expected: { ...files.expected, maxActions: -1 } }, kit).code).toBe('plan')
  })
  it.each(['queued', 'running', 'unknown', 'failed', 'rejected'] as const)('stops at %s without claiming the image', state => {
    const f = example(), pending = ['queued', 'running'].includes(state)
    const result = inspectRehearsal({ ...f, status: { ...f.status, state, ready: false, ok: pending } }, kit)
    expect(result).toEqual({ code: pending ? 'pending' : state, submit: false, mayAdopt: false, cost: null })
    expect(f.picture).not.toHaveBeenCalled()
  })
  it('does not retry on missing receipts, an incomplete handover or a lost historical image', () => {
    const f = example()
    const cases = [
      [{ acceptance: undefined }, 'no-receipt'], [{ status: undefined }, 'check-original'],
      [{ delivery: undefined }, 'claim-original'], [{ status: { ...f.status, ok: false, state: 'failed', recordedState: 'delivered' } }, 'missing'],
    ] as const
    for (const [patch, code] of cases) expect(inspectRehearsal({ ...f, ...patch }, kit)).toMatchObject({ code, submit: false })
    expect(f.picture).not.toHaveBeenCalled()
  })
  it('refuses changes to any member of a case, key, release, locator, status and delivery', () => {
    const f = example()
    for (const patch of [
      { expected: { ...f.expected, kitHash: '0'.repeat(64) } }, { expected: { ...f.expected, caseId: 'reverse' } },
      { expected: { ...f.expected, expectedRelease: 'V1' } }, { expected: { ...f.expected, expectedKeyHash: '0'.repeat(64) } },
      { order: { ...f.order, body: kit.cards[0].payload } }, { acceptance: { ...f.acceptance, key: 'other' } },
      { acceptance: { ...f.acceptance, id: '0'.repeat(32) } }, { status: { ...f.status, release: 'V2' } },
      { status: { ...f.status, ready: false } }, { status: { ...f.status, http: 202 } },
      { delivery: { ...f.delivery, http: 502 } }, { delivery: { ...f.delivery, id: '0'.repeat(32) } },
      { delivery: { ...f.delivery, height: 3201 } }, { delivery: { ...f.delivery, ok: false } },
    ]) {
      const check = inspectRehearsal({ ...f, ...patch }, kit)
      expect(['plan', 'order', 'acceptance', 'status', 'delivery']).toContain(check.code)
      expect(check.submit || check.mayAdopt).toBe(false)
    }
    expect(f.picture).not.toHaveBeenCalled()
  })
  it('rejects truncated, altered, mismatched or invalid PNGs even with a recomputed digest', () => {
    const f = example()
    expect(inspectRehearsal({ ...f, picture: () => markedPng(96, 60, 3) }, kit).code).toBe('image')
    expect(inspectRehearsal({ ...f, delivery: { ...f.delivery, width: 97 } }, kit).code).toBe('image')
    const broken = f.picture().subarray(0, -8)
    expect(inspectRehearsal({ ...f, delivery: { ...f.delivery, sha256: digest(broken) }, picture: () => broken }, kit).code).toBe('invalid')
    expect(inspectRehearsal({ ...f, picture: () => { throw Error('PRIVATE_ONLY') } }, kit).code).toBe('invalid')
  })
})
