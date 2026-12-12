import { mkdtempSync, readFileSync, writeFileSync, appendFileSync, linkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { createManualClock } from '../../src/main/clock'
import { openArtifactBudget } from '../../src/main/artifacts/budget'
import { openArtifactFacts } from '../../src/main/artifacts/facts'

const atomic = <T>(body: () => T) => body()
const setup = () => { const root = mkdtempSync(join(tmpdir(), 'lca-artifact-budget-')), clock = createManualClock(1794240000000); return { root, clock, atomic } }
describe('artifact budget outside book restore', () => {
  it('serves unchanged policy without locking but refreshes changed files under the mutex', () => {
    const options = setup(); let locks = 0
    const budget = openArtifactBudget({ ...options, atomic: body => { locks++; return body() } })
    budget.configure({ dailyCalls: 3, dailyMaximum: null }); budget.policy(); locks = 0
    for (let i = 0; i < 100; i++) expect(budget.policy().dailyCalls).toBe(3)
    expect(locks).toBe(0)
    const other = openArtifactBudget(options); other.configure({ dailyCalls: 4, dailyMaximum: null })
    expect(budget.policy().dailyCalls).toBe(4); expect(locks).toBe(1)
    const path = join(options.root, 'usage.jsonl'), text = readFileSync(path, 'utf8')
    writeFileSync(path, text.replace('"dailyCalls":4', '"dailyCalls":9'))
    expect(() => budget.policy()).toThrow()
  })
  it('starts disabled, retains sent/unknown reservations after restart and never refunds cancellation after send', () => {
    const options = setup(), budget = openArtifactBudget(options)
    expect(() => budget.reserve('disabled')).toThrow()
    budget.configure({ dailyCalls: 2, dailyMaximum: { currency: 'CNY', micros: 400 } })
    const before = budget.reserve('before', { currency: 'CNY', micros: 100 }); budget.release(before.id)
    const sent = budget.reserve('sent', { currency: 'CNY', micros: 250 }); budget.charge(sent.id); budget.uncertain(sent.id)
    const restarted = openArtifactBudget(options)
    expect(restarted.id).toBe(budget.id); expect(restarted.get(sent.id)?.state).toBe('uncertain')
    expect(restarted.getByTaskId('sent')).toEqual(restarted.get(sent.id))
    expect(restarted.getByTaskId('missing')).toBeUndefined()
    expect(() => restarted.release(sent.id)).toThrow()
    expect(() => restarted.reserve('new', { currency: 'CNY', micros: 151 })).toThrow()
    expect(() => restarted.reserve('unknown-price')).toThrow()
    expect(() => restarted.reserve('wrong-currency', { currency: 'USD', micros: 1 })).toThrow()
    expect(() => restarted.reserve('sent', { currency: 'CNY', micros: 1 })).toThrow()
    restarted.charge(sent.id)
    const final = restarted.reserve('last', { currency: 'CNY', micros: 150 })
    expect(final.state).toBe('reserved'); expect(() => budget.reserve('third', { currency: 'CNY', micros: 0 })).toThrow()
    options.clock.advanceBy(24 * 3600000)
    expect(budget.reserve('tomorrow', { currency: 'CNY', micros: 400 }).dayKey).not.toBe(sent.dayKey)
    expect(budget.get(sent.id)?.state).toBe('charged')
  })
  it('shares policy and quota across handles and preserves torn ledger bytes instead of resetting', () => {
    const options = setup(), a = openArtifactBudget(options), b = openArtifactBudget(options)
    a.configure({ dailyCalls: 1, dailyMaximum: null }); a.charge(a.reserve('first').id)
    expect(() => b.reserve('second')).toThrow(); expect(b.policy().dailyCalls).toBe(1)
    const path = join(options.root, 'usage.jsonl'); appendFileSync(path, '{partial')
    const broken = readFileSync(path)
    expect(() => a.reserve('broken')).toThrow(); expect(() => openArtifactBudget(options)).toThrow()
    expect(readFileSync(path).equals(broken)).toBe(true)
  })
  it('rejects file replacement, hard links and changed row hashes', () => {
    const options = setup(), a = openArtifactBudget(options); a.configure({ dailyCalls: 1, dailyMaximum: null })
    const path = join(options.root, 'usage.jsonl'), text = readFileSync(path, 'utf8')
    writeFileSync(path, text.replace('"dailyCalls":1', '"dailyCalls":2'))
    expect(() => a.reserve('tampered')).toThrow(); expect(() => openArtifactBudget(options)).toThrow()
    const next = setup(), b = openArtifactBudget(next); linkSync(join(next.root, 'usage.jsonl'), join(next.root, 'alias'))
    expect(() => b.configure({ dailyCalls: 1, dailyMaximum: null })).toThrow()
  })
  it('rejects truncation within a live ledger and validates metadata shape before append', () => {
    const { root } = setup(), facts = openArtifactFacts(root, 'tasks', z.strictObject({ count: z.number().int() }))
    const path = join(root, 'tasks.jsonl'), initial = readFileSync(path)
    facts.append({ count: 1 }); expect(facts.records()).toEqual([{ count: 1 }])
    expect(() => facts.append({ count: 1, input: 'private' } as { count: number })).toThrow()
    writeFileSync(path, initial); expect(() => facts.records()).toThrow()
  })
})

describe('ArtifactBudget unlimited mode', () => {
  it('skips count and cost ceilings while recording reservations and todaySummary', () => {
    const root = mkdtempSync(join(tmpdir(), 'lca-budget-unlimited-'))
    const clock = createManualClock(Date.UTC(2026, 10, 13, 4, 0, 0))
    const budget = openArtifactBudget({ root, clock, atomic: body => body() })
    budget.configure({ dailyCalls: 0, dailyMaximum: null, unlimited: true })
    const r1 = budget.reserve('task-1', { currency: 'USD', micros: 10000 })
    budget.charge(r1.id)
    const r2 = budget.reserve('task-2', null)
    budget.charge(r2.id)
    expect(budget.todaySummary()).toEqual({
      dayKey: '2026-11-13',
      reservedCalls: 2,
      reservedMicros: null,
      policy: { dailyCalls: 0, dailyMaximum: null, unlimited: true },
    })
  })
})
