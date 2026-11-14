import type {
  WorldAnimationAssetView,
  WorldAnimationLayerSpecView,
  WorldAnimationMediaMime,
} from '../../../../shared/world-animations'

const LAYER_ASSETS = import.meta.glob<string>('../../assets/character/taozi/away/layers/*.{png,webp,webm}', {
  eager: true,
  import: 'default',
})

const AWAY_PNG_ASSETS = import.meta.glob<string>('../../assets/character/taozi/away/*.png', {
  eager: true,
  import: 'default',
})

const LAYER_BY_FILE = new Map(
  Object.entries(LAYER_ASSETS).map(([path, src]) => [path.split('/').pop() ?? path, src]),
)

const AWAY_BY_FILE = new Map(
  Object.entries(AWAY_PNG_ASSETS).map(([path, src]) => [path.split('/').pop() ?? path, src]),
)

function extensionForMime(mime: WorldAnimationMediaMime): 'png' | 'webp' | 'webm' {
  switch (mime) {
    case 'image/png': return 'png'
    case 'image/webp': return 'webp'
    case 'video/webm': return 'webm'
  }
}

/** Resolve a bundled away-layer or content-pack media URL strictly from exact key + declared MIME extension. */
export function animationAssetSrc(assetKey: string, mime: WorldAnimationMediaMime, mediaUrl?: string): string | undefined {
  if (mediaUrl) return mediaUrl
  const filename = `${assetKey}.${extensionForMime(mime)}`
  const layerMatch = LAYER_BY_FILE.get(filename)
  if (layerMatch) return layerMatch
  if (mime === 'image/png') return AWAY_BY_FILE.get(filename)
  return undefined
}

/** Collect every media asset referenced by an animation layer spec. */
export function collectLayerAssetViews(spec: WorldAnimationLayerSpecView): WorldAnimationAssetView[] {
  switch (spec.kind) {
    case 'pendulum': return [spec.layerAsset, spec.cleanPlateAsset]
    case 'light-drift':
    case 'shimmer': return spec.layerAsset ? [spec.layerAsset] : []
    case 'sprite-sheet': return [spec.sheetAsset]
    case 'webm-clip': return [spec.clipAsset]
  }
}
