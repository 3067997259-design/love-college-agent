// Serial DAG batch orchestrator for approved place-workflow ledgers.
// Runs: preflight-mask gate -> begin -> provider (openai-place-single.mjs or fixture adapter) -> finish -> auto compose / normalize-icon -> accessible review-pack.
// Enforces: explicit D3 approval, serial issuance, retry: never, halt-on-failure, zero credential logging, zero runtime asset writes.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'vite'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const openaiSingleScript = join(repoRoot, 'art/tools/openai-place-single.mjs')
const codexSingleScript = join(repoRoot, 'art/tools/codex-place-single.mjs')

const argv = process.argv.slice(2)
const positional = argv.filter(a => !a.startsWith('--'))
const flagValue = (name) => {
  const hit = argv.find(a => a.startsWith(`--${name}=`))
  return hit ? hit.slice(name.length + 3) : null
}
const hasFlag = (name) => argv.includes(`--${name}`)

if (positional.length < 2 || hasFlag('help')) {
  console.log(JSON.stringify({
    usage: 'node art/tools/openai-batch-runner.mjs <BATCH_DIR> <OUTPUT_ROOT> [--plan=PLAN.json] [--dry-run] [--only=id1,id2] [--max-requests=N] [--complexity=low|medium|high] [--codex-model=MODEL] [--codex-effort=low|medium|high] [--adapter=FIXTURE.mjs] [--skip-preflight] [--skip-postprocess]',
    notes: [
      'Requires an already-initialized approved batch directory (approval.json != null).',
      'Auto-routes provider="builtin-image-gen" (currency="tool-quota") to codex-place-single.mjs ($0 API spend), and OpenAI image providers to openai-place-single.mjs.',
      'Runs preflight-mask before begin for every masked edit request (0 calls spent if mask fails).',
      'Strictly serial, retry: never, stops immediately on any failure/unknown/halt.',
      '--adapter is ONLY permitted when manifest.mode === "fixture".',
    ],
  }, null, 2))
  process.exit(positional.length < 2 && !hasFlag('help') ? 1 : 0)
}

const batchDir = realpathSync(resolve(positional[0]))
mkdirSync(resolve(positional[1]), { recursive: true })
const outputRoot = realpathSync(resolve(positional[1]))
mkdirSync(join(outputRoot, 'preflight'), { recursive: true })
mkdirSync(join(outputRoot, 'qa'), { recursive: true })
const planPath = flagValue('plan') ? resolve(flagValue('plan')) : null
const dryRun = hasFlag('dry-run')
const skipPreflight = hasFlag('skip-preflight')
const skipPostprocess = hasFlag('skip-postprocess')
const onlyIds = flagValue('only') ? new Set(flagValue('only').split(',').map(s => s.trim()).filter(Boolean)) : null
const maxRequests = flagValue('max-requests') ? Number(flagValue('max-requests')) : null
const defaultComplexity = flagValue('complexity')
const defaultCodexModel = flagValue('codex-model')
const defaultCodexEffort = flagValue('codex-effort')
const adapterPath = flagValue('adapter') ? resolve(flagValue('adapter')) : null

if (maxRequests !== null && (!Number.isInteger(maxRequests) || maxRequests < 0)) {
  throw new Error('Invalid --max-requests value')
}
if (defaultComplexity && !['low', 'medium', 'high'].includes(defaultComplexity)) {
  throw new Error('Invalid --complexity value')
}
if (defaultCodexEffort && !['low', 'medium', 'high'].includes(defaultCodexEffort)) {
  throw new Error('Invalid --codex-effort value')
}

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex')
const writeFileClean = (filePath, data) => {
  mkdirSync(dirname(filePath), { recursive: true })
  writeFileSync(filePath, data)
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8')
  return { sha256: sha256(buf), bytes: buf.length }
}

