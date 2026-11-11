/** Maintainer-only offline production ledger. No credentials, network, runtime writes or retries. */
import { createHash, randomUUID } from 'node:crypto'
import { closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { z } from 'zod'
import { assessSceneObservation, sceneAdoptionSchema, sceneBriefSchema, sceneObservationSchema, sceneReviewPolicySchema } from '../../src/shared/world-scenes'
import { productionLayoutSchema } from './place-blueprint'

const id = z.string().regex(/^[a-z0-9][a-z0-9-]{0,79}$/)
const hash = z.string().regex(/^[a-f0-9]{64}$/)
const label = z.string().min(1).max(500)
const money = z.number().int().min(0).max(1_000_000_000_000)
export const directorTierSchema = z.enum(['argon', 'gemini-pro-or-above'])
export type DirectorTier = z.infer<typeof directorTierSchema>
export const directorProvenanceSchema = z.strictObject({
  tier: directorTierSchema,
  modelId: z.string().min(1).max(120),
  authoredBy: z.string().regex(/^[a-zA-Z0-9_.-]{1,80}$/),
  critiqueTier: directorTierSchema,
})
export type DirectorProvenance = z.infer<typeof directorProvenanceSchema>
export const isApprovedDirectorModelId = (modelId: string) => /^(?:argon|gemini-(?:2\.5-pro|3(?:\.\d+)?-pro|pro))\b/i.test(modelId.trim())
const file = z.strictObject({ path: z.string().min(1).max(240), sha256: hash, bytes: z.number().int().min(1).max(64 * 1024 * 1024),
  origin: label, license: label, permissionRef: label })
const input = z.strictObject({ role: z.enum(['identity', 'edit-target', 'mask', 'scene']), source: z.union([
  z.strictObject({ kind: z.literal('file'), file }), z.strictObject({ kind: z.literal('result'), requestId: id }),
]) })
const request = z.strictObject({ id, kind: z.enum(['image', 'observation']), provider: id, requestedModel: label.nullable(),
  prompt: file, brief: file, reviewPolicy: sceneReviewPolicySchema, inputs: z.array(input).max(8), reserveMicros: money.nullable(),
  parameters: z.strictObject({ width: z.number().int().min(1).max(8192), height: z.number().int().min(1).max(8192),
    format: z.enum(['png', 'json']), quality: z.enum(['default', 'low', 'medium', 'high']), transparent: z.boolean() }) })
export const productionManifestSchema = z.strictObject({ version: z.literal(1), id, mode: z.enum(['fixture', 'production']),
  director: directorProvenanceSchema.optional(),
  layout: file, currency: z.enum(['USD', 'tool-quota']), maxCalls: z.number().int().min(0).max(64), maxCostMicros: money.nullable(),
  failureCounts: z.literal(true), unknownCounts: z.literal(true), stopOnFailure: z.literal(true), retry: z.literal('never'),
  requests: z.array(request).min(1).max(64) }).superRefine((value, ctx) => {
  const seen = new Map<string, string>()
  if (value.director && !isApprovedDirectorModelId(value.director.modelId)) ctx.addIssue({ code: 'custom', message: 'unapproved-director-model' })
  if ((value.currency === 'USD') !== (value.maxCostMicros !== null)) ctx.addIssue({ code: 'custom', message: 'budget-unit-mismatch' })
  for (const row of value.requests) {
    if (seen.has(row.id) || row.inputs.some(ref => ref.source.kind === 'result' && seen.get(ref.source.requestId) !== 'image')) ctx.addIssue({ code: 'custom', message: 'duplicate-or-forward-request' })
    if ((row.kind === 'image') !== (row.parameters.format === 'png')
      || (value.currency === 'USD' && (row.reserveMicros === null || (value.mode === 'production' && row.reserveMicros === 0)))
      || (value.currency === 'tool-quota' && (row.reserveMicros !== null || row.provider !== 'builtin-image-gen' || row.requestedModel !== null || row.kind !== 'image' || row.parameters.quality !== 'default')))
      ctx.addIssue({ code: 'custom', message: 'format-or-reservation' })
    if (row.kind === 'observation' && row.inputs.filter(ref => ref.role === 'edit-target').length !== 1) ctx.addIssue({ code: 'custom', message: 'observation-target-required' })
    seen.set(row.id, row.kind)
  }
})
export type ProductionManifest = z.infer<typeof productionManifestSchema>
const approvalSchema = z.strictObject({ manifestHash: hash, reference: label, reviewerAlias: id, atMs: z.number().int().nonnegative() })
const resolvedInput = z.strictObject({ role: input.shape.role, sha256: hash, bytes: z.number().int().positive() })
const receipt = z.strictObject({ reportedModel: label.nullable(), providerRequestId: label.nullable(),
  usage: z.strictObject({ inputTokens: z.number().int().nonnegative().nullable(), outputTokens: z.number().int().nonnegative().nullable(),
    costMicros: money.nullable() }), evidenceRef: label })
const resultSchema = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('succeeded'), outputHash: hash, bytes: z.number().int().positive(), receipt,
    canvasDeviation: z.strictObject({ width: z.number().int().positive(), height: z.number().int().positive(), normalization: z.literal('contain-transparent-icon') }).optional() }),
  z.strictObject({ state: z.enum(['failed', 'unknown']), reason: z.enum(['provider-failed', 'transport-unknown', 'invalid-output', 'cancelled-unknown']), receipt: receipt.nullable() }),
])
const eventData = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('halt'), reason: z.enum(['visual-review', 'operator-stop']), evidenceRef: label }),
  z.strictObject({ kind: z.literal('issued'), requestId: id, ticket: z.uuid(), inputs: z.array(resolvedInput).max(8) }),
  z.strictObject({ kind: z.literal('result'), requestId: id, ticket: z.uuid(), result: resultSchema }),
  z.strictObject({ kind: z.literal('human-review'), requestId: id, observation: sceneObservationSchema, evidenceRef: label }),
  z.strictObject({ kind: z.literal('derived'), requestId: id, sourceHash: hash, imageHash: hash, bytes: z.number().int().positive(), recipeHash: hash, reportHash: hash }),
  z.strictObject({ kind: z.literal('adoption'), requestId: id, decision: sceneAdoptionSchema, evidenceRef: label }),
])
type Event = z.infer<typeof eventData>
const journalRow = z.strictObject({ sequence: z.number().int().positive(), previous: hash, data: eventData, sha256: hash })
export const canonical = (value: unknown): string => JSON.stringify(sort(value))
function sort(value: unknown): unknown {
  return Array.isArray(value) ? value.map(sort) : value && typeof value === 'object'
    ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, row]) => [key, sort(row)])) : value
}
export const digest = (value: string | Buffer) => createHash('sha256').update(value).digest('hex')
const fail = (reason: string): never => { throw new Error(`PLACE_WORKFLOW_${reason}`) }

