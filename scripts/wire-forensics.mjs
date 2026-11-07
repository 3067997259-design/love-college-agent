// 取证代理：DSH 与第三方中转之间的只读监听。
//
// 目的：分清“工具调用是在上游就没给出来”，还是“上游给了、DSH 的适配层没接住”。
// 它原样转发请求与响应流，只在旁边记**结构**：谁发的、带了几个工具、响应里有哪些字段、
// 是否出现 tool_calls、content 是字符串还是数组。正文、密钥、URL 一律不落盘，也不打印。
import { createServer } from 'node:http'
import { createHash } from 'node:crypto'
import { appendFileSync, mkdirSync } from 'node:fs'
import { request as httpsRequest } from 'node:https'
import { request as httpRequest } from 'node:http'
import { join } from 'node:path'

const shape = (value) => {
  if (value === null) return 'null'
  if (Array.isArray(value)) return `array(${value.length})`
  return typeof value
}

/** 一个流式 chunk 的结构摘要：只收字段名、类型和长度，不收内容。 */
export function chunkShape(payload) {
  const record = { top: Object.keys(payload).sort() }
  const choice = Array.isArray(payload.choices) ? payload.choices[0] : undefined
  if (choice) {
    record.choice = Object.keys(choice).sort()
    const delta = choice.delta ?? choice.message ?? null
    if (delta) {
      record.delta = Object.keys(delta).sort()
      record.content = delta.content === undefined ? 'absent' : Array.isArray(delta.content) ? `array(${delta.content.length})` : typeof delta.content === 'string' ? `string(${delta.content.length})` : shape(delta.content)
      if (Array.isArray(delta.content)) record.contentBlockTypes = delta.content.map((part) => String(part?.type ?? '?'))
      if (delta.reasoning_content !== undefined) record.reasoningContent = `string(${String(delta.reasoning_content).length})`
      if (delta.reasoning !== undefined) record.reasoning = shape(delta.reasoning)
      if (delta.tool_calls !== undefined) {
        record.toolCalls = Array.isArray(delta.tool_calls) ? delta.tool_calls.map((call) => ({ id: typeof call?.id === 'string' ? 'present' : 'absent', name: typeof call?.function?.name === 'string' ? 'present' : 'absent', args: typeof call?.function?.arguments === 'string' ? `string(${call.function.arguments.length})` : shape(call?.function?.arguments) })) : shape(delta.tool_calls)
      }
    }
    if (choice.finish_reason !== undefined) record.finish = choice.finish_reason
  }
  if (payload.error) record.error = Object.keys(payload.error).sort()
  if (payload.usage) record.usage = Object.keys(payload.usage).sort()
  return record
}

/**
 * @param {{ upstreamBase: string; apiKey: string; outDir: string; label: string }} options
 * `apiKey` never leaves this module: requests are re-signed here, DSH only ever holds a placeholder.
 */
