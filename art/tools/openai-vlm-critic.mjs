// Advisory OpenAI Multimodal VLM Pre-Screen Critic for place art candidates.
// Strictly advisoryOnly: surfaces objective visual red flags BEFORE human review; NEVER writes human-review/adoption or replaces D4 approval.
// Reads secrets/openai.json in memory only; never prints credentials or raw keys.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, extname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const DEFAULT_ENDPOINT = 'https://api.openai.com/v1/chat/completions'
const DEFAULT_MODEL = 'gpt-5.4'

// Conservative per-1M-token USD microdollar estimates for budget pre/post accounting (model-dependent; exact invoice lives on platform.openai.com).
const PRICE_EST_MICROS_PER_M = {
  'gpt-5.4': { in: 2_500_000, out: 15_000_000 },
  'gpt-5.4-mini': { in: 750_000, out: 4_500_000 },
  'gpt-4.1': { in: 2_000_000, out: 8_000_000 },
  'gpt-4.1-mini': { in: 400_000, out: 1_600_000 },
  'gpt-6.2-sol': { in: 5_000_000, out: 20_000_000 },
}

const argv = process.argv.slice(2)
const positional = argv.filter(a => !a.startsWith('--'))
const flagValue = (name) => {
  const hit = argv.find(a => a.startsWith(`--${name}=`))
  return hit ? hit.slice(name.length + 3) : null
}
const flagValues = (name) => argv.filter(a => a.startsWith(`--${name}=`)).map(a => a.slice(name.length + 3))
const hasFlag = (name) => argv.includes(`--${name}`)

if (positional.length < 2 || hasFlag('help')) {
  console.log(JSON.stringify({
    usage: 'node art/tools/openai-vlm-critic.mjs <character-board|detail-edit|transparent-icon> <OUTPUT.json> --candidate=<PNG> [--reference=role=PATH]... [--context=TEXT] [--expected-ribbon=right|left|not-visible] [--model=gpt-5.4] [--detail=high] [--max-cost-micros=200000] [--dry-run]',
    advisoryOnly: true,
    replacesHumanAdoption: false,
  }, null, 2))
  process.exit(positional.length < 2 && !hasFlag('help') ? 1 : 0)
}

const mode = positional[0]
const outputPath = resolve(positional[1])
if (!['character-board', 'detail-edit', 'transparent-icon'].includes(mode)) {
  throw new Error(`Invalid critic mode: ${mode}`)
}

const candidatePathArg = flagValue('candidate')
if (!candidatePathArg) throw new Error('--candidate=<PNG> is required')
const candidatePath = resolve(candidatePathArg)
const contextText = flagValue('context') ?? ''
const expectedRibbon = flagValue('expected-ribbon') ?? 'right'
const model = flagValue('model') ?? DEFAULT_MODEL
const detail = flagValue('detail') ?? 'high'
const dryRun = hasFlag('dry-run')
const maxCostMicros = Number(flagValue('max-cost-micros') ?? '200000')
const endpoint = flagValue('endpoint') ?? DEFAULT_ENDPOINT
const allowLocalEndpoint = hasFlag('allow-local-endpoint')

if (!['low', 'high', 'auto'].includes(detail)) throw new Error('Invalid --detail value')
if (!Number.isInteger(maxCostMicros) || maxCostMicros < 0) throw new Error('Invalid --max-cost-micros')

const isLocalEndpoint = /^http:\/\/127\.0\.0\.1:\d+\//.test(endpoint)
if (endpoint !== DEFAULT_ENDPOINT && !(allowLocalEndpoint && isLocalEndpoint)) {
  throw new Error('Custom --endpoint is only allowed for local 127.0.0.1 test servers with --allow-local-endpoint')
}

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

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex')
const mimeForPath = (p) => {
  const ext = extname(p).toLowerCase()
  if (ext === '.png') return 'image/png'
  if (ext === '.webp') return 'image/webp'
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg'
  throw new Error(`Unsupported image extension: ${ext}`)
}
const readImageMeta = (p, role) => {
  const buf = readFileSync(p)
  const mime = mimeForPath(p)
  let width = null
  let height = null
  if (mime === 'image/png' && buf.length >= 24 && buf.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') {
    width = buf.readUInt32BE(16)
    height = buf.readUInt32BE(20)
  }
  return { role, path: p, mime, bytes: buf.length, sha256: sha256(buf), width, height, dataUrl: `data:${mime};base64,${buf.toString('base64')}` }
}

const candidateImg = readImageMeta(candidatePath, 'candidate')
const referenceImgs = flagValues('reference').map(raw => {
  const eq = raw.indexOf('=')
  if (eq <= 0) throw new Error(`Invalid --reference format (expected role=PATH): ${raw}`)
  return readImageMeta(resolve(raw.slice(eq + 1)), raw.slice(0, eq))
})

