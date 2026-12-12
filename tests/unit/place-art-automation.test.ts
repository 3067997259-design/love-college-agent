// Offline deterministic tests for openai-batch-runner.mjs and openai-vlm-critic.mjs (zero external API calls).
import { createServer } from 'node:http'
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { deflateSync } from 'node:zlib'
import { afterEach, describe, expect, it } from 'vitest'
import { canonical, digest, initializeBatch, type ProductionManifest } from '../../art/tools/place-workflow-core'

const repoRoot = resolve(__dirname, '../..')
const batchRunnerScript = join(repoRoot, 'art/tools/openai-batch-runner.mjs')
const vlmCriticScript = join(repoRoot, 'art/tools/openai-vlm-critic.mjs')

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = (c & 1) !== 0 ? (0xedb88320 ^ (c >>> 1)) >>> 0 : c >>> 1
    table[n] = c
  }
  return table
})()
const crc32 = (buf: Buffer) => {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}
const pngChunk = (type: string, data: Buffer) => {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length, 0)
  const typeBytes = Buffer.from(type, 'ascii')
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(Buffer.concat([typeBytes, data])), 0)
  return Buffer.concat([len, typeBytes, data, crc])
}
function encodeRgbaPng(width: number, height: number, pixelFn: (x: number, y: number) => [number, number, number, number]): Buffer {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  const stride = 1 + width * 4
  const raw = Buffer.alloc(stride * height)
  for (let y = 0; y < height; y++) {
    raw[y * stride] = 0
    for (let x = 0; x < width; x++) {
      const [r, g, b, a] = pixelFn(x, y)
      const o = y * stride + 1 + x * 4
      raw[o] = r
      raw[o + 1] = g
      raw[o + 2] = b
      raw[o + 3] = a
    }
  }
  return Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', deflateSync(raw)), pngChunk('IEND', Buffer.alloc(0))])
}

