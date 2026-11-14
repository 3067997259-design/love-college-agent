import { useEffect, useMemo, useRef, useState } from 'react'
import type { AppSnapshot } from '../../../../shared/state'
import type {
  WorldAnimationPlaybackDecision,
  WorldAnimationSurface,
  WorldSceneAnimationView,
} from '../../../../shared/world-animations'
import { animationAssetSrc, collectLayerAssetViews } from './animationAssets'
import {
  acquireAnimationLease,
  hasAnimationLease,
  releaseAnimationLease,
  subscribeAnimationLeases,
} from './playerLease'
import {
  protectedPixelRects,
  quantizeFrameStep,
  resolveRendererAnimationPlayback,
  sampleLightDriftState,
  samplePendulumTransform,
  sampleShimmerState,
  sampleSpriteSheetFrame,
  type CanvasSize,
} from './proceduralMath'
import './animation.css'

interface MediaEntry {
  key: string
  mediaUrl: string | undefined
  status: 'loading' | 'ready' | 'error'
  kind: 'image' | 'video'
  img?: HTMLImageElement
  video?: HTMLVideoElement
}

export interface WorldAnimationLayerProps {
  animation: WorldSceneAnimationView | null | undefined
  surface: WorldAnimationSurface
  snapshot: AppSnapshot
  occluded?: boolean
  objectPosition?: string
  className?: string
}

function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const clean = hex.startsWith('#') ? hex.slice(1) : hex
  const value = Number.parseInt(clean, 16)
  return {
    r: (value >> 16) & 255,
    g: (value >> 8) & 255,
    b: value & 255,
  }
}

function compositeMode(blendMode: 'screen' | 'soft-light' | 'normal'): GlobalCompositeOperation {
  if (blendMode === 'normal') return 'source-over'
  return blendMode
}

function pixelRect(
  rect: { x: number; y: number; width: number; height: number },
  canvas: CanvasSize,
): { x: number; y: number; width: number; height: number } {
  return {
    x: rect.x * canvas.width,
    y: rect.y * canvas.height,
    width: rect.width * canvas.width,
    height: rect.height * canvas.height,
  }
}

function disposeMediaEntry(entry: MediaEntry): void {
  if (entry.video) {
    entry.video.pause()
    entry.video.removeAttribute('src')
    entry.video.load()
  }
}

function useReducedMotionPreference(): boolean {
  const [reduced, setReduced] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
      : false,
  )
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined
    const media = window.matchMedia('(prefers-reduced-motion: reduce)')
    const sync = () => setReduced(media.matches)
    sync()
    media.addEventListener('change', sync)
    return () => media.removeEventListener('change', sync)
  }, [])
  return reduced
}

function useDocumentVisibility(): boolean {
  const [visible, setVisible] = useState(() =>
    typeof document !== 'undefined' ? document.visibilityState === 'visible' : true,
  )
  useEffect(() => {
    if (typeof document === 'undefined') return undefined
    const sync = () => setVisible(document.visibilityState === 'visible')
    sync()
    document.addEventListener('visibilitychange', sync)
    return () => document.removeEventListener('visibilitychange', sync)
  }, [])
  return visible
}

