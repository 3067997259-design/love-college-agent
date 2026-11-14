import type { SceneRect } from '../../../../shared/world-scenes'
import type {
  WorldAnimationEnvironment,
  WorldAnimationLayerSpecView,
  WorldAnimationLayerView,
  WorldAnimationLoop,
  WorldAnimationPlaybackDecision,
  WorldSceneAnimationView,
} from '../../../../shared/world-animations'

type PendulumSpec = Extract<WorldAnimationLayerSpecView, { kind: 'pendulum' }>
type LightDriftSpec = Extract<WorldAnimationLayerSpecView, { kind: 'light-drift' }>
type ShimmerSpec = Extract<WorldAnimationLayerSpecView, { kind: 'shimmer' }>
type SpriteSheetSpec = Extract<WorldAnimationLayerSpecView, { kind: 'sprite-sheet' }>

export interface PixelRect {
  x: number
  y: number
  width: number
  height: number
}

export interface CanvasSize {
  width: number
  height: number
}

export interface DriftSpotSample {
  cx: number
  cy: number
  radius: number
  alpha: number
}

export interface ShimmerGlintSample {
  cx: number
  cy: number
  radius: number
  alpha: number
  rotationRad: number
}

export interface SpriteSheetFrameSample {
  primaryIndex: number
  primaryAlpha: number
  secondaryIndex: number | null
  secondaryAlpha: number
  rectForFrame: (frameIndex: number) => PixelRect
}

function clampUnit(value: number): number {
  return Math.max(0, Math.min(1, value))
}

function toPixelRect(rect: SceneRect, canvas: CanvasSize): PixelRect {
  const x = rect.x * canvas.width
  const y = rect.y * canvas.height
  return {
    x,
    y,
    width: rect.width * canvas.width,
    height: rect.height * canvas.height,
  }
}

/**
 * Deterministic PRNG (Mulberry32) so procedural spots and glints are stable per layer seed.
 */
