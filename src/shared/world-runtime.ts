import type { Daypart } from './state'

/**
 * Living-world runtime projections, 5-tuple scoped draft keys, cross-wall terminal seats,
 * interactive pencil drafts, and explicit human delegation prompts.
 * Main process owns all world facts, branches, and permissions; renderer receives read-only views.
 */

export type TaoziOccupation = 'idle' | 'pomodoro_focus' | 'user_work' | 'co_attending'
export type TaoziAttendanceState = 'none' | 'proposed' | 'invited' | 'co_attending'
export type TerminalChannelKind = 'private' | 'room_public' | 'resident_dm' | 'letter'
export type WorldDraftStage = 'blank' | 'pencil_draft' | 'committed'
export type WorldDraftSurfaceTrace = 'rain_puddle' | 'footprints'

export interface WorldNowView {
  worldId: string
  branchId: string
  /** Monotonic generation incremented on save restore to reject stale async callbacks/renders. */
  epoch: number
  dayOfBook: number
  dayKey: string
  atTick: number
  daypart: Daypart
  season?: string
  weather?: string
  lightsOutFrozen: boolean
  online: boolean
  /** Whether built-in resident seeds (e.g. Qingxi far-neighbor seed) are enabled for unexpanded town frontiers. */
  builtinResidentSeedsEnabled?: boolean
}

export interface TaoziLiveStatus {
  placeId: string
  placeLabel: string
  inRoom: boolean
  expectedReturnAtMs: number | null
  occupation: TaoziOccupation
  attendance: TaoziAttendanceState
  activitySummary: string
}

export interface TerminalChannelOption {
  channelId: string
  kind: TerminalChannelKind
  label: string
  counterpartActorId?: string
  counterpartLabel?: string
  unreadCount?: number
  readonly?: boolean
}

export interface TerminalSeatView {
  /** 'taozi' for host companion seat, or resident actorId when a resident borrows the terminal. */
  seatActorId: string
  seatActorLabel: string
  isHostCompanion: boolean
  /** 'host' for Taozi's seat, or a unique borrow-session identifier for borrowed resident seats. */
  borrowSessionId: string
  activeChannelId: string
  channels: readonly TerminalChannelOption[]
  /** Hard main-process invariant: borrowed resident seats never receive project workspace access. */
  canUseProjectWorkspace: boolean
  /** Monotonic version incremented on any seat/borrowSession/channel change for pre-send confirmation. */
  addressVersion: number
  borrowedNote?: string
}

export interface BreakHandoffItem {
  id: string
  kind: 'world_note' | 'resident_message' | 'illustration_ready' | 'work_checkpoint'
  summary: string
  atTick: number
  pageDay?: number
  placeLabel?: string
}

export interface BreakHandoffSlipView {
  id: string
  focusIndex: number
  collectedAtMs: number
  /** True when nothing notable arrived during focus; explicitly honors quiet whitespace. */
  quiet: boolean
  items: readonly BreakHandoffItem[]
  dismissed: boolean
}

/** Structured cross-time citation pinned to the exact historical state observed on a page. */
export interface CitedArtifactRef {
  refId: string
  entityId: string
  atTick: number
  stateRevision: number
  pageDay: number
  artifactVariant: string
  labelAtCitation: string
  placeLabel?: string
}

export const CANONICAL_WORLD_ENTITY_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/

const LEGACY_ENTITY_ALIAS_MAP: Readonly<Record<string, string>> = {
  'actor:taozi': 'taozi',
  'resident:taozi': 'taozi',
  'resident:linwan': 'linwan',
  'resident:qingxi': 'qingxi',
  'resident:shopkeeper': 'shopkeeper',
  t: 'taozi',
  q: 'qingxi',
  k: 'shopkeeper',
}

/**
 * Normalizes legacy colon-delimited entity IDs into canonical colon-free IDs
 * shared across LCA, Entelecheia Core v1, and Atelier (`^[a-z0-9][a-z0-9._-]{0,63}$`).
 * Idempotent: calling it twice yields the same string.
 */
export function normalizeWorldEntityId(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return 'entity'
  const direct = LEGACY_ENTITY_ALIAS_MAP[trimmed]
  if (direct) return direct
  const lowered = trimmed
    .toLowerCase()
    .replace(/:/g, '.')
    .replace(/[^a-z0-9._-]+/g, '_')
    .replace(/^[._-]+/, '')
    .slice(0, 64)
  return lowered.length > 0 ? lowered : 'entity'
}