export function WorldAnimationLayer({
  animation,
  surface,
  snapshot,
  occluded = false,
  objectPosition,
  className,
}: WorldAnimationLayerProps) {
  const reducedMotion = useReducedMotionPreference()
  const documentVisible = useDocumentVisibility()
  const ownerRef = useRef<symbol>(Symbol(`world-animation-${surface}`))
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const mediaRef = useRef<Map<string, MediaEntry>>(new Map())
  const startMsRef = useRef<number | null>(null)
  const [mediaRevision, setMediaRevision] = useState(0)

  useEffect(() => {
    const cache = mediaRef.current
    const needed = new Map<
      string,
      { assetKey: string; mime: 'image/png' | 'image/webp' | 'video/webm'; width: number; height: number; mediaUrl?: string }
    >()
    if (animation) {
      for (const layer of animation.layers) {
        if (!layer.visibility.surfaces.includes(surface)) continue
        for (const asset of collectLayerAssetViews(layer.spec)) {
          needed.set(`${asset.mime}:${asset.assetKey}`, asset)
        }
      }
    }

    for (const [id, entry] of [...cache.entries()]) {
      if (!needed.has(id)) {
        disposeMediaEntry(entry)
        cache.delete(id)
      }
    }

    for (const [id, asset] of needed.entries()) {
      const current = cache.get(id)
      if (current && current.mediaUrl !== asset.mediaUrl) {
        disposeMediaEntry(current)
        cache.delete(id)
      }
      const existing = cache.get(id)
      if (existing) {
        // Snapshot updates create fresh `animation` object references while assets are still decoding;
        // promote any entry whose underlying element finished loading between effect passes.
        if (
          existing.status === 'loading' &&
          ((existing.kind === 'video' && existing.video && existing.video.readyState >= 2) ||
            (existing.kind === 'image' && existing.img && existing.img.complete && existing.img.naturalWidth > 0))
        ) {
          existing.status = 'ready'
          setMediaRevision((n) => n + 1)
        }
        continue
      }
      const url = animationAssetSrc(asset.assetKey, asset.mime, asset.mediaUrl)
      if (!url) {
        cache.set(id, { key: id, mediaUrl: asset.mediaUrl, status: 'error', kind: asset.mime === 'video/webm' ? 'video' : 'image' })
        continue
      }
      if (asset.mime === 'video/webm') {
        const video = document.createElement('video')
        video.muted = true
        video.loop = true
        video.playsInline = true
        video.preload = 'auto'
        const entry: MediaEntry = { key: id, mediaUrl: asset.mediaUrl, status: 'loading', kind: 'video', video }
        cache.set(id, entry)
        video.onloadeddata = () => {
          if (cache.get(id) !== entry) return
          if (entry.status !== 'ready') {
            entry.status = 'ready'
            setMediaRevision((n) => n + 1)
          }
        }
        video.onerror = () => {
          if (cache.get(id) !== entry) return
          entry.status = 'error'
          setMediaRevision((n) => n + 1)
        }
        video.src = url
        video.load()
        if (video.readyState >= 2 && entry.status === 'loading') {
          entry.status = 'ready'
          setMediaRevision((n) => n + 1)
        }
      } else {
        const img = new Image()
        const entry: MediaEntry = { key: id, mediaUrl: asset.mediaUrl, status: 'loading', kind: 'image', img }
        cache.set(id, entry)
        img.onload = () => {
          if (cache.get(id) !== entry) return
          if (entry.status !== 'ready') {
            entry.status = 'ready'
            setMediaRevision((n) => n + 1)
          }
        }
        img.onerror = () => {
          if (cache.get(id) !== entry) return
          entry.status = 'error'
          setMediaRevision((n) => n + 1)
        }
        img.src = url
        if (img.complete && img.naturalWidth > 0 && entry.status === 'loading') {
          entry.status = 'ready'
          setMediaRevision((n) => n + 1)
        }
      }
    }
  }, [animation, surface])

  useEffect(() => () => {
    releaseAnimationLease(surface, ownerRef.current)
    for (const entry of mediaRef.current.values()) disposeMediaEntry(entry)
    mediaRef.current.clear()
  }, [surface])

  const missingLayerIds = useMemo(() => {
    if (!animation) return []
    const cache = mediaRef.current
    const missing: string[] = []
    for (const layer of animation.layers) {
      if (!layer.visibility.surfaces.includes(surface)) continue
      const assets = collectLayerAssetViews(layer.spec)
      for (const asset of assets) {
        const id = `${asset.mime}:${asset.assetKey}`
        const cached = cache.get(id)
        if (cached?.status === 'error' || (!cached && !animationAssetSrc(asset.assetKey, asset.mime, asset.mediaUrl))) {
          missing.push(layer.id)
          break
        }
      }
    }
    return missing
    // mediaRevision intentionally triggers recomputation when preloaded assets settle or fail
  }, [animation, surface, mediaRevision])

  const decision: WorldAnimationPlaybackDecision = useMemo(
    () => resolveRendererAnimationPlayback(animation, {
      surface,
      activeWindowMode: snapshot.windows?.mode ?? 'book',
      reducedMotion,
      lightsOut: snapshot.companion.lightsOut,
      sleeping: snapshot.companion.pose === 'sleeping',
      documentVisible,
      occluded,
      missingLayerIds,
    }),
    [
      animation,
      surface,
      snapshot.windows?.mode,
      reducedMotion,
      snapshot.companion.lightsOut,
      snapshot.companion.pose,
      documentVisible,
      occluded,
      missingLayerIds,
    ],
  )

  useEffect(() => {
    const owner = ownerRef.current
    if (!animation || decision.mode === 'static-fallback') {
      releaseAnimationLease(surface, owner)
      for (const entry of mediaRef.current.values()) {
        entry.video?.pause()
      }
      return undefined
    }

    const clearRects = protectedPixelRects(animation.protectedRegions, animation.canvas)

    const drawFrame = (nowMs: number) => {
      const canvas = canvasRef.current
      if (!canvas) return
      const ctx = canvas.getContext('2d')
      if (!ctx) return
      if (startMsRef.current === null) startMsRef.current = nowMs
      const elapsedMs = Math.max(0, nowMs - startMsRef.current)

      ctx.setTransform(1, 0, 0, 1, 0, 0)
      ctx.globalCompositeOperation = 'source-over'
      ctx.globalAlpha = 1
      ctx.clearRect(0, 0, canvas.width, canvas.height)

      const media = mediaRef.current
      const lookupReady = (assetKey: string, mime: 'image/png' | 'image/webp' | 'video/webm'): MediaEntry | null => {
        const entry = media.get(`${mime}:${assetKey}`)
        return entry?.status === 'ready' ? entry : null
      }

      for (const layer of decision.activeLayers) {
        const spec = layer.spec
        if (spec.kind === 'pendulum') {
          const clean = lookupReady(spec.cleanPlateAsset.assetKey, spec.cleanPlateAsset.mime)?.img
          const layerImg = lookupReady(spec.layerAsset.assetKey, spec.layerAsset.mime)?.img
          if (!clean || !layerImg) continue
          const sample = samplePendulumTransform(spec, elapsedMs, layer.loop, animation.canvas)
          ctx.save()
          ctx.globalCompositeOperation = 'source-over'
          ctx.globalAlpha = 1
          ctx.drawImage(clean, sample.regionPx.x, sample.regionPx.y, sample.regionPx.width, sample.regionPx.height)
          ctx.beginPath()
          ctx.rect(sample.regionPx.x, sample.regionPx.y, sample.regionPx.width, sample.regionPx.height)
          ctx.clip()
          ctx.translate(sample.pivotPx.x, sample.pivotPx.y)
          ctx.rotate(sample.angleRad)
          ctx.translate(-sample.pivotPx.x, -sample.pivotPx.y)
          ctx.drawImage(layerImg, sample.regionPx.x, sample.regionPx.y, sample.regionPx.width, sample.regionPx.height)
          ctx.restore()
          continue
        }

        if (spec.kind === 'light-drift') {
          const state = sampleLightDriftState(spec, elapsedMs, layer.loop, animation.canvas)
          ctx.save()
          ctx.globalCompositeOperation = compositeMode(spec.blendMode)
          ctx.beginPath()
          ctx.rect(state.regionPx.x, state.regionPx.y, state.regionPx.width, state.regionPx.height)
          ctx.clip()
          if (spec.layerAsset) {
            const img = lookupReady(spec.layerAsset.assetKey, spec.layerAsset.mime)?.img
            if (img) {
              ctx.globalAlpha = state.opacity
              ctx.drawImage(
                img,
                state.regionPx.x + state.offsetX,
                state.regionPx.y + state.offsetY,
                state.regionPx.width,
                state.regionPx.height,
              )
            }
          } else {
            const rgb = hexToRgb(spec.tintHex)
            for (const spot of state.spots) {
              const r0 = Math.max(0, spot.radius * (1 - spec.softness) * 0.4)
              const grad = ctx.createRadialGradient(spot.cx, spot.cy, r0, spot.cx, spot.cy, Math.max(1, spot.radius))
              grad.addColorStop(0, `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${spot.alpha})`)
              grad.addColorStop(1, `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, 0)`)
              ctx.fillStyle = grad
              ctx.beginPath()
              ctx.arc(spot.cx, spot.cy, spot.radius, 0, Math.PI * 2)
              ctx.fill()
            }
          }
          ctx.restore()
          continue
        }

        if (spec.kind === 'shimmer') {
          const state = sampleShimmerState(spec, elapsedMs, layer.loop, animation.canvas)
          ctx.save()
          ctx.globalCompositeOperation = compositeMode(spec.blendMode)
          ctx.beginPath()
          ctx.rect(state.regionPx.x, state.regionPx.y, state.regionPx.width, state.regionPx.height)
          ctx.clip()
          if (spec.layerAsset) {
            const img = lookupReady(spec.layerAsset.assetKey, spec.layerAsset.mime)?.img
            if (img) {
              ctx.globalAlpha = state.opacity
              ctx.drawImage(img, state.regionPx.x, state.regionPx.y, state.regionPx.width, state.regionPx.height)
            }
          } else {
            const rgb = hexToRgb(spec.tintHex)
            for (const glint of state.glints) {
              ctx.save()
              ctx.translate(glint.cx, glint.cy)
              ctx.rotate(glint.rotationRad)
              ctx.scale(1.6, 0.55)
              const grad = ctx.createRadialGradient(0, 0, 0, 0, 0, Math.max(1, glint.radius))
              grad.addColorStop(0, `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${glint.alpha})`)
              grad.addColorStop(1, `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, 0)`)
              ctx.fillStyle = grad
              ctx.beginPath()
              ctx.arc(0, 0, glint.radius, 0, Math.PI * 2)
              ctx.fill()
              ctx.restore()
            }
          }
          ctx.restore()
        }
      }

      // Clear protected character regions right after exterior overlays so they stay unintruded
      // while subsequent character micro-motion layers (sprite-sheet / webm-clip) render intact.
      if (clearRects.length > 0) {
        ctx.setTransform(1, 0, 0, 1, 0, 0)
        ctx.globalCompositeOperation = 'source-over'
        ctx.globalAlpha = 1
        for (const rect of clearRects) {
          ctx.clearRect(rect.x, rect.y, rect.width, rect.height)
        }
      }

      for (const layer of decision.activeLayers) {
        const spec = layer.spec
        if (spec.kind === 'sprite-sheet') {
          const img = lookupReady(spec.sheetAsset.assetKey, spec.sheetAsset.mime)?.img
          if (!img) continue
          const targetPx = pixelRect(spec.targetRegion, animation.canvas)
          const sample = sampleSpriteSheetFrame(spec, elapsedMs, layer.loop)
          const srcA = sample.rectForFrame(sample.primaryIndex)
          ctx.save()
          ctx.globalCompositeOperation = 'source-over'
          ctx.beginPath()
          ctx.rect(targetPx.x, targetPx.y, targetPx.width, targetPx.height)
          ctx.clip()
          ctx.globalAlpha = sample.primaryAlpha
          ctx.drawImage(img, srcA.x, srcA.y, srcA.width, srcA.height, targetPx.x, targetPx.y, targetPx.width, targetPx.height)
          if (sample.secondaryIndex !== null && sample.secondaryAlpha > 0) {
            const srcB = sample.rectForFrame(sample.secondaryIndex)
            ctx.globalAlpha = sample.secondaryAlpha
            ctx.drawImage(img, srcB.x, srcB.y, srcB.width, srcB.height, targetPx.x, targetPx.y, targetPx.width, targetPx.height)
          }
          ctx.restore()
          continue
        }

        if (spec.kind === 'webm-clip') {
          const video = lookupReady(spec.clipAsset.assetKey, spec.clipAsset.mime)?.video
          if (video && video.readyState >= 2) {
            const targetPx = pixelRect(spec.targetRegion, animation.canvas)
            ctx.save()
            ctx.globalCompositeOperation = 'source-over'
            ctx.beginPath()
            ctx.rect(targetPx.x, targetPx.y, targetPx.width, targetPx.height)
            ctx.clip()
            ctx.drawImage(video, targetPx.x, targetPx.y, targetPx.width, targetPx.height)
            ctx.restore()
          }
        }
      }
      canvas.dataset.photoReady = 'true'
    }

    if (decision.mode === 'paused') {
      releaseAnimationLease(surface, owner)
      for (const entry of mediaRef.current.values()) {
        entry.video?.pause()
      }
      drawFrame(performance.now())
      return undefined
    }

    acquireAnimationLease(surface, owner)
    for (const layer of decision.activeLayers) {
      if (layer.spec.kind === 'webm-clip') {
        const entry = mediaRef.current.get(`${layer.spec.clipAsset.mime}:${layer.spec.clipAsset.assetKey}`)
        if (entry?.video && entry.status === 'ready') {
          void entry.video.play().catch(() => {})
        }
      }
    }

    let rafId = 0
    let lastDrawMs: number | null = null
    let stopped = false

    const tick = (nowMs: number) => {
      if (stopped || !hasAnimationLease(surface, owner)) return
      const step = quantizeFrameStep(nowMs, lastDrawMs, decision.maxFps)
      if (step.shouldDraw) {
        lastDrawMs = step.nextLastDrawMs
        drawFrame(nowMs)
      }
      if (!stopped && hasAnimationLease(surface, owner)) {
        rafId = requestAnimationFrame(tick)
      }
    }

    const unsubscribe = subscribeAnimationLeases(() => {
      if (!hasAnimationLease(surface, owner) && rafId) {
        cancelAnimationFrame(rafId)
        rafId = 0
      }
    })

    drawFrame(performance.now())
    rafId = requestAnimationFrame(tick)

    return () => {
      stopped = true
      unsubscribe()
      if (rafId) cancelAnimationFrame(rafId)
      releaseAnimationLease(surface, owner)
      for (const entry of mediaRef.current.values()) {
        entry.video?.pause()
      }
    }
  }, [animation, decision, surface, mediaRevision])

  if (decision.mode === 'static-fallback') {
    if (decision.reason === 'no-animation') return null
    return (
      <div
        className={className ? `world-animation-layer ${className}` : 'world-animation-layer'}
        data-photo-omit
        data-surface={surface}
        data-playback-mode="static-fallback"
        data-playback-reason={decision.reason}
        data-degraded-layers={decision.degradedLayerIds.join(',')}
        hidden
        aria-hidden
      />
    )
  }

  return (
    <div
      className={className ? `world-animation-layer ${className}` : 'world-animation-layer'}
      data-photo-omit
      data-surface={surface}
      data-playback-mode={decision.mode}
      data-playback-reason={decision.reason}
      data-active-layers={decision.activeLayers.map((layer) => layer.id).join(',')}
      data-degraded-layers={decision.degradedLayerIds.join(',')}
      aria-hidden
    >
      <canvas
        ref={canvasRef}
        className="world-animation-canvas"
        width={animation!.canvas.width}
        height={animation!.canvas.height}
        data-photo-ready="true"
        style={objectPosition ? { objectPosition } : undefined}
      />
    </div>
  )
}
