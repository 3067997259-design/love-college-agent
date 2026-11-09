import type { AppSnapshot } from '../../../../shared'
import { awaySceneSrc } from './awayAssets'

/** Main chooses the scene. UI only checks whether the projected asset key is actually bundled. */
export function resolveAwayArt(companion: Pick<AppSnapshot['companion'], 'locationId' | 'awayArt'>) {
  const art = companion.awayArt
  return companion.locationId !== 'room' && art && awaySceneSrc(art.key) ? art : null
}