export function startWireForensics(options) {
  const upstream = new URL(options.upstreamBase.replace(/\/+$/, '') + '/chat/completions')
  const send = upstream.protocol === 'https:' ? httpsRequest : httpRequest
  const logFile = join(options.outDir, 'wire.jsonl')
  mkdirSync(options.outDir, { recursive: true })
  const summary = []
  const write = (entry) => { appendFileSync(logFile, JSON.stringify(entry) + '\n'); summary.push(entry) }

  const server = createServer((req, res) => {
    const chunks = []
    req.on('data', (chunk) => { chunks.push(chunk) })
    req.on('end', () => {
      const raw = Buffer.concat(chunks)
      let body = null
      try { body = JSON.parse(raw.toString('utf8')) } catch { /* keep null */ }
      const tools = Array.isArray(body?.tools) ? body.tools : []
      write({
        kind: 'request',
        at: new Date().toISOString(),
        path: String(req.url ?? ''),
        bytes: raw.length,
        model: typeof body?.model === 'string' ? body.model : null,
        stream: body?.stream === true,
        maxTokens: body?.max_tokens ?? body?.max_completion_tokens ?? null,
        toolChoice: body?.tool_choice ?? null,
        parallelToolCalls: body?.parallel_tool_calls ?? null,
        reasoningEffort: body?.reasoning_effort ?? null,
        responseFormat: body?.response_format ? Object.keys(body.response_format) : null,
        tools: tools.length,
        toolsTyped: tools.every((tool) => tool?.function?.parameters?.type === 'object'),
        // 同一批工具只记指纹，便于对比“这一轮和上一轮带的是不是同一套”
        toolsDigest: createHash('sha256').update(JSON.stringify(tools.map((tool) => tool?.function?.name))).digest('hex').slice(0, 16),
        messages: Array.isArray(body?.messages) ? body.messages.length : null,
        roles: Array.isArray(body?.messages) ? [...new Set(body.messages.map((message) => String(message?.role)))] : null,
        systemChars: Array.isArray(body?.messages) ? body.messages.filter((message) => message?.role === 'system').reduce((total, message) => total + String(message?.content ?? '').length, 0) : null,
      })
      const started = Date.now()
      const forward = send({
        protocol: upstream.protocol,
        hostname: upstream.hostname,
        port: upstream.port || undefined,
        path: upstream.pathname,
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: req.headers.accept ?? 'text/event-stream',
          authorization: `Bearer ${options.apiKey}`,
        },
      }, (response) => {
        const responseHead = {
          kind: 'response-head', at: new Date().toISOString(), status: response.statusCode,
          contentType: response.headers['content-type'] ?? null, durationMs: Date.now() - started,
        }
        write(responseHead)
        res.writeHead(response.statusCode ?? 502, {
          'content-type': response.headers['content-type'] ?? 'application/octet-stream',
          ...(response.headers['x-request-id'] ? { 'x-request-id': String(response.headers['x-request-id']) } : {}),
        })
        const state = { chunks: 0, textDeltas: 0, reasoningDeltas: 0, toolCallChunks: 0, arrayContent: 0, finish: null, errorShape: false }
        let buffer = ''
        response.on('data', (chunk) => {
          res.write(chunk)
          buffer += chunk.toString('utf8')
          const lines = buffer.split('\n')
          buffer = lines.pop() ?? ''
          for (const line of lines) {
            if (!line.startsWith('data:')) continue
            const data = line.slice(5).trim()
            if (!data || data === '[DONE]') continue
            let payload
            try { payload = JSON.parse(data) } catch { continue }
            state.chunks++
            const shaped = chunkShape(payload)
            if (shaped.content?.startsWith('string')) state.textDeltas++
            if (shaped.content?.startsWith('array')) state.arrayContent++
            if (shaped.reasoningContent || shaped.reasoning) state.reasoningDeltas++
            if (shaped.toolCalls) state.toolCallChunks++
            if (shaped.finish) state.finish = shaped.finish
            if (shaped.error) state.errorShape = true
            // 只把“不寻常”的 chunk 单独记下来：工具调用、数组内容、错误
            if (shaped.toolCalls || shaped.content?.startsWith('array') || shaped.error) write({ kind: 'chunk', at: new Date().toISOString(), ...shaped })
          }
        })
        response.on('end', () => {
          res.end()
          write({ kind: 'response-end', at: new Date().toISOString(), durationMs: Date.now() - started, ...state })
        })
      })
      forward.on('error', (error) => {
        write({ kind: 'forward-error', at: new Date().toISOString(), code: String(error?.code ?? 'ERROR') })
        if (!res.headersSent) res.writeHead(502, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: { message: 'forensics upstream failed' } }))
      })
      forward.end(raw)
    })
  })

  return {
    logFile,
    summary,
    listen: () => new Promise((done) => server.listen(0, '127.0.0.1', () => done(server.address().port))),
    close: () => new Promise((done) => server.close(() => done())),
  }
}