/** 5-tuple scoped draft key: `${bookId}:${branchId}:${seatActorId}:${borrowSessionId}:${channelId}` */
export type ScopedDraftKey = `${string}:${string}:${string}:${string}:${string}`

export interface ScopedDraftKeyParts {
  bookId: string
  branchId: string
  seatActorId: string
  borrowSessionId: string
  channelId: string
}

function sanitizeKeySegment(segment: string): string {
  return segment.replace(/:/g, '_')
}

export function makeScopedDraftKey(parts: ScopedDraftKeyParts): ScopedDraftKey {
  return `${sanitizeKeySegment(parts.bookId)}:${sanitizeKeySegment(parts.branchId)}:${sanitizeKeySegment(parts.seatActorId)}:${sanitizeKeySegment(parts.borrowSessionId)}:${sanitizeKeySegment(parts.channelId)}`
}

export function parseScopedDraftKey(key: string): ScopedDraftKeyParts | null {
  const parts = key.split(':')
  if (parts.length !== 5 || parts.some(p => p.length === 0)) return null
  return {
    bookId: parts[0],
    branchId: parts[1],
    seatActorId: parts[2],
    borrowSessionId: parts[3],
    channelId: parts[4],
  }
}

export interface ScopedDraftAttachmentRef {
  id: string
  displayName: string
  kind: 'file' | 'workspace_mention'
  pathLabel?: string
}

export interface ScopedDraftRecord {
  key: ScopedDraftKey
  text: string
  quotes: readonly CitedArtifactRef[]
  attachments: readonly ScopedDraftAttachmentRef[]
  addressVersion: number
  updatedAtMs: number
}

export interface WorldDraftView {
  draftId: string
  placeId: string
  label: string
  stage: WorldDraftStage
  surfaceTraces: readonly WorldDraftSurfaceTrace[]
  committedDay?: number
  committedByActorId?: string
  witnessedByObserver?: boolean
  note?: string
}

export interface BookPageMoment {
  bookId: string
  branchId: string
  dayOfBook: number
  dayKey: string
  atTick: number
  eventId: string | null
  observerId: string
  isLiveHead: boolean
}

export interface PageActorCardView {
  actorId: string
  /** Observer-relative name valid at this historical page moment; never retroactively overwritten. */
  appellationAtPage: string
  roleNote?: string
  /** Optional collapsed marginalia from today's vantage point (e.g. recognized later on Day 68). */
  todayMarginalia?: { recognizedLabel: string; recognizedDay: number }
}

export interface PageArtifactCardView {
  entityId: string
  labelAtPage: string
  stateRevision: number
  artifactVariant: string
  descriptionAtPage: string
  citable: boolean
  todayMarginalia?: { laterLabel: string; laterDay: number; laterRevision: number }
}

export interface PageNarrativeEntry {
  id: string
  atTick: number
  kind: 'scene' | 'encounter' | 'interlude' | 'draft' | 'artifact' | 'letter'
  summary: string
  placeId?: string
  placeLabel?: string
  witnessIds: readonly string[]
}

export interface BookPageDayIndex {
  dayOfBook: number
  dayKey: string
  hasVisual: boolean
  hasLateCandidate?: boolean
  isInterlude?: boolean
}

export interface BookPageQuery {
  dayOfBook?: number
  dayKey?: string
  atTick?: number
  eventId?: string
  branchId?: string
  observerId?: string
}

export interface BookPageView {
  moment: BookPageMoment
  placeId: string
  placeLabel: string
  daypart: Daypart
  weather?: string
  actors: readonly PageActorCardView[]
  artifacts: readonly PageArtifactCardView[]
  entries: readonly PageNarrativeEntry[]
  worldDraft?: WorldDraftView | null
  visualSlot?: import('./world-atelier').PageVisualSlot
  previousDay: number | null
  nextDay: number | null
  availableDays: readonly BookPageDayIndex[]
}

export interface WorkGrantBoundary {
  requesterId: string
  executorId: 'taozi'
  projectRootLabel: string
  allowedActions: readonly ('read' | 'edit' | 'command' | 'campus_read')[]
  approvalMode: 'per_risky_action' | 'trusted_project'
  expiresAtMs: number
}

