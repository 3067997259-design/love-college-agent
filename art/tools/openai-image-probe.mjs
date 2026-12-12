// GPT Image 2.6 probe for the world-image spike (user-authorized 2026-11-09).
// One request per invocation: no batches, automatic retries, credential output or runtime asset changes.
// The run folder holds probe.json { capUsd, maxCalls } and an append-only ledger.jsonl. A request is
// refused when the ledger's spend plus this request's reserve could pass the cap.
// Usage: NODE_USE_ENV_PROXY=1 node art/tools/openai-image-probe.mjs <run>/specs/<name>.json [--dry-run]
import { readFileSync, writeFileSync, appendFileSync, mkdirSync, existsSync } from 'node:fs'
import { resolve, dirname, join, basename, relative, extname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const API = 'https://api.openai.com/v1/images/'
// GPT Image 2.6 token rates in USD, from developers.openai.com/api/docs/pricing (read 2026-11-09).
const RATE = { textIn: 5 / 1e6, imageIn: 8 / 1e6, out: 30 / 1e6 }
const MODELS = new Set(['gpt-image-2.6-flare', 'gpt-image-2.6-sunburst'])
const MAGIC = { png: '89504e47', gif: '47494638', webp: '52494646', jpeg: 'ffd8ff' }
const MIME = { '.png': 'image/png', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg' }

const specPath = process.argv[2] && resolve(process.argv[2])
if (!specPath) throw new Error('A spec.json path is required')
const dry = process.argv.includes('--dry-run')
const spec = JSON.parse(readFileSync(specPath, 'utf8'))
const runDir = resolve(dirname(specPath), '..')
const rel = (p) => relative(root, p).split('\\').join('/')
const round = (n) => Math.round(n * 1e4) / 1e4

if (!/^[a-z0-9-]+$/.test(spec.name ?? '')) throw new Error('Invalid name')
if (!['generations', 'edits'].includes(spec.endpoint)) throw new Error('Invalid endpoint')
if (!MODELS.has(spec.model)) throw new Error('Unsupported model')
if (typeof spec.prompt !== 'string' || !spec.prompt.trim() || spec.prompt.length > 32000) throw new Error('Invalid prompt')
const params = { ...(spec.params ?? {}) }
for (const key of ['model', 'prompt', 'n', 'image', 'mask', 'markup']) if (key in params) throw new Error(`${key} is set by the runner`)
const format = params.output_format ?? 'png'
if (!(format in MAGIC)) throw new Error('Unsupported output_format')
if (params.size !== undefined && params.size !== 'auto') {
  const m = /^(\d+)x(\d+)$/.exec(params.size)
  if (!m || +m[1] % 16 || +m[2] % 16) throw new Error('size must be auto or WIDTHxHEIGHT in multiples of 16')
}
if (format === 'gif') {
  const frames = params.frame_count ?? 9, ms = params.frame_duration_ms ?? 200
  if (!Number.isInteger(frames) || frames < 2 || frames > 16) throw new Error('frame_count must be 2-16')
  if (!Number.isInteger(ms) || ms < 20 || ms > 2000) throw new Error('frame_duration_ms must be 20-2000')
} else if ('frame_count' in params || 'frame_duration_ms' in params) throw new Error('frame fields are for GIF output only')

const images = (spec.images ?? []).map((p) => resolve(runDir, p))
if (spec.endpoint === 'edits' ? !images.length : images.length || spec.mask || spec.markup) throw new Error('edits need images; generations take none')
if (spec.mask && spec.markup) throw new Error('mask and markup cannot be combined')
const layers = [['mask', spec.mask], ['markup', spec.markup]].filter(([, p]) => p).map(([role, p]) => [role, resolve(runDir, p)])
const sha = (buf) => createHash('sha256').update(buf).digest('hex')
const pngSize = (buf) => buf.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' ? [buf.readUInt32BE(16), buf.readUInt32BE(20)] : null
const inputs = [...images.map((p) => ['image', p]), ...layers].map(([role, file]) => {
  if (!existsSync(file)) throw new Error('Missing input ' + basename(file))
  const buf = readFileSync(file)
  return { role, file, buf, bytes: buf.length, sha256: sha(buf), size: pngSize(buf) }
})
for (const layer of inputs.filter((i) => i.role !== 'image')) {
  if (!layer.size || !inputs[0].size || layer.size.join('x') !== inputs[0].size.join('x')) throw new Error(`${layer.role} must be a PNG the same size as the first image`)
}

const probe = JSON.parse(readFileSync(join(runDir, 'probe.json'), 'utf8'))
const ledgerPath = join(runDir, 'ledger.jsonl')
const ledger = existsSync(ledgerPath) ? readFileSync(ledgerPath, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)) : []
const spent = ledger.reduce((sum, row) => sum + (row.costUsd ?? row.assumedUsd ?? 0), 0)
const reserve = spec.reserveUsd ?? (format === 'gif' ? 2.5 : 0.8)
const budget = { capUsd: probe.capUsd, maxCalls: probe.maxCalls, callsSoFar: ledger.length, spentUsd: round(spent), reserveUsd: reserve }
const blocked = ledger.length >= probe.maxCalls ? 'max-calls' : spent + reserve > probe.capUsd ? 'cap' : null
const shown = inputs.map(({ role, file, bytes, sha256, size }) => ({ role, file: rel(file), bytes, sha256, size }))
if (dry) {
  console.log(JSON.stringify({ valid: true, name: spec.name, endpoint: spec.endpoint, model: spec.model, params, inputs: shown, budget, blocked, credentialRead: false, networkRequests: 0 }))
  process.exit(0)
}
if (blocked) throw new Error('Budget guard refused this request: ' + blocked)

const outDir = join(runDir, 'outputs')
mkdirSync(outDir, { recursive: true })
const filePath = join(outDir, `${spec.name}.${format === 'jpeg' ? 'jpg' : format}`)
const recordPath = join(outDir, `${spec.name}-record.json`)
if ([filePath, recordPath].some(existsSync)) throw new Error('This attempt already exists; inspect its record instead of replaying it')

// Only this local runner reads the credential file; it never reaches the conversation or the record.
let key
try { key = JSON.parse(readFileSync(join(root, 'secrets/openai.json'), 'utf8')).api_key } catch { throw new Error('Cannot read or parse secrets/openai.json; contents withheld') }
if (typeof key !== 'string' || key.trim().length < 20) throw new Error('Missing API credential')
const scrub = (text) => String(text ?? '').split(key).join('[key]').replace(/sk-[A-Za-z0-9_*-]{4,}/g, '[key]').slice(0, 800)
const cost = (usage) => {
  if (!usage || typeof usage.output_tokens !== 'number') return null
  const inImage = usage.input_tokens_details?.image_tokens
  const inText = usage.input_tokens_details?.text_tokens
  // Without a split, all input is billed at the higher image rate so the guard errs high.
  const input = typeof inImage === 'number' ? inImage * RATE.imageIn + (inText ?? Math.max(0, usage.input_tokens - inImage)) * RATE.textIn : (usage.input_tokens ?? 0) * RATE.imageIn
  return round(input + usage.output_tokens * RATE.out)
}
const dims = (buf) => format === 'png' ? pngSize(buf) : format === 'gif' ? [buf.readUInt16LE(6), buf.readUInt16LE(8)] : null

const record = {
  time: new Date().toISOString(), tool: 'OpenAI Images API (local probe runner)', url: API + spec.endpoint, model: spec.model,
  spec: rel(specPath), purpose: spec.purpose ?? null, prompt: spec.prompt, params, inputs: shown, budgetBefore: budget,
  proxyEnv: process.env.NODE_USE_ENV_PROXY === '1' && Boolean(process.env.HTTPS_PROXY), status: 'request-started',
}
const save = () => writeFileSync(recordPath, JSON.stringify(record, null, 2) + '\n')
save()

const headers = { Authorization: 'Bearer ' + key }
let body
if (spec.endpoint === 'generations') {
  headers['Content-Type'] = 'application/json'
  body = JSON.stringify({ model: spec.model, prompt: spec.prompt, n: 1, ...params })
} else {
  body = new FormData()
  body.append('model', spec.model)
  body.append('prompt', spec.prompt)
  body.append('n', '1')
  for (const [name, value] of Object.entries(params)) body.append(name, String(value))
  const pictures = inputs.filter((i) => i.role === 'image')
  for (const i of pictures) body.append(pictures.length > 1 ? 'image[]' : 'image', new Blob([i.buf], { type: MIME[extname(i.file).toLowerCase()] ?? 'image/png' }), basename(i.file))
  for (const i of inputs.filter((x) => x.role !== 'image')) body.append(i.role, new Blob([i.buf], { type: 'image/png' }), basename(i.file))
}

const start = performance.now()
let assumedUsd = reserve
try {
  const response = await fetch(API + spec.endpoint, { method: 'POST', headers, body, redirect: 'error', signal: AbortSignal.timeout(360000) })
  record.httpStatus = response.status
  record.requestId = response.headers.get('x-request-id')
  const text = await response.text()
  let json = null
  try { json = JSON.parse(text) } catch { /* recorded below */ }
  if (!response.ok) {
    const error = json?.error ?? {}
    record.status = 'http-error'
    record.error = { code: error.code ?? null, type: error.type ?? null, param: error.param ?? null, message: scrub(error.message ?? text.slice(0, 300)), moderation: error.moderation_details ?? json?.moderation_details ?? null }
    // Rejected requests are not billed, except a result blocked after it was generated.
    if (record.error.code !== 'moderation_blocked' || record.error.moderation?.moderation_stage !== 'output') assumedUsd = 0
    throw new Error('HTTP ' + response.status)
  }
  record.usage = json?.usage ?? null
  record.costUsd = cost(record.usage)
  record.responseMeta = { created: json?.created ?? null, output_format: json?.output_format ?? null, size: json?.size ?? null, quality: json?.quality ?? null, background: json?.background ?? null }
  const item = json?.data?.[0]
  if (!item?.b64_json) throw new Error('No image in the response')
  record.revisedPrompt = item.revised_prompt ?? null
  const buf = Buffer.from(item.b64_json, 'base64')
  if (!buf.subarray(0, 4).toString('hex').startsWith(MAGIC[format].slice(0, 8))) throw new Error('Unexpected file type')
  writeFileSync(filePath, buf, { flag: 'wx' })
  Object.assign(record, { status: 'candidate-awaiting-review', file: rel(filePath), bytes: buf.length, sha256: sha(buf), size: dims(buf) })
} catch (error) {
  if (record.status === 'request-started') record.status = 'outcome-unknown'
  record.failure = { name: String(error?.name ?? 'Error'), message: scrub(error?.message ?? error), cause: error?.cause?.code ? String(error.cause.code) : null }
  process.exitCode = 1
} finally {
  record.seconds = Math.round((performance.now() - start) / 100) / 10
  save()
  const charged = record.costUsd ?? null
  appendFileSync(ledgerPath, JSON.stringify({ name: spec.name, model: spec.model, endpoint: spec.endpoint, format, status: record.status, httpStatus: record.httpStatus ?? null, seconds: record.seconds, usage: record.usage ?? null, costUsd: charged, ...(charged === null ? { assumedUsd } : {}) }) + '\n')
  console.log(JSON.stringify({ name: spec.name, status: record.status, httpStatus: record.httpStatus ?? null, seconds: record.seconds, costUsd: charged, usage: record.usage ?? null, file: record.file ?? null, size: record.size ?? null, error: record.error ?? record.failure ?? null }))
}