function createSeededRng(seed: number): () => number {
  let state = (seed >>> 0) || 1
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * Normalize elapsed time to a periodic phase in `[0, 1]`.
 * `'ping-pong'` completes a smooth `0 -> 1 -> 0` cycle over `periodMs` so `t = 0` and `t = periodMs` match.
 */
export function loopUnitPhase(elapsedMs: number, periodMs: number, mode: WorldAnimationLoop['mode']): number {
  const period = Math.max(1, periodMs)
  const raw = ((elapsedMs % period) + period) % period
  const t = raw / period
  if (mode === 'ping-pong') {
    return t <= 0.5 ? t * 2 : (1 - t) * 2
  }
  return t
}

/**
 * Enforce an explicit per-surface frame budget (`maxFps`).
 */
export function quantizeFrameStep(
  nowMs: number,
  lastDrawMs: number | null,
  maxFps: number,
): { shouldDraw: boolean; nextLastDrawMs: number } {
  if (maxFps <= 0) {
    return { shouldDraw: false, nextLastDrawMs: lastDrawMs ?? nowMs }
  }
  const intervalMs = 1000 / maxFps
  if (lastDrawMs === null || nowMs - lastDrawMs >= intervalMs - 0.5) {
    return { shouldDraw: true, nextLastDrawMs: nowMs }
  }
  return { shouldDraw: false, nextLastDrawMs: lastDrawMs }
}

/**
 * Compute continuous gentle swing angle and pixel geometry for a `'pendulum'` layer.
 */
export function samplePendulumTransform(
  spec: PendulumSpec,
  elapsedMs: number,
  loop: WorldAnimationLoop,
  canvas: CanvasSize,
): { angleRad: number; pivotPx: { x: number; y: number }; regionPx: PixelRect } {
  const rawPhase = ((elapsedMs / Math.max(1, spec.periodMs)) + spec.phaseOffset) % 1
  const wave = loop.mode === 'ping-pong'
    ? Math.sin(loopUnitPhase(elapsedMs + spec.phaseOffset * spec.periodMs, spec.periodMs, 'ping-pong') * Math.PI - Math.PI / 2)
    : Math.sin(rawPhase * Math.PI * 2)
  const angleRad = (wave * spec.amplitudeDeg * Math.PI) / 180
  return {
    angleRad,
    pivotPx: { x: spec.pivot.x * canvas.width, y: spec.pivot.y * canvas.height },
    regionPx: toPixelRect(spec.region, canvas),
  }
}

/**
 * Compute deterministic cyclic drifting soft light spots within `spec.region`.
 */
export function sampleLightDriftState(
  spec: LightDriftSpec,
  elapsedMs: number,
  loop: WorldAnimationLoop,
  canvas: CanvasSize,
): {
  offsetX: number
  offsetY: number
  opacity: number
  spots: DriftSpotSample[]
  regionPx: PixelRect
} {
  const phase = loopUnitPhase(elapsedMs, spec.periodMs, loop.mode)
  const wave = 0.5 - 0.5 * Math.cos(phase * Math.PI * 2)
  const signed = Math.sin(phase * Math.PI * 2)
  const offsetX = spec.drift.dx * canvas.width * signed
  const offsetY = spec.drift.dy * canvas.height * signed
  const opacity = spec.opacityRange.min + (spec.opacityRange.max - spec.opacityRange.min) * wave
  const regionPx = toPixelRect(spec.region, canvas)
  const minDim = Math.min(canvas.width, canvas.height)
  const rng = createSeededRng(spec.seed + 17)
  const spots: DriftSpotSample[] = []
  for (let i = 0; i < spec.spotCount; i++) {
    const u = rng()
    const v = rng()
    const radiusScale = 0.72 + rng() * 0.56
    const localPhase = ((phase + i / Math.max(1, spec.spotCount)) % 1) * Math.PI * 2
    const pulse = 0.75 + 0.25 * Math.sin(localPhase)
    spots.push({
      cx: regionPx.x + u * regionPx.width + offsetX,
      cy: regionPx.y + v * regionPx.height + offsetY,
      radius: spec.spotRadius * minDim * radiusScale,
      alpha: clampUnit(opacity * pulse),
    })
  }
  return { offsetX, offsetY, opacity, spots, regionPx }
}

/**
 * Compute deterministic traveling highlight glints inside `spec.region`.
 */
export function sampleShimmerState(
  spec: ShimmerSpec,
  elapsedMs: number,
  loop: WorldAnimationLoop,
  canvas: CanvasSize,
): {
  opacity: number
  glints: ShimmerGlintSample[]
  regionPx: PixelRect
} {
  const phase = loopUnitPhase(elapsedMs, spec.periodMs, loop.mode)
  const envelope = 0.5 - 0.5 * Math.cos(phase * Math.PI * 2)
  const opacity = spec.opacityRange.min + (spec.opacityRange.max - spec.opacityRange.min) * envelope
  const regionPx = toPixelRect(spec.region, canvas)
  const minDim = Math.min(canvas.width, canvas.height)
  const rotationRad = (spec.bandAngleDeg * Math.PI) / 180
  const rng = createSeededRng(spec.seed + 97)
  const glints: ShimmerGlintSample[] = []
  for (let i = 0; i < spec.glintCount; i++) {
    const u = rng()
    const v = rng()
    const offset = rng()
    const shimmer = 0.5 + 0.5 * Math.sin((phase + offset) * Math.PI * 2)
    const radiusScale = 0.65 + rng() * 0.7
    glints.push({
      cx: regionPx.x + u * regionPx.width,
      cy: regionPx.y + v * regionPx.height,
      radius: spec.glintRadius * minDim * radiusScale,
      alpha: clampUnit(opacity * (0.35 + 0.65 * shimmer)),
      rotationRad,
    })
  }
  return { opacity, glints, regionPx }
}

/**
 * Compute sprite-sheet source frame indices and optional `loop-crossfade` blending weights.
 */
export function sampleSpriteSheetFrame(
  spec: SpriteSheetSpec,
  elapsedMs: number,
  loop: WorldAnimationLoop,
): SpriteSheetFrameSample {
  const cellWidth = spec.sheetAsset.width / spec.columns
  const cellHeight = spec.sheetAsset.height / spec.rows
  const rectForFrame = (frameIndex: number): PixelRect => {
    const safeIndex = ((frameIndex % spec.frameCount) + spec.frameCount) % spec.frameCount
    const col = safeIndex % spec.columns
    const row = Math.floor(safeIndex / spec.columns)
    return {
      x: col * cellWidth,
      y: row * cellHeight,
      width: cellWidth,
      height: cellHeight,
    }
  }
  const count = spec.frameCount
  const frameMs = Math.max(1, spec.frameDurationMs)
  const safeElapsed = ((elapsedMs % (count * frameMs * 2)) + count * frameMs * 2)

  if (loop.mode === 'ping-pong' && count > 2) {
    const span = (count - 1) * 2
    const step = Math.floor(safeElapsed / frameMs) % span
    const primaryIndex = step < count ? step : span - step
    return { primaryIndex, primaryAlpha: 1, secondaryIndex: null, secondaryAlpha: 0, rectForFrame }
  }

  const totalCycle = count * frameMs
  const cyclePos = safeElapsed % totalCycle
  const primaryIndex = Math.floor(cyclePos / frameMs) % count
  if (loop.mode === 'loop-crossfade') {
    const withinFrame = cyclePos - primaryIndex * frameMs
    const fadeStart = frameMs - loop.crossfadeMs
    if (withinFrame >= fadeStart && loop.crossfadeMs > 0) {
      const secondaryAlpha = clampUnit((withinFrame - fadeStart) / loop.crossfadeMs)
      const secondaryIndex = (primaryIndex + 1) % count
      return {
        primaryIndex,
        primaryAlpha: clampUnit(1 - secondaryAlpha),
        secondaryIndex,
        secondaryAlpha,
        rectForFrame,
      }
    }
  }
  return { primaryIndex, primaryAlpha: 1, secondaryIndex: null, secondaryAlpha: 0, rectForFrame }
}

/**
 * Convert normalized protected rectangles into integer canvas clear rectangles.
 * Overlapping protected rects stay independent so callers can `clearRect` each one without even-odd inversion.
 */
export function protectedPixelRects(
  protectedRegions: readonly SceneRect[],
  canvas: CanvasSize,
): PixelRect[] {
  return protectedRegions
    .map((region) => {
      const x = Math.max(0, Math.floor(region.x * canvas.width))
      const y = Math.max(0, Math.floor(region.y * canvas.height))
      const right = Math.min(canvas.width, Math.ceil((region.x + region.width) * canvas.width))
      const bottom = Math.min(canvas.height, Math.ceil((region.y + region.height) * canvas.height))
      return {
        x,
        y,
        width: Math.max(0, right - x),
        height: Math.max(0, bottom - y),
      }
    })
    .filter((rect) => rect.width > 0 && rect.height > 0)
}

function degradedIds(all: readonly WorldAnimationLayerView[], active: readonly WorldAnimationLayerView[]): string[] {
  const kept = new Set(active.map((layer) => layer.id))
  return all.filter((layer) => !kept.has(layer.id)).map((layer) => layer.id)
}

/** Renderer-side pure playback gate kept separate from Zod schemas to satisfy strict `script-src 'self'` CSP. */
export function resolveRendererAnimationPlayback(
  animation: WorldSceneAnimationView | null | undefined,
  env: WorldAnimationEnvironment,
): WorldAnimationPlaybackDecision {
  if (!animation || animation.layers.length === 0) {
    return {
      mode: 'static-fallback',
      reason: 'no-animation',
      activeLayers: [],
      degradedLayerIds: [],
      maxFps: 0,
      staticAssetKey: animation?.staticAssetKey ?? null,
    }
  }
  const allLayers = animation.layers
  if (env.reducedMotion) {
    return {
      mode: 'static-fallback',
      reason: 'reduced-motion',
      activeLayers: [],
      degradedLayerIds: allLayers.map((layer) => layer.id),
      maxFps: 0,
      staticAssetKey: animation.staticAssetKey,
    }
  }
  const surfaceLayers = allLayers.filter((layer) => layer.visibility.surfaces.includes(env.surface))
  if (surfaceLayers.length === 0) {
    return {
      mode: 'static-fallback',
      reason: 'surface-disabled',
      activeLayers: [],
      degradedLayerIds: allLayers.map((layer) => layer.id),
      maxFps: 0,
      staticAssetKey: animation.staticAssetKey,
    }
  }
  const missing = new Set(env.missingLayerIds ?? [])
  const readyLayers = surfaceLayers.filter((layer) => !missing.has(layer.id))
  if (readyLayers.length === 0) {
    return {
      mode: 'static-fallback',
      reason: 'missing-layer-asset',
      activeLayers: [],
      degradedLayerIds: allLayers.map((layer) => layer.id),
      maxFps: 0,
      staticAssetKey: animation.staticAssetKey,
    }
  }
  if (env.lightsOut) {
    const pause = readyLayers.every((layer) => layer.visibility.onLightsOut === 'pause')
    const activeLayers = pause ? readyLayers : []
    return {
      mode: pause ? 'paused' : 'static-fallback',
      reason: 'lights-out',
      activeLayers,
      degradedLayerIds: degradedIds(allLayers, activeLayers),
      maxFps: 0,
      staticAssetKey: animation.staticAssetKey,
    }
  }
  if (env.sleeping) {
    const pause = readyLayers.every((layer) => layer.visibility.onSleeping === 'pause')
    const activeLayers = pause ? readyLayers : []
    return {
      mode: pause ? 'paused' : 'static-fallback',
      reason: 'sleeping',
      activeLayers,
      degradedLayerIds: degradedIds(allLayers, activeLayers),
      maxFps: 0,
      staticAssetKey: animation.staticAssetKey,
    }
  }
  if (env.activeWindowMode !== env.surface || env.occluded) {
    const pause = readyLayers.every((layer) => layer.visibility.onOccluded === 'pause')
    const activeLayers = pause ? readyLayers : []
    return {
      mode: pause ? 'paused' : 'static-fallback',
      reason: 'surface-occluded',
      activeLayers,
      degradedLayerIds: degradedIds(allLayers, activeLayers),
      maxFps: 0,
      staticAssetKey: animation.staticAssetKey,
    }
  }
  if (!env.documentVisible) {
    return {
      mode: 'paused',
      reason: 'document-hidden',
      activeLayers: readyLayers,
      degradedLayerIds: degradedIds(allLayers, readyLayers),
      maxFps: 0,
      staticAssetKey: animation.staticAssetKey,
    }
  }
  const maxFps = Math.min(...readyLayers.map((layer) => env.surface === 'book' ? layer.visibility.maxFpsBook : layer.visibility.maxFpsMini))
  return {
    mode: 'playing',
    reason: 'active',
    activeLayers: readyLayers,
    degradedLayerIds: degradedIds(allLayers, readyLayers),
    maxFps,
    staticAssetKey: animation.staticAssetKey,
  }
}