// Compile place-workflow-cli.ts ONCE per batch run instead of rebuilding via Vite on every subcommand.
mkdirSync(join(repoRoot, 'test-results'), { recursive: true })
const cliBuildDir = mkdtempSync(join(repoRoot, 'test-results/place-batch-cli-'))
const cleanupCliBuild = () => {
  try { rmSync(cliBuildDir, { recursive: true, force: true }) } catch { /* ignore */ }
}
process.on('exit', cleanupCliBuild)
await build({
  configFile: false,
  logLevel: 'error',
  build: {
    ssr: join(repoRoot, 'art/tools/place-workflow-cli.ts'),
    outDir: cliBuildDir,
    emptyOutDir: false,
    minify: false,
    rollupOptions: { output: { entryFileNames: 'cli.mjs', paths: { zod: import.meta.resolve('zod') } } },
  },
})
const workflowScript = join(cliBuildDir, 'run-cli.mjs')
writeFileSync(
  workflowScript,
  `import { main } from ${JSON.stringify(pathToFileURL(join(cliBuildDir, 'cli.mjs')).href)}\nawait main(process.argv.slice(2), ${JSON.stringify(repoRoot)})\n`,
)

const runNodeJson = (script, args, timeoutMs = 180_000) => {
  const res = spawnSync(process.execPath, [script, ...args], {
    cwd: repoRoot,
    env: process.env,
    encoding: 'utf8',
    windowsHide: true,
    timeout: timeoutMs,
  })
  const stdout = (res.stdout || '').trim()
  const stderr = (res.stderr || '').trim()
  let parsed = null
  if (stdout) {
    const startIdx = stdout.indexOf('{')
    if (startIdx >= 0) {
      try { parsed = JSON.parse(stdout.slice(startIdx)) } catch { /* ignore */ }
    }
  }
  return { status: res.status ?? 1, stdout, stderr, parsed, error: res.error ? String(res.error) : null }
}

const manifest = JSON.parse(readFileSync(join(batchDir, 'manifest.json'), 'utf8'))
const approval = JSON.parse(readFileSync(join(batchDir, 'approval.json'), 'utf8'))
if (!approval) {
  throw new Error('Refusing unapproved batch (approval.json is null)')
}
if (adapterPath && manifest.mode !== 'fixture') {
  throw new Error('--adapter is only allowed when manifest.mode === "fixture"')
}

const plan = planPath ? JSON.parse(readFileSync(planPath, 'utf8')) : {}
const planByReq = plan.requests && typeof plan.requests === 'object' ? plan.requests : {}

const readJournalEvents = () => {
  const jPath = join(batchDir, 'journal.jsonl')
  if (!existsSync(jPath)) return []
  return readFileSync(jPath, 'utf8').trimEnd().split('\n').filter(Boolean).map(line => JSON.parse(line).data)
}

const readBlob = (hash) => {
  const bytes = readFileSync(join(batchDir, 'blobs', hash))
  if (sha256(bytes) !== hash) throw new Error(`Archive blob hash mismatch: ${hash}`)
  return bytes
}

const getStatus = () => {
  const res = runNodeJson(workflowScript, ['status', batchDir], 60_000)
  if (res.status !== 0 || !res.parsed) {
    throw new Error(`Failed to read batch status: ${res.stderr || res.stdout}`)
  }
  return res.parsed
}

const resolveRequestSlot = (spec, reqPlan) => {
  if (reqPlan?.slotId) return reqPlan.slotId
  const brief = JSON.parse(readBlob(spec.brief.sha256).toString('utf8'))
  if (Array.isArray(brief.variants) && brief.variants.length === 1 && brief.variants[0]?.slotId) {
    return brief.variants[0].slotId
  }
  return null
}

const resolveInputBlob = (inputRef, events) => {
  if (inputRef.source.kind === 'file') {
    return { sha256: inputRef.source.file.sha256, bytes: inputRef.source.file.bytes, data: readBlob(inputRef.source.file.sha256) }
  }
  const srcId = inputRef.source.requestId
  const resultEvt = events.find(e => e.kind === 'result' && e.requestId === srcId)
  if (!resultEvt || resultEvt.result?.state !== 'succeeded') return null
  return { sha256: resultEvt.result.outputHash, bytes: resultEvt.result.bytes, data: readBlob(resultEvt.result.outputHash) }
}