// Local deterministic PNG alpha checks for transparent icons (0 cost, catches opaque/clipped icons before VLM).
let localPixelChecks = null
if (mode === 'transparent-icon' && process.env.LCA_ART_PYTHON) {
  const pyRes = spawnSync(
    process.env.LCA_ART_PYTHON,
    [
      '-c',
      `import json, sys; import numpy as np; from PIL import Image
im = Image.open(sys.argv[1]).convert('RGBA')
a = np.asarray(im)[:, :, 3]
nz = a > 0
border_touched = bool(nz[0, :].any() or nz[-1, :].any() or nz[:, 0].any() or nz[:, -1].any())
ys, xs = np.nonzero(nz)
bbox = [int(xs.min()), int(ys.min()), int(xs.max())+1, int(ys.max())+1] if len(xs) else None
print(json.dumps({"width": im.width, "height": im.height, "hasTransparentPixels": bool((a == 0).any()), "opaquePixelRatio": round(float(nz.mean()), 4), "borderTouched": border_touched, "alphaBbox": bbox}))`,
      candidatePath,
    ],
    { encoding: 'utf8', windowsHide: true, timeout: 15_000 },
  )
  if (pyRes.status === 0 && pyRes.stdout.trim()) {
    try { localPixelChecks = JSON.parse(pyRes.stdout.trim()) } catch { /* ignore */ }
  }
}

const schemasByMode = {
  'character-board': {
    name: 'character_board_advisory_critique',
    strict: true,
    schema: {
      type: 'object',
      additionalProperties: false,
      required: [
        'severity', 'visiblePeople', 'ribbonScreenSide', 'ribbonShape',
        'faceProportionFidelity', 'legAndFootNaturalness', 'handsAnatomy',
        'perspectiveAndContact', 'unwantedPropsOrText', 'styleConsistency',
        'redFlags', 'warnings', 'conciseSummary',
      ],
      properties: {
        severity: { type: 'string', enum: ['pass-to-human', 'warn', 'red-flag'] },
        visiblePeople: { type: 'integer' },
        ribbonScreenSide: { type: 'string', enum: ['left', 'right', 'both', 'not-visible', 'uncertain'] },
        ribbonShape: { type: 'string', enum: ['thin-straight-tails', 'bow', 'missing', 'uncertain'] },
        faceProportionFidelity: { type: 'string', enum: ['matches-anchor', 'slightly-drifted', 'narrowed-or-off-model', 'uncertain'] },
        legAndFootNaturalness: { type: 'string', enum: ['natural-grounded', 'stiff-or-awkward', 'anatomical-defect', 'not-visible', 'uncertain'] },
        handsAnatomy: { type: 'string', enum: ['coherent', 'minor-softness', 'defect', 'uncertain'] },
        perspectiveAndContact: { type: 'string', enum: ['coherent', 'minor-float-or-tilt', 'broken', 'uncertain'] },
        unwantedPropsOrText: { type: 'string', enum: ['absent', 'minor-texture', 'present-defect'] },
        styleConsistency: { type: 'string', enum: ['consistent-watercolor', 'drifted', 'uncertain'] },
        redFlags: { type: 'array', items: { type: 'string' } },
        warnings: { type: 'array', items: { type: 'string' } },
        conciseSummary: { type: 'string' },
      },
    },
  },
  'detail-edit': {
    name: 'detail_edit_advisory_critique',
    strict: true,
    schema: {
      type: 'object',
      additionalProperties: false,
      required: [
        'severity', 'requestedChangeVisible', 'anchorObjectStationary',
        'scaleConsistency', 'seamOrGhostArtifact', 'readableTextAbsent',
        'lightingCoherence', 'redFlags', 'warnings', 'conciseSummary',
      ],
      properties: {
        severity: { type: 'string', enum: ['pass-to-human', 'warn', 'red-flag'] },
        requestedChangeVisible: { type: 'string', enum: ['clear', 'subtle', 'missing', 'uncertain'] },
        anchorObjectStationary: { type: 'string', enum: ['locked', 'shifted-or-warped', 'uncertain'] },
        scaleConsistency: { type: 'string', enum: ['consistent', 'oversized-or-shrunk', 'uncertain'] },
        seamOrGhostArtifact: { type: 'string', enum: ['clean', 'minor-speck', 'hard-seam-or-clip', 'uncertain'] },
        readableTextAbsent: { type: 'boolean' },
        lightingCoherence: { type: 'string', enum: ['coherent', 'mismatched', 'uncertain'] },
        redFlags: { type: 'array', items: { type: 'string' } },
        warnings: { type: 'array', items: { type: 'string' } },
        conciseSummary: { type: 'string' },
      },
    },
  },
  'transparent-icon': {
    name: 'transparent_icon_advisory_critique',
    strict: true,
    schema: {
      type: 'object',
      additionalProperties: false,
      required: [
        'severity', 'cleanAlphaSilhouette', 'zeroReadableText',
        'perspectiveCoherent', 'watercolorStyleConsistent',
        'redFlags', 'warnings', 'conciseSummary',
      ],
      properties: {
        severity: { type: 'string', enum: ['pass-to-human', 'warn', 'red-flag'] },
        cleanAlphaSilhouette: { type: 'string', enum: ['clean', 'halo-or-clipped', 'opaque-bg', 'uncertain'] },
        zeroReadableText: { type: 'boolean' },
        perspectiveCoherent: { type: 'string', enum: ['coherent', 'warped', 'uncertain'] },
        watercolorStyleConsistent: { type: 'string', enum: ['consistent', 'off-style', 'uncertain'] },
        redFlags: { type: 'array', items: { type: 'string' } },
        warnings: { type: 'array', items: { type: 'string' } },
        conciseSummary: { type: 'string' },
      },
    },
  },
}