const tempRoots: string[] = []
afterEach(() => {
  while (tempRoots.length) {
    const dir = tempRoots.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

function buildFixtureBatch(mode: 'fixture' | 'production' = 'fixture', kind: 'detail' | 'icon' = 'detail') {
  const root = mkdtempSync(join(tmpdir(), 'lca-art-auto-'))
  tempRoots.push(root)
  const inputs = join(root, 'inputs')
  mkdirSync(inputs, { recursive: true })

  const put = (path: string, data: string | Buffer) => {
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8')
    writeFileSync(join(inputs, path), buf)
    return {
      path,
      sha256: createHash('sha256').update(buf).digest('hex'),
      bytes: buf.length,
      origin: 'local-unit-fixture',
      license: 'test-only',
      permissionRef: 'WB10-R5-offline',
    }
  }

  const basePng = encodeRgbaPng(160, 100, (x, y) => [180 + (x % 30), 160 + (y % 20), 130, 255])
  const editedPng = encodeRgbaPng(160, 100, (x, y) =>
    x >= 20 && x < 44 && y >= 60 && y < 80 ? [220, 110, 60, 255] : [188 + (x % 30), 160 + (y % 20), 130, 255],
  )
  const maskPng = encodeRgbaPng(160, 100, (x, y) =>
    x >= 20 && x < 44 && y >= 60 && y < 80 ? [255, 255, 255, 255] : [0, 0, 0, 255],
  )
  const iconPng = encodeRgbaPng(80, 60, (x, y) =>
    x >= 12 && x < 68 && y >= 10 && y < 50 ? [210, 165, 115, 255] : [0, 0, 0, 0],
  )

  const baseRef = put('base.png', basePng)
  const maskRef = put('mask.png', maskPng)
  writeFileSync(join(root, 'fixture-edited.png'), editedPng)
  writeFileSync(join(root, 'fixture-icon.png'), iconPng)

  const location = {
    worldId: 'local' as const,
    placeId: 'lca.place.cafe',
    packId: 'lca.place.cafe',
    packVersion: '1.2.0',
    layoutId: 'fixture-main',
    layoutVersion: '1.0.0',
  }
  const full = { x: 0, y: 0, width: 1, height: 1 }
  const person = { x: 0.5, y: 0.1, width: 0.25, height: 0.8 }
  const slotRect = { x: 0.1, y: 0.55, width: 0.2, height: 0.3 }
  const depictsCharacter = kind === 'detail'
  const layoutRef = put('layout.json', canonical({
    schemaVersion: 1,
    location,
    canvas: { width: 160, height: 100 },
    camera: { id: 'main', frame: 'medium-wide', angle: 'front', elevation: 'eye-level' },
    anchors: [
      { id: 'taozi', role: 'character', region: person },
      { id: 'slot-a', role: 'detail', region: slotRect },
    ],
    protectedRegions: [{ id: 'taozi-body', region: person, reason: 'clothes' }],
    layers: [{ id: 'base', order: 0, occludes: [] }],
    views: [
      { id: 'book', crop: full, width: 160, height: 200, fit: 'contain', safeAnchorIds: ['taozi', 'slot-a'] },
      { id: 'mini', crop: full, width: 100, height: 100, fit: 'contain', safeAnchorIds: ['taozi', 'slot-a'] },
      { id: 'history', crop: full, width: 160, height: 100, fit: 'contain', safeAnchorIds: ['taozi', 'slot-a'] },
    ],
    backgrounds: [
      { id: 'day', daypart: 'day', asset: { kind: 'builtin', id: 'f-day', sha256: baseRef.sha256 }, lighting: 'ambient', depictsCharacter },
      { id: 'evening', daypart: 'evening', asset: { kind: 'builtin', id: 'f-eve', sha256: baseRef.sha256 }, lighting: 'ambient', depictsCharacter },
      { id: 'night', daypart: 'night', asset: { kind: 'builtin', id: 'f-night', sha256: baseRef.sha256 }, lighting: 'baked-night', depictsCharacter },
    ],
    detailSlots: [{
      id: 'vase',
      anchorId: 'slot-a',
      region: slotRect,
      layerId: 'base',
      variants: [{ id: 'vase-v1', detailTemplateId: 'lca.place.cafe.detail.1', asset: { kind: 'builtin', id: 'f-vase', sha256: baseRef.sha256 } }],
    }],
  }))

  const detailBriefRef = put('brief-detail.json', canonical({
    schemaVersion: 1,
    kind: 'place-board',
    location,
    layoutHash: layoutRef.sha256,
    promptVersion: '1.0.0',
    backgroundId: 'day',
    daypart: 'day',
    worldEffect: 'none',
    variants: [{ slotId: 'vase', variantId: 'vase-v1' }],
  }))
  const iconBriefRef = put('brief-icon.json', canonical({
    schemaVersion: 1,
    kind: 'place-board',
    location,
    layoutHash: layoutRef.sha256,
    promptVersion: '1.0.0',
    backgroundId: 'day',
    daypart: 'day',
    worldEffect: 'none',
    variants: [],
  }))
  const promptRef = put('prompt.txt', 'Offline deterministic fixture prompt.')

  const requests: ProductionManifest['requests'] = kind === 'detail'
    ? [
        {
          id: 'detail-edit-1',
          kind: 'image',
          provider: 'openai-images',
          requestedModel: 'gpt-image-2.6-sunburst',
          prompt: promptRef,
          brief: detailBriefRef,
          reviewPolicy: { version: '1.0.0', depictsCharacter: true, expectedRibbonScreenSide: 'right', expectedFacing: 'front', bookRequired: false },
          inputs: [
            { role: 'edit-target', source: { kind: 'file', file: baseRef } },
            { role: 'mask', source: { kind: 'file', file: maskRef } },
          ],
          reserveMicros: 80_000,
          parameters: { width: 160, height: 100, format: 'png', quality: 'high', transparent: false },
        },
        {
          id: 'detail-edit-2',
          kind: 'image',
          provider: 'openai-images',
          requestedModel: 'gpt-image-2.6-sunburst',
          prompt: promptRef,
          brief: detailBriefRef,
          reviewPolicy: { version: '1.0.0', depictsCharacter: true, expectedRibbonScreenSide: 'right', expectedFacing: 'front', bookRequired: false },
          inputs: [
            { role: 'edit-target', source: { kind: 'file', file: baseRef } },
            { role: 'mask', source: { kind: 'file', file: maskRef } },
          ],
          reserveMicros: 80_000,
          parameters: { width: 160, height: 100, format: 'png', quality: 'high', transparent: false },
        },
      ]
    : [
        {
          id: 'icon-1',
          kind: 'image',
          provider: 'openai-images',
          requestedModel: 'gpt-image-2.6-sunburst',
          prompt: promptRef,
          brief: iconBriefRef,
          reviewPolicy: { version: '1.0.0', depictsCharacter: false, expectedRibbonScreenSide: 'not-visible', expectedFacing: 'front', bookRequired: false },
          inputs: [{ role: 'scene', source: { kind: 'file', file: baseRef } }],
          reserveMicros: 80_000,
          parameters: { width: 80, height: 80, format: 'png', quality: 'high', transparent: true },
        },
      ]

  const manifest: ProductionManifest = {
    version: 1,
    id: `auto-runner-${kind}`,
    mode,
    layout: layoutRef,
    currency: 'USD',
    maxCalls: 2,
    maxCostMicros: 200_000,
    failureCounts: true,
    unknownCounts: true,
    stopOnFailure: true,
    retry: 'never',
    requests,
  }

  const approval = { manifestHash: digest(canonical(manifest)), reference: 'WB10-R5-unit-fixture', reviewerAlias: 'fixture', atMs: 1 }
  const { root: batchDir } = initializeBatch(root, inputs, manifest, approval)

  // Local stub adapter for fixture-mode testing (0 external network calls).
  const adapterPath = join(root, 'stub-adapter.mjs')
  writeFileSync(adapterPath, `
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const [, requestId, , outRoot] = process.argv.slice(2)
mkdirSync(join(outRoot, 'raw'), { recursive: true })
if (process.env.STUB_FAIL_ID === requestId) {
  writeFileSync(join(outRoot, 'raw', requestId + '-result.json'), JSON.stringify({ state: 'failed', reason: 'provider-failed', receipt: null }))
  process.exit(1)
}
const src = requestId === 'icon-1' ? ${JSON.stringify(join(root, 'fixture-icon.png'))} : ${JSON.stringify(join(root, 'fixture-edited.png'))}
copyFileSync(src, join(outRoot, 'raw', requestId + '.png'))
writeFileSync(join(outRoot, 'raw', requestId + '-result.json'), JSON.stringify({
  state: 'succeeded',
  outputPath: 'raw/' + requestId + '.png',
  ...(requestId === 'icon-1' ? { canvasNormalization: 'contain-transparent-icon' } : {}),
  receipt: { reportedModel: 'stub-fixture', providerRequestId: 'req-' + requestId, usage: { inputTokens: 100, outputTokens: 200, costMicros: 12000 }, evidenceRef: 'fixture-stub' },
}))
`)
  return { root, batchDir, adapterPath, basePath: join(inputs, 'base.png'), iconPath: join(root, 'fixture-icon.png') }
}

const hasArtPython = Boolean(process.env.LCA_ART_PYTHON)

describe('WB10-R5 automated batch runner & VLM pre-screen critic (offline)', () => {
  it('refuses --adapter on production manifests and validates --dry-run without issuing calls', () => {
    const prod = buildFixtureBatch('production')
    const outProd = join(prod.root, 'out-prod')
    const badRes = spawnSync(process.execPath, [batchRunnerScript, prod.batchDir, outProd, `--adapter=${prod.adapterPath}`], {
      encoding: 'utf8',
      windowsHide: true,
    })
    expect(badRes.status).not.toBe(0)
    expect(badRes.stderr).toContain('--adapter is only allowed when manifest.mode === "fixture"')

    const fix = buildFixtureBatch('fixture')
    const outDry = join(fix.root, 'out-dry')
    const dryRes = spawnSync(process.execPath, [batchRunnerScript, fix.batchDir, outDry, '--dry-run', ...(hasArtPython ? [] : ['--skip-preflight'])], {
      encoding: 'utf8',
      windowsHide: true,
    })
    expect(dryRes.status).toBe(0)
    const summary = JSON.parse(readFileSync(join(outDry, 'batch-run-summary.json'), 'utf8'))
    expect(summary.dryRun).toBe(true)
    expect(summary.plannedCount).toBe(2)
    expect(summary.executedCount).toBe(0)
    expect(existsSync(join(fix.batchDir, 'journal.jsonl'))).toBe(false)
  })

  it.runIf(hasArtPython)('aborts BEFORE begin when preflight-mask hits forbiddenRectsPx (zero calls spent)', () => {
    const fix = buildFixtureBatch('fixture')
    const planPath = join(fix.root, 'plan-bad.json')
    writeFileSync(planPath, JSON.stringify({
      requests: { 'detail-edit-1': { slotId: 'vase', forbiddenRectsPx: [[22, 62, 34, 72]] } },
    }))
    const outDir = join(fix.root, 'out-abort')
    const res = spawnSync(process.execPath, [batchRunnerScript, fix.batchDir, outDir, `--plan=${planPath}`, `--adapter=${fix.adapterPath}`], {
      encoding: 'utf8',
      windowsHide: true,
    })
    expect(res.status).toBe(1)
    const summary = JSON.parse(readFileSync(join(outDir, 'batch-run-summary.json'), 'utf8'))
    expect(summary.executedCount).toBe(0)
    expect(summary.requests[0]).toMatchObject({ id: 'detail-edit-1', state: 'aborted-before-begin', reason: 'preflight-mask-failed' })
    expect(existsSync(join(fix.batchDir, 'journal.jsonl'))).toBe(false)
  })

  it.runIf(hasArtPython)('runs serial DAG with preflight, auto-compose (featherPx), auto-normalize-icon, review-pack, and halts on failure', () => {
    const fix = buildFixtureBatch('fixture', 'detail')
    const planPath = join(fix.root, 'plan-ok.json')
    writeFileSync(planPath, JSON.stringify({
      requests: {
        'detail-edit-1': { slotId: 'vase', featherPx: 4, minProtectedMarginPx: 16 },
        'detail-edit-2': { slotId: 'vase', featherPx: 0, minProtectedMarginPx: 16 },
      },
    }))
    const outDir = join(fix.root, 'out-run')
    const res = spawnSync(process.execPath, [batchRunnerScript, fix.batchDir, outDir, `--plan=${planPath}`, `--adapter=${fix.adapterPath}`], {
      encoding: 'utf8',
      windowsHide: true,
    })
    expect(res.status).toBe(0)
    const summary = JSON.parse(readFileSync(join(outDir, 'batch-run-summary.json'), 'utf8'))
    expect(summary.executedCount).toBe(2)
    expect(summary.succeededCount).toBe(2)
    expect(summary.totalBilledMicros).toBe(24_000)
    expect(summary.requests[0].derived).toMatchObject({ kind: 'compose', outsideChangedPixels: 0, featherPx: 4 })
    expect(summary.requests[1].derived).toMatchObject({ kind: 'compose', outsideChangedPixels: 0, featherPx: 0 })
    expect(summary.reviewPackPath && existsSync(summary.reviewPackPath)).toBe(true)

    const journalKinds = readFileSync(join(fix.batchDir, 'journal.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map(l => JSON.parse(l).data.kind)
    expect(journalKinds.filter(k => k === 'derived')).toHaveLength(2)

    // Verify transparent icon batch auto-normalizes and archives derived candidate.
    const iconFix = buildFixtureBatch('fixture', 'icon')
    const iconPlan = join(iconFix.root, 'plan-icon.json')
    writeFileSync(iconPlan, JSON.stringify({ requests: { 'icon-1': { iconPaddingFraction: 0.1 } } }))
    const iconOut = join(iconFix.root, 'out-icon')
    const iconRes = spawnSync(process.execPath, [batchRunnerScript, iconFix.batchDir, iconOut, `--plan=${iconPlan}`, `--adapter=${iconFix.adapterPath}`], {
      encoding: 'utf8',
      windowsHide: true,
    })
    expect(iconRes.status).toBe(0)
    const iconSummary = JSON.parse(readFileSync(join(iconOut, 'batch-run-summary.json'), 'utf8'))
    expect(iconSummary.requests[0].derived).toMatchObject({ kind: 'normalize-icon' })
    expect(iconSummary.reviewPackPath && existsSync(iconSummary.reviewPackPath)).toBe(true)

    // Verify halt-on-failure stops immediately after request 1 without issuing request 2.
    const failFix = buildFixtureBatch('fixture', 'detail')
    const outFail = join(failFix.root, 'out-fail')
    const failRes = spawnSync(process.execPath, [batchRunnerScript, failFix.batchDir, outFail, `--adapter=${failFix.adapterPath}`], {
      encoding: 'utf8',
      windowsHide: true,
      env: { ...process.env, STUB_FAIL_ID: 'detail-edit-1' },
    })
    expect(failRes.status).toBe(1)
    const failSummary = JSON.parse(readFileSync(join(outFail, 'batch-run-summary.json'), 'utf8'))
    expect(failSummary.halted).toBe(true)
    expect(failSummary.executedCount).toBe(1)
    expect(failSummary.succeededCount).toBe(0)
  }, 30_000)

  it('validates openai-vlm-critic --dry-run, rejects non-local custom endpoints, and parses strict JSON from a local mock server', async () => {
    const fix = buildFixtureBatch('fixture')
    const dryOut = join(fix.root, 'critic-dry.json')
    const dryRes = spawnSync(process.execPath, [vlmCriticScript, 'transparent-icon', dryOut, `--candidate=${fix.iconPath}`, '--dry-run'], {
      encoding: 'utf8',
      windowsHide: true,
    })
    expect(dryRes.status).toBe(0)
    const dryJson = JSON.parse(readFileSync(dryOut, 'utf8'))
    expect(dryJson).toMatchObject({ advisoryOnly: true, replacesHumanAdoption: false, candidateOnly: true, dryRun: true })
    expect(dryJson.candidate.sha256).toMatch(/^[a-f0-9]{64}$/)

    // Custom remote endpoint must be refused even with --allow-local-endpoint.
    const badEndpoint = spawnSync(process.execPath, [
      vlmCriticScript, 'character-board', join(fix.root, 'bad.json'),
      `--candidate=${fix.basePath}`, '--endpoint=https://evil.example/v1/chat/completions', '--allow-local-endpoint',
    ], { encoding: 'utf8', windowsHide: true })
    expect(badEndpoint.status).not.toBe(0)

    // Local mock HTTP server test.
    let receivedSchemaName = ''
    let receivedImageCount = 0
    const server = createServer((req, res) => {
      let raw = ''
      req.on('data', chunk => { raw += chunk })
      req.on('end', () => {
        const body = JSON.parse(raw)
        receivedSchemaName = body.response_format?.json_schema?.name ?? ''
        const userParts = body.messages?.[1]?.content ?? []
        receivedImageCount = userParts.filter((p: { type?: string }) => p.type === 'image_url').length
        res.writeHead(200, { 'Content-Type': 'application/json', 'x-request-id': 'mock-req-123' })
        res.end(JSON.stringify({
          model: 'gpt-5.4-mock',
          usage: { prompt_tokens: 1200, completion_tokens: 180 },
          choices: [{
            message: {
              content: JSON.stringify({
                severity: 'red-flag',
                visiblePeople: 1,
                ribbonScreenSide: 'right',
                ribbonShape: 'thin-straight-tails',
                faceProportionFidelity: 'matches-anchor',
                legAndFootNaturalness: 'anatomical-defect',
                handsAnatomy: 'coherent',
                perspectiveAndContact: 'minor-float-or-tilt',
                unwantedPropsOrText: 'absent',
                styleConsistency: 'consistent-watercolor',
                redFlags: ['Unnatural inverted-V leg split with hovering heel'],
                warnings: [],
                conciseSummary: 'Legs/feet posture shows anatomical split defect.',
              }),
            },
          }],
        }))
      })
    })
    await new Promise<void>(resolveListen => server.listen(0, '127.0.0.1', resolveListen))
    const addr = server.address()
    const port = typeof addr === 'object' && addr ? addr.port : 0
    try {
      const mockOut = join(fix.root, 'critic-mock.json')
      const mockRes = await new Promise<{ status: number | null; stdout: string; stderr: string }>((resolveRun, rejectRun) => {
        const child = spawn(process.execPath, [
          vlmCriticScript,
          'character-board',
          mockOut,
          `--candidate=${fix.basePath}`,
          `--reference=identity=${fix.basePath}`,
          '--expected-ribbon=right',
          `--endpoint=http://127.0.0.1:${port}/v1/chat/completions`,
          '--allow-local-endpoint',
        ], { windowsHide: true })
        let stdout = ''
        let stderr = ''
        child.stdout.on('data', d => { stdout += String(d) })
        child.stderr.on('data', d => { stderr += String(d) })
        child.once('error', rejectRun)
        child.once('exit', code => resolveRun({ status: code, stdout, stderr }))
      })
      expect(mockRes.status).toBe(0)
      expect(receivedSchemaName).toBe('character_board_advisory_critique')
      expect(receivedImageCount).toBe(2)
      const parsed = JSON.parse(readFileSync(mockOut, 'utf8'))
      expect(parsed.advisoryOnly).toBe(true)
      expect(parsed.replacesHumanAdoption).toBe(false)
      expect(parsed.critique.severity).toBe('red-flag')
      expect(parsed.usage).toMatchObject({ reportedModel: 'gpt-5.4-mock', requestId: 'mock-req-123', inputTokens: 1200, outputTokens: 180 })
      expect(parsed.usage.estimatedCostMicros).toBeGreaterThan(0)
    } finally {
      server.close()
    }
  })

  it.runIf(hasArtPython)('auto-routes currency="tool-quota" / provider="builtin-image-gen" to codex-place-single with comma-free -i staging and costMicros=null', () => {
    const root = mkdtempSync(join(tmpdir(), 'lca-codex-quota-'))
    tempRoots.push(root)
    const inputs = join(root, 'inputs')
    const fakeCodexHome = join(root, 'codex-home')
    mkdirSync(inputs, { recursive: true })
    mkdirSync(fakeCodexHome, { recursive: true })

    const put = (path: string, data: string | Buffer) => {
      const buf = Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8')
      writeFileSync(join(inputs, path), buf)
      return {
        path,
        sha256: createHash('sha256').update(buf).digest('hex'),
        bytes: buf.length,
        origin: 'local-unit-fixture',
        license: 'test-only',
        permissionRef: 'WB10-codex-tool-quota-offline',
      }
    }

    const basePng = encodeRgbaPng(160, 100, (x, y) => [175 + (x % 25), 165 + (y % 20), 140, 255])
    const editedPng = encodeRgbaPng(160, 100, (x, y) =>
      x >= 20 && x < 44 && y >= 60 && y < 80 ? [230, 140, 80, 255] : [182 + (x % 25), 165 + (y % 20), 140, 255],
    )
    const maskPng = encodeRgbaPng(160, 100, (x, y) =>
      x >= 20 && x < 44 && y >= 60 && y < 80 ? [255, 255, 255, 255] : [0, 0, 0, 255],
    )
    const baseRef = put('base.png', basePng)
    const maskRef = put('mask.png', maskPng)
    writeFileSync(join(root, 'mock-codex-out.png'), editedPng)

    const location = {
      worldId: 'local' as const,
      placeId: 'lca.place.cafe',
      packId: 'lca.place.cafe',
      packVersion: '1.2.0',
      layoutId: 'fixture-codex',
      layoutVersion: '1.0.0',
    }
    const full = { x: 0, y: 0, width: 1, height: 1 }
    const person = { x: 0.5, y: 0.1, width: 0.25, height: 0.8 }
    const slotRect = { x: 0.1, y: 0.55, width: 0.2, height: 0.3 }
    const layoutRef = put('layout.json', canonical({
      schemaVersion: 1,
      location,
      canvas: { width: 160, height: 100 },
      camera: { id: 'main', frame: 'medium-wide', angle: 'front', elevation: 'eye-level' },
      anchors: [
        { id: 'taozi', role: 'character', region: person },
        { id: 'slot-a', role: 'detail', region: slotRect },
      ],
      protectedRegions: [{ id: 'taozi-body', region: person, reason: 'clothes' }],
      layers: [{ id: 'base', order: 0, occludes: [] }],
      views: [
        { id: 'book', crop: full, width: 160, height: 200, fit: 'contain', safeAnchorIds: ['taozi', 'slot-a'] },
        { id: 'mini', crop: full, width: 100, height: 100, fit: 'contain', safeAnchorIds: ['taozi', 'slot-a'] },
        { id: 'history', crop: full, width: 160, height: 100, fit: 'contain', safeAnchorIds: ['taozi', 'slot-a'] },
      ],
      backgrounds: [
        { id: 'day', daypart: 'day', asset: { kind: 'builtin', id: 'f-day', sha256: baseRef.sha256 }, lighting: 'ambient', depictsCharacter: true },
        { id: 'evening', daypart: 'evening', asset: { kind: 'builtin', id: 'f-eve', sha256: baseRef.sha256 }, lighting: 'ambient', depictsCharacter: true },
        { id: 'night', daypart: 'night', asset: { kind: 'builtin', id: 'f-night', sha256: baseRef.sha256 }, lighting: 'baked-night', depictsCharacter: true },
      ],
      detailSlots: [{
        id: 'vase',
        anchorId: 'slot-a',
        region: slotRect,
        layerId: 'base',
        variants: [{ id: 'vase-v1', detailTemplateId: 'lca.place.cafe.detail.1', asset: { kind: 'builtin', id: 'f-vase', sha256: baseRef.sha256 } }],
      }],
    }))

    const briefRef = put('brief.json', canonical({
      schemaVersion: 1,
      kind: 'place-board',
      location,
      layoutHash: layoutRef.sha256,
      promptVersion: '1.0.0',
      backgroundId: 'day',
      daypart: 'day',
      worldEffect: 'none',
      variants: [{ slotId: 'vase', variantId: 'vase-v1' }],
    }))
    const promptRef = put('prompt.txt', 'Offline mock Codex built-in image_gen detail edit.')

    const manifest: ProductionManifest = {
      version: 1,
      id: 'codex-tool-quota-fixture',
      mode: 'fixture',
      layout: layoutRef,
      currency: 'tool-quota',
      maxCalls: 1,
      maxCostMicros: null,
      failureCounts: true,
      unknownCounts: true,
      stopOnFailure: true,
      retry: 'never',
      requests: [{
        id: 'codex-detail-1',
        kind: 'image',
        provider: 'builtin-image-gen',
        requestedModel: null,
        prompt: promptRef,
        brief: briefRef,
        reviewPolicy: { version: '1.0.0', depictsCharacter: true, expectedRibbonScreenSide: 'right', expectedFacing: 'front', bookRequired: false },
        inputs: [
          { role: 'edit-target', source: { kind: 'file', file: baseRef } },
          { role: 'mask', source: { kind: 'file', file: maskRef } },
        ],
        reserveMicros: null,
        parameters: { width: 160, height: 100, format: 'png', quality: 'default', transparent: false },
      }],
    }
    const approval = { manifestHash: digest(canonical(manifest)), reference: 'WB10-codex-offline', reviewerAlias: 'fixture', atMs: 1 }
    const { root: batchDir } = initializeBatch(root, inputs, manifest, approval)

    // Mock Codex CLI script capturing argv + stdin and writing PNG into $CODEX_HOME/generated_images/<thread_id>/.
    const mockCodexBin = join(root, 'mock-codex-cli.mjs')
    const capturedPath = join(root, 'captured-codex-call.json')
    writeFileSync(mockCodexBin, `
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const argv = process.argv.slice(2)
const stdin = readFileSync(0, 'utf8')
const threadId = '01a23199-0000-7000-8000-000000000001'
const genDir = join(process.env.CODEX_HOME, 'generated_images', threadId)
mkdirSync(genDir, { recursive: true })
copyFileSync(${JSON.stringify(join(root, 'mock-codex-out.png'))}, join(genDir, 'exec-mock.png'))
const outIdx = argv.indexOf('-o')
if (outIdx !== -1 && argv[outIdx + 1]) {
  writeFileSync(argv[outIdx + 1], 'Saved to ' + join(genDir, 'exec-mock.png'))
}
writeFileSync(${JSON.stringify(capturedPath)}, JSON.stringify({ argv, stdin }))
console.log(JSON.stringify({ type: 'thread.started', thread_id: threadId }))
console.log(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 1200, output_tokens: 90 } }))
`)

    const planPath = join(root, 'plan.json')
    writeFileSync(planPath, JSON.stringify({
      requests: { 'codex-detail-1': { slotId: 'vase', featherPx: 4, minProtectedMarginPx: 16 } },
    }))
    const outDir = join(root, 'out-codex')
    const res = spawnSync(process.execPath, [batchRunnerScript, batchDir, outDir, `--plan=${planPath}`], {
      encoding: 'utf8',
      windowsHide: true,
      env: { ...process.env, CODEX_HOME: fakeCodexHome, LCA_CODEX_BIN: mockCodexBin },
    })
    expect(res.status).toBe(0)

    const captured = JSON.parse(readFileSync(capturedPath, 'utf8'))
    expect(captured.argv).toContain('--ignore-user-config')
    expect(captured.argv).toContain('--enable')
    expect(captured.argv).toContain('image_generation')
    expect(captured.argv).toContain('--disable')
    expect(captured.argv).toContain('memories')
    const attached = captured.argv.flatMap((v: string, i: number) => (v === '-i' ? [captured.argv[i + 1]] : []))
    expect(attached).toHaveLength(1)
    expect(attached[0]).not.toContain(',')
    expect(attached[0]).toContain('edit-target-0.png')
    expect(captured.stdin).toContain('x=[20..44], y=[60..80]')

    const summary = JSON.parse(readFileSync(join(outDir, 'batch-run-summary.json'), 'utf8'))
    expect(summary.executedCount).toBe(1)
    expect(summary.succeededCount).toBe(1)
    expect(summary.totalBilledMicros).toBe(0)
    expect(summary.requests[0].derived).toMatchObject({ kind: 'compose', outsideChangedPixels: 0, featherPx: 4 })
    expect(summary.reviewPackPath && existsSync(summary.reviewPackPath)).toBe(true)

    const resultEnvelope = JSON.parse(readFileSync(join(outDir, 'raw/codex-detail-1-result.json'), 'utf8'))
    expect(resultEnvelope.receipt.usage.costMicros).toBeNull()
    expect(resultEnvelope.receipt.providerRequestId).toBe('01a23199-0000-7000-8000-000000000001')
  }, 30_000)
})