const runPreflightForRequest = (spec, reqPlan, slotId, events) => {
  const targetInput = spec.inputs.find(i => i.role === 'edit-target')
  const maskInput = spec.inputs.find(i => i.role === 'mask')
  if (!targetInput || !maskInput || !slotId) return { skipped: true, ok: true }

  const baseBlob = resolveInputBlob(targetInput, events)
  const maskBlob = resolveInputBlob(maskInput, events)
  if (!baseBlob) {
    // Dependency not yet generated (possible during --dry-run on chained DAG).
    return { skipped: true, ok: true, deferredDependency: targetInput.source.requestId ?? null }
  }
  if (!maskBlob) throw new Error(`Missing mask blob for ${spec.id}`)

  const stageDir = join(outputRoot, 'preflight-stage', spec.id)
  const outDir = join(outputRoot, 'preflight', `${spec.id}-${Date.now()}`)
  mkdirSync(stageDir, { recursive: true })
  const layoutBytes = readBlob(manifest.layout.sha256)
  const layoutMeta = writeFileClean(join(stageDir, 'layout.json'), layoutBytes)
  const baseMeta = writeFileClean(join(stageDir, 'base.png'), baseBlob.data)
  const maskMeta = writeFileClean(join(stageDir, 'mask.png'), maskBlob.data)
  const jobPayload = {
    kind: 'preflight-mask',
    layout: { path: 'layout.json', ...layoutMeta },
    base: { path: 'base.png', ...baseMeta },
    mask: { path: 'mask.png', ...maskMeta },
    slotId,
    ...(Array.isArray(reqPlan?.forbiddenRectsPx) && reqPlan.forbiddenRectsPx.length > 0 ? { forbiddenRectsPx: reqPlan.forbiddenRectsPx } : {}),
    ...(typeof reqPlan?.minProtectedMarginPx === 'number' ? { minProtectedMarginPx: reqPlan.minProtectedMarginPx } : {}),
  }
  writeFileClean(join(stageDir, 'preflight-mask.json'), JSON.stringify(jobPayload, null, 2))

  const res = runNodeJson(workflowScript, ['pixels', stageDir, 'preflight-mask.json', outDir], 60_000)
  const reportFile = join(outDir, 'report.json')
  const report = existsSync(reportFile) ? JSON.parse(readFileSync(reportFile, 'utf8')) : null
  return {
    skipped: false,
    ok: res.status === 0 && report?.ok === true,
    outDir,
    reportPath: existsSync(reportFile) ? reportFile : null,
    violations: report?.violations ?? (res.status !== 0 ? [res.stderr || 'preflight-mask failed'] : []),
    warnings: report?.warnings ?? [],
    minMarginToProtectedPx: report?.minMarginToProtectedPx ?? null,
    maskBoundsPx: report?.maskBoundsPx ?? null,
  }
}

mkdirSync(outputRoot, { recursive: true })
const initialStatus = getStatus()
const targetRequests = manifest.requests.filter(spec => {
  if (onlyIds && !onlyIds.has(spec.id)) return false
  const st = initialStatus.requests.find(r => r.id === spec.id)?.state
  return st === 'unissued'
})

const selectedRequests = maxRequests !== null ? targetRequests.slice(0, maxRequests) : targetRequests
const summary = {
  batchId: manifest.id,
  mode: manifest.mode,
  dryRun,
  batchDir,
  outputRoot,
  startedAtIso: new Date().toISOString(),
  finishedAtIso: null,
  halted: initialStatus.halted,
  plannedCount: selectedRequests.length,
  executedCount: 0,
  succeededCount: 0,
  totalBilledMicros: 0,
  totalBilledUsd: 0,
  requests: [],
  reviewPackPath: null,
}

if (initialStatus.halted) {
  throw new Error(`Batch is already halted; refusing to execute (${batchDir})`)
}

