import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, expectTypeOf, it } from 'vitest'
import {
  CONTENT_MEDIA_URL_PATTERN,
  CONTENT_PACK_MAX_RASTER_BYTES,
  CONTENT_PACK_MAX_VIDEO_BYTES,
  comparePackSemver,
  contentMediaUrlSchema,
  contentPackCommandSchema,
  contentPackRetentionSchema,
  contentPacksViewSchema,
  isProhibitedPackCodePath,
  parseContentMediaHash,
  resolveContentPackRetention,
  satisfiesPackDependency,
  toContentMediaUrl,
  type ContentPacksView,
} from '../../src/shared/content-packs'
import {
  preflightContentPackCandidate,
  type ContentPackCandidateFile,
} from '../../src/shared/content-pack-preflight'
import {
  placeAnimationManifestSchema,
  projectWorldSceneAnimation,
} from '../../src/shared/world-animations'
import { sceneImageRefSchema, worldSceneVignetteViewSchema } from '../../src/shared/world-scenes'
import { worldAssetsSchema, worldAwayArtSchema, worldContentManifestSchema } from '../../src/shared/world-schema'
import type { WorldAwayArt, WorldContentManifest, WorldLifeView, WorldSouvenirView } from '../../src/shared/world'

const h = (ch: string) => ch.repeat(64)
const sha256Text = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex')

