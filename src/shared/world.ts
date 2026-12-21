import type { Daypart, GiftObjectId, LifeWorkView } from './state'
import type { ContentPackDependency, ContentPackHostApi, ContentPackRasterMime, ContentPackRetention } from './content-packs'
import type { BookReadingView } from './world-reading'
import type { WorldAttendance, WorldChoiceView, WorldPersonView, WorldPlaceContent, WorldSouvenirInstance, WorldVisitDecision, WorldVisitRecord } from './world-visits'

export const WORLD_AUTHORITIES = ['local-rule', 'external-observation', 'work-receipt', 'presentation'] as const
export type WorldAuthority = typeof WORLD_AUTHORITIES[number]
export const LOCAL_WORLD_ID = 'local' as const
/** IDs are data, not a list of installed places. Validate format at the boundary, membership in main. */
export type WorldId = string
export type WorldPlaceId = string
export type WorldSouvenirId = string
export type WorldArtDaypart = Exclude<Daypart, 'morning'>

/** The sole compatibility table. New records always use the canonical IDs. */
export const LEGACY_WORLD_IDS = {
  places: {
    coast: 'lca.place.coast', swing: 'lca.place.swing', bookstore: 'lca.place.bookstore',
    cafe: 'lca.place.cafe', rooftop: 'lca.place.rooftop', store: 'lca.place.store', shore: 'lca.place.coast',
  },
  souvenirs: { shell: 'lca.place.coast.shell', leaf: 'lca.place.swing.leaf' },
} as const

export function canonicalPlaceId(id: string): WorldPlaceId {
  return Object.hasOwn(LEGACY_WORLD_IDS.places, id) ? LEGACY_WORLD_IDS.places[id as keyof typeof LEGACY_WORLD_IDS.places] : id
}
export function canonicalSouvenirId(id: string): WorldSouvenirId {
  return Object.hasOwn(LEGACY_WORLD_IDS.souvenirs, id) ? LEGACY_WORLD_IDS.souvenirs[id as keyof typeof LEGACY_WORLD_IDS.souvenirs] : id
}

export interface WorldPackSource { kind: 'pack'; packId: string; packVersion: string }
export interface WorldProvenance { worldId: WorldId; authority: WorldAuthority; source: WorldPackSource }
export interface WorldText { zh: string }
export interface WorldSouvenirDefinition {
  id: WorldSouvenirId
  name: WorldText
  /** Optional pack-supplied raster asset ID; falls back to `sketch` when absent or unloaded. */
  art?: string
  sketch: GiftObjectId
  reading?: 'bind-local-text'
}
export interface WorldPlaceDefinition {
  id: WorldPlaceId
  name: WorldText
  note: WorldText
  walk: boolean
  art?: Record<WorldArtDaypart, string>
  souvenirs: WorldSouvenirDefinition[]
  content?: WorldPlaceContent
}
/** Content manifest for both builtin and verified installable content packs. */
export interface WorldContentManifest {
  lca: 2
  id: string
  version: string
  uses: ['world']
  content: { places: string[]; assets: string; animations?: string }
  name?: WorldText
  description?: WorldText
  hostApi?: ContentPackHostApi
  dependencies?: ContentPackDependency[]
  retention?: ContentPackRetention
}
export interface WorldAwayArt {
  key: string
  focus: string
  align: 'xMidYMid' | 'xMaxYMid' | 'xMinYMid'
  lighting: 'ambient' | 'baked-night'
  mediaUrl?: string
}
export type WorldAssetDefinition = Omit<WorldAwayArt, 'key' | 'mediaUrl'> & { id: string; sha256: string } & (
  | { builtin: string; file?: never }
  | {
      file: string
      builtin?: never
      mime?: ContentPackRasterMime
      bytes?: number
      width?: number
      height?: number
    }
)
export interface WorldSouvenirAsset {
  id: string
  file: string
  mime: 'image/png' | 'image/webp'
  sha256: string
  bytes?: number
  width: number
  height: number
}
export type WorldAnimationLayerAsset = {
  id: string
  mime: 'image/png' | 'image/webp' | 'video/webm'
  sha256: string
  width: number
  height: number
} & (
  | { builtin: string; file?: never }
  | { file: string; builtin?: never; bytes?: number }
)
export interface WorldAssets {
  assets: WorldAssetDefinition[]
  souvenirs?: WorldSouvenirAsset[]
  animationLayers?: WorldAnimationLayerAsset[]
}

/** Deliberately omits pack files, hashes and executable content. */
export interface WorldSouvenirView {
  id: WorldSouvenirId
  name: string
  sketch: GiftObjectId
  assetToken?: string | null
  mediaUrl?: string | null
  reading?: 'bind-local-text'
}
export interface WorldPlaceView {
  id: WorldPlaceId
  worldId: WorldId
  name: string
  note: string
  souvenirs: readonly WorldSouvenirView[]
  hasArt: boolean
}
export interface WorldView { places: readonly WorldPlaceView[] }