// Phase A: Pre-flight validation across selected requests (for dry-run, validates all immediately).
if (dryRun) {
  const events = readJournalEvents()
  let projectedCalls = initialStatus.calls
  let projectedMicros = initialStatus.committedMicros ?? 0
  let anyFailed = false
  for (const spec of selectedRequests) {
    const reqPlan = planByReq[spec.id] ?? {}
    const slotId = resolveRequestSlot(spec, reqPlan)
    const preflight = skipPreflight ? { skipped: true, ok: true } : runPreflightForRequest(spec, reqPlan, slotId, events)
    projectedCalls += 1
    projectedMicros += spec.reserveMicros ?? 0
    const withinBudget = projectedCalls <= manifest.maxCalls && (manifest.maxCostMicros === null || projectedMicros <= manifest.maxCostMicros)
    if (!preflight.ok || !withinBudget) anyFailed = true
    summary.requests.push({
      id: spec.id,
      kind: spec.kind,
      slotId,
      reserveMicros: spec.reserveMicros,
      withinBudget,
      preflight,
    })
  }
  summary.finishedAtIso = new Date().toISOString()
  writeFileClean(join(outputRoot, 'batch-run-summary.json'), JSON.stringify(summary, null, 2) + '\n')
  console.log(JSON.stringify(summary, null, 2))
  process.exit(anyFailed ? 2 : 0)
}

// Phase B: Serial live (or fixture-adapter) execution.
const reviewPanels = []
let failed = false