/** Owned directories only. Reject traversal, Windows ADS, symlinks/junctions and multi-linked files. */
export function safePath(root: string, name: string): string {
  const base = resolve(root), parts = name.split('/')
  if (isAbsolute(name) || parts.some(part => !/^[a-zA-Z0-9_. -]+$/.test(part) || ['.', '..', ''].includes(part) || /[. ]$/.test(part))) fail('PATH')
  if (!existsSync(base) || !lstatSync(base).isDirectory() || lstatSync(base).isSymbolicLink() || realpathSync(base).toLowerCase() !== base.toLowerCase()) fail('ROOT')
  let current = base
  for (const part of parts) {
    current = join(current, part)
    if (existsSync(current)) {
      const stat = lstatSync(current)
      if (stat.isSymbolicLink() || (stat.isFile() && stat.nlink !== 1)) fail('LINK')
    }
  }
  const rel = relative(base, current)
  if (rel.startsWith(`..${sep}`) || isAbsolute(rel)) fail('PATH')
  return current
}
function read(root: string, name: string, max = 64 * 1024 * 1024) {
  const path = safePath(root, name), stat = lstatSync(path)
  if (!stat.isFile() || stat.size < 1 || stat.size > max) fail('FILE_SIZE')
  return readFileSync(path)
}
function writeNew(root: string, name: string, bytes: string | Buffer) {
  const path = safePath(root, name), fd = openSync(path, 'wx')
  try { writeFileSync(fd, bytes); fsyncSync(fd) } finally { closeSync(fd) }
}
function archive(root: string, bytes: Buffer) {
  const sha256 = digest(bytes), name = `blobs/${sha256}`
  if (existsSync(safePath(root, name))) { if (digest(read(root, name)) !== sha256) fail('ARCHIVE_HASH') }
  else writeNew(root, name, bytes)
  return { sha256, bytes: bytes.length }
}
function blob(root: string, ref: { sha256: string; bytes?: number }) {
  const bytes = read(root, `blobs/${hash.parse(ref.sha256)}`)
  if (digest(bytes) !== ref.sha256 || (ref.bytes !== undefined && bytes.length !== ref.bytes)) fail('ARCHIVE_HASH')
  return bytes
}
const json = (bytes: Buffer) => JSON.parse(bytes.toString('utf8')) as unknown
function files(manifest: ProductionManifest) {
  return [manifest.layout, ...manifest.requests.flatMap(row => [row.prompt, row.brief, ...row.inputs.flatMap(ref => ref.source.kind === 'file' ? [ref.source.file] : [])])]
}
function load(root: string) {
  const manifest = productionManifestSchema.parse(json(read(root, 'manifest.json', 1024 * 1024)))
  const manifestHash = digest(canonical(manifest)), approval = approvalSchema.nullable().parse(json(read(root, 'approval.json', 4096)))
  if (approval && approval.manifestHash !== manifestHash) fail('APPROVAL_HASH')
  return { manifest, manifestHash, approval }
}
function journal(root: string) {
  const path = safePath(root, 'journal.jsonl')
  if (!existsSync(path)) return []
  const data = read(root, 'journal.jsonl', 4 * 1024 * 1024).toString('utf8')
  if (!data.endsWith('\n')) fail('TORN_JOURNAL')
  const rows: z.infer<typeof journalRow>[] = [], issued = new Map<string, string>(), settled = new Set<string>()
  for (const line of data.trimEnd().split('\n')) {
    const row = journalRow.parse(JSON.parse(line)), { sha256, ...body } = row
    if (body.sequence !== rows.length + 1 || body.previous !== (rows.at(-1)?.sha256 ?? '0'.repeat(64)) || digest(canonical(body)) !== sha256) fail('JOURNAL_HASH')
    const event = row.data
    if (event.kind === 'issued') { if (issued.has(event.requestId)) fail('REPLAY'); issued.set(event.requestId, event.ticket) }
    if (event.kind === 'result') { if (issued.get(event.requestId) !== event.ticket || settled.has(event.requestId)) fail('RESULT_IDENTITY'); settled.add(event.requestId) }
    rows.push(row)
  }
  return rows
}
function append(root: string, data: Event) {
  const rows = journal(root), body = { sequence: rows.length + 1, previous: rows.at(-1)?.sha256 ?? '0'.repeat(64), data: eventData.parse(data) }
  const fd = openSync(safePath(root, 'journal.jsonl'), 'a')
  try { writeFileSync(fd, canonical({ ...body, sha256: digest(canonical(body)) }) + '\n'); fsyncSync(fd) } finally { closeSync(fd) }
}
function locked<T>(root: string, action: () => T): T {
  const path = safePath(root, 'writer.lock'), fd = openSync(path, 'wx')
  try { writeFileSync(fd, String(process.pid)); fsyncSync(fd); return action() }
  finally { closeSync(fd); unlinkSync(path) }
}
function verifyScene(root: string, manifest: ProductionManifest, row: ProductionManifest['requests'][number]) {
  const layout = productionLayoutSchema.parse(json(blob(root, manifest.layout)))
  const brief = sceneBriefSchema.parse(json(blob(root, row.brief)))
  if (brief.kind !== 'place-board' || brief.layoutHash !== manifest.layout.sha256 || canonical(brief.location) !== canonical(layout.location)
    || !layout.backgrounds.some(bg => bg.id === brief.backgroundId && bg.daypart === brief.daypart)
    || brief.variants.some(v => !layout.detailSlots.some(slot => slot.id === v.slotId && slot.variants.some(x => x.id === v.variantId)))
    || (row.kind === 'image' && layout.backgrounds.find(bg => bg.id === brief.backgroundId)?.depictsCharacter !== row.reviewPolicy.depictsCharacter)) fail('SCENE')
  return { layout, brief }
}
/** Approval is an explicit maintainer transcription of D3, never inferred from a filled manifest. */
export function initializeBatch(parent: string, inputRoot: string, value: unknown, authorization: unknown) {
  const manifest = productionManifestSchema.parse(value), approval = approvalSchema.nullable().parse(authorization)
  const manifestHash = digest(canonical(manifest))
  if (approval && approval.manifestHash !== manifestHash) fail('APPROVAL_HASH')
  const root = safePath(parent, manifest.id)
  mkdirSync(root); mkdirSync(join(root, 'blobs'))
  writeNew(root, 'manifest.json', canonical(manifest)); writeNew(root, 'approval.json', canonical(approval))
  for (const ref of files(manifest)) {
    const bytes = read(inputRoot, ref.path)
    if (bytes.length !== ref.bytes || digest(bytes) !== ref.sha256) fail('INPUT_HASH')
    archive(root, bytes)
  }
  for (const row of manifest.requests) {
    verifyScene(root, manifest, row)
    if (blob(root, row.prompt).length > 32000) fail('PROMPT_SIZE')
  }
  return { root, manifestHash }
}
export function batchStatus(root: string) {
  const { manifest, manifestHash, approval } = load(root), rows = journal(root), events = rows.map(row => row.data)
  let reserved = 0, calls = 0, unexpectedCharge = false
  const requests = manifest.requests.map(spec => {
    const issue = events.find(row => row.kind === 'issued' && row.requestId === spec.id)
    const result = events.find(row => row.kind === 'result' && row.requestId === spec.id)
    const reported = result?.kind === 'result' ? result.result.receipt?.usage.costMicros ?? null : null
    if (issue) { calls++; reserved += Math.max(spec.reserveMicros ?? 0, reported ?? 0) }
    if (manifest.currency === 'tool-quota' && reported !== null && reported > 0) unexpectedCharge = true
    return { id: spec.id, state: result?.kind === 'result' ? result.result.state : issue ? 'issued-unresolved' : 'unissued' }
  })
  return { manifestHash, authorized: !!approval, calls, currency: manifest.currency, committedMicros: manifest.currency === 'USD' ? reserved : null, maxCalls: manifest.maxCalls, maxCostMicros: manifest.maxCostMicros,
    halted: events.some(row => row.kind === 'halt') || requests.some(row => ['issued-unresolved', 'failed', 'unknown'].includes(row.state)) || (manifest.maxCostMicros !== null && reserved > manifest.maxCostMicros) || unexpectedCharge, requests }
}
/** A successful provider response can still fail visual review. A halt is append-only, never resumed implicitly. */
export function haltBatch(root: string, reason: 'visual-review' | 'operator-stop', evidenceRef: string) {
  return locked(root, () => { load(root); append(root, { kind: 'halt', reason, evidenceRef: label.parse(evidenceRef) }); return batchStatus(root) })
}
export function beginRequest(root: string, requestId: string) {
  return locked(root, () => {
    const { manifest, approval } = load(root), status = batchStatus(root), spec = manifest.requests.find(row => row.id === requestId)
    if (!approval) fail('NO_APPROVAL')
    if (!spec || status.requests.find(row => row.id === requestId)?.state !== 'unissued') fail('REPLAY')
    if (status.halted) fail('HALTED')
    if (status.calls >= manifest.maxCalls || (manifest.currency === 'USD' && status.committedMicros! + spec!.reserveMicros! > manifest.maxCostMicros!)) fail('BUDGET')
    // Re-read every frozen byte before issuing; mutation of the archive closes the gate.
    for (const ref of files(manifest)) blob(root, ref)
    verifyScene(root, manifest, spec!)
    const events = journal(root).map(row => row.data)
    const inputs = spec!.inputs.map(ref => {
      if (ref.source.kind === 'file') return { role: ref.role, sha256: ref.source.file.sha256, bytes: ref.source.file.bytes }
      const sourceId = ref.source.requestId, result = events.find(row => row.kind === 'result' && row.requestId === sourceId)
      if (result?.kind !== 'result' || result.result.state !== 'succeeded') return fail('DEPENDENCY')
      const bytes = blob(root, { sha256: result.result.outputHash, bytes: result.result.bytes })
      return { role: ref.role, sha256: result.result.outputHash, bytes: bytes.length }
    })
    const ticket = randomUUID()
    append(root, { kind: 'issued', requestId, ticket, inputs })
    return { ticket, spec: spec!, prompt: blob(root, spec!.prompt).toString('utf8'), inputs: inputs.map(ref => ({ ...ref, data: blob(root, ref) })) }
  })
}
export type ProviderResult = { state: 'succeeded'; output: Buffer; receipt: z.infer<typeof receipt>; canvasNormalization?: 'contain-transparent-icon' }
  | { state: 'failed' | 'unknown'; reason: 'provider-failed' | 'transport-unknown' | 'invalid-output' | 'cancelled-unknown'; receipt: z.infer<typeof receipt> | null }
