import { describe, expect, it } from 'vitest'
import { composeContext } from '../../src/main/context/composer'

const input = { capabilities: { contextWindow: 32_768, maxOutputTokens: 4096 }, systemText: 'System', tools: [], inputText: 'Question' }
describe('one context reference budget', () => {
  it('fits the mandatory world projection at 64k without expanding optional history', () => {
    const mandatory = { ignoredCandidateIds: ['retired-source'], world: '书'.repeat(480) }
    const request = { ...input, capabilities: { contextWindow: 65_536, maxOutputTokens: 512 },
      systemText: 's'.repeat(13_410), tools: ['t'.repeat(17_635)], inputText: 'caps-wire:text' }
    const result = composeContext({ ...request, reference: { ...mandatory, memoryReference: [{ text: 'optional' }] } })
    expect(JSON.parse(result.text)).toEqual({ ...mandatory, contextCoverage: { omittedReferences: 1, fullHistory: false } })
    expect(result.bytes).toBeLessThanOrEqual(result.budget)
    expect(result.budget).toBeLessThanOrEqual(Math.floor((65_536 - 512 - 32_087) / 2))
    expect(() => composeContext({ ...request, reference: { ...mandatory, world: '书'.repeat(6000) } })).toThrow('CONTEXT_REFERENCE_BUDGET_EXCEEDED')
  })
  it('retains the original optional allowance when mandatory facts already fit', () => {
    const result = composeContext({ ...input, reference: { currentTime: 'now' } })
    expect(result.budget).toBe(32_768 / 2 - 4096 - 1024 - Buffer.byteLength('SystemQuestion[]'))
  })
  it('keeps current constraints and whole revised facts before older history', () => {
    const facts = [{ id: 'new-fact', revision: 2, text: 'The due date is NOT Friday; it is Saturday.' }]
    const result = composeContext({ ...input, reference: { currentTime: 'now', ignoredCandidateIds: ['retired-source'], memoryReference: facts,
      previousDaysReference: Array.from({ length: 10 }, (_, index) => ({ id: String(index), text: 'old '.repeat(1600) })) } })
    expect(JSON.parse(result.text).memoryReference).toEqual(facts)
    expect(JSON.parse(result.text).ignoredCandidateIds).toEqual(['retired-source'])
    expect(result.omitted).toBeGreaterThan(0); expect(result.bytes).toBeLessThanOrEqual(result.budget)
  })
  it('charges multibyte text, current input, tools, outputs and revealed originals against the same allowance', () => {
    const references = { currentTime: 'now', memoryReference: [{ id: 'fact', revision: 1, text: '不'.repeat(1000) }] }
    const baseline = composeContext({ ...input, reference: references })
    const larger = composeContext({ ...input, inputText: '新'.repeat(1000), tools: [{ description: 'tool '.repeat(100) }], revealedText: 'original', reference: references })
    expect(larger.budget).toBeLessThan(baseline.budget); expect(larger.bytes).toBe(Buffer.byteLength(larger.text))
    expect(larger.capacitySource).toBe('adapter')
  })
  it('never drops a source restriction silently to make an undersized model fit', () => {
    expect(() => composeContext({ ...input, capabilities: { contextWindow: 2048, maxOutputTokens: 1024 }, reference: { ignoredCandidateIds: ['restricted'] } })).toThrow('CONTEXT_REFERENCE_BUDGET_EXCEEDED')
  })
  it('preserves compact previousDaysReference summaries ahead of bulky recentPreviousDay verbatim carryover', () => {
    const result = composeContext({
      ...input,
      reference: {
        currentTime: 'now',
        previousDaysReference: [{ dayKey: '2026-10-15', summary: '昨天在书桌上折了周五桥。' }],
        recentPreviousDay: Array.from({ length: 4 }, (_, index) => ({
          who: 'user',
          text: `合成上下文 ${index} ` + '这是用于验证整回合压缩的可见对话。'.repeat(100),
        })),
      },
    })
    const parsed = JSON.parse(result.text)
    expect(parsed.previousDaysReference).toHaveLength(1)
    expect(parsed.recentPreviousDay.length).toBeGreaterThan(0)
    expect(result.bytes).toBeLessThanOrEqual(result.budget)
  })
})
