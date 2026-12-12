/** Maintainer-only offline animation synthesis & validation workflow. Zero network, zero paid calls, zero runtime pack writes. */
import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { z } from 'zod'
import { sceneRectSchema } from '../../src/shared/world-scenes'
import {
  animationProtectedRegionSchema,
  validatePlaceAnimationManifest,
  type PlaceAnimationManifest,
} from '../../src/shared/world-animations'
import { digest, safePath } from './place-workflow-core'

const hash = z.string().regex(/^[a-f0-9]{64}$/)
const fileRefSchema = z.strictObject({
  path: z.string().min(1).max(240),
  sha256: hash,
  bytes: z.number().int().min(1).max(64 * 1024 * 1024),
})

export const verifyExteriorJobSchema = z.strictObject({
  kind: z.literal('verify-exterior-layers'),
  baseScene: fileRefSchema,
  cleanPlate: fileRefSchema,
  layerAsset: fileRefSchema,
  region: sceneRectSchema,
  pivot: z.strictObject({ x: z.number().min(0).max(1), y: z.number().min(0).max(1) }),
  amplitudeDeg: z.number().gt(0).max(12),
  protectedRegions: z.array(animationProtectedRegionSchema).max(32),
})

export const composeSpriteSheetJobSchema = z.strictObject({
  kind: z.literal('compose-sprite-sheet'),
  frames: z.array(fileRefSchema).min(2).max(32),
  columns: z.number().int().min(1).max(8),
  rows: z.number().int().min(1).max(8),
  frameDurationMs: z.number().int().min(80).max(2000),
  targetRegion: sceneRectSchema,
  canvas: z.strictObject({ width: z.number().int().min(1).max(8192), height: z.number().int().min(1).max(8192) }).optional(),
  characterContourMask: z.enum(['hair-silhouette', 'region-feather']),
  contourMask: fileRefSchema.optional(),
  allowedBandPx: z.number().int().min(0).max(64).optional(),
  maxContourViolations: z.number().int().min(0).max(1000).optional(),
  maxProtectedMad: z.number().min(0).max(255).optional(),
  protectedRegions: z.array(animationProtectedRegionSchema).max(32).optional(),
})

export const encodeWebmJobSchema = z.strictObject({
  kind: z.literal('encode-webm'),
  frames: z.array(fileRefSchema).min(2).max(64),
  fps: z.number().int().min(4).max(30),
  crf: z.number().int().min(10).max(40).optional(),
  targetRegion: sceneRectSchema,
  canvas: z.strictObject({ width: z.number().int().min(1).max(8192), height: z.number().int().min(1).max(8192) }).optional(),
  protectedRegions: z.array(animationProtectedRegionSchema).max(32).optional(),
})

export const worldAnimationToolJobSchema = z.discriminatedUnion('kind', [
  verifyExteriorJobSchema,
  composeSpriteSheetJobSchema,
  encodeWebmJobSchema,
])
export type WorldAnimationToolJob = z.infer<typeof worldAnimationToolJobSchema>

export const worldAnimationToolOutputSchema = z.strictObject({
  file: z.string().min(1).max(120),
  mime: z.enum(['image/png', 'video/webm']),
  sha256: hash,
  bytes: z.number().int().positive(),
  width: z.number().int().min(1).max(8192),
  height: z.number().int().min(1).max(8192),
})

export const worldAnimationToolReportSchema = z.strictObject({
  version: z.literal(1),
  kind: z.enum(['verify-exterior-layers', 'compose-sprite-sheet', 'encode-webm']),
  recipeHash: hash,
  candidateOnly: z.literal(true),
  identityOrOrientationVerified: z.literal(false),
  outputs: z.array(worldAnimationToolOutputSchema).min(1),
}).passthrough()

/** Build a verified file reference inside `inputRoot` without trusting external paths or symlinks. */
export function buildToolFileRef(inputRoot: string, relativePath: string) {
  const fullPath = safePath(inputRoot, relativePath)
  const stat = lstatSync(fullPath)
  if (!stat.isFile()) throw new Error(`WORLD_ANIMATION_FILE_REQUIRED:${relativePath}`)
  const bytes = readFileSync(fullPath)
  return {
    path: relativePath,
    sha256: digest(bytes),
    bytes: bytes.length,
  }
}

/** Resolve Python 3 binary cleanly from env or PATH. */
export function resolvePythonBinary(): string {
  return process.env.LCA_TEST_PYTHON ?? process.env.PYTHON ?? 'python'
}

/**
 * Validate `job`, write `job.json` inside `inputRoot`, execute `art/tools/world_animation_tools.py`
 * into a fresh `outputDir`, and verify the returned report & output SHA-256 digests.
 */
export function runWorldAnimationTool(options: {
  inputRoot: string
  jobRelativePath: string
  outputDir: string
  job: WorldAnimationToolJob
  scriptPath?: string
  pythonBin?: string
}) {
  const validatedJob = worldAnimationToolJobSchema.parse(options.job)
  const jobFile = safePath(options.inputRoot, options.jobRelativePath)
  writeFileSync(jobFile, JSON.stringify(validatedJob, null, 2))
  const outDir = resolve(options.outputDir)
  if (existsSync(outDir)) throw new Error(`WORLD_ANIMATION_OUTPUT_EXISTS:${outDir}`)

  const scriptPath = resolve(options.scriptPath ?? resolve(import.meta.dirname, 'world_animation_tools.py'))
  execFileSync(
    options.pythonBin ?? resolvePythonBinary(),
    ['-B', scriptPath, resolve(options.inputRoot), options.jobRelativePath, outDir],
    { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
  )

  const reportRaw = JSON.parse(readFileSync(safePath(outDir, 'report.json'), 'utf8')) as unknown
  const report = worldAnimationToolReportSchema.parse(reportRaw)
  for (const output of report.outputs) {
    const outFile = safePath(outDir, output.file)
    const bytes = readFileSync(outFile)
    if (digest(bytes) !== output.sha256 || bytes.length !== output.bytes) {
      throw new Error(`WORLD_ANIMATION_OUTPUT_HASH_MISMATCH:${output.file}`)
    }
  }
  return report
}

/**
 * Validate a candidate `PlaceAnimationManifest` before staging/review (never writes into `packs/builtin/*`).
 */
export function validateCandidateAnimationManifest(
  raw: unknown,
  options?: Parameters<typeof validatePlaceAnimationManifest>[1],
): PlaceAnimationManifest {
  return validatePlaceAnimationManifest(raw, options)
}
