import type { IllustrationScene, WorldOutingRecord } from '../../shared'
import { digest } from '../life/ledger'
import { shop } from '../life/story'
import type { IllustrationAlbum } from '../world/illustrations'
import { illustrationMoment } from '../world/illustration-origin'
import { markedPng } from './illustration-png'

export function lastObservedScene(book: string, outings: readonly WorldOutingRecord[], place: string): IllustrationScene | null {
  const trip = outings.findLast(trip => trip.place === place && !!trip.visit?.details.length)
  const detail = trip?.visit?.details[0]
  return trip && detail ? { schemaVersion: 1, ...illustrationMoment(book, trip, 'detail', detail),
    observer: 'taozi', subjects: [] } : null
}

/** Runs only with a synthetic developer book and an explicit, finite fixture selection. */
export function stageFixtures(album: IllustrationAlbum, book: string, outings: readonly WorldOutingRecord[], selection?: string) {
  if (!selection || !/^[ABC]{1,3}$/.test(selection)) return
  const scene = lastObservedScene(book, outings, shop)
  if (!scene) return
  for (const code of selection) {
    const variant = 'ABC'.indexOf(code)
    const hash = digest(book + ':' + scene.occurrenceId + ':' + code)
    const id = [hash.slice(0, 8), hash.slice(8, 12), '5' + hash.slice(13, 16), '8' + hash.slice(17, 20), hash.slice(20, 32)].join('-')
    if (album.has(id)) continue
    const [width, height] = [[960, 480], [480, 800], [640, 640]][variant]
    album.stage({ scene, intentHash: digest('fixture-' + code), release: 'V' + (variant + 1), source: 'fixture' },
      markedPng(width, height, variant, true), id)
  }
}