/** Persisted minimal display nameplate so uninstalled mods degrade to readable keepsake tombstones. */
export interface WorldItemTombstone {
  name: string
  placeLabel: string
  worldLabel: string
  sketchFallback: GiftObjectId
}

/** Canonical persisted contracts. The legacy LifeView stays available until consumers migrate. */
export interface WorldOutingRecord extends WorldProvenance {
  id: string
  place: WorldPlaceId
  startsAtMs: number
  returnsAtMs: number
  acquiredAtMs: number
  /** A planned souvenir, not proof that it was acquired. */
  item: WorldSouvenirId | null
  status: 'proposed' | 'away' | 'returned' | 'cut_short' | 'cancelled'
  settledAtMs: number | null
  offline: boolean
  /** Absent on legacy records: do not manufacture details or events. */
  visit?: WorldVisitRecord
  /** Absent on solo or legacy visits without recorded participation. */
  attendance?: WorldAttendance[]
}
export interface WorldItemRecord extends WorldProvenance {
  id: string
  outingId: string
  dayKey: string
  place: WorldPlaceId
  /** Kept as kind for journal compatibility; new values are souvenir IDs, not sketch names. */
  kind: WorldSouvenirId
  acquiredAtMs: number
  display: 'desk' | 'drawer'
  /** Absent on legacy items; existing kind/source/time remain the only known facts. */
  instance?: WorldSouvenirInstance
  /** Subsequent damage in the item's own coordinates. Never rewrite the acquired instance. */
  crease?: { atMs: number; corner: 'bottom-right' }
  /** Preserved display label when the originating Place Pack or remote world mod is removed. */
  tombstone?: WorldItemTombstone
  /** External item identity for remote-world keepsake projections; never implies local tradable inventory. */
  externalItemId?: string
}
export interface WorldLifeState {
  dayKey: string
  userSchedule: 'auto' | 'work' | 'rest'
  locationId: 'room' | WorldPlaceId
  settledUntilMs: number
  agenda: { kind: 'read' | 'write' | 'walk'; atMs: number; state: 'planned' | 'settled' | 'skipped' }[]
  outings: WorldOutingRecord[]
  items: WorldItemRecord[]
  decisions?: WorldVisitDecision[]
}
/** A source-only developer book. Text and time choices come from the main process. */
export interface BookLabView {
  /** Only present in the isolated interlude experiment. No future outcome is projected. */
  interlude?: {
    skips: readonly { label: string; atMs: number }[]
    last?: {
      fromMs: number
      untilMs: number
      before: string
      after: string
      outcome: 'quiet' | 'progress' | 'revisit' | 'expired'
      entries: BookLabView['entries']
    }
  }
  remarkToday: boolean
  next: { atMs: number; label: string }
  thought: string
  pending: 'explore' | 'meet' | 'revisit' | null
  causeId: string | null
  entries: readonly {
    id: string; atMs: number; text: string
    kind: 'road' | 'meeting' | 'bookmark' | 'revisit' | 'interruption' | 'expired'
    witnesses: readonly ('taozi' | 'shopkeeper')[]
  }[]
}
export interface WorldStoryView {
  pending: 'meet' | 'revisit' | null
  firstMeeting?: { id: string; atMs: number; text: string; dayOnly?: boolean }
  latest?: { id: string; atMs: number; text: string; dayOnly?: boolean }
}
export interface WorldInterludeView {
  fromDay: string
  untilDay: string
  entries: readonly { visitId: string; dayKey: string; place: string; text: string }[]
}
/** A transient browsing surface. Never replaces the current location or creates a trip. */
export interface WorldScenePreview {
  id: string
  outingId: string
  place: WorldPlaceId
  label: string
  dayKey: string
  detail?: string
  art: WorldAwayArt | null
}
export interface WorldLifeView extends Omit<WorldLifeState, 'agenda' | 'outings' | 'items'> {
  preview?: WorldScenePreview
  story?: WorldStoryView
  interludes?: readonly WorldInterludeView[]
  people?: readonly WorldPersonView[]
  choices?: readonly WorldChoiceView[]
  bookLab?: BookLabView
  agenda: Readonly<WorldLifeState['agenda']>
  outings: readonly WorldOutingRecord[]
  items: readonly WorldItemRecord[]
  work?: LifeWorkView
  readings?: readonly BookReadingView[]
  retainedSouvenirMedia?: Readonly<Record<string, string>>
}
export type WorldOutingInput = Omit<WorldOutingRecord, keyof WorldProvenance> & Partial<WorldProvenance>
export type WorldItemInput = Omit<WorldItemRecord, keyof WorldProvenance> & Partial<WorldProvenance>
export interface WorldLifeInput extends Omit<WorldLifeState, 'outings' | 'items'> {
  outings: WorldOutingInput[]
  items: WorldItemInput[]
}