for (const spec of selectedRequests) {
  const currentStatus = getStatus()
  if (currentStatus.halted) {
    summary.halted = true
    failed = true
    break
  }
  const reqPlan = planByReq[spec.id] ?? {}
  const slotId = resolveRequestSlot(spec, reqPlan)
  const eventsBefore = readJournalEvents()

  // 1. Pre-flight mask gate BEFORE begin (costs $0 and 0 calls if invalid).
  const preflight = skipPreflight ? { skipped: true, ok: true } : runPreflightForRequest(spec, reqPlan, slotId, eventsBefore)
  if (!preflight.ok) {
    summary.requests.push({
      id: spec.id,
      state: 'aborted-before-begin',
      reason: 'preflight-mask-failed',
      preflight,
    })
    failed = true
    break
  }

  // 2. Durable issuance (`begin`).
  const beginRes = runNodeJson(workflowScript, ['begin', batchDir, spec.id], 60_000)
  if (beginRes.status !== 0 || !beginRes.parsed?.ticket) {
    summary.requests.push({ id: spec.id, state: 'begin-failed', error: beginRes.stderr || beginRes.stdout, preflight })
    failed = true
    break
  }
  const ticket = beginRes.parsed.ticket
  summary.executedCount += 1

  // 3. Single provider call (never retried).
  const useCodexBuiltin = !adapterPath && spec.provider === 'builtin-image-gen'
  const providerScript = adapterPath ?? (useCodexBuiltin ? codexSingleScript : openaiSingleScript)
  const providerArgs = [batchDir, spec.id, ticket, outputRoot]
  if (useCodexBuiltin) {
    const codexModel = reqPlan.codexModel ?? defaultCodexModel
    const codexEffort = reqPlan.codexEffort ?? defaultCodexEffort
    if (codexModel) providerArgs.push(`--model=${codexModel}`)
    if (codexEffort) providerArgs.push(`--reasoning-effort=${codexEffort}`)
  } else {
    const complexity = reqPlan.complexity ?? defaultComplexity
    if (complexity) providerArgs.push(`--complexity=${complexity}`)
  }
  const providerRes = runNodeJson(providerScript, providerArgs, 360_000)
  const resultEnvelopePath = join(outputRoot, 'raw', `${spec.id}-result.json`)
  if (!existsSync(resultEnvelopePath)) {
    summary.requests.push({
      id: spec.id,
      ticket,
      state: 'provider-no-envelope',
      exitCode: providerRes.status,
      error: providerRes.stderr || providerRes.stdout,
      preflight,
    })
    failed = true
    break
  }

  // 4. Durable settlement (`finish`).
  const finishRes = runNodeJson(workflowScript, ['finish', batchDir, spec.id, ticket, resultEnvelopePath, outputRoot], 60_000)
  const envelope = JSON.parse(readFileSync(resultEnvelopePath, 'utf8'))
  const costMicros = envelope?.receipt?.usage?.costMicros ?? 0
  if (typeof costMicros === 'number') summary.totalBilledMicros += costMicros

  if (finishRes.status !== 0 || envelope.state !== 'succeeded') {
    summary.halted = true
    summary.requests.push({
      id: spec.id,
      ticket,
      state: envelope.state ?? 'finish-failed',
      reason: envelope.reason ?? finishRes.stderr,
      costMicros,
      preflight,
    })
    failed = true
    break
  }

  summary.succeededCount += 1
  const eventsAfter = readJournalEvents()
  const settledEvt = eventsAfter.find(e => e.kind === 'result' && e.requestId === spec.id)
  const outputHash = settledEvt?.result?.outputHash ?? null
  let derived = null
  let reviewImagePath = join(outputRoot, envelope.outputPath)
  let reviewCheckerboard = Boolean(spec.parameters?.transparent && !spec.reviewPolicy?.depictsCharacter)

  // 5. Automatic post-processing (compose or normalize-icon) with ledger derivation recording.
  if (!skipPostprocess && spec.kind === 'image') {
    const hasEditTarget = spec.inputs.some(i => i.role === 'edit-target')
    const hasMask = spec.inputs.some(i => i.role === 'mask')
    if (hasEditTarget && hasMask && slotId) {
      const stageDir = join(outputRoot, 'qa-stage', spec.id)
      const qaOutDir = join(outputRoot, 'qa', spec.id)
      mkdirSync(stageDir, { recursive: true })
      const baseBlob = resolveInputBlob(spec.inputs.find(i => i.role === 'edit-target'), eventsAfter)
      const maskBlob = resolveInputBlob(spec.inputs.find(i => i.role === 'mask'), eventsAfter)
      const editedBlob = readBlob(outputHash)
      const layoutMeta = writeFileClean(join(stageDir, 'layout.json'), readBlob(manifest.layout.sha256))
      const baseMeta = writeFileClean(join(stageDir, 'base.png'), baseBlob.data)
      const editedMeta = writeFileClean(join(stageDir, 'edited.png'), editedBlob)
      const maskMeta = writeFileClean(join(stageDir, 'mask.png'), maskBlob.data)
      const composeJob = {
        kind: 'compose',
        layout: { path: 'layout.json', ...layoutMeta },
        base: { path: 'base.png', ...baseMeta },
        edited: { path: 'edited.png', ...editedMeta },
        mask: { path: 'mask.png', ...maskMeta },
        slotId,
        ...(typeof reqPlan.featherPx === 'number' ? { featherPx: reqPlan.featherPx } : {}),
        alignment: reqPlan.alignment ?? { method: 'explicit', scale: 1, dx: 0, dy: 0 },
      }
      writeFileClean(join(stageDir, 'compose.json'), JSON.stringify(composeJob, null, 2))
      const compRes = runNodeJson(workflowScript, ['pixels', stageDir, 'compose.json', qaOutDir, batchDir, spec.id], 90_000)
      if (compRes.status !== 0) {
        summary.requests.push({ id: spec.id, state: 'postprocess-compose-failed', error: compRes.stderr || compRes.stdout, outputHash, costMicros, preflight })
        failed = true
        break
      }
      const compReport = JSON.parse(readFileSync(join(qaOutDir, 'report.json'), 'utf8'))
      const compOutput = compReport.outputs.find(o => o.path === 'composite.png')
      derived = {
        kind: 'compose',
        sha256: compOutput?.sha256 ?? null,
        outsideChangedPixels: compReport.compositeOutside?.changedPixels ?? null,
        featherPx: compReport.featherPx ?? 0,
        compositePath: join(qaOutDir, 'composite.png'),
        targetReviewPath: join(qaOutDir, 'target-review.png'),
      }
      reviewImagePath = join(qaOutDir, 'target-review.png')
      reviewCheckerboard = false
    } else if (spec.parameters?.transparent && !spec.reviewPolicy?.depictsCharacter) {
      const stageDir = join(outputRoot, 'qa-stage', spec.id)
      const qaOutDir = join(outputRoot, 'qa', `${spec.id}-norm`)
      mkdirSync(stageDir, { recursive: true })
      const editedBlob = readBlob(outputHash)
      const layoutMeta = writeFileClean(join(stageDir, 'layout.json'), readBlob(manifest.layout.sha256))
      const imageMeta = writeFileClean(join(stageDir, 'icon.png'), editedBlob)
      const normJob = {
        kind: 'normalize-icon',
        layout: { path: 'layout.json', ...layoutMeta },
        image: { path: 'icon.png', ...imageMeta },
        width: spec.parameters.width,
        height: spec.parameters.height,
        paddingFraction: typeof reqPlan.iconPaddingFraction === 'number' ? reqPlan.iconPaddingFraction : 0.06,
      }
      writeFileClean(join(stageDir, 'normalize-icon.json'), JSON.stringify(normJob, null, 2))
      const normRes = runNodeJson(workflowScript, ['pixels', stageDir, 'normalize-icon.json', qaOutDir, batchDir, spec.id], 90_000)
      if (normRes.status !== 0) {
        summary.requests.push({ id: spec.id, state: 'postprocess-normalize-failed', error: normRes.stderr || normRes.stdout, outputHash, costMicros, preflight })
        failed = true
        break
      }
      const normReport = JSON.parse(readFileSync(join(qaOutDir, 'report.json'), 'utf8'))
      const normOutput = normReport.outputs.find(o => o.path === 'normalized.png')
      derived = {
        kind: 'normalize-icon',
        sha256: normOutput?.sha256 ?? null,
        normalizedPath: join(qaOutDir, 'normalized.png'),
      }
      reviewImagePath = join(qaOutDir, 'normalized.png')
      reviewCheckerboard = true
    }
  }

  reviewPanels.push({
    id: spec.id,
    path: reviewImagePath,
    checkerboard: reviewCheckerboard,
    note: derived ? `${derived.kind}` : 'raw',
  })

  summary.requests.push({
    id: spec.id,
    ticket,
    state: 'succeeded',
    outputHash,
    costMicros,
    preflight,
    derived,
  })
}

