// Isolated observations for V03 / V04. Nothing here is installed in a book,
// discovered from a provider or imported from the Atelier checkout.
import { extensionDigest as hash } from '../../dsh/lca-bridge/v2-files.js'
import type { RenderProtocol, VisualContact, VisualDisclosure, VisualSource, VisualWorkflow } from '../../src/shared/visual-scene'
import type { Rc1Target, VisualRc1Mapping } from '../../src/shared/atelier-rc1'
import { compileScene, type CompiledScene } from '../../src/main/world/atelier/compile'
import { adaptScene, adaptSceneRc1 } from '../../src/main/world/atelier/adapt'

export const book = hash('synthetic-v03-book')
export const qingxi = 'person:' + hash([book, 'first-contact'])
export const visitor = 'person:' + hash([book, 'new-contact'])
export const look = { qingxi: hash('summer'), taozi: hash('spring'), visitor: hash('white'), changed: hash('winter') }
export const reference = { taozi: hash('reference-1'), qingxi: hash('reference-2'), visitor: hash('reference-3'), changed: hash('reference-4') }
export const qingxiBody = {
  request: '以桃子的视角，看到书架间踮着脚尖够书的晴汐。',
  context: { place: 'library', observer: '桃子', subject: '晴汐', encounter: 2, time: 'afternoon', emotion: '意外重逢时的短暂迟疑' },
}
const origin = (placeId: string, eventId: string, atMs: number) => ({
  schemaVersion: 1 as const, book, worldId: 'local', packId: placeId, placeId, packVersion: '1.0.0',
  visitId: 'visit-' + eventId, occurrence: 'event' as const, occurrenceId: eventId, atMs,
})

export function libraryEvidence() {
  const source: VisualSource = {
    origin: origin('lca.place.library', 'encounter-2', 70), sequence: 5, revision: 3,
    environment: { kind: 'library', time: 'afternoon' },
    cast: [
      { actorId: 'taozi', label: '桃子', revision: 2, appearanceHash: look.taozi, position: 'aisle', action: 'hold-book' },
      { actorId: qingxi, label: '晴汐', revision: 1, appearanceHash: look.qingxi, position: 'between-shelves', action: 'reach-for-book' },
      { actorId: visitor, label: '叶子', revision: 1, appearanceHash: look.visitor, position: 'window', action: 'turn-around' },
    ],
    views: [
      { observer: 'taozi', visible: [qingxi], framing: 'eye-level', object: null,
        emotion: { owner: 'taozi', source: 'disclosed', feeling: 'unexpected-reunion', atEvent: 'encounter-2' } },
      { observer: qingxi, visible: ['taozi'], framing: 'eye-level', object: null, emotion: null },
      { observer: visitor, visible: [qingxi], framing: 'eye-level', object: null, emotion: null },
    ],
  }
  const contacts: VisualContact[] = [
    { book, worldId: 'local', pair: ['taozi', qingxi], eventId: 'encounter-1', atMs: 10, sequence: 1, previous: null },
    { book, worldId: 'local', pair: [qingxi, 'taozi'], eventId: 'encounter-2', atMs: 70, sequence: 5, previous: { eventId: 'encounter-1' } },
    { book, worldId: 'local', pair: ['taozi', visitor], eventId: 'encounter-2', atMs: 70, sequence: 5, previous: null },
    { book, worldId: 'local', pair: [visitor, qingxi], eventId: 'encounter-2', atMs: 70, sequence: 5, previous: 'unknown' },
  ]
  return { source, contacts }
}

export function libraryWorkflow(protocol: RenderProtocol = '2.1.0-model.1'): VisualWorkflow {
  return { workflow: 'lca-scene', protocol, template: 'library-portrait',
    fields: ['place', 'observer', 'subject', 'encounter', 'time', 'emotion'],
    references: [
      { actorId: qingxi, alias: '晴汐', appearanceHash: look.qingxi, referenceHash: reference.qingxi },
      { actorId: 'taozi', alias: '桃子', appearanceHash: look.taozi, referenceHash: reference.taozi },
      { actorId: visitor, alias: '叶子', appearanceHash: look.visitor, referenceHash: reference.visitor },
    ] }
}

export function observe(evidence = libraryEvidence(), observer: string | null = 'taozi', revision = evidence.source.revision) {
  return compileScene({ origin: evidence.source.origin, revision, observer }, {
    book, clock: { nowMs: () => 100 }, read: () => evidence, allows: () => true,
  })
}