function buildValidExternalPack(overrides?: {
  packId?: string
  version?: string
  manifestExtra?: Record<string, unknown>
  withSceneAndAnim?: boolean
}): {
  files: ContentPackCandidateFile[]
  archiveDigest: string
  hashes: { day: string; evening: string; night: string; souvenir: string; layer: string }
} {
  const packId = overrides?.packId ?? 'ext.place.observatory'
  const version = overrides?.version ?? '1.0.0'
  const dayHash = h('1')
  const eveningHash = h('2')
  const nightHash = h('3')
  const souvenirHash = h('4')
  const layerHash = h('5')

  const manifest: Record<string, unknown> = {
    lca: 2,
    id: packId,
    version,
    uses: ['world'],
    name: { zh: '天文台' },
    description: { zh: '山坡上的小型天文台与星图窗。' },
    hostApi: { major: 1, minimumMinor: 1 },
    retention: {
      historicalAssets: 'retain-verified-media',
      allowSaveExport: true,
      license: 'CC-BY-4.0',
    },
    content: {
      places: ['place.json'],
      assets: 'assets.json',
      ...(overrides?.withSceneAndAnim ? { animations: 'animations.json' } : {}),
    },
    ...(overrides?.manifestExtra ?? {}),
  }

  const place = {
    id: packId,
    name: { zh: '天文台' },
    note: { zh: '去看星图和圆顶' },
    walk: true,
    art: { day: 'obs-day', evening: 'obs-evening', night: 'obs-night' },
    souvenirs: [
      { id: `${packId}.lens`, name: { zh: '星图玻璃片' }, art: `${packId}.lens`, sketch: 'leaf' },
    ],
    content: {
      schemaVersion: 1,
      details: [{ id: `${packId}.detail.dome`, weight: 5, cooldownVisits: 1, text: { zh: '圆顶的金属合页映着日光。' } }],
      events: [{
        id: `${packId}.event.lens`,
        weight: 5,
        cooldownVisits: 1,
        text: { zh: '在观星台桌上找到一片磨得很好的星图玻璃片。' },
        detailIds: [`${packId}.detail.dome`],
        dayparts: ['day', 'evening', 'night'],
        souvenirId: `${packId}.lens`,
      }],
      souvenirs: [{
        id: `${packId}.lens`,
        name: { zh: '星图玻璃片' },
        appearances: [{ zh: '边缘磨得光滑的浅蓝色玻璃片，刻着细小的坐标线。' }],
      }],
    },
  }

  const assets = {
    assets: [
      { id: 'obs-day', file: 'assets/day.png', mime: 'image/png', bytes: 120, width: 1536, height: 1024, sha256: dayHash, focus: '52% 48%', align: 'xMidYMid', lighting: 'ambient' },
      { id: 'obs-evening', file: 'assets/evening.png', mime: 'image/png', bytes: 120, width: 1536, height: 1024, sha256: eveningHash, focus: '52% 48%', align: 'xMidYMid', lighting: 'ambient' },
      { id: 'obs-night', file: 'assets/night.webp', mime: 'image/webp', bytes: 120, width: 1536, height: 1024, sha256: nightHash, focus: '52% 48%', align: 'xMidYMid', lighting: 'baked-night' },
    ],
    souvenirs: [
      { id: `${packId}.lens`, file: 'assets/lens.png', mime: 'image/png', bytes: 64, width: 256, height: 256, sha256: souvenirHash },
    ],
    ...(overrides?.withSceneAndAnim
      ? {
          animationLayers: [
            { id: 'obs-shimmer-layer', file: 'assets/shimmer.webp', mime: 'image/webp', bytes: 96, width: 512, height: 512, sha256: layerHash },
          ],
        }
      : {}),
  }

  const files: ContentPackCandidateFile[] = [
    { path: 'manifest.json', bytes: 200, sha256: sha256Text(JSON.stringify(manifest)), json: manifest },
    { path: 'place.json', bytes: 300, sha256: sha256Text(JSON.stringify(place)), json: place },
    { path: 'assets.json', bytes: 400, sha256: sha256Text(JSON.stringify(assets)), json: assets },
    { path: 'assets/day.png', bytes: 120, sha256: dayHash, media: { mime: 'image/png', width: 1536, height: 1024 } },
    { path: 'assets/evening.png', bytes: 120, sha256: eveningHash, media: { mime: 'image/png', width: 1536, height: 1024 } },
    { path: 'assets/night.webp', bytes: 120, sha256: nightHash, media: { mime: 'image/webp', width: 1536, height: 1024 } },
    { path: 'assets/lens.png', bytes: 64, sha256: souvenirHash, media: { mime: 'image/png', width: 256, height: 256 } },
  ]

  if (overrides?.withSceneAndAnim) {
    const protectedRegions = [
      { id: 'character-safe', reason: 'clothes' as const, region: { x: 0.6, y: 0.1, width: 0.25, height: 0.8 } },
    ]
    const scene = {
      schemaVersion: 1,
      location: { worldId: 'local', placeId: packId, packId, packVersion: version, layoutId: 'obs-main', layoutVersion: '1.0.0' },
      canvas: { width: 1536, height: 1024 },
      camera: { id: 'cam-wide', frame: 'wide', angle: 'three-quarter-right', elevation: 'eye-level' },
      anchors: [
        { id: 'taozi', role: 'character', region: { x: 0.58, y: 0.08, width: 0.3, height: 0.85 } },
        { id: 'dome-window', role: 'window', region: { x: 0.08, y: 0.1, width: 0.4, height: 0.7 } },
      ],
      protectedRegions,
      layers: [{ id: 'bg', order: 0, occludes: [] }],
      views: [
        { id: 'book', crop: { x: 0, y: 0, width: 1, height: 1 }, width: 1536, height: 1024, fit: 'contain', safeAnchorIds: ['taozi'] },
        { id: 'mini', crop: { x: 0, y: 0, width: 1, height: 1 }, width: 640, height: 480, fit: 'contain', safeAnchorIds: ['taozi'] },
        { id: 'history', crop: { x: 0, y: 0, width: 1, height: 1 }, width: 960, height: 640, fit: 'contain', safeAnchorIds: ['taozi'] },
      ],
      backgrounds: [
        { id: 'bg-day', daypart: 'day', asset: { kind: 'file', id: 'obs-day', sha256: dayHash }, lighting: 'ambient', depictsCharacter: true },
        { id: 'bg-evening', daypart: 'evening', asset: { kind: 'file', id: 'obs-evening', sha256: eveningHash }, lighting: 'ambient', depictsCharacter: true },
        { id: 'bg-night', daypart: 'night', asset: { kind: 'file', id: 'obs-night', sha256: nightHash }, lighting: 'baked-night', depictsCharacter: true },
      ],
      detailSlots: [],
    }
    const animations = {
      schemaVersion: 1,
      location: { worldId: 'local', placeId: packId, packId, packVersion: version, layoutId: 'obs-main', layoutVersion: '1.0.0' },
      canvas: { width: 1536, height: 1024 },
      anchors: [
        { id: 'taozi', role: 'character', region: { x: 0.58, y: 0.08, width: 0.3, height: 0.85 } },
        { id: 'dome-window', role: 'window', region: { x: 0.08, y: 0.1, width: 0.4, height: 0.7 } },
      ],
      protectedRegions,
      layers: [{ id: 'star-shimmer', order: 1, anchorId: 'dome-window', occludes: [] }],
      clips: [{
        id: 'obs-day-shimmer',
        daypart: 'day',
        layerId: 'star-shimmer',
        anchorId: 'dome-window',
        staticFallbackAssetId: 'obs-day',
        loop: { mode: 'loop' },
        visibility: {
          surfaces: ['book', 'mini'],
          maxFpsBook: 24,
          maxFpsMini: 12,
          onOccluded: 'pause',
          onLightsOut: 'pause',
          onSleeping: 'static-fallback',
          onReducedMotion: 'static-fallback',
        },
        spec: {
          kind: 'shimmer',
          region: { x: 0.1, y: 0.12, width: 0.3, height: 0.5 },
          periodMs: 4000,
          glintCount: 8,
          glintRadius: 0.015,
          bandAngleDeg: 18,
          opacityRange: { min: 0.1, max: 0.3 },
          tintHex: '#dceeff',
          blendMode: 'screen',
          seed: 7,
          layerAsset: { kind: 'file', id: 'obs-shimmer-layer', mime: 'image/webp', sha256: layerHash, width: 512, height: 512 },
          excludeProtectedRegions: true,
        },
        worldEffect: 'none',
      }],
    }
    files.push(
      { path: 'assets/shimmer.webp', bytes: 96, sha256: layerHash, media: { mime: 'image/webp', width: 512, height: 512 } },
      { path: 'scene.json', bytes: 500, sha256: sha256Text(JSON.stringify(scene)), json: scene },
      { path: 'animations.json', bytes: 500, sha256: sha256Text(JSON.stringify(animations)), json: animations },
    )
  }

  return {
    files,
    archiveDigest: h('f'),
    hashes: { day: dayHash, evening: eveningHash, night: nightHash, souvenir: souvenirHash, layer: layerHash },
  }
}

