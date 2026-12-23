import { z } from 'zod'
import { ModelFailure, type ModelReply, type ModelUsage } from './types'

// Cache fields are pure observations: a malformed value must not fail an otherwise valid reply, so it is treated as unreported.
const cacheCount = z.number().int().nonnegative().nullable().optional().catch(undefined)
const chunkSchema = z.object({
  choices: z.array(z.object({ index: z.number().int().optional().default(0), finish_reason: z.string().nullable().optional(), delta: z.object({
    content: z.string().nullable().optional(), refusal: z.string().nullable().optional(),
    tool_calls: z.array(z.object({ index: z.number().int().min(0).max(15), id: z.string().optional(), type: z.string().optional(),
      function: z.object({ name: z.string().optional(), arguments: z.string().optional() }).optional() })).optional(),
  }).optional().default({}) })).optional().default([]),
  // DeepSeek reports prompt_cache_hit_tokens/prompt_cache_miss_tokens; OpenAI-compatible usage reports cached_tokens only.
  usage: z.object({ prompt_tokens: z.number().int().nonnegative(), completion_tokens: z.number().int().nonnegative().optional().default(0),
    prompt_cache_hit_tokens: cacheCount,
    prompt_cache_miss_tokens: cacheCount,
    prompt_tokens_details: z.object({ cached_tokens: cacheCount }).nullable().optional().catch(undefined),
  }).nullable().optional(),
})