// These synthetic permissions are assembled in test code only.
export function permit(compiled: CompiledScene, workflow: VisualWorkflow, allowEmotion = true): VisualDisclosure {
  const { observer, figures } = compiled.snapshot
  return { book, sceneHash: compiled.sceneHash, workflowHash: hash(workflow), allowEmotion,
    actors: [
      ...(observer ? [{ actorId: observer.actorId, alias: observer.label, referenceHash: null }] : []),
      ...figures.map(row => ({
        actorId: row.actorId, alias: row.label,
        referenceHash: workflow.references.find(item => item.actorId === row.actorId && item.appearanceHash === row.appearanceHash)?.referenceHash ?? null,
      })),
    ] }
}
export function libraryComposition(evidence = libraryEvidence(), observer = 'taozi', workflow = libraryWorkflow()) {
  const compiled = observe(evidence, observer)
  if (!compiled) throw Error('bad synthetic observation')
  const disclosure = permit(compiled, workflow)
  return { compiled, workflow, disclosure }
}
export function libraryPlan(...args: Parameters<typeof libraryComposition>) {
  const { compiled, workflow, disclosure } = libraryComposition(...args)
  return adaptScene(compiled, workflow, disclosure)
}

export function emptyStudy(template: 'coast-empty' | 'bookmark-study', variant: 'original' | 'folded' | 'mirror' = 'original') {
  const coast = template === 'coast-empty', day = variant === 'folded' ? 64 : 13
  const source: VisualSource = {
    origin: origin(coast ? 'lca.place.coast' : 'lca.place.bookstore', 'study-' + day, day),
    revision: variant === 'original' ? 1 : 2, sequence: day, cast: [],
    environment: { kind: coast ? 'coast' : 'window-desk', time: null },
    views: [{ observer: null, visible: [], framing: coast ? 'landscape' : 'tabletop', emotion: null,
      object: coast ? null : { kind: 'round-hole-bookmark', objectId: 'same-bookmark',
        revision: day === 64 ? 2 : 1, appearanceHash: hash(['paper', day]), side: variant === 'mirror' ? 'left' : 'right',
        corner: day === 64 ? 'lower-right-fold' : 'flat' } }],
  }
  const compiled = observe({ source, contacts: [] }, null)
  if (!compiled) throw Error('bad synthetic still life')
  const workflow: VisualWorkflow = { workflow: 'lca-scene', protocol: '2.1.0-model.1', fields: ['place'], references: [], template }
  return adaptScene(compiled, workflow, permit(compiled, workflow, false))
}

export const rc1DefaultTarget: Rc1Target = {
  workspace_id: '11111111111111111111111111111111',
  release: 'V2',
  epoch: 2,
  mode: 'local',
}

export function rc1EmptyEvidence(bookId = book) {
  const source: VisualSource = {
    origin: {
      schemaVersion: 1, book: bookId, worldId: 'local', packId: 'lca.place.library', packVersion: '1.0.0',
      placeId: 'lca.place.library', visitId: 'visit-evt-04', occurrence: 'event', occurrenceId: 'evt-04', atMs: 90,
    },
    revision: 1, sequence: 7,
    environment: { kind: 'library', time: 'afternoon' },
    cast: [],
    views: [{ observer: null, visible: [], framing: 'third-person', emotion: null, object: null }],
  }
  return { source, contacts: [] as VisualContact[] }
}

export function rc1AisleEvidence(bookId = book, qingxiId = qingxi) {
  const source: VisualSource = {
    origin: {
      schemaVersion: 1, book: bookId, worldId: 'local', packId: 'lca.place.library', packVersion: '1.0.0',
      placeId: 'lca.place.library', visitId: 'visit-evt-02', occurrence: 'event', occurrenceId: 'evt-02', atMs: 70,
    },
    revision: 3, sequence: 5,
    environment: { kind: 'library', time: 'afternoon' },
    cast: [
      { actorId: 'taozi', label: '桃子', revision: 2, appearanceHash: look.taozi, position: 'aisle', action: 'hold-book' },
      { actorId: qingxiId, label: '晴汐', revision: 1, appearanceHash: look.qingxi, position: 'between-shelves', action: 'reach-for-book', outfit: 'summer' },
    ],
    views: [
      { observer: 'taozi', visible: [qingxiId], framing: 'eye-level', object: null,
        emotion: { owner: 'taozi', source: 'disclosed', feeling: 'unexpected-reunion', atEvent: 'evt-02' } },
    ],
  }
  const contacts: VisualContact[] = [
    { book: bookId, worldId: 'local', pair: ['taozi', qingxiId], eventId: 'evt-01', atMs: 10, sequence: 1, previous: null },
    { book: bookId, worldId: 'local', pair: [qingxiId, 'taozi'], eventId: 'evt-02', atMs: 70, sequence: 5, previous: { eventId: 'evt-01' } },
  ]
  return { source, contacts }
}

