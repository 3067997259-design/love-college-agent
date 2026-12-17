import { createHash, randomUUID } from 'node:crypto'
import { assessSceneObservation, sceneInspectionSchema, type SceneBrief } from '../../shared/world-scenes'
import type { Clock } from '../clock'
import type { SceneGate, SceneInspector } from '../artifacts/scene-gate'
import { sanitizePngChunks } from './flare-image-provider'
import { paperCloseup, readPaperCloseup } from './paper'

const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
type Correction = 'lighting' | 'unexpected-content'

/** One run spans both provider reservations. Never expose the brief, original
 * provider judgment or a previous observation to the independent reader. */
export function createVisitReview(options: {
  brief: SceneBrief
  briefHash: string
  clock: Clock
  inspect?: SceneInspector
  valid(): boolean
}) {
  const { brief, clock, inspect, valid } = options
  if (brief.kind !== 'visit-scene') throw new Error('INVALID_VISIT')
  const paper = brief.items.find(row => row.bookmark)?.bookmark?.paper
  let inspections = 0, repaired = false, correction: Correction | undefined
  const gate: SceneGate = async (candidate, request, reviewDeadlineAtMs) => {
    correction = undefined
    if (request.cache?.parametersHash !== options.briefHash || request.cache.visitId !== brief.visitId || !valid()) return
    const clean = sanitizePngChunks(candidate)
    let bytes = paper ? paperCloseup(paper, brief.daypart, clean).bytes : clean
    while (inspections < 2 && valid() && clock.nowMs() < reviewDeadlineAtMs) {
      inspections++
      const requestId = randomUUID(), imageHash = hash(bytes), start = clock.nowMs()
      if (!inspect) {
        if (!paper) return
        const identified = readPaperCloseup(bytes)
        if (identified?.paper !== paper || identified.daypart !== brief.daypart) return
        return { bytes, receipt: {
          policy: 'paper-v1', visitId: brief.visitId, briefHash: options.briefHash, requestHash: request.requestHash,
          imageHash, observer: 'local.paper-pixels.v1', observationId: requestId, observedAtMs: clock.nowMs(),
        } }
      }
      let stop: (() => void) | undefined
      const raw = await Promise.race([
        inspect({ png: Buffer.from(bytes), requestId, deadlineAtMs: reviewDeadlineAtMs }),
        new Promise<undefined>(resolve => { stop = clock.after(reviewDeadlineAtMs - start, () => resolve(undefined)) }),
      ]).catch(() => undefined).finally(() => stop?.())
      if (!valid() || clock.nowMs() >= reviewDeadlineAtMs) return
      const parsed = sceneInspectionSchema.safeParse(raw)
      if (!parsed.success) continue
      const { bookmarks, continuity, daypart, ...observation } = parsed.data
      if (observation.imageHash !== imageHash || observation.observer.requestId !== requestId ||
        observation.atMs < start || observation.atMs > clock.nowMs()) continue
      const assessment = assessSceneObservation(observation, {
        version: '1.0.0', depictsCharacter: false, expectedRibbonScreenSide: 'not-visible', expectedFacing: 'front', bookRequired: false,
      })
      // Unknown evidence can justify a second look at these bytes, never another generation.
      if (assessment.state === 'needs-human' || !bookmarks || daypart === 'uncertain' || continuity === 'uncertain') continue
      const lighting = daypart !== brief.daypart || observation.light === 'inconsistent'
      if (lighting || assessment.state === 'reject') {
        if (inspections < 2) correction = lighting ? 'lighting' : 'unexpected-content'
        return
      }
      if (continuity !== 'consistent' || (paper ? bookmarks.length !== 1 || bookmarks[0] !== paper : bookmarks.length !== 0)) {
        if (!paper || repaired || inspections >= 2) return
        repaired = true
        // Expand the protected border and replay the original paper, never
        // use the failed composite as the source of truth.
        bytes = paperCloseup(paper, brief.daypart, clean, true).bytes
        continue
      }
      return { bytes, receipt: {
        policy: 'paper-v1', visitId: brief.visitId, briefHash: options.briefHash,
        requestHash: request.requestHash, imageHash, observer: observation.observer.model,
        observationId: requestId, observedAtMs: observation.atMs,
      } }
    }
  }
  return { gate, get correction() { return correction } }
}
