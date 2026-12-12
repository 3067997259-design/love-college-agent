import { describe, expect, it } from 'vitest'
// @ts-expect-error -- plain ESM plugin, also exercised with the real DSH runtime.
import { contentReply } from '../../dsh/lca-bridge/content.js'

const block = (type: string, text?: string) => JSON.stringify([{ type, ...(text === undefined ? {} : { text }) }])
const leaked = JSON.stringify([{ type: 'thought', thought: '' }, { type: 'tool_call', id: 'call_1', name: 'lca_life_schedule', args: { schedule: 'rest' } }])

describe('provider block protocol arriving as text', () => {
  it('treats a reply of only thinking and tool calls as nothing she said', () => {
    expect(contentReply(leaked)).toEqual({ kind: 'protocol', text: '', thoughtBlocks: 1, toolCalls: 1 })
    expect(contentReply(block('thought', '')).kind).toBe('protocol')
    expect(contentReply(JSON.stringify([{ type: 'tool_use', id: 'x', name: 'y', input: {} }]))).toEqual({ kind: 'protocol', text: '', thoughtBlocks: 0, toolCalls: 1 })
  })
  it('keeps the spoken block and drops the thinking beside it', () => {
    const text = JSON.stringify([{ type: 'thought', thought: '先想想' }, { type: 'text', text: '我把今天的日程改成休息了。' }])
    expect(contentReply(text)).toEqual({ kind: 'text', text: '我把今天的日程改成休息了。', thoughtBlocks: 1, toolCalls: 0 })
  })
  it('accepts the same blocks inside a fenced code block', () => {
    expect(contentReply('```json\n' + leaked + '\n```').kind).toBe('protocol')
  })
  it('leaves ordinary talk and quoted JSON as conversation', () => {
    for (const text of ['今天有点累，先歇会儿。', '{"answer":42}', '[1,2,3]', '我刚看到一个数组：' + leaked]) expect(contentReply(text)).toEqual({ kind: 'text', text, thoughtBlocks: 0, toolCalls: 0 })
  })
  it('keeps an object whose content is the block list', () => {
    const text = JSON.stringify({ content: [{ type: 'thought', thought: '想想' }, { type: 'text', text: '好。' }] })
    expect(contentReply(text)).toEqual({ kind: 'text', text: '好。', thoughtBlocks: 1, toolCalls: 0 })
  })
  it('is not fooled by a partial or unknown block type', () => {
    const text = JSON.stringify([{ type: 'thought', thought: '想想' }, { type: 'custom', text: '别的东西' }])
    expect(contentReply(text)).toEqual({ kind: 'text', text, thoughtBlocks: 0, toolCalls: 0 })
  })
})