export function rc1DuoEvidence(bookId = book, qingxiId = qingxi, swapped = false) {
  const taoziFig = {
    actorId: 'taozi' as const, label: '桃子', revision: 2, appearanceHash: look.taozi,
    position: (swapped ? 'right' : 'left') as 'left' | 'right',
    action: (swapped ? 'hand-book' : 'receive-book') as 'receive-book' | 'hand-book',
  }
  const qingxiFig = {
    actorId: qingxiId, label: '晴汐', revision: 1, appearanceHash: look.qingxi,
    position: (swapped ? 'left' : 'right') as 'left' | 'right',
    action: (swapped ? 'receive-book' : 'hand-book') as 'receive-book' | 'hand-book',
  }
  const cast = swapped ? [qingxiFig, taoziFig] : [taoziFig, qingxiFig]
  const visible = cast.map(c => c.actorId)
  const source: VisualSource = {
    origin: {
      schemaVersion: 1, book: bookId, worldId: 'local', packId: 'lca.place.library', packVersion: '1.0.0',
      placeId: 'lca.place.library', visitId: 'visit-evt-03', occurrence: 'event', occurrenceId: 'evt-03', atMs: 80,
    },
    revision: 4, sequence: 6,
    environment: { kind: 'library', time: 'afternoon' },
    cast,
    views: [{ observer: null, visible, framing: 'third-person', emotion: null, object: null }],
  }
  const contacts: VisualContact[] = [
    { book: bookId, worldId: 'local', pair: ['taozi', qingxiId], eventId: 'evt-01', atMs: 10, sequence: 1, previous: null },
    { book: bookId, worldId: 'local', pair: ['taozi', qingxiId], eventId: 'evt-03', atMs: 80, sequence: 6, previous: { eventId: 'evt-01' } },
  ]
  return { source, contacts }
}

export function rc1AfterDuoEvidence(bookId = book, qingxiId = qingxi) {
  const source: VisualSource = {
    origin: {
      schemaVersion: 1, book: bookId, worldId: 'local', packId: 'lca.place.library', packVersion: '1.0.0',
      placeId: 'lca.place.library', visitId: 'visit-evt-05', occurrence: 'event', occurrenceId: 'evt-05', atMs: 95,
    },
    revision: 5, sequence: 8,
    environment: { kind: 'library', time: 'afternoon' },
    cast: [
      { actorId: 'taozi', label: '桃子', revision: 2, appearanceHash: look.taozi, position: 'aisle', action: 'hold-book' },
      { actorId: qingxiId, label: '晴汐', revision: 1, appearanceHash: look.qingxi, position: 'aisle', action: 'wait' },
    ],
    views: [{ observer: null, visible: ['taozi', qingxiId], framing: 'third-person', emotion: null, object: null }],
  }
  return { source, contacts: [] as VisualContact[] }
}

export function rc1DemoMapping(
  kind: 'empty' | 'aisle' | 'duo',
  opts?: { bookId?: string; branchId?: string; qingxiId?: string; slotId?: string },
): VisualRc1Mapping {
  const bookId = opts?.bookId ?? book
  const branchId = opts?.branchId ?? 'main'
  const qingxiId = opts?.qingxiId ?? qingxi
  const slotId = opts?.slotId ?? 'slot-library-aisle'
  if (kind === 'empty') {
    return {
      book: bookId, worldId: 'demo', branchId, eventId: 'evt-04', sceneId: 'library', slotId,
      omitPlace: true, omitTime: true, omitEncounter: true, actors: [],
    }
  }
  if (kind === 'aisle') {
    return {
      book: bookId, worldId: 'demo', branchId, eventId: 'evt-02', sceneId: 'library-aisle', slotId,
      placeId: 'library',
      actors: [
        { actorId: 'taozi', publicId: 'taozi', displayName: '桃子' },
        { actorId: qingxiId, publicId: 'qingxi', displayName: '晴汐', outfitId: 'summer' },
      ],
    }
  }
  return {
    book: bookId, worldId: 'demo', branchId, eventId: 'evt-03', sceneId: 'library-aisle', slotId,
    placeId: 'library',
    actors: [
      { actorId: 'taozi', publicId: 'taozi', displayName: '桃子' },
      { actorId: qingxiId, publicId: 'qingxi', displayName: '晴汐' },
    ],
  }
}

export function rc1CompiledPlan(kind: 'empty' | 'aisle' | 'duo', target: Rc1Target = rc1DefaultTarget) {
  const evidence = kind === 'empty' ? rc1EmptyEvidence() : kind === 'aisle' ? rc1AisleEvidence() : rc1DuoEvidence()
  const observer = kind === 'aisle' ? 'taozi' : null
  const compiled = observe(evidence, observer)
  if (!compiled) throw Error(`failed to compile synthetic rc1 ${kind}`)
  return adaptSceneRc1(compiled, rc1DemoMapping(kind), target)
}