const systemPromptByMode = {
  'character-board': [
    'You are a strict, adversarial anime-watercolor art QA critic performing an advisory pre-screen BEFORE human art review.',
    'Never praise or gloss over subtle flaws. Inspect carefully for:',
    '1) Exact person count (must be 1 unless specified).',
    `2) Dark navy hair ribbon position ON SCREEN (left vs right side of the head from the viewer perspective; expected here: ${expectedRibbon}) and shape (thin straight bookmark-like tails, NOT a puffy bow).`,
    '3) Face & jaw proportion vs identity reference (watch for narrowed chin or generic anime face drift).',
    '4) Legs, knees, ankles, shoes, and floor contact: flag hyperextended far leg, collinear tightrope feet, unnatural inverted-V leg split, floating/hovering tiptoe, clipped toe/shoe, or stiff military A-pose.',
    '5) Hands/fingers anatomy and unwanted unconfirmed props (coffee cups, phones, readable text/signage).',
    'Set severity="red-flag" whenever ANY structural defect, wrong ribbon side, broken leg/foot posture, extra person, or readable text exists; "warn" for minor softness; "pass-to-human" ONLY when all gates look genuinely solid.',
  ].join('\n'),
  'detail-edit': [
    'You are a strict pixel-level QA critic comparing BEFORE vs PROVIDER-ALIGNED vs COMPOSITE detail-slot edits.',
    'Inspect ruthlessly for:',
    '1) Did the requested detail change actually occur cleanly?',
    '2) Did ANY surrounding anchor object shift, tilt, bend, or warp (e.g. ceramic vase body shifted, wooden counter corner bent, table edge broken)?',
    '3) Did the edited object blow up in scale compared to the BEFORE panel?',
    '4) Are there hard rectangular mask seams, clipped leaf/object tips at the mask boundary, or residual ghost specks?',
    '5) Is there any readable text or lighting mismatch?',
    'Set severity="red-flag" if anchorObjectStationary="shifted-or-warped", scaleConsistency="oversized-or-shrunk", seamOrGhostArtifact="hard-seam-or-clip", or requestedChangeVisible="missing".',
  ].join('\n'),
  'transparent-icon': [
    'You are a strict QA critic auditing a transparent souvenir icon for a cozy watercolor desktop book UI.',
    'Check silhouette cleanliness (no white halo, no cropped edge), zero readable letters/logos, coherent 3D perspective, and delicate pale watercolor line art.',
    'Set severity="red-flag" if opaque background, clipped edge, readable text, or warped geometry appears.',
  ].join('\n'),
}

const userContent = [
  {
    type: 'text',
    text: [
      `Mode: ${mode}`,
      contextText ? `Context: ${contextText}` : '',
      localPixelChecks ? `Local pixel check: ${JSON.stringify(localPixelChecks)}` : '',
      'Images follow in labeled order. Return ONLY the strict JSON object matching the schema.',
    ].filter(Boolean).join('\n'),
  },
]
for (const ref of referenceImgs) {
  userContent.push({ type: 'text', text: `[REFERENCE role=${ref.role} ${ref.width ?? '?'}x${ref.height ?? '?'}]` })
  userContent.push({ type: 'image_url', image_url: { url: ref.dataUrl, detail } })
}
userContent.push({ type: 'text', text: `[CANDIDATE ${candidateImg.width ?? '?'}x${candidateImg.height ?? '?'}]` })
userContent.push({ type: 'image_url', image_url: { url: candidateImg.dataUrl, detail } })