/** Only content/refusal and function deltas are consumed; reasoning/metadata are ignored. */
export async function readCompletionStream(response: Response, signal: AbortSignal, onBytes: () => void, redact: (text: string) => string, onDelta?: (delta: string) => void, allowThinkTags = false): Promise<ModelReply> {
  if (!response.body) throw new ModelFailure('invalid-output')
  const reader = response.body.getReader()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let buffer = ''; let text = ''; let totalBytes = 0; let finished = false
  let usage: ModelUsage = { inputTokens: 0, outputTokens: 0 }
  const calls = new Map<number, { id: string; name: string; arguments: string }>()
  const stripThinkBlocks = (value: string) => value.replace(/<(think|thinking)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
  const visible = () => {
    const candidate = allowThinkTags ? stripThinkBlocks(text) : text
    if (/<\/?(?:think|thinking|analysis|reasoning)\b|^(?:analysis|reasoning|思考过程|推理过程)\s*[:：]/im.test(candidate)) return ''
    return redact(candidate)
  }
  let emittedVisibleLength = 0
  // The latest usage frame wins for totals; a cache observation survives a later frame that omits it.
  // Observations that contradict prompt_tokens are treated as unreported, and the missing side of a
  // reported hit/miss pair is derived so the recorded pair stays consistent with the prompt count.
  const applyUsage = (next: NonNullable<z.infer<typeof chunkSchema>['usage']>) => {
    const prompt = next.prompt_tokens
    const reportedHit = next.prompt_cache_hit_tokens ?? next.prompt_tokens_details?.cached_tokens ?? undefined
    const reportedMiss = next.prompt_cache_miss_tokens ?? undefined
    const earlierHit = usage.cachedInputTokens !== undefined && usage.cachedInputTokens <= prompt ? usage.cachedInputTokens : undefined
    const earlierMiss = usage.uncachedInputTokens !== undefined && usage.uncachedInputTokens <= prompt ? usage.uncachedInputTokens : undefined
    const cached = reportedHit !== undefined ? (reportedHit <= prompt ? reportedHit : earlierHit)
      : earlierHit ?? (reportedMiss !== undefined && reportedMiss <= prompt ? prompt - reportedMiss : undefined)
    const miss = reportedMiss !== undefined && reportedMiss <= prompt ? reportedMiss : (cached === undefined ? earlierMiss : prompt - cached)
    usage = { inputTokens: prompt, outputTokens: next.completion_tokens,
      ...(cached === undefined ? {} : { cachedInputTokens: cached }),
      ...(miss === undefined ? {} : { uncachedInputTokens: miss }) }
  }
  const frame = (value: string) => {
    const data = value.split(/\r?\n/).filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trimStart()).join('\n')
    if (!data || data === '[DONE]') return
    let chunk: z.infer<typeof chunkSchema>
    try { chunk = chunkSchema.parse(JSON.parse(data)) } catch { throw new ModelFailure('invalid-output') }
    if (chunk.usage) applyUsage(chunk.usage)
    for (const choice of chunk.choices) {
      if (choice.index !== 0) continue
      const deltaText = choice.delta.content ?? choice.delta.refusal ?? ''
      text += deltaText
      if (deltaText && onDelta) {
        if (allowThinkTags) {
          const stripped = stripThinkBlocks(text)
          // Hold emission while inside an unclosed <think>/<thinking> block or partial opening tag.
          if (!/<\/?(?:think|thinking|analysis|reasoning)\b/i.test(stripped) && !/<(?:t(?:h(?:i(?:n(?:k(?:i(?:n(?:g)?)?)?)?)?)?)?)?$/i.test(stripped)) {
            const safe = redact(stripped)
            if (safe.length > emittedVisibleLength) {
              onDelta(safe.slice(emittedVisibleLength))
              emittedVisibleLength = safe.length
            }
          }
        } else if (!/<\/?(?:think|thinking|analysis|reasoning)\b/i.test(text)) {
          onDelta(redact(deltaText))
        }
      }
      if (text.length > 200_000) throw new ModelFailure('invalid-output')
      for (const delta of choice.delta.tool_calls ?? []) {
        const call = calls.get(delta.index) ?? { id: '', name: '', arguments: '' }
        if (delta.id) call.id = delta.id
        if (delta.function?.name) call.name += delta.function.name
        call.arguments += delta.function?.arguments ?? ''
        if (call.arguments.length > 64_000 || call.name.length > 64 || call.id.length > 128) throw new ModelFailure('invalid-output')
        calls.set(delta.index, call)
      }
      if (choice.finish_reason === 'stop' || choice.finish_reason === 'tool_calls') finished = true
      else if (choice.finish_reason === 'content_filter') throw new ModelFailure('content-filtered', visible())
      else if (choice.finish_reason) throw new ModelFailure('interrupted', visible(), undefined, undefined, {
        code: 'FINISH_REASON_' + choice.finish_reason.toUpperCase(),
        message: choice.finish_reason === 'length'
          ? 'Model reached max_tokens before finishing its reply (reasoning tokens exhausted the output limit)'
          : 'Stream stopped with finish_reason: ' + choice.finish_reason,
      })
    }
  }
  const abortRead = () => { void reader.cancel().catch(() => {}) }
  signal.addEventListener('abort', abortRead, { once: true })
  try {
    while (true) {
      if (signal.aborted) throw new ModelFailure('cancelled', visible())
      const { value, done } = await reader.read()
      if (done) break
      onBytes()
      totalBytes += value.byteLength
      if (totalBytes > 2 * 1024 * 1024) throw new ModelFailure('invalid-output')
      buffer += decoder.decode(value, { stream: true })
      let match: RegExpExecArray | null
      while ((match = /\r?\n\r?\n/.exec(buffer))) {
        frame(buffer.slice(0, match.index))
        buffer = buffer.slice(match.index + match[0].length)
      }
    }
    if (signal.aborted) throw new ModelFailure('cancelled', visible())
    buffer += decoder.decode()
    if (buffer.trim()) frame(buffer)
    if (!finished) throw new ModelFailure(text ? 'interrupted' : 'network', visible(), undefined, undefined, {
      code: 'STREAM_CLOSED',
      message: 'Stream ended before receiving finish_reason',
    })
    // Arguments are JSON encoded inside SSE JSON. Decode individual string tokens before redacting
    // so Unicode/slash escapes cannot carry a private provider value into parsed tool arguments.
    const cleanArguments = (value: string) => redact(value.replace(/"(?:[^"\\]|\\.)*"/g, (token) => { try { return JSON.stringify(redact(JSON.parse(token))) } catch { return redact(token) } }))
    const toolCalls = [...calls.entries()].sort((a, b) => a[0] - b[0]).map(([, call]) => ({ id: redact(call.id), name: redact(call.name), arguments: cleanArguments(call.arguments) }))
    if (toolCalls.some((call) => !call.id || !/^[a-zA-Z0-9_-]{1,64}$/.test(call.name)) || new Set(toolCalls.map((call) => call.id)).size !== toolCalls.length) throw new ModelFailure('invalid-output')
    // Inline reasoning tags must never reach a user-facing message or tool loop.
    const finalVisible = visible()
    if (text && !finalVisible.trim()) throw new ModelFailure('invalid-output')
    if (allowThinkTags && onDelta && finalVisible.length > emittedVisibleLength) {
      onDelta(finalVisible.slice(emittedVisibleLength))
      emittedVisibleLength = finalVisible.length
    }
    return { text: finalVisible, toolCalls, usage }
  } catch (error) {
    if (error instanceof ModelFailure) throw error
    throw new ModelFailure(text ? 'interrupted' : 'network', visible())
  } finally { signal.removeEventListener('abort', abortRead); await reader.cancel().catch(() => {}); reader.releaseLock() }
}
