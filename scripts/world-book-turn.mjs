// Only called with a synthetic profile allocated by newBook().
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

export const account = '我又去了旧书店，店主把约好的那箱旧书搬到了窗边。'
export const tool = (name, args) => ({ text: '', toolCalls: [{ id: 'query', name, arguments: JSON.stringify(args) }], delayMs: 0 })
export const recall = observer => tool('life_recall', { mode: 'latest', kind: 'revisit', inInterlude: true, observer })
export async function turn(book, win, question, steps, reply) {
  const config = JSON.parse(await readFile(join(book.profile, 'debug-connection.json'), 'utf8'))
  const client = new Client({ name: 'reunion-smoke', version: '1.0.0' })
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(config.url), { requestInit: { headers: { Authorization: 'Bearer ' + config.token } } }))
    const script = [...steps, { text: reply, toolCalls: [], delayMs: 0 }]
    const result = await client.callTool({ name: 'set_fake_model', arguments: { script } })
    assert.ok(!result.isError)
    const previous = (await win.snapshot()).task?.id
    await win.send({ type: 'message.send', text: question })
    const state = await win.until(s => s.task && s.task.id !== previous && ['completed', 'failed'].includes(s.task.status), 'DSH completion')
    assert.equal(state.task.status, 'completed')
    assert.ok(state.messages.some(m => m.role === 'assistant' && m.text === reply))
    if (!steps.length) return ''
    const context = await client.callTool({ name: 'get_context', arguments: {} })
    assert.ok(!context.isError)
    const latest = JSON.parse(context.content[0].text).findLast(m => m.role === 'tool')
    assert.ok(latest, 'no tool response')
    const output = JSON.stringify(latest.content)
    assert.ok(!output.includes('Error:') && !output.includes('lifeFactIds'), 'tool failed or leaked internal evidence')
    return output
  } finally { await client.close() }
}
