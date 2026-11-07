// Some providers hand back a model's own block protocol as ordinary text: a JSON array of
// `thought` / `tool_call` blocks instead of native function calling. DSH reads that as speech, so
// without this the book prints the protocol verbatim and the tool call is never executed. Blocks
// are not her words: only `text` blocks are, and a reply made only of thinking or tool calls is a
// failed reply rather than something to show.
const BLOCK_TYPES = new Set(['text', 'thought', 'thinking', 'reasoning', 'tool_call', 'tool_use', 'tool-call', 'tool-use', 'tool_result'])
const FENCE = /^```[a-zA-Z]*\r?\n([\s\S]*?)\r?\n```$/

const blockText = (block) => (typeof block.text === 'string' ? block.text : typeof block.content === 'string' ? block.content : '')

/**
 * `kind: 'text'` — what she said, with any thinking blocks removed.
 * `kind: 'protocol'` — there was nothing to say: only thinking or tool-call blocks, which DSH
 * cannot execute once they arrive as text, so the turn must not pretend she spoke.
 */
export function contentReply(raw) {
  const original = typeof raw === 'string' ? raw : ''
  const trimmed = original.trim()
  const candidate = FENCE.exec(trimmed)?.[1]?.trim() ?? trimmed
  if (!/^[[{]/.test(candidate)) return { kind: 'text', text: original, thoughtBlocks: 0, toolCalls: 0 }
  const parse = (value) => { try { return { value: JSON.parse(value) } } catch { return null } }
  const parsed = parse(candidate)
  if (!parsed) return { kind: 'text', text: original, thoughtBlocks: 0, toolCalls: 0 }
  const blocks = Array.isArray(parsed.value) ? parsed.value : Array.isArray(parsed.value?.content) ? parsed.value.content : [parsed.value]
  // Ordinary JSON she quoted (a config snippet, an API answer) stays conversation.
  if (!blocks.length || !blocks.every((block) => block && typeof block === 'object' && BLOCK_TYPES.has(String(block.type)))) {
    return { kind: 'text', text: original, thoughtBlocks: 0, toolCalls: 0 }
  }
  const typed = blocks.map((block) => String(block.type))
  const thoughtBlocks = typed.filter((type) => ['thought', 'thinking', 'reasoning'].includes(type)).length
  const toolCalls = typed.filter((type) => type.startsWith('tool')).length
  const spoken = blocks.filter((block) => String(block.type) === 'text').map(blockText).map((text) => text.trim()).filter(Boolean).join('\n\n')
  return spoken ? { kind: 'text', text: spoken, thoughtBlocks, toolCalls } : { kind: 'protocol', text: '', thoughtBlocks, toolCalls }
}
