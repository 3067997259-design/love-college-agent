// Executes ONE already-issued place-workflow image request via OpenAI Images API (/v1/images/edits or /generations).
// Never issues without an unresolved durable ticket in journal.jsonl, never retries, never prints credentials.
// Usage: NODE_USE_ENV_PROXY=1 HTTPS_PROXY=http://127.0.0.1:7897 node art/tools/openai-place-single.mjs <BATCH_DIR> <REQUEST_ID> <TICKET> <OUTPUT_ROOT> [--complexity=low|medium|high]
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const API = 'https://api.openai.com/v1/images/'
const MODELS = new Set(['gpt-image-2.6-flare', 'gpt-image-2.6-sunburst'])
// Exact microdollars per token ($5 / $8 / $30 per 1M tokens)
const MICROS_PER_TOKEN = { textIn: 5, imageIn: 8, out: 30 }

const [batchArg, requestId, ticket, outputRootArg, ...flags] = process.argv.slice(2)
if (!batchArg || !requestId || !ticket || !outputRootArg) {
  throw new Error('Usage: node art/tools/openai-place-single.mjs <BATCH_DIR> <REQUEST_ID> <TICKET> <OUTPUT_ROOT> [--complexity=low|medium|high]')
}
const batchDir = resolve(batchArg)
const outputRoot = resolve(outputRootArg)
const complexityFlag = flags.find(f => f.startsWith('--complexity='))?.split('=')[1] ?? null
if (complexityFlag && !['low', 'medium', 'high'].includes(complexityFlag)) {
  throw new Error('Invalid --complexity value')
}

// Pre-flight guard on Windows: if Windows System Proxy is enabled, refuse to hit Clash TUN (198.18.0.1)
// unless NODE_USE_ENV_PROXY=1 and HTTPS_PROXY are set so undici streams HTTP/2 cleanly over the system proxy.
const detectWindowsSystemProxy = () => {
  if (process.platform !== 'win32') return null
  try {
    const reg = spawnSync(
      'reg.exe',
      ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'],
      { windowsHide: true, timeout: 4000, encoding: 'utf8' },
    )
    if (reg.status !== 0 || !reg.stdout) return null
    if (!/ProxyEnable\s+REG_DWORD\s+0x1\b/i.test(reg.stdout)) return null
    const m = reg.stdout.match(/ProxyServer\s+REG_SZ\s+([^\r\n]+)/i)
    return m ? m[1].trim() : null
  } catch {
    return null
  }
}

const winSysProxy = detectWindowsSystemProxy()
const proxyEnvActive =
  process.env.NODE_USE_ENV_PROXY === '1' &&
  Boolean(process.env.HTTPS_PROXY || process.env.HTTP_PROXY || process.env.https_proxy || process.env.http_proxy)
if (winSysProxy && !proxyEnvActive) {
  throw new Error(
    `Windows System Proxy (${winSysProxy}) is enabled, but NODE_USE_ENV_PROXY=1 / HTTPS_PROXY is unset; refusing unproxied TUN call before network I/O`,
  )
}

const sha256 = buf => createHash('sha256').update(buf).digest('hex')
const manifest = JSON.parse(readFileSync(join(batchDir, 'manifest.json'), 'utf8'))
const approval = JSON.parse(readFileSync(join(batchDir, 'approval.json'), 'utf8'))
if (!approval) throw new Error('Refusing unapproved batch')

const spec = manifest.requests.find(r => r.id === requestId)
if (!spec || spec.kind !== 'image') throw new Error(`Unknown image request: ${requestId}`)
if (!spec.requestedModel || !MODELS.has(spec.requestedModel)) {
  throw new Error(`Unsupported OpenAI image model: ${spec.requestedModel}`)
}

const journalLines = readFileSync(join(batchDir, 'journal.jsonl'), 'utf8').trimEnd().split('\n').map(l => JSON.parse(l))
const issuedEvent = journalLines.find(r => r.data?.kind === 'issued' && r.data?.requestId === requestId)
const settledEvent = journalLines.find(r => r.data?.kind === 'result' && r.data?.requestId === requestId)
if (!issuedEvent || issuedEvent.data.ticket !== ticket) {
  throw new Error('Ticket does not match an active issued journal entry')
}
if (settledEvent) {
  throw new Error('Request is already settled in journal.jsonl; refusing replay')
}

const readBlob = (hash, expectedBytes) => {
  const buf = readFileSync(join(batchDir, 'blobs', hash))
  if (sha256(buf) !== hash || (expectedBytes !== undefined && buf.length !== expectedBytes)) {
    throw new Error(`Archive blob hash mismatch: ${hash}`)
  }
  return buf
}

const promptText = readBlob(spec.prompt.sha256, spec.prompt.bytes).toString('utf8')
const resolvedInputs = issuedEvent.data.inputs.map((inp, idx) => ({
  index: idx,
  role: inp.role,
  sha256: inp.sha256,
  buf: readBlob(inp.sha256, inp.bytes),
}))

