// Offline tool verification harness for AN02: exterior layers, sprite-sheet hair contour, and VP9 alpha WebM round-trip.
// Strictly synthetic inputs under test-results/world-goals/AN02/tools/; zero paid/external calls, zero packs/builtin writes.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const toolDir = join(root, 'test-results/world-goals/AN02/tools')
const inputDir = join(toolDir, 'inputs')
const pythonBin = process.env.LCA_TEST_PYTHON ?? process.env.PYTHON ?? 'python'
const scriptPath = join(root, 'art/tools/world_animation_tools.py')

await rm(toolDir, { recursive: true, force: true })
await mkdir(inputDir, { recursive: true })

const sha = (bytes) => createHash('sha256').update(bytes).digest('hex')
const fileRef = async (relPath) => {
  const bytes = await readFile(join(inputDir, relPath))
  return { path: relPath, sha256: sha(bytes), bytes: bytes.length }
}

// Generate deterministic synthetic RGBA test fixtures with PIL cleanly via python stdin script (no __pycache__).
execFileSync(pythonBin, ['-B', '-'], {
  input: `
from pathlib import Path
from PIL import Image, ImageDraw
import sys

out = Path(${JSON.stringify(inputDir)})

# 1. Exterior layer fixture (320x200) with protected region on right (x: 0.65..0.90)
base = Image.new("RGBA", (320, 200), (226, 214, 194, 255))
draw = ImageDraw.Draw(base)
draw.rectangle((24, 30, 140, 170), fill=(195, 210, 224, 255))
draw.rectangle((48, 50, 96, 110), fill=(160, 110, 80, 255))
draw.rectangle((210, 20, 288, 190), fill=(120, 95, 130, 255))
base.save(out / "base.png", "PNG")

clean = base.crop((24, 30, 140, 170))
clean_draw = ImageDraw.Draw(clean)
clean_draw.rectangle((24, 20, 72, 80), fill=(195, 210, 224, 255))
clean.save(out / "clean.png", "PNG")

sign_good = Image.new("RGBA", clean.size, (0, 0, 0, 0))
ImageDraw.Draw(sign_good).rectangle((24, 20, 72, 80), fill=(160, 110, 80, 255))
sign_good.save(out / "sign-good.png", "PNG")

# Full-canvas bad layer intruding into protected rect [208..288, 20..190]
sign_bad = Image.new("RGBA", (320, 200), (0, 0, 0, 0))
ImageDraw.Draw(sign_bad).rectangle((220, 40, 260, 90), fill=(220, 80, 80, 255))
sign_bad.save(out / "sign-bad.png", "PNG")

# 2. Sprite-sheet & VP9 alpha frames (128x128 RGBA with clear transparent background and moving opaque hair tip)
for idx in range(4):
    frame = Image.new("RGBA", (128, 128), (0, 0, 0, 0))
    d = ImageDraw.Draw(frame)
    # Fixed face/collar region (top/center): never drifts across frames
    d.rectangle((36, 18, 92, 54), fill=(242, 216, 196, 255))
    # Subtle hair strand tip below face moving 2px horizontally per cycle
    shift = [0, 3, 2, 0][idx]
    d.polygon([(40, 56), (88, 56), (82 + shift, 108), (44 + shift, 108)], fill=(66, 48, 56, 255))
    frame.save(out / f"hair-{idx}.png", "PNG")

bad_frame = Image.new("RGBA", (128, 128), (0, 0, 0, 0))
bd = ImageDraw.Draw(bad_frame)
bd.rectangle((36, 18, 92, 54), fill=(242, 216, 196, 255))
# Gross stray pixel far outside frame-0 silhouette band
bd.rectangle((4, 90, 20, 118), fill=(66, 48, 56, 255))
bad_frame.save(out / "hair-bad.png", "PNG")
`,
  encoding: 'utf8',
  windowsHide: true,
})

const protectedRegion = [{ id: 'taozi-body', reason: 'clothes', region: { x: 0.65, y: 0.1, width: 0.25, height: 0.85 } }]

// 1. Exterior layer positive + negative
const extGoodJob = {
  kind: 'verify-exterior-layers',
  baseScene: await fileRef('base.png'),
  cleanPlate: await fileRef('clean.png'),
  layerAsset: await fileRef('sign-good.png'),
  region: { x: 24 / 320, y: 30 / 200, width: 116 / 320, height: 140 / 200 },
  pivot: { x: 72 / 320, y: 50 / 200 },
  amplitudeDeg: 3,
  protectedRegions: protectedRegion,
}
await writeFile(join(inputDir, 'ext-good.json'), JSON.stringify(extGoodJob, null, 2))
const extOut = join(toolDir, 'out-exterior')
execFileSync(pythonBin, ['-B', scriptPath, inputDir, 'ext-good.json', extOut], { encoding: 'utf8', windowsHide: true })
const extReport = JSON.parse(await readFile(join(extOut, 'report.json'), 'utf8'))
assert.equal(extReport.protectedRegionIntrusionPixels, 0)
assert.equal(extReport.outsideRegionDiffPixels, 0)
assert.equal(extReport.candidateOnly, true)

