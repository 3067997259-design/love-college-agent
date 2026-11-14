import type { AppSnapshot, WorldAwayArt } from '../../../../shared'
import { awaySceneSrc } from './awayAssets'

export function awayArtUrl(art?: WorldAwayArt | null): string | undefined {
  if (!art) return undefined
  return art.mediaUrl ?? awaySceneSrc(art.key)
}

/** Main chooses the scene. UI only checks whether the projected asset key or content-pack URL is resolvable. */
export function resolveAwayArt(companion: Pick<AppSnapshot['companion'], 'locationId' | 'awayArt'>) {
  const art = companion.awayArt
  return companion.locationId !== 'room' && art && awayArtUrl(art) ? art : null
}