const baseReport = {
  schemaVersion: 1,
  advisoryOnly: true,
  replacesHumanAdoption: false,
  candidateOnly: true,
  mode,
  model,
  detail,
  expectedRibbon: mode === 'character-board' ? expectedRibbon : null,
  context: contextText,
  candidate: { path: candidateImg.path, sha256: candidateImg.sha256, bytes: candidateImg.bytes, width: candidateImg.width, height: candidateImg.height },
  references: referenceImgs.map(r => ({ role: r.role, path: r.path, sha256: r.sha256, bytes: r.bytes, width: r.width, height: r.height })),
  localPixelChecks,
  dryRun,
}

if (dryRun) {
  const out = { ...baseReport, critique: null, usage: null }
  mkdirSync(dirname(outputPath), { recursive: true })
  writeFileSync(outputPath, JSON.stringify(out, null, 2) + '\n')
  console.log(JSON.stringify(out, null, 2))
  process.exit(0)
}

if (!isLocalEndpoint) {
  const winSysProxy = detectWindowsSystemProxy()
  const proxyEnvActive = process.env.NODE_USE_ENV_PROXY === '1' && Boolean(process.env.HTTPS_PROXY || process.env.HTTP_PROXY || process.env.https_proxy || process.env.http_proxy)
  if (winSysProxy && !proxyEnvActive) {
    throw new Error(`Windows System Proxy (${winSysProxy}) is enabled, but NODE_USE_ENV_PROXY=1 / HTTPS_PROXY is unset; refusing unproxied TUN call`)
  }
}

let apiKey = isLocalEndpoint ? 'local-mock-key' : null
if (!isLocalEndpoint) {
  try {
    apiKey = JSON.parse(readFileSync(join(repoRoot, 'secrets/openai.json'), 'utf8')).api_key
  } catch {
    throw new Error('Cannot read or parse secrets/openai.json; contents withheld')
  }
  if (typeof apiKey !== 'string' || apiKey.trim().length < 20) throw new Error('Missing API credential')
}

const scrub = (text) =>
  String(text ?? '')
    .split(apiKey)
    .join('[redacted]')
    .replace(/sk-[A-Za-z0-9_*-]{4,}/g, '[redacted]')
    .slice(0, 600)

const reqBody = {
  model,
  messages: [
    { role: 'system', content: systemPromptByMode[mode] },
    { role: 'user', content: userContent },
  ],
  response_format: { type: 'json_schema', json_schema: schemasByMode[mode] },
  max_completion_tokens: 900,
}

const t0 = performance.now()
const res = await fetch(endpoint, {
  method: 'POST',
  headers: {
    Authorization: `Bearer ${apiKey}`,
    'Content-Type': 'application/json',
  },
  body: JSON.stringify(reqBody),
  signal: AbortSignal.timeout(90_000),
})
const elapsedMs = Math.round(performance.now() - t0)
const requestId = res.headers.get('x-request-id') ?? null
const rawText = await res.text()

if (!res.ok) {
  throw new Error(`OpenAI VLM critic HTTP ${res.status} (requestId=${requestId}): ${scrub(rawText)}`)
}

const jsonRes = JSON.parse(rawText)
const content = jsonRes?.choices?.[0]?.message?.content
if (typeof content !== 'string' || !content.trim()) {
  throw new Error(`Empty VLM critic response (requestId=${requestId})`)
}
const critique = JSON.parse(content)
const inputTokens = jsonRes?.usage?.prompt_tokens ?? null
const outputTokens = jsonRes?.usage?.completion_tokens ?? null
const reportedModel = jsonRes?.model ?? model
const rate = PRICE_EST_MICROS_PER_M[model] ?? PRICE_EST_MICROS_PER_M['gpt-5.4']
const estimatedCostMicros =
  typeof inputTokens === 'number' && typeof outputTokens === 'number'
    ? Math.ceil((inputTokens * rate.in + outputTokens * rate.out) / 1_000_000)
    : null

if (estimatedCostMicros !== null && estimatedCostMicros > maxCostMicros) {
  throw new Error(`VLM critic estimated cost ${estimatedCostMicros} micros exceeded --max-cost-micros=${maxCostMicros}`)
}

const finalReport = {
  ...baseReport,
  recordedAtIso: new Date().toISOString(),
  critique,
  usage: {
    requestedModel: model,
    reportedModel,
    requestId,
    inputTokens,
    outputTokens,
    estimatedCostMicros,
    estimatedCostUsd: estimatedCostMicros !== null ? Number((estimatedCostMicros / 1_000_000).toFixed(5)) : null,
    elapsedMs,
  },
}

mkdirSync(dirname(outputPath), { recursive: true })
writeFileSync(outputPath, JSON.stringify(finalReport, null, 2) + '\n')
console.log(JSON.stringify(finalReport, null, 2))
