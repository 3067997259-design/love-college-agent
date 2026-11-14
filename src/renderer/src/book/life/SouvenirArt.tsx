import { useEffect, useState } from 'react'
import type { AppBridge, WorldSouvenirView } from '../../../../shared'
import { ObjectSketch } from './objects'
import { builtinSouvenirSrc } from './souvenirAssets'

const assetCache = new Map<string, string>()

export function SouvenirArt({
  souvenirId,
  hasArt = false,
  sketch,
  mediaUrl,
  assetToken,
  bridge,
  className,
  drawing = false,
}: {
  souvenirId?: string | null
  hasArt?: boolean
  sketch: WorldSouvenirView['sketch']
  mediaUrl?: string | null
  assetToken?: string | null
  bridge?: AppBridge
  className?: string
  drawing?: boolean
}) {
  const [src, setSrc] = useState<string | null>(() => (assetToken ? assetCache.get(assetToken) ?? null : null))
  const [failedUrl, setFailedUrl] = useState<string | null>(null)

  useEffect(() => {
    if (!assetToken || typeof bridge?.readExtensionAsset !== 'function') {
      setSrc(null)
      return
    }
    const cached = assetCache.get(assetToken)
    if (cached) {
      setSrc(cached)
      return
    }
    let cancelled = false
    void bridge.readExtensionAsset(assetToken).then((result) => {
      if (cancelled) return
      if (result.ok) {
        const dataUri = `data:${result.mime};base64,${result.base64}`
        if (assetCache.size >= 128) assetCache.delete(assetCache.keys().next().value!)
        assetCache.set(assetToken, dataUri)
        setSrc(dataUri)
      } else {
        setSrc(null)
      }
    }).catch(() => {
      if (!cancelled) setSrc(null)
    })
    return () => { cancelled = true }
  }, [assetToken, bridge])

  const resolvedSrc = mediaUrl ?? src ?? (hasArt ? builtinSouvenirSrc(souvenirId) : undefined)
  if (resolvedSrc && resolvedSrc !== failedUrl) {
    return (
      <img
        className={className}
        src={resolvedSrc}
        alt=""
        draggable={false}
        data-drawing={drawing || undefined}
        onError={() => setFailedUrl(resolvedSrc)}
      />
    )
  }
  return <ObjectSketch kind={sketch} className={className} drawing={drawing} />
}