mkdirSync(join(outputRoot, 'raw'), { recursive: true })
const relPngPath = `raw/${requestId}.png`
const absPngPath = join(outputRoot, 'raw', `${requestId}.png`)
const absResultPath = join(outputRoot, 'raw', `${requestId}-result.json`)
const absMetaPath = join(outputRoot, 'raw', `${requestId}-meta.json`)
if ([absPngPath, absResultPath, absMetaPath].some(existsSync)) {
  throw new Error('Output or result file already exists; inspect existing record instead of overwriting')
}

let key
try {
  key = JSON.parse(readFileSync(join(repoRoot, 'secrets/openai.json'), 'utf8')).api_key
} catch {
  throw new Error('Cannot read or parse secrets/openai.json; contents withheld')
}
if (typeof key !== 'string' || key.trim().length < 20) throw new Error('Missing API credential')
const scrub = text => String(text ?? '').split(key).join('[key]').replace(/sk-[A-Za-z0-9_*-]{4,}/g, '[key]').slice(0, 500)

const mimeOf = buf => {
  const hex = buf.subarray(0, 4).toString('hex')
  if (hex === '89504e47') return { mime: 'image/png', ext: 'png' }
  if (hex === '52494646') return { mime: 'image/webp', ext: 'webp' }
  if (hex.startsWith('ffd8ff')) return { mime: 'image/jpeg', ext: 'jpg' }
  throw new Error('Unsupported reference image binary header')
}

// Convert place_pixels grayscale mask (0=keep, >0=edit) into crisp binary OpenAI PNG alpha mask (alpha 0=edit, alpha 255=keep)
const grayscaleMaskToOpenAiRgba = buf => {
  const py = process.env.LCA_ART_PYTHON || 'python'
  const tmpOut = join(outputRoot, 'raw', `${requestId}-openai-mask.png`)
  const tmpIn = join(outputRoot, 'raw', `${requestId}-source-mask.png`)
  writeFileSync(tmpIn, buf, { flag: 'wx' })
  const res = spawnSync(
    py,
    [
      '-c',
      `import sys; from PIL import Image; import numpy as np
im = Image.open(sys.argv[1]).convert('RGBA')
arr = np.asarray(im).copy()
gray = arr[:, :, 0]
out = np.zeros_like(arr)
out[:, :, 3] = np.where(gray >= 128, 0, 255).astype(np.uint8)
Image.fromarray(out, 'RGBA').save(sys.argv[2], format='PNG')`,
      tmpIn,
      tmpOut,
    ],
    { windowsHide: true, timeout: 15000 },
  )
  if (res.error || res.status !== 0) throw new Error('Failed to convert grayscale mask to OpenAI RGBA mask')
  return readFileSync(tmpOut)
}

const calcCostMicros = usage => {
  if (!usage || typeof usage.output_tokens !== 'number') return null
  const inImage = usage.input_tokens_details?.image_tokens
  const inText = usage.input_tokens_details?.text_tokens
  const inputMicros =
    typeof inImage === 'number'
      ? inImage * MICROS_PER_TOKEN.imageIn +
        (inText ?? Math.max(0, (usage.input_tokens ?? 0) - inImage)) * MICROS_PER_TOKEN.textIn
      : (usage.input_tokens ?? 0) * MICROS_PER_TOKEN.imageIn
  return inputMicros + usage.output_tokens * MICROS_PER_TOKEN.out
}

const imageInputs = [
  ...resolvedInputs.filter(i => i.role === 'edit-target'),
  ...resolvedInputs.filter(i => i.role === 'identity' || i.role === 'scene'),
]
const maskInput = resolvedInputs.find(i => i.role === 'mask') ?? null
const endpoint = imageInputs.length > 0 ? 'edits' : 'generations'
const sizeStr = `${spec.parameters.width}x${spec.parameters.height}`
const quality = spec.parameters.quality === 'default' ? 'high' : spec.parameters.quality

const headers = { Authorization: 'Bearer ' + key }
let body
if (endpoint === 'generations') {
  headers['Content-Type'] = 'application/json'
  const payload = {
    model: spec.requestedModel,
    prompt: promptText,
    n: 1,
    size: sizeStr,
    quality,
    output_format: 'png',
    ...(spec.parameters.transparent ? { background: 'transparent' } : {}),
    ...(complexityFlag ? { complexity: complexityFlag } : {}),
  }
  body = JSON.stringify(payload)
} else {
  body = new FormData()
  body.append('model', spec.requestedModel)
  body.append('prompt', promptText)
  body.append('n', '1')
  body.append('size', sizeStr)
  body.append('quality', quality)
  body.append('output_format', 'png')
  if (spec.parameters.transparent) body.append('background', 'transparent')
  if (complexityFlag) body.append('complexity', complexityFlag)
  for (const item of imageInputs) {
    const info = mimeOf(item.buf)
    body.append(
      imageInputs.length > 1 ? 'image[]' : 'image',
      new Blob([item.buf], { type: info.mime }),
      `${item.role}-${item.index}.${info.ext}`,
    )
  }
  if (maskInput) {
    const openAiMask = grayscaleMaskToOpenAiRgba(maskInput.buf)
    body.append('mask', new Blob([openAiMask], { type: 'image/png' }), 'mask.png')
  }
}

