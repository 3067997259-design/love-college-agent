import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { z } from 'zod'
import { productionLayoutSchema } from './place-blueprint'
import { auditPlacePrompt, auditProductionManifest, compilePlacePrompt } from './place-prompt-spec'
import { batchStatus, beginRequest, canonical, checkAdoption, digest, exportCandidate, finishRequest, haltBatch, initializeBatch, productionManifestSchema, recordAdoption, recordDerived, recordHumanReview, safePath, type ProviderResult } from './place-workflow-core'

const readJson = (path: string) => JSON.parse(readFileSync(path, 'utf8')) as unknown
const file = z.strictObject({ path: z.string().min(1).max(240), sha256: z.string().regex(/^[a-f0-9]{64}$/), bytes: z.number().int().positive().max(64 * 1024 * 1024) })
const rectPx = z.tuple([z.number().int().min(0), z.number().int().min(0), z.number().int().min(1), z.number().int().min(1)])
const job = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('compose'), layout: file, base: file, edited: file, mask: file, slotId: z.string().min(1),
    featherPx: z.number().int().min(0).max(48).optional(),
    alignment: z.strictObject({ method: z.literal('explicit'), scale: z.number().finite().min(.9).max(1.1), dx: z.number().finite().min(-64).max(64), dy: z.number().finite().min(-64).max(64) }) }),
  z.strictObject({ kind: z.literal('preflight-mask'), layout: file, base: file, mask: file, slotId: z.string().min(1),
    forbiddenRectsPx: z.array(rectPx).max(32).optional(),
    minProtectedMarginPx: z.number().finite().min(0).max(512).optional() }),
  z.strictObject({ kind: z.literal('review-pack'), layout: file, title: z.string().min(1).max(120),
    columns: z.number().int().min(1).max(4).optional(), panelWidth: z.number().int().min(240).max(720).optional(),
    panels: z.array(z.strictObject({ label: z.string().min(1).max(80), image: file, cropPx: rectPx.optional(), checkerboard: z.boolean().optional(), note: z.string().max(120).optional() })).min(1).max(24) }),
  z.strictObject({ kind: z.literal('preview'), layout: file, daypart: z.enum(['day', 'evening', 'night']), image: file }),
  z.strictObject({ kind: z.literal('normalize-icon'), layout: file, image: file, width: z.number().int().min(1).max(8192), height: z.number().int().min(1).max(8192), paddingFraction: z.number().finite().min(0).max(.25) }),
  z.strictObject({ kind: z.literal('previews'), layout: file, dayparts: z.strictObject({ day: file, evening: file, night: file }) }),
])
export async function main(args: string[], repo: string) {
  const [command, ...values] = args
  const required = (index: number) => { if (!values[index]) throw new Error('Missing argument; use help'); return values[index] }
  let result: unknown
  switch (command) {
    case 'hash-manifest': result = { manifestHash: digest(canonical(productionManifestSchema.parse(readJson(required(0))))) }; break
    case 'init': result = initializeBatch(resolve(required(0)), resolve(required(1)), readJson(required(2)), required(3) === 'null' ? null : readJson(required(3))); break
    case 'status': result = batchStatus(resolve(required(0))); break
    case 'halt': result = haltBatch(resolve(required(0)), z.enum(['visual-review', 'operator-stop']).parse(required(1)), required(2)); break
    case 'begin': {
      const issued = beginRequest(resolve(required(0)), required(1))
      // No prompt or image bytes in terminal logs. Tool adapters may consume runSingle in-process.
      result = { ticket: issued.ticket, requestId: issued.spec.id, inputs: issued.inputs.map(({ role, sha256, bytes }) => ({ role, sha256, bytes })) }; break
    }
    case 'finish': {
      const envelope = readJson(required(3)) as Omit<ProviderResult, 'output'> & { outputPath?: string; canvasNormalization?: 'contain-transparent-icon' }
      const payload = envelope.state === 'succeeded' ? { state: 'succeeded' as const, receipt: envelope.receipt!, canvasNormalization: envelope.canvasNormalization, output: readFileSync(safePath(resolve(required(4)), envelope.outputPath!)) } : envelope as ProviderResult
      finishRequest(resolve(required(0)), required(1), required(2), payload); result = batchStatus(resolve(required(0))); break
    }
    case 'human-review': recordHumanReview(resolve(required(0)), required(1), readJson(required(2)), required(3)); result = { recorded: true, adopted: false }; break
    case 'check-adoption': result = checkAdoption(resolve(required(0)), required(1), readJson(required(2)), readJson(required(3))); break
    case 'record-adoption': result = recordAdoption(resolve(required(0)), required(1), readJson(required(2)), readJson(required(3)), required(4)); break
    case 'export': result = exportCandidate(resolve(required(0)), required(1), resolve(required(2))); break
    case 'compile-prompt': {
      const compiled = compilePlacePrompt(readJson(resolve(required(0))))
      const target = resolve(required(1))
      const outPath = safePath(dirname(target), relative(dirname(target), target))
      const bytes = Buffer.from(compiled.prompt + '\n', 'utf8')
      writeFileSync(outPath, bytes, { flag: 'wx' })
      result = { compiled: true, sha256: digest(bytes), bytes: bytes.length, derivedPolicyHint: compiled.derivedPolicyHint ?? null }; break
    }
    case 'audit-prompt': {
      const mode = z.enum(['character-board', 'detail-edit', 'icon']).parse(values[1] ?? 'character-board')
      const report = auditPlacePrompt(readFileSync(resolve(required(0)), 'utf8'), {
        depictsCharacter: mode === 'character-board',
        kind: mode === 'character-board' ? 'board' : mode,
      })
      if (!report.ok) process.exitCode = 1
      result = report; break
    }
    case 'audit-manifest': {
      const report = auditProductionManifest(productionManifestSchema.parse(readJson(resolve(required(1)))), resolve(required(0)))
      if (!report.ok) process.exitCode = 1
      result = report; break
    }
    case 'pixels': {
      const root = resolve(required(0)), specification = job.parse(readJson(safePath(root, required(1))))
      const layoutBytes = readFileSync(safePath(root, specification.layout.path))
      if (digest(layoutBytes) !== specification.layout.sha256 || layoutBytes.length !== specification.layout.bytes) throw new Error('Layout hash mismatch')
      productionLayoutSchema.parse(JSON.parse(layoutBytes.toString('utf8')))
      const python = process.env.LCA_ART_PYTHON
      if (!python) throw new Error('Set LCA_ART_PYTHON to a Python with Pillow and NumPy')
      const child = spawnSync(python, ['-B', join(repo, 'art/tools/place_pixels.py'), root, required(1), resolve(required(2))], { stdio: 'inherit', windowsHide: true, timeout: 60000 })
      if (child.error || child.status !== 0) throw new Error('Pixel job failed; preserve its directory')
      if (values[3] || values[4]) {
        if (specification.kind !== 'compose' && specification.kind !== 'normalize-icon') throw new Error('Only composites and normalized icons can be archived as derived candidates')
        recordDerived(resolve(required(3)), required(4), readFileSync(safePath(root, required(1))), readFileSync(safePath(resolve(required(2)), 'report.json')), readFileSync(safePath(resolve(required(2)), specification.kind === 'compose' ? 'composite.png' : 'normalized.png')))
      }
      result = { completed: true, candidateOnly: true }; break
    }
    default: result = { usage: [
      'hash-manifest MANIFEST.json', 'init EXISTING_PARENT INPUT_ROOT MANIFEST.json APPROVAL.json|null', 'status BATCH_DIR', 'halt BATCH_DIR visual-review|operator-stop EVIDENCE_REF',
      'begin BATCH_DIR REQUEST_ID', 'finish BATCH_DIR REQUEST_ID TICKET RESULT.json OUTPUT_ROOT',
      'human-review BATCH_DIR REQUEST_ID OBSERVATION.json HUMAN_EVIDENCE_REF',
      'check-adoption BATCH_DIR REQUEST_ID DECISION.json POLICY.json', 'record-adoption BATCH_DIR REQUEST_ID DECISION.json POLICY.json D4_EVIDENCE_REF',
      'export BATCH_DIR REQUEST_ID NEW.png',
      'compile-prompt SPEC.json NEW_PROMPT.txt', 'audit-prompt PROMPT.txt [character-board|detail-edit|icon]', 'audit-manifest INPUT_ROOT MANIFEST.json',
      'pixels INPUT_ROOT JOB.json NEW_OUTPUT_DIR [BATCH_DIR REQUEST_ID]',
      'Pixel JOB kinds: compose (optional featherPx 0..48), preflight-mask (pre-API mask/protected/forbidden gate), review-pack (accessible contact sheet), normalize-icon (contain with transparent padding), preview (one existing daypart), previews (all three dayparts)',
    ], externalCalls: false }
  }
  console.log(JSON.stringify(result, null, 2))
}
