// Executes ONE already-issued place-workflow image request via local Codex CLI built-in `image_gen` (`currency: "tool-quota"`, `$0` API spend).
// Never issues without an unresolved durable ticket in journal.jsonl, never retries, never prints credentials, never runs shell tools inside Codex.
// Usage: node art/tools/codex-place-single.mjs <BATCH_DIR> <REQUEST_ID> <TICKET> <OUTPUT_ROOT> [--model=gpt-6.2-sol] [--reasoning-effort=low] [--codex-bin=PATH]
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { extname, join, resolve } from 'node:path'
import readline from 'node:readline'

const [batchArg, requestId, ticket, outputRootArg, ...flags] = process.argv.slice(2)
if (!batchArg || !requestId || !ticket || !outputRootArg) {
  throw new Error(
    'Usage: node art/tools/codex-place-single.mjs <BATCH_DIR> <REQUEST_ID> <TICKET> <OUTPUT_ROOT> [--model=gpt-6.2-sol] [--reasoning-effort=low] [--codex-bin=PATH]',
  )
}

const flagValue = (name) => {
  const hit = flags.find(f => f.startsWith(`--${name}=`))
  return hit ? hit.slice(name.length + 3) : null
}

const batchDir = resolve(batchArg)
const outputRoot = resolve(outputRootArg)
const model = flagValue('model') || process.env.LCA_CODEX_IMAGE_MODEL || 'gpt-6.2-sol'
const reasoningEffort = flagValue('reasoning-effort') || process.env.LCA_CODEX_IMAGE_EFFORT || 'low'
const codexBinOverride = flagValue('codex-bin') || process.env.LCA_CODEX_BIN || null
const timeoutSeconds = Math.max(30, Math.min(480, Number(flagValue('timeout-seconds') || 240)))

if (!['low', 'medium', 'high'].includes(reasoningEffort)) {
  throw new Error(`Invalid --reasoning-effort value: ${reasoningEffort}`)
}

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex')
const manifest = JSON.parse(readFileSync(join(batchDir, 'manifest.json'), 'utf8'))
const approval = JSON.parse(readFileSync(join(batchDir, 'approval.json'), 'utf8'))
if (!approval) throw new Error('Refusing unapproved batch')
if (manifest.currency !== 'tool-quota') {
  throw new Error(`codex-place-single requires currency="tool-quota" (got ${manifest.currency})`)
}