const extBadJob = {
  ...extGoodJob,
  layerAsset: await fileRef('sign-bad.png'),
  region: { x: 0, y: 0, width: 1, height: 1 },
}
await writeFile(join(inputDir, 'ext-bad.json'), JSON.stringify(extBadJob, null, 2))
assert.throws(() => {
  execFileSync(pythonBin, ['-B', scriptPath, inputDir, 'ext-bad.json', join(toolDir, 'out-exterior-bad')], { stdio: 'pipe', windowsHide: true })
})

// 2. Sprite sheet positive + negative
const hairFrames = await Promise.all([0, 1, 2, 3].map((i) => fileRef(`hair-${i}.png`)))
const sheetGoodJob = {
  kind: 'compose-sprite-sheet',
  frames: hairFrames,
  columns: 2,
  rows: 2,
  frameDurationMs: 220,
  targetRegion: { x: 0.5, y: 0.1, width: 0.2, height: 0.25 },
  canvas: { width: 1536, height: 1024 },
  characterContourMask: 'hair-silhouette',
  allowedBandPx: 10,
  maxContourViolations: 0,
  maxProtectedMad: 1.5,
  protectedRegions: [{ id: 'face-ribbon', reason: 'face', region: { x: 0.56, y: 0.14, width: 0.08, height: 0.07 } }],
}
await writeFile(join(inputDir, 'sheet-good.json'), JSON.stringify(sheetGoodJob, null, 2))
const sheetOut = join(toolDir, 'out-sheet')
execFileSync(pythonBin, ['-B', scriptPath, inputDir, 'sheet-good.json', sheetOut], { encoding: 'utf8', windowsHide: true })
const sheetReport = JSON.parse(await readFile(join(sheetOut, 'report.json'), 'utf8'))
assert.equal(sheetReport.contourViolationPixels, 0)
assert.equal(sheetReport.seamMadFirstLast, 0)
assert.equal(sheetReport.outputs.length, 2)

const sheetBadJob = {
  ...sheetGoodJob,
  frames: [hairFrames[0], await fileRef('hair-bad.png')],
}
await writeFile(join(inputDir, 'sheet-bad.json'), JSON.stringify(sheetBadJob, null, 2))
assert.throws(() => {
  execFileSync(pythonBin, ['-B', scriptPath, inputDir, 'sheet-bad.json', join(toolDir, 'out-sheet-bad')], { stdio: 'pipe', windowsHide: true })
})

// 3. VP9 Alpha WebM encoding & decode round-trip check
const webmJob = {
  kind: 'encode-webm',
  frames: hairFrames,
  fps: 8,
  crf: 28,
  targetRegion: { x: 0.5, y: 0.1, width: 0.2, height: 0.25 },
}
await writeFile(join(inputDir, 'webm.json'), JSON.stringify(webmJob, null, 2))
const webmOut = join(toolDir, 'out-webm')
execFileSync(pythonBin, ['-B', scriptPath, inputDir, 'webm.json', webmOut], { encoding: 'utf8', windowsHide: true })
const webmReport = JSON.parse(await readFile(join(webmOut, 'report.json'), 'utf8'))
assert.equal(webmReport.vp9AlphaPreserved, true)
assert.equal(webmReport.audioStreams, 0)
assert.ok(webmReport.transparentMeanAlpha < 4.0)
assert.ok(webmReport.opaqueMeanAlpha > 230.0)
assert.equal(sha(await readFile(join(webmOut, 'clip.webm'))), webmReport.outputs[0].sha256)

const summary = {
  ok: true,
  realProvider: false,
  paidCalls: 0,
  exteriorVerified: extReport,
  spriteSheetVerified: sheetReport,
  webmAlphaVerified: webmReport,
}
await writeFile(join(toolDir, 'report.json'), JSON.stringify(summary, null, 2))
console.log(JSON.stringify({
  ok: true,
  vp9AlphaPreserved: webmReport.vp9AlphaPreserved,
  transparentMeanAlpha: webmReport.transparentMeanAlpha,
  opaqueMeanAlpha: webmReport.opaqueMeanAlpha,
  contourViolationPixels: sheetReport.contourViolationPixels,
  protectedRegionIntrusionPixels: extReport.protectedRegionIntrusionPixels,
}))