// Phase C: Build accessible review-pack contact sheet when candidates were produced.
if (!skipPostprocess && reviewPanels.length > 0 && process.env.LCA_ART_PYTHON) {
  const rpStage = join(outputRoot, 'qa-stage', 'review-pack')
  const rpOut = join(outputRoot, 'qa', `review-pack-${Date.now()}`)
  mkdirSync(rpStage, { recursive: true })
  const layoutMeta = writeFileClean(join(rpStage, 'layout.json'), readBlob(manifest.layout.sha256))
  const panels = reviewPanels.slice(0, 24).map((p, idx) => {
    const fileName = `panel-${idx}-${p.id}.png`
    const meta = writeFileClean(join(rpStage, fileName), readFileSync(p.path))
    return { label: p.id, image: { path: fileName, ...meta }, checkerboard: p.checkerboard, note: p.note }
  })
  const rpJob = {
    kind: 'review-pack',
    layout: { path: 'layout.json', ...layoutMeta },
    title: `${manifest.id} review pack`,
    columns: Math.min(3, panels.length),
    panelWidth: 420,
    panels,
  }
  writeFileClean(join(rpStage, 'review-pack.json'), JSON.stringify(rpJob, null, 2))
  const rpRes = runNodeJson(workflowScript, ['pixels', rpStage, 'review-pack.json', rpOut], 90_000)
  if (rpRes.status === 0 && existsSync(join(rpOut, 'review-pack.png'))) {
    summary.reviewPackPath = join(rpOut, 'review-pack.png')
  }
}

summary.totalBilledUsd = Number((summary.totalBilledMicros / 1_000_000).toFixed(4))
summary.finishedAtIso = new Date().toISOString()
writeFileClean(join(outputRoot, 'batch-run-summary.json'), JSON.stringify(summary, null, 2) + '\n')
console.log(JSON.stringify(summary, null, 2))
process.exit(failed ? 1 : 0)