export interface WorkGrantSummary {
  grantId: string
  status: 'active' | 'expired' | 'revoked'
  boundary: WorkGrantBoundary
  issuedAtMs: number
}

/** Explicit human confirmation card shown when a turn contains third-party/resident relay or seat boundaries. */
export interface HumanDelegationPromptView {
  promptId: string
  turnId: string
  reason: 'third_party_source' | 'resident_relay' | 'seat_transition' | 'mixed_context'
  summary: string
  requestedTaskSummary: string
  sourceLabels: readonly string[]
  proposedBoundary: WorkGrantBoundary
  createdAtMs: number
  expiresAtMs: number
}

/** 4-facet cross-wall dossier for world residents. Intentionally omits affection meters or unlock scores. */
export interface ResidentCrossWallDossier {
  actorId: string
  currentAppellation: string
  firstMetDay: number | null
  firstMetAppellation?: string
  whoFacet: string
  familiarPlacesFacet: readonly string[]
  recentTraceFacet: string
  sharedHistoryFacet: readonly { dayOfBook: number; summary: string }[]
  canBorrowTerminal: boolean
}

export interface WorldInterludeSummary {
  id: string
  fromDayKey: string
  untilDayKey: string
  fromTick: number
  untilTick: number
  quiet: boolean
  entries: readonly {
    id: string
    dayOfBook: number
    dayKey: string
    placeLabel: string
    summary: string
    witnessedByTaozi: boolean
  }[]
}

export interface SpecimenRevisionEntry {
  revision: number
  dayOfBook: number
  variant: string
  label: string
  note?: string
}

export interface SpecimenShelfEntry {
  entityId: string
  label: string
  placeLabel: string
  acquiredDay: number
  currentRevision: number
  currentVariant: string
  revisions: readonly SpecimenRevisionEntry[]
}

export interface ScheduleChronicleView {
  interludes: readonly WorldInterludeSummary[]
  residents: readonly ResidentCrossWallDossier[]
  specimens: readonly SpecimenShelfEntry[]
}

/** Isolated cross-wall chat message visible ONLY inside the active borrowed resident session. */
export interface ScopedResidentMessageView {
  id: string
  seatActorId: string
  speakerLabel: string
  borrowSessionId: string
  channelId: string
  role: 'user' | 'resident'
  text: string
  atMs: number
  quotes?: readonly CitedArtifactRef[]
}

export interface WorldLiveView {
  engineMode: 'entelecheia-live' | 'legacy-fallback' | 'uninitialized'
  worldNow: WorldNowView
  taozi: TaoziLiveStatus
  terminalSeat: TerminalSeatView
  breakHandoffSlip?: BreakHandoffSlipView | null
  pendingDelegation?: HumanDelegationPromptView | null
  activeWorkGrant?: WorkGrantSummary | null
  chronicle: ScheduleChronicleView
  activeDraft?: WorldDraftView | null
  bookDayRange: { firstDay: number; latestDay: number; totalDays: number }
  /** Indexed pages available for calendar jump from the live spread without opening an old page first. */
  availableDays?: readonly BookPageDayIndex[]
  /** Projected ONLY when `!terminalSeat.isHostCompanion`, strictly scoped to the active borrowSessionId. */
  residentMessages?: readonly ScopedResidentMessageView[]
}

export type WorldRuntimeCommand =
  | { type: 'world.draft.sketch'; placeId: string; label: string; note?: string }
  | { type: 'world.draft.erase'; draftId: string }
  | { type: 'world.draft.commit'; draftId: string }
  | { type: 'world.seat.select'; seatActorId: string; channelId?: string }
  | { type: 'world.seat.return_host' }
  | { type: 'world.channel.select'; channelId: string }
  | { type: 'world.break_slip.dismiss'; slipId: string }
  | { type: 'world.attendance.invite'; placeId: string }
  | { type: 'world.attendance.leave' }
  | { type: 'world.builtin_seeds.set'; enabled: boolean }
  | { type: 'work.delegation.confirm'; promptId: string }
  | { type: 'work.delegation.chat_only'; promptId: string }
  | { type: 'work.delegation.revoke'; grantId?: string }
  | {
      type: 'message.send.scoped'
      text: string
      draftKey: ScopedDraftKey
      expectedAddressVersion: number
      quotes?: readonly CitedArtifactRef[]
      seatActorId?: string
      channelId?: string
    }