const spec = manifest.requests.find(r => r.id === requestId)
if (!spec || spec.kind !== 'image') throw new Error(`Unknown image request: ${requestId}`)
if (spec.provider !== 'builtin-image-gen') {
  throw new Error(`codex-place-single requires provider="builtin-image-gen" (got ${spec.provider})`)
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

const extOf = (buf) => {
  const hex = buf.subarray(0, 4).toString('hex')
  if (hex === '89504e47') return 'png'
  if (hex === '52494646') return 'webp'
  if (hex.startsWith('ffd8ff')) return 'jpg'
  throw new Error('Unsupported reference image binary header')
}

const resolveCodexLauncher = () => {
  if (codexBinOverride) {
    const abs = resolve(codexBinOverride)
    if (!existsSync(abs)) throw new Error(`Configured codex binary does not exist: ${abs}`)
    if (abs.endsWith('.mjs') || abs.endsWith('.js') || abs.endsWith('.cjs')) {
      return { command: process.execPath, prefixArgs: [abs] }
    }
    return { command: abs, prefixArgs: [] }
  }
  if (process.platform === 'win32') {
    const appDataNpmJs = join(process.env.APPDATA || '', 'npm', 'node_modules', '@openai', 'codex', 'bin', 'codex.js')
    if (existsSync(appDataNpmJs)) return { command: process.execPath, prefixArgs: [appDataNpmJs] }
  }
  const pathDirs = (process.env.PATH || '').split(process.platform === 'win32' ? ';' : ':').filter(Boolean)
  for (const dir of pathDirs) {
    const npmJs = join(dir, 'node_modules', '@openai', 'codex', 'bin', 'codex.js')
    if (existsSync(npmJs)) return { command: process.execPath, prefixArgs: [npmJs] }
    const binPath = join(dir, process.platform === 'win32' ? 'codex.exe' : 'codex')
    if (existsSync(binPath)) return { command: binPath, prefixArgs: [] }
  }
  throw new Error('Could not locate local Codex CLI (`@openai/codex` or `codex` binary)')
}

const computeMaskBoundsPx = (maskPath) => {
  const py = process.env.LCA_ART_PYTHON
  if (!py) return null
  const res = spawnSync(
    py,
    [
      '-c',
      `import json, sys; from PIL import Image; import numpy as np
arr = np.asarray(Image.open(sys.argv[1]).convert('L'))
ys, xs = np.nonzero(arr > 0)
if len(xs) == 0: print('null')
else: print(json.dumps({'x0': int(xs.min()), 'y0': int(ys.min()), 'x1': int(xs.max()) + 1, 'y1': int(ys.max()) + 1, 'width': int(arr.shape[1]), 'height': int(arr.shape[0])}))`,
      maskPath,
    ],
    { windowsHide: true, timeout: 15000, encoding: 'utf8' },
  )
  if (res.status !== 0 || !res.stdout) return null
  try {
    return JSON.parse(res.stdout.trim())
  } catch {
    return null
  }
}

const inspectPng = (buf) => {
  if (
    buf.length < 33 ||
    buf.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' ||
    buf.toString('ascii', 12, 16) !== 'IHDR'
  ) {
    return null
  }
  const width = buf.readUInt32BE(16)
  const height = buf.readUInt32BE(20)
  const colorType = buf[25]
  return { width, height, colorType, hasAlpha: colorType === 4 || colorType === 6 }
}

const killTree = (pid) => {
  if (!pid) return
  if (process.platform === 'win32') {
    spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
  } else {
    try { process.kill(pid, 'SIGTERM') } catch { /* ignore */ }
  }
}

const codexHome = process.env.CODEX_HOME ? resolve(process.env.CODEX_HOME) : join(homedir(), '.codex')
const stagingDir = mkdtempSync(join(tmpdir(), 'lca-codex-place-'))
const lastMessagePath = join(stagingDir, 'last-message.txt')

const visualInputs = [
  ...resolvedInputs.filter(i => i.role === 'edit-target'),
  ...resolvedInputs.filter(i => i.role === 'identity' || i.role === 'scene'),
]
const maskInput = resolvedInputs.find(i => i.role === 'mask') ?? null

const stagedVisuals = visualInputs.map((item, idx) => {
  const ext = extOf(item.buf)
  const fileName = `${item.role}-${idx}.${ext}`
  const filePath = join(stagingDir, fileName)
  if (filePath.includes(',')) {
    throw new Error(`Staging path contains a comma (${filePath}), which Codex CLI -i splits on; set TEMP to a comma-free directory`)
  }
  writeFileSync(filePath, item.buf, { flag: 'wx' })
  return { index: idx + 1, role: item.role, fileName, filePath, sha256: item.sha256 }
})

let maskBoundsPx = null
if (maskInput) {
  const maskStagePath = join(stagingDir, 'mask-for-bounds.png')
  writeFileSync(maskStagePath, maskInput.buf, { flag: 'wx' })
  maskBoundsPx = computeMaskBoundsPx(maskStagePath)
}

const sizeStr = `${spec.parameters.width}x${spec.parameters.height}`
const isEdit = stagedVisuals.some(i => i.role === 'edit-target')
const promptLines = [
  '# NON-INTERACTIVE SINGLE-SHOT IMAGE GENERATION ORDER',
  '',
  'Execution rules (STRICT):',
  '1. Call your built-in `image_gen` tool **EXACTLY ONCE**. Do NOT generate multiple variants, do NOT retry, and do NOT fall back to scripts/SVG/HTML.',
  '2. Do NOT run any shell commands, code execution, MCP tools, or file copy/move operations. Leave the generated PNG at its default `$CODEX_HOME/generated_images/...` path — the caller collects it automatically.',
  '3. Follow the prompt specification below faithfully without inventing unrequested subjects, props, characters, logos, or readable text.',
  '',
  `Mode: ${isEdit ? 'edit' : 'generate'}`,
  `Target dimensions / aspect ratio: ${sizeStr}`,
]

if (spec.parameters.transparent) {
  promptLines.push(
    'Background transparency: REQUIRED — request a genuinely transparent RGBA PNG background from built-in `image_gen` and preserve full alpha transparency (zero solid backdrop fill, zero fake checkerboard).',
  )
}
if (stagedVisuals.length > 0) {
  promptLines.push('', '## ATTACHED INPUT IMAGES (already visible in conversation order)')
  for (const v of stagedVisuals) {
    promptLines.push(`- Image ${v.index} (${v.role}, filename \`${v.fileName}\`)`)
  }
}
if (isEdit) {
  promptLines.push('', '## EDIT INVARIANTS')
  if (maskBoundsPx) {
    promptLines.push(
      `- Restrict visible changes to the target region inside x=[${maskBoundsPx.x0}..${maskBoundsPx.x1}], y=[${maskBoundsPx.y0}..${maskBoundsPx.y1}] of the ${maskBoundsPx.width}x${maskBoundsPx.height} canvas; keep everything outside that region strictly identical to Image 1 (edit-target).`,
    )
  } else {
    promptLines.push(
      '- Restrict visible changes strictly to the target detail described below; keep framing, character, lighting, and every untouched region identical to Image 1 (edit-target).',
    )
  }
}
promptLines.push(
  '',
  '## IMAGE PROMPT SPECIFICATION',
  promptText.trim(),
  '',
  'After built-in `image_gen` returns, immediately finish without running any other tool.',
)

const launcher = resolveCodexLauncher()
const cliArgs = [
  'exec',
  '-C',
  stagingDir,
  '--skip-git-repo-check',
  '--ignore-user-config',
  '--ignore-rules',
  '-m',
  model,
  '-s',
  'read-only',
  '-c',
  `model_reasoning_effort="${reasoningEffort}"`,
  '-c',
  'approval_policy="never"',
  '--enable',
  'image_generation',
  '--disable',
  'memories',
]
for (const v of stagedVisuals) {
  cliArgs.push('-i', v.filePath)
}
cliArgs.push('--color', 'never', '--json', '-o', lastMessagePath, '-')

const started = performance.now()
let threadId = null
let lastAgentText = ''
const stderrLines = []
const usageTotals = { inputTokens: 0, outputTokens: 0 }
let timedOut = false
let envelope
let meta = {
  requestId,
  ticket,
  provider: 'builtin-image-gen',
  transport: 'codex-cli-builtin-image-gen',
  model,
  reasoningEffort,
  mode: isEdit ? 'edit' : 'generate',
  size: sizeStr,
  transparent: spec.parameters.transparent,
  maskBoundsPx,
  attachedInputs: stagedVisuals.map(v => ({ index: v.index, role: v.role, sha256: v.sha256 })),
}

try {
  const exitCode = await new Promise((resolveRun, rejectRun) => {
    const child = spawn(launcher.command, [...launcher.prefixArgs, ...cliArgs], {
      cwd: stagingDir,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      env: process.env,
    })

    const timer = setTimeout(() => {
      timedOut = true
      killTree(child.pid)
    }, timeoutSeconds * 1000)

    child.stdin.write(promptLines.join('\n'), 'utf8')
    child.stdin.end()

    const outRl = readline.createInterface({ input: child.stdout })
    outRl.on('line', (line) => {
      let ev
      try { ev = JSON.parse(line) } catch { return }
      const cid = ev.thread_id || ev.session_id || ev.thread?.id || ev.session?.id
      if (typeof cid === 'string' && cid.length > 0 && !threadId) threadId = cid
      if (ev.usage && typeof ev.usage === 'object') {
        usageTotals.inputTokens += Number(ev.usage.input_tokens ?? ev.usage.prompt_tokens ?? 0)
        usageTotals.outputTokens += Number(ev.usage.output_tokens ?? ev.usage.completion_tokens ?? 0)
      }
      if (ev.item?.type === 'agent_message' && typeof ev.item.text === 'string' && ev.type?.includes('completed')) {
        lastAgentText = ev.item.text
      }
    })

    const errRl = readline.createInterface({ input: child.stderr })
    errRl.on('line', (line) => {
      if (line.includes('could not create PATH aliases')) return
      stderrLines.push(line)
      if (stderrLines.length > 40) stderrLines.shift()
    })

    child.on('error', (err) => {
      clearTimeout(timer)
      rejectRun(err)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      resolveRun(code ?? 1)
    })
  })

  const seconds = Math.round((performance.now() - started) / 100) / 10
  const genDir = threadId ? join(codexHome, 'generated_images', threadId) : null
  const generatedFiles = genDir && existsSync(genDir)
    ? readdirSync(genDir, { withFileTypes: true })
        .filter(e => e.isFile() && ['.png', '.webp', '.jpg', '.jpeg'].includes(extname(e.name).toLowerCase()))
        .map(e => {
          const full = join(genDir, e.name)
          const st = statSync(full)
          return { path: full, name: e.name, size: st.size, mtimeMs: st.mtimeMs }
        })
        .filter(f => f.size > 0)
        .sort((a, b) => b.mtimeMs - a.mtimeMs)
    : []

  meta = {
    ...meta,
    threadId,
    exitCode,
    timedOut,
    seconds,
    generatedDir: genDir,
    generatedCount: generatedFiles.length,
    agentMessage: (existsSync(lastMessagePath) ? readFileSync(lastMessagePath, 'utf8').trim() : lastAgentText) || null,
    stderrTail: stderrLines.slice(-15),
    usageTotals,
  }

  const baseReceipt = {
    reportedModel: `${model}/builtin-image-gen`,
    providerRequestId: threadId ?? null,
    usage: {
      inputTokens: usageTotals.inputTokens > 0 ? usageTotals.inputTokens : null,
      outputTokens: usageTotals.outputTokens > 0 ? usageTotals.outputTokens : null,
      costMicros: null,
    },
    evidenceRef: `Codex built-in image_gen (tool-quota, $0 API); raw/${requestId}-meta.json`,
  }

  if (generatedFiles.length === 0) {
    envelope = {
      state: timedOut ? 'unknown' : 'failed',
      reason: timedOut ? 'transport-unknown' : 'provider-failed',
      receipt: timedOut ? null : baseReceipt,
    }
    process.exitCode = 1
  } else {
    const selected = generatedFiles[0]
    const rawBuf = readFileSync(selected.path)
    const pngInfo = inspectPng(rawBuf)
    meta.sourceCodexPath = selected.path
    meta.outputSha256 = sha256(rawBuf)
    meta.outputBytes = rawBuf.length
    if (!pngInfo) {
      meta.invalidOutputReason = 'Generated file is not a valid PNG (missing PNG signature or IHDR)'
      envelope = {
        state: 'failed',
        reason: 'invalid-output',
        receipt: baseReceipt,
      }
      process.exitCode = 1
    } else {
      writeFileSync(absPngPath, rawBuf, { flag: 'wx' })
      meta.outputDimensions = [pngInfo.width, pngInfo.height]
      meta.outputHasAlpha = pngInfo.hasAlpha
      const dimsMatch = pngInfo.width === spec.parameters.width && pngInfo.height === spec.parameters.height
      const needsContain = !dimsMatch && spec.parameters.transparent && !spec.reviewPolicy.depictsCharacter
      if (!dimsMatch && !needsContain) {
        meta.invalidOutputReason = `Output dimensions ${pngInfo.width}x${pngInfo.height} do not match spec ${spec.parameters.width}x${spec.parameters.height}`
        envelope = {
          state: 'failed',
          reason: 'invalid-output',
          receipt: baseReceipt,
        }
        process.exitCode = 1
      } else {
        envelope = {
          state: 'succeeded',
          outputPath: relPngPath,
          ...(needsContain ? { canvasNormalization: 'contain-transparent-icon' } : {}),
          receipt: baseReceipt,
        }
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
      message: String(error?.message ?? error).slice(0, 500),
    },
  }
  envelope = {
    state: 'unknown',
    reason: 'transport-unknown',
    receipt: null,
  }
  process.exitCode = 1
} finally {
  try { rmSync(stagingDir, { recursive: true, force: true }) } catch { /* ignore */ }
}

writeFileSync(absMetaPath, JSON.stringify(meta, null, 2) + '\n', { flag: 'wx' })
writeFileSync(absResultPath, JSON.stringify(envelope, null, 2) + '\n', { flag: 'wx' })
console.log(
  JSON.stringify({
    requestId,
    state: envelope.state,
    provider: 'builtin-image-gen',
    threadId: meta.threadId ?? null,
    seconds: meta.seconds ?? null,
    costMicros: null,
    outputPath: envelope.outputPath ?? null,
    outputDimensions: meta.outputDimensions ?? null,
    outputHasAlpha: meta.outputHasAlpha ?? null,
  }),
)