const started = performance.now()
let envelope
let meta = {
  requestId,
  ticket,
  endpoint,
  requestedModel: spec.requestedModel,
  size: sizeStr,
  quality,
  transparent: spec.parameters.transparent,
  complexity: complexityFlag,
  proxyEnv: proxyEnvActive,
}

try {
  const response = await fetch(API + endpoint, {
    method: 'POST',
    headers,
    body,
    redirect: 'error',
    signal: AbortSignal.timeout(360000),
  })
  const seconds = Math.round((performance.now() - started) / 100) / 10
  const providerRequestId = response.headers.get('x-request-id')
  const rawText = await response.text()
  let parsed = null
  try {
    parsed = JSON.parse(rawText)
  } catch {
    /* handled below */
  }
  meta = { ...meta, httpStatus: response.status, providerRequestId, seconds }

  if (!response.ok) {
    const err = parsed?.error ?? {}
    const outputStageBlocked =
      err.code === 'moderation_blocked' && err.moderation_details?.moderation_stage === 'output'
    meta.error = {
      code: err.code ?? null,
      type: err.type ?? null,
      param: err.param ?? null,
      message: scrub(err.message ?? rawText.slice(0, 240)),
    }
    envelope = {
      state: 'failed',
      reason: 'provider-failed',
      receipt: {
        reportedModel: spec.requestedModel,
        providerRequestId: providerRequestId ?? null,
        usage: {
          inputTokens: null,
          outputTokens: null,
          costMicros: outputStageBlocked ? spec.reserveMicros : 0,
        },
        evidenceRef: `OpenAI HTTP ${response.status}; raw/${requestId}-meta.json`,
      },
    }
  } else {
    const usage = parsed?.usage ?? null
    const costMicros = calcCostMicros(usage)
    const b64 = parsed?.data?.[0]?.b64_json
    if (!b64) {
      envelope = {
        state: 'failed',
        reason: 'invalid-output',
        receipt: {
          reportedModel: spec.requestedModel,
          providerRequestId: providerRequestId ?? null,
          usage: {
            inputTokens: usage?.input_tokens ?? null,
            outputTokens: usage?.output_tokens ?? null,
            costMicros,
          },
          evidenceRef: `OpenAI HTTP 200 missing b64_json; raw/${requestId}-meta.json`,
        },
      }
    } else {
      const pngBuf = Buffer.from(b64, 'base64')
      writeFileSync(absPngPath, pngBuf, { flag: 'wx' })
      const w = pngBuf.readUInt32BE(16)
      const h = pngBuf.readUInt32BE(20)
      const needsContain =
        spec.parameters.transparent &&
        !spec.reviewPolicy.depictsCharacter &&
        (w !== spec.parameters.width || h !== spec.parameters.height)
      meta = {
        ...meta,
        usage,
        costMicros,
        costUsd: costMicros !== null ? Number((costMicros / 1e6).toFixed(4)) : null,
        outputSha256: sha256(pngBuf),
        outputBytes: pngBuf.length,
        outputDimensions: [w, h],
      }
      envelope = {
        state: 'succeeded',
        outputPath: relPngPath,
        ...(needsContain ? { canvasNormalization: 'contain-transparent-icon' } : {}),
        receipt: {
          reportedModel: spec.requestedModel,
          providerRequestId: providerRequestId ?? null,
          usage: {
            inputTokens: usage?.input_tokens ?? null,
            outputTokens: usage?.output_tokens ?? null,
            costMicros,
          },
          evidenceRef: `OpenAI /v1/images/${endpoint} HTTP 200; raw/${requestId}-meta.json`,
        },
      }
    }
  }
} catch (error) {
  const seconds = Math.round((performance.now() - started) / 100) / 10
  meta = {
    ...meta,
    seconds,
    transportFailure: {
      name: String(error?.name ?? 'Error'),
      message: scrub(error?.message ?? error),
      cause: error?.cause?.code ? String(error.cause.code) : (error?.code ? String(error.code) : null),
    },
  }
  envelope = {
    state: 'unknown',
    reason: 'transport-unknown',
    receipt: null,
  }
  process.exitCode = 1
}

writeFileSync(absMetaPath, JSON.stringify(meta, null, 2) + '\n', { flag: 'wx' })
writeFileSync(absResultPath, JSON.stringify(envelope, null, 2) + '\n', { flag: 'wx' })
console.log(
  JSON.stringify({
    requestId,
    state: envelope.state,
    httpStatus: meta.httpStatus ?? null,
    seconds: meta.seconds ?? null,
    costMicros: meta.costMicros ?? null,
    costUsd: meta.costUsd ?? null,
    outputPath: envelope.outputPath ?? null,
    outputDimensions: meta.outputDimensions ?? null,
  }),
)