export function finishRequest(root: string, requestId: string, ticket: string, result: ProviderResult) {
  return locked(root, () => {
    const { manifest } = load(root), spec = manifest.requests.find(row => row.id === requestId), events = journal(root).map(row => row.data)
    const issue = events.find(row => row.kind === 'issued' && row.requestId === requestId)
    if (!spec || issue?.kind !== 'issued' || issue.ticket !== ticket || events.some(row => row.kind === 'result' && row.requestId === requestId)) fail('RESULT_IDENTITY')
    if (result.state !== 'succeeded') { append(root, { kind: 'result', requestId, ticket, result: resultSchema.parse(result) }); return }
    const info = receipt.parse(result.receipt), bytes = result.output
    if (!Buffer.isBuffer(bytes) || bytes.length < 1 || bytes.length > 64 * 1024 * 1024) fail('OUTPUT_SIZE')
    let canvasDeviation: { width: number; height: number; normalization: 'contain-transparent-icon' } | undefined
    // PNG is decoded fully by the pixel QA stage. Preserve provider bytes, including declared icon size deviations.
    if (spec!.kind === 'image') {
      if (bytes.length < 33 || bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' || bytes.toString('ascii', 12, 16) !== 'IHDR'
        || !bytes.readUInt32BE(16) || !bytes.readUInt32BE(20) || Math.max(bytes.readUInt32BE(16), bytes.readUInt32BE(20)) > 8192
        || bytes.readUInt32BE(16) * bytes.readUInt32BE(20) > 8 * 1024 * 1024) fail('IMAGE_HEADER')
      const width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20)
      if (width !== spec!.parameters.width || height !== spec!.parameters.height) {
        if (result.canvasNormalization !== 'contain-transparent-icon' || !spec!.parameters.transparent || spec!.reviewPolicy.depictsCharacter) fail('IMAGE_HEADER')
        canvasDeviation = { width, height, normalization: 'contain-transparent-icon' }
      }
    } else {
      const observation = sceneObservationSchema.parse(json(bytes)), target = issue!.kind === 'issued' && issue!.inputs.find(ref => ref.role === 'edit-target')
      if (observation.observer.kind !== 'model' || !target || observation.imageHash !== target.sha256
        || !info.reportedModel || observation.observer.model !== info.reportedModel || observation.observer.requestId !== info.providerRequestId) fail('OBSERVATION_IDENTITY')
      if (manifest.director && (!info.reportedModel || !isApprovedDirectorModelId(info.reportedModel))) fail('OBSERVATION_CRITIC_TIER')
    }
    const saved = archive(root, bytes)
    append(root, { kind: 'result', requestId, ticket, result: { state: 'succeeded', outputHash: saved.sha256, bytes: saved.bytes, receipt: info, ...(canvasDeviation ? { canvasDeviation } : {}) } })
  })
}
/** The injected adapter is called once, only after durable issuance. Never retries, even on throw. */
export async function runSingle(root: string, requestId: string, send: (prepared: ReturnType<typeof beginRequest>) => Promise<ProviderResult>) {
  const prepared = beginRequest(root, requestId)
  let result: ProviderResult
  try { result = await send(prepared) } catch { result = { state: 'unknown', reason: 'transport-unknown', receipt: null } }
  // If validation/storage fails, the durable unresolved issue remains and blocks further sends.
  finishRequest(root, requestId, prepared.ticket, result)
  return batchStatus(root)
}
function candidate(root: string, requestId: string) {
  const { manifest, approval } = load(root), spec = manifest.requests.find(row => row.id === requestId)
  if (!approval) fail('NO_APPROVAL')
  const events = journal(root).map(row => row.data), result = events.find(row => row.kind === 'result' && row.requestId === requestId)
  if (spec?.kind !== 'image' || result?.kind !== 'result' || result.result.state !== 'succeeded') return fail('NO_CANDIDATE')
  for (const ref of files(manifest)) blob(root, ref)
  for (const event of events) if (event.kind === 'issued') for (const ref of event.inputs) blob(root, ref)
  let imageHash = result.result.outputHash, bytes = result.result.bytes
  for (const event of events) if (event.kind === 'derived' && event.requestId === requestId) {
    if (event.sourceHash !== imageHash) fail('DERIVATION_CHAIN')
    blob(root, { sha256: event.recipeHash }); blob(root, { sha256: event.reportHash })
    imageHash = event.imageHash; bytes = event.bytes
  }
  const output = blob(root, { sha256: imageHash, bytes })
  verifyScene(root, manifest, spec)
  return { manifest, spec, events, output, imageHash }
}
/** Called only after the local pixel worker succeeds, preserving derived image provenance. */
export function recordDerived(root: string, requestId: string, recipe: Buffer, report: Buffer, output: Buffer) {
  return locked(root, () => {
    const current = candidate(root, requestId)
    const reportSchema = z.object({ version: z.literal(1), kind: z.enum(['compose', 'normalize-icon']), candidateOnly: z.literal(true), recipeHash: hash,
      layoutHash: hash,
      outputs: z.array(z.object({ path: z.string(), sha256: hash, bytes: z.number().int().positive() })) })
    const checked = reportSchema.parse(json(report)), refHash = z.object({ sha256: hash })
    if (checked.recipeHash !== digest(recipe) || checked.layoutHash !== current.manifest.layout.sha256) fail('DERIVATION_HASH')
    const derived = checked.outputs.find(row => row.path === (checked.kind === 'compose' ? 'composite.png' : 'normalized.png'))
    if (!derived || derived.sha256 !== digest(output) || derived.bytes !== output.length) fail('DERIVATION_HASH')
    if (checked.kind === 'compose') {
      z.object({ compositeOutside: z.object({ changedPixels: z.literal(0), maxChannelDifference: z.literal(0) }) }).parse(json(report))
      const instructions = z.object({ kind: z.literal('compose'), layout: refHash, base: refHash, edited: refHash, mask: refHash }).parse(json(recipe))
      if (instructions.layout.sha256 !== checked.layoutHash || instructions.edited.sha256 !== current.imageHash) fail('DERIVATION_HASH')
      const issue = current.events.find(row => row.kind === 'issued' && row.requestId === requestId)
      const inputs = issue?.kind === 'issued' ? issue.inputs : fail('DERIVATION_HASH')
      const targets = inputs.filter(row => row.role === 'edit-target'), masks = inputs.filter(row => row.role === 'mask')
      if (targets.length !== 1 || masks.length !== 1 || targets[0].sha256 !== instructions.base.sha256 || masks[0].sha256 !== instructions.mask.sha256) fail('DERIVATION_HASH')
      // All source bytes must already be in this batch's authorized archive, including the mask.
      for (const ref of [instructions.base, instructions.edited, instructions.mask]) blob(root, ref)
    } else {
      const instructions = z.object({ kind: z.literal('normalize-icon'), layout: refHash, image: refHash, width: z.number().int(), height: z.number().int() }).parse(json(recipe))
      if (!current.spec.parameters.transparent || current.spec.reviewPolicy.depictsCharacter || instructions.layout.sha256 !== checked.layoutHash
        || instructions.image.sha256 !== current.imageHash || instructions.width !== current.spec.parameters.width || instructions.height !== current.spec.parameters.height
        || output.length < 33 || output.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a'
        || output.readUInt32BE(16) !== instructions.width || output.readUInt32BE(20) !== instructions.height) fail('DERIVATION_HASH')
      blob(root, instructions.image)
    }
    const saved = archive(root, output), savedRecipe = archive(root, recipe), savedReport = archive(root, report)
    append(root, { kind: 'derived', requestId, sourceHash: current.imageHash, imageHash: saved.sha256, bytes: saved.bytes, recipeHash: savedRecipe.sha256, reportHash: savedReport.sha256 })
  })
}
/** Only the trusted maintainer entry may transcribe an actual human review. */
export function recordHumanReview(root: string, requestId: string, value: unknown, evidenceRef: string) {
  return locked(root, () => {
    const { imageHash, events } = candidate(root, requestId), observation = sceneObservationSchema.parse(value)
    if (observation.observer.kind !== 'human' || observation.imageHash !== imageHash || events.some(row => row.kind === 'human-review' && row.observation.id === observation.id)) fail('HUMAN_REVIEW')
    append(root, { kind: 'human-review', requestId, observation, evidenceRef: label.parse(evidenceRef) })
  })
}
export function checkAdoption(root: string, requestId: string, value: unknown, policyInput: unknown) {
  const { manifest, spec, events, imageHash, output } = candidate(root, requestId), decision = sceneAdoptionSchema.parse(value), policy = sceneReviewPolicySchema.parse(policyInput)
  if (canonical(policy) !== canonical(spec.reviewPolicy)) fail('REVIEW_POLICY_CHANGED')
  if (decision.imageHash !== imageHash || decision.briefHash !== spec.brief.sha256 || decision.layoutHash !== manifest.layout.sha256) fail('ADOPTION_HASH')
  const reviews = events.filter(row => row.kind === 'human-review' && row.requestId === requestId).map(row => row.kind === 'human-review' ? row.observation : fail('REVIEW'))
  const selected = decision.observationIds.map(ref => reviews.find(row => row.id === ref))
  if (selected.some(row => !row || row.observer.kind !== 'human' || row.observer.alias !== decision.reviewerAlias || row.atMs > decision.atMs)
    || !selected.some(row => row?.id === reviews.at(-1)?.id)) fail('ADOPTION_REVIEW')
  if (decision.decision === 'adopt' && (output.readUInt32BE(16) !== spec.parameters.width || output.readUInt32BE(20) !== spec.parameters.height)) fail('ADOPTION_CANVAS')
  if (decision.decision === 'adopt' && selected.some(row => assessSceneObservation(row!, policy).state !== 'eligible-for-human-adoption')) fail('ADOPTION_UNCERTAIN')
  return { mode: manifest.mode, decision, candidateOnly: true as const }
}
export function recordAdoption(root: string, requestId: string, value: unknown, policy: unknown, evidenceRef: string) {
  return locked(root, () => {
    const checked = checkAdoption(root, requestId, value, policy)
    append(root, { kind: 'adoption', requestId, decision: checked.decision, evidenceRef: label.parse(evidenceRef) })
    return checked // Never copies assets or switches runtime manifests. D4 remains a separate human decision.
  })
}
export function exportCandidate(root: string, requestId: string, destination: string) {
  const result = candidate(root, requestId)
  writeNew(dirname(resolve(destination)), relative(dirname(resolve(destination)), resolve(destination)), result.output)
  return { imageHash: result.imageHash }
}