describe('PK01 installable content pack contracts', () => {
  it('keeps all 6 existing builtin v2 manifests valid and extends optional manifest metadata', () => {
    const dirs = readdirSync('packs/builtin')
    expect(dirs).toHaveLength(6)
    for (const dir of dirs) {
      const raw = JSON.parse(readFileSync(join('packs/builtin', dir, 'manifest.json'), 'utf8'))
      expectTypeOf(worldContentManifestSchema.parse(raw)).toExtend<WorldContentManifest>()
    }

    const extended = worldContentManifestSchema.parse({
      lca: 2,
      id: 'ext.place.observatory',
      version: '1.0.0',
      uses: ['world'],
      name: { zh: '天文台' },
      description: { zh: '山坡上的天文台' },
      hostApi: { major: 1, minimumMinor: 1 },
      dependencies: [{ id: 'ext.shared.base', version: '^1.0.0' }],
      retention: { historicalAssets: 'retain-verified-media', allowSaveExport: true, license: 'MIT' },
      content: { places: ['place.json'], assets: 'assets.json' },
    })
    expect(extended.retention?.allowSaveExport).toBe(true)

    expect(contentPackRetentionSchema.safeParse({
      historicalAssets: 'text-only',
      allowSaveExport: true,
    }).success).toBe(false)
    expect(resolveContentPackRetention(undefined)).toEqual({
      historicalAssets: 'text-only',
      allowSaveExport: false,
      license: null,
    })

    // Existing file assets shape remains valid while optional metadata stays strict.
    expect(worldAssetsSchema.safeParse({
      assets: [{
        id: 'day',
        file: 'assets/day.png',
        mime: 'image/png',
        bytes: 120,
        width: 1536,
        height: 1024,
        sha256: h('1'),
        focus: '50% 50%',
        align: 'xMidYMid',
        lighting: 'ambient',
      }],
    }).success).toBe(true)
  })

  it('validates media URLs, file refs in scene/animation contracts, and safe view projections', () => {
    const url = toContentMediaUrl(h('a'))
    expect(url).toMatch(CONTENT_MEDIA_URL_PATTERN)
    expect(parseContentMediaHash(url)).toBe(h('a'))
    expect(parseContentMediaHash('lca-media://content/not-hex')).toBeNull()
    expect(contentMediaUrlSchema.safeParse('file:///C:/secret.png').success).toBe(false)
    expect(contentMediaUrlSchema.safeParse(`${url}?foo=1`).success).toBe(false)

    expectTypeOf<{ kind: 'file'; id: string; sha256: string }>().toMatchTypeOf<ReturnType<typeof sceneImageRefSchema.parse>>()
    expect(worldAwayArtSchema.safeParse({
      key: 'obs-day',
      focus: '52% 48%',
      align: 'xMidYMid',
      lighting: 'ambient',
      mediaUrl: url,
    }).success).toBe(true)
    expect(worldSceneVignetteViewSchema.parse({
      visitId: 'outing-1',
      worldId: 'local',
      placeId: 'ext.place.observatory',
      dayKey: '2026-11-14',
      daypart: 'day',
      status: 'static-fallback',
      generationId: null,
      taskId: null,
      artifact: null,
      viewToken: null,
      hidden: false,
      fallbackAssetKey: 'obs-day',
      fallbackMediaUrl: url,
      sourceLabel: '天文台 · 白天',
      canRegenerate: false,
      error: null,
    }).fallbackMediaUrl).toBe(url)

    const validPack = buildValidExternalPack({ withSceneAndAnim: true })
    const animJson = validPack.files.find((f) => f.path === 'animations.json')!.json
    const parsedAnim = placeAnimationManifestSchema.parse(animJson)
    const projected = projectWorldSceneAnimation(
      parsedAnim,
      'day',
      'obs-day',
      (refOrId) => typeof refOrId === 'string' ? refOrId : refOrId.kind === 'file' ? refOrId.id : null,
      (ref) => ref.kind === 'file' ? toContentMediaUrl(ref.sha256) : undefined,
    )
    expect(projected?.layers[0]?.spec.kind).toBe('shimmer')
    if (projected?.layers[0]?.spec.kind === 'shimmer') {
      expect(projected.layers[0].spec.layerAsset?.mediaUrl).toBe(toContentMediaUrl(validPack.hashes.layer))
    }

    const view: ContentPacksView = contentPacksViewSchema.parse({
      busy: false,
      items: [{
        id: 'ext.place.observatory',
        name: '天文台',
        description: '山坡上的天文台',
        status: 'active',
        activeVersion: '1.0.0',
        enabledIntent: true,
        cachedVersions: [{ version: '1.0.0', approvedAtMs: 1000 }],
        placeIds: ['ext.place.observatory'],
        souvenirIds: ['ext.place.observatory.lens'],
        retention: { historicalAssets: 'retain-verified-media', allowSaveExport: true, license: 'CC-BY-4.0' },
        archiveDigest: validPack.archiveDigest,
        fileCount: validPack.files.length,
        totalBytes: 1200,
        lastError: null,
        updatedAtMs: 1000,
      }],
      pendingProposal: null,
      missingPacks: [{
        packId: 'ext.place.greenhouse',
        lastKnownVersion: '1.0.0',
        placeLabels: ['温室'],
        outingCount: 2,
        souvenirCount: 1,
        retainedMediaCount: 0,
        historicalFallback: 'text-tombstone',
      }],
      lastReceipt: null,
    })
    expectTypeOf(view).toEqualTypeOf<ContentPacksView>()
    expectTypeOf<WorldAwayArt>().toMatchTypeOf<{ key: string; mediaUrl?: string }>()
    expectTypeOf<WorldSouvenirView>().toMatchTypeOf<{ id: string; mediaUrl?: string | null }>()
    expectTypeOf<WorldLifeView>().toMatchTypeOf<{ retainedSouvenirMedia?: Readonly<Record<string, string>> }>()

    expect(contentPackCommandSchema.parse({ type: 'content.pack.install' })).toEqual({ type: 'content.pack.install' })
    expect(contentPackCommandSchema.parse({ type: 'content.pack.approve', stageId: 'stage-1', archiveDigest: h('a') })).toEqual({
      type: 'content.pack.approve',
      stageId: 'stage-1',
      archiveDigest: h('a'),
    })
    expect(contentPackCommandSchema.safeParse({ type: 'content.pack.approve', stageId: 'stage-1', archiveDigest: 'bad' }).success).toBe(false)
    expect(contentPackCommandSchema.safeParse({ type: 'content.pack.approve', archiveDigest: h('a') }).success).toBe(false)
    expect(contentPackCommandSchema.safeParse({ type: 'content.pack.install', path: 'C:\\bad' }).success).toBe(false)
  })

  it('rejects traversal, symlinks, code files, GIFs, undeclared files, lca.* namespace, and builtin privilege before activation', () => {
    const base = buildValidExternalPack({ withSceneAndAnim: true })
    expect(preflightContentPackCandidate({
      directoryId: 'ext.place.observatory',
      files: base.files,
      archiveDigest: base.archiveDigest,
      expectedArchiveDigest: base.archiveDigest,
      activePacks: [],
    })).toMatchObject({ ok: true, manifest: { id: 'ext.place.observatory', version: '1.0.0' } })

    const replaceFiles = (fn: (files: ContentPackCandidateFile[]) => ContentPackCandidateFile[]) =>
      preflightContentPackCandidate({
        files: fn(structuredClone(base.files)),
        archiveDigest: base.archiveDigest,
        activePacks: [],
      })

    expect(replaceFiles((fs) => [...fs, { path: '../secret.png', bytes: 10, sha256: h('9') }])).toMatchObject({ ok: false, code: 'invalid-file-path' })
    expect(replaceFiles((fs) => [...fs, { path: 'assets/link.png', kind: 'symlink', bytes: 10, sha256: h('9') }])).toMatchObject({ ok: false, code: 'symlink-or-link-escape' })
    expect(replaceFiles((fs) => [...fs, { path: 'assets/hard.png', outsideRoot: true, bytes: 10, sha256: h('9') }])).toMatchObject({ ok: false, code: 'symlink-or-link-escape' })
    for (const codeFile of ['plugin.js', 'nested/run.mjs', 'hook.cjs', 'vector.svg', 'ui.html', 'bin.exe']) {
      expect(isProhibitedPackCodePath(codeFile)).toBe(true)
      expect(replaceFiles((fs) => [...fs, { path: codeFile, bytes: 10, sha256: h('9') }])).toMatchObject({ ok: false, code: 'code-content' })
    }
    expect(replaceFiles((fs) => [...fs, { path: 'assets/loop.gif', bytes: 10, sha256: h('9') }])).toMatchObject({ ok: false, code: 'prohibited-gif-format' })
    expect(replaceFiles((fs) => [...fs, { path: 'notes/extra.txt', bytes: 10, sha256: h('9') }])).toMatchObject({ ok: false, code: 'undeclared-pack-file' })
    expect(replaceFiles((fs) => fs.filter((f) => f.path !== 'assets/day.png'))).toMatchObject({ ok: false, code: 'missing-pack-file' })

    // Permission & hostApi checks.
    expect(preflightContentPackCandidate({
      files: buildValidExternalPack({ manifestExtra: { dsh: { directory: 'dsh' } } }).files,
      activePacks: [],
    })).toMatchObject({ ok: false, code: 'permission-denied' })
    expect(preflightContentPackCandidate({
      files: buildValidExternalPack({ manifestExtra: { uses: ['world', 'tools'] } }).files,
      activePacks: [],
    })).toMatchObject({ ok: false, code: 'permission-denied' })
    expect(preflightContentPackCandidate({
      files: buildValidExternalPack({ manifestExtra: { hostApi: { major: 2, minimumMinor: 0 } } }).files,
      activePacks: [],
    })).toMatchObject({ ok: false, code: 'incompatible-host-api' })

    // Reserved lca.* namespace & builtin asset privilege attempts.
    expect(preflightContentPackCandidate({
      files: buildValidExternalPack({ packId: 'lca.place.observatory' }).files,
      activePacks: [],
    })).toMatchObject({ ok: false, code: 'reserved-pack-namespace' })

    const withBuiltinAsset = replaceFiles((fs) => fs.map((f) => f.path === 'assets.json'
      ? {
          ...f,
          json: {
            ...(f.json as Record<string, unknown>),
            assets: [{ id: 'obs-day', builtin: 'coast-day', sha256: h('1'), focus: '50% 50%', align: 'xMidYMid', lighting: 'ambient' }],
          },
        }
      : f))
    expect(withBuiltinAsset).toMatchObject({ ok: false, code: 'builtin-assets-not-allowed' })

    const withBuiltinAnimRef = replaceFiles((fs) => fs.map((f) => {
      if (f.path !== 'animations.json') return f
      const anim = f.json as { clips: Array<{ spec: Record<string, unknown> }> }
      anim.clips[0].spec.layerAsset = { kind: 'builtin', id: 'obs-shimmer-layer', mime: 'image/webp', sha256: base.hashes.layer, width: 512, height: 512 }
      return f
    }))
    expect(withBuiltinAnimRef).toMatchObject({ ok: false, code: 'builtin-assets-not-allowed' })
  })

  it('rejects oversized assets, bad MIME, invalid dimensions, hash/digest mismatches, duplicates, dependency errors, and downgrades', () => {
    const base = buildValidExternalPack({ version: '1.1.0', withSceneAndAnim: true })

    expect(preflightContentPackCandidate({
      files: base.files.map((f) => f.path === 'assets/day.png' ? { ...f, bytes: CONTENT_PACK_MAX_RASTER_BYTES + 1 } : f),
      activePacks: [],
    })).toMatchObject({ ok: false, code: 'asset-too-large' })

    expect(preflightContentPackCandidate({
      files: base.files.map((f) => f.path === 'assets/shimmer.webp' ? { ...f, media: { mime: 'image/png', width: 512, height: 512 } } : f),
      activePacks: [],
    })).toMatchObject({ ok: false, code: 'unsupported-asset-mime' })

    expect(preflightContentPackCandidate({
      files: base.files.map((f) => f.path === 'assets/day.png' ? { ...f, media: { mime: 'image/png', width: 800, height: 600 } } : f),
      activePacks: [],
    })).toMatchObject({ ok: false, code: 'asset-dimension-invalid' })

    expect(preflightContentPackCandidate({
      files: base.files.map((f) => f.path === 'assets/day.png' ? { ...f, sha256: h('0') } : f),
      activePacks: [],
    })).toMatchObject({ ok: false, code: 'asset-hash-mismatch' })

    expect(preflightContentPackCandidate({
      files: base.files,
      archiveDigest: h('f'),
      expectedArchiveDigest: h('e'),
      activePacks: [],
    })).toMatchObject({ ok: false, code: 'artifact-integrity-mismatch' })

    expect(preflightContentPackCandidate({
      files: base.files,
      archiveDigest: h('f'),
      activePacks: [{ packId: 'ext.other.pack', placeIds: ['ext.place.observatory'], souvenirIds: [] }],
    })).toMatchObject({ ok: false, code: 'duplicate-place' })

    expect(preflightContentPackCandidate({
      files: base.files,
      archiveDigest: h('f'),
      activePacks: [{ packId: 'ext.other.pack', placeIds: ['ext.other.pack'], souvenirIds: ['ext.place.observatory.lens'] }],
    })).toMatchObject({ ok: false, code: 'duplicate-souvenir' })

    // Dependencies & cycle & semver checks.
    expect(comparePackSemver('1.10.0', '1.2.0')).toBe(1)
    expect(satisfiesPackDependency('1.2.3', '^1.1.0')).toBe(true)
    expect(satisfiesPackDependency('2.0.0', '^1.1.0')).toBe(false)
    expect(satisfiesPackDependency('0.1.5', '^0.1.0')).toBe(true)
    expect(satisfiesPackDependency('0.2.0', '^0.1.0')).toBe(false)
    expect(satisfiesPackDependency('0.0.1', '^0.0.1')).toBe(true)
    expect(satisfiesPackDependency('0.0.2', '^0.0.1')).toBe(false)
    const rootNamespace = buildValidExternalPack({ packId: 'lca' })
    expect(preflightContentPackCandidate({ files: rootNamespace.files, activePacks: [] })).toMatchObject({
      ok: false,
      code: 'reserved-pack-namespace',
    })

    const withDep = buildValidExternalPack({
      version: '1.0.0',
      manifestExtra: { dependencies: [{ id: 'ext.shared.base', version: '^1.2.0' }] },
    })
    expect(preflightContentPackCandidate({
      files: withDep.files,
      activePacks: [],
    })).toMatchObject({ ok: false, code: 'dependency-missing' })
    expect(preflightContentPackCandidate({
      files: withDep.files,
      activePacks: [{ packId: 'ext.shared.base', version: '1.0.0', placeIds: ['ext.shared.base'], souvenirIds: [] }],
    })).toMatchObject({ ok: false, code: 'dependency-version-mismatch' })
    expect(preflightContentPackCandidate({
      files: withDep.files,
      activePacks: [{
        packId: 'ext.shared.base',
        version: '1.2.0',
        placeIds: ['ext.shared.base'],
        souvenirIds: [],
        dependencies: [{ id: 'ext.place.observatory', version: '^1.0.0' }],
      }],
    })).toMatchObject({ ok: false, code: 'dependency-cycle' })

    // Version conflict & downgrade rejection vs valid upgrade.
    const installed = [{
      packId: 'ext.place.observatory',
      activeVersion: '1.1.0',
      highestApprovedVersion: '1.1.0',
      cachedVersions: [{ version: '1.1.0', archiveDigest: h('d') }],
    }]
    expect(preflightContentPackCandidate({
      files: base.files,
      archiveDigest: h('f'),
      activePacks: [{ packId: 'ext.place.observatory', version: '1.1.0', placeIds: ['ext.place.observatory'], souvenirIds: ['ext.place.observatory.lens'] }],
      installedPacks: installed,
    })).toMatchObject({ ok: false, code: 'version-conflict' })

    const older = buildValidExternalPack({ version: '1.0.0' })
    expect(preflightContentPackCandidate({
      files: older.files,
      archiveDigest: h('a'),
      activePacks: [{ packId: 'ext.place.observatory', version: '1.1.0', placeIds: ['ext.place.observatory'], souvenirIds: ['ext.place.observatory.lens'] }],
      installedPacks: installed,
    })).toMatchObject({ ok: false, code: 'downgrade-rejected' })

    const upgrade = buildValidExternalPack({ version: '1.2.0' })
    expect(preflightContentPackCandidate({
      files: upgrade.files,
      archiveDigest: h('e'),
      activePacks: [{ packId: 'ext.place.observatory', version: '1.1.0', placeIds: ['ext.place.observatory'], souvenirIds: ['ext.place.observatory.lens'] }],
      installedPacks: installed,
    })).toMatchObject({ ok: true, manifest: { id: 'ext.place.observatory', version: '1.2.0' } })
    expect(CONTENT_PACK_MAX_VIDEO_BYTES).toBe(12 * 1024 * 1024)
  })
})
