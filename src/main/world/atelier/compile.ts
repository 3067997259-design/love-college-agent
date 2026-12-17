import { extensionDigest } from '../../../../dsh/lca-bridge/v2-files.js'
import {
  visualContactSchema, visualSnapshotSchema, visualSourceSchema,
  type VisualActor, type VisualContact, type VisualOrigin, type VisualSnapshot, type VisualSource,
} from '../../../shared/visual-scene'
import { illustrationSceneSchema, type IllustrationScene } from '../../../shared/world-illustrations'
import type { Clock } from '../../clock'

type Selection = { origin: VisualOrigin; revision: number; observer: VisualActor | null }
/** The reader supplies the event-era cast and the relevant contact chains,
 * never today's resident directory or text from a conversation. */
export type ObservationReader = {
  book: string
  clock: Pick<Clock, 'nowMs'>
  read(origin: VisualOrigin, revision: number): { source: VisualSource; contacts: readonly VisualContact[] } | null
  allows(scene: IllustrationScene): boolean
}
export type CompiledScene = Readonly<{ snapshot: VisualSnapshot; sceneHash: string }>
const compiled = new WeakSet<CompiledScene>()
export const isCompiled = (value: CompiledScene) => compiled.has(value)
function immutable<T>(input: T): T {
  if (input && typeof input === 'object') {
    for (const value of Object.values(input)) immutable(value)
    Object.freeze(input)
  }
  return input
}
const reject = (): never => { throw Error('VISUAL_SOURCE_INVALID') }
type Pair = VisualContact['pair']
const pairKey = ([a, b]: Pair) => a < b ? a + '/' + b : b + '/' + a

/** At most one contact per pair and event. Repeated projections of the same
 * record count once. An incomplete chain yields no number, including 1. */
function relations(source: VisualSource, participants: VisualActor[], records: readonly VisualContact[]) {
  const { origin, sequence } = source
  const included = new Set(participants)
  const groups = new Map<string, Map<string, VisualContact>>()
  if (records.length > 4096) reject()
  for (const record of records) {
    const r = visualContactSchema.parse(record)
    if (r.book !== origin.book || r.worldId !== origin.worldId ||
        r.atMs > origin.atMs || r.sequence > sequence || !r.pair.every(id => included.has(id))) continue
    const key = pairKey(r.pair)
    if (r.pair[1] < r.pair[0]) r.pair.reverse()
    const group = groups.get(key) ?? new Map<string, VisualContact>()
    const same = group.get(r.eventId)
    if (same && extensionDigest(same) !== extensionDigest(r)) reject()
    group.set(r.eventId, r)
    groups.set(key, group)
  }
  const rows: VisualSnapshot['relations'] = []
  for (let i = 0; i < participants.length; i++) for (const other of participants.slice(i + 1)) {
    const pair: Pair = [participants[i], other]
    const group = groups.get(pairKey(pair))
    const latest = group?.get(origin.occurrenceId)
    if (origin.occurrence !== 'event' || !group || !latest) {
      rows.push({ pair, encounter: null, evidence: null })
      continue
    }
    if (latest.atMs !== origin.atMs || latest.sequence !== sequence) reject()
    const chain = [...group.values()].sort((a, b) => a.sequence - b.sequence)
    let complete = true
    for (const [index, row] of chain.entries()) {
      const previous = chain[index - 1]
      if (previous && (previous.sequence >= row.sequence || previous.atMs > row.atMs)) reject()
      if (row.previous === 'unknown' || (row.previous?.eventId ?? null) !== (previous?.eventId ?? null)) complete = false
    }
    rows.push({ pair, encounter: complete ? chain.length : null, evidence: extensionDigest(chain) })
  }
  return rows
}

function compile(selection: Selection, reader: ObservationReader): CompiledScene {
  const origin = visualSourceSchema.shape.origin.parse(selection.origin)
  if (origin.book !== reader.book || origin.atMs > reader.clock.nowMs()) return reject()
  const evidence = reader.read(origin, selection.revision)
  if (!evidence) return reject()
  const source = visualSourceSchema.parse(evidence.source)
  if (extensionDigest(origin) !== extensionDigest(source.origin) || source.revision !== selection.revision) return reject()
  const cast = new Map(source.cast.map(figure => [figure.actorId, figure]))
  const views = new Map(source.views.map(view => [view.observer, view]))
  if (cast.size !== source.cast.length || views.size !== source.views.length) return reject()
  const view = views.get(selection.observer)
  if (!view || (view.observer && view.visible.includes(view.observer))) return reject()
  const { observer, visible, framing, object, emotion } = view
  const pov = observer && cast.get(observer)
  // The old empty landscape observation has no portrait record for Taozi.
  // Maintain that provenance without fabricating a label, face or costume.
  if (observer && !pov && !(observer === 'taozi' && framing === 'landscape' && !visible.length && !emotion)) return reject()
  if (framing === 'eye-level' && !pov) return reject()
  if (framing === 'third-person' && observer !== null) return reject()
  const participants = observer ? [observer, ...visible] : visible
  if (emotion && (!participants.includes(emotion.owner) || emotion.atEvent !== origin.occurrenceId ||
    emotion.source === 'unspoken' && emotion.owner !== observer)) return reject()
  const figures = visible.map(id => cast.get(id) ?? reject())
  const scene = illustrationSceneSchema.parse({ ...origin, observer,
    subjects: figures.map(({ actorId, appearanceHash }) => ({ actorId, appearanceHash })) })
  if (!reader.allows(scene)) return reject()
  const snapshot = visualSnapshotSchema.parse({
    version: 'lca.visual-scene/1', scene, revision: source.revision, sequence: source.sequence,
    environment: source.environment, framing, object, emotion, figures,
    observer: pov ? { actorId: pov.actorId, revision: pov.revision, label: pov.label, appearanceHash: pov.appearanceHash } : null,
    relations: relations(source, participants, evidence.contacts),
  })
  const value = immutable({ snapshot, sceneHash: extensionDigest(snapshot) })
  compiled.add(value)
  return value
}

/** Fail closed at the observation boundary. Validation errors must not include
 * names, evidence, or untrusted values in application logs. */
export function compileScene(selection: Selection, reader: ObservationReader): CompiledScene | null {
  try { return compile(selection, reader) } catch { return null }
}
