import type { Daypart } from './state'
import type { WorldPlaceId, WorldProvenance, WorldSouvenirId, WorldText } from './world'

export const WORLD_VISIT_RULE_VERSION = '1.0.0' as const
export const WORLD_DECISION_REASONS = ['free-time', 'invitation', 'working', 'sleeping', 'lights-out', 'already-away', 'pending-plan', 'already-visited', 'outside-hours', 'no-destination', 'prefers-staying', 'prefers-later'] as const
export type WorldDecisionReason = typeof WORLD_DECISION_REASONS[number]

/** Host-only call context, carried separately from AppCommand/tool arguments. Never persisted/replayed. */
export interface WorldLifeActionContext {
  turnId: string
  /** Assigned by the host from the current authored input, never an argument a tool can supply. */
  userMessageId?: string
}

/** Actor identity is scoped to one book. A role or a display name is not an identity. */
export type WorldActorId = 'taozi' | 'user' | `person:${string}`
/** Candidates describe a possible activity. No witness, promise or future event follows from this alone. */
export interface WorldActivityIntent {
  schemaVersion: 1
  actorId: WorldActorId
  participantIds: WorldActorId[]
  purpose: 'walk' | 'explore' | 'visit'
  causeId?: string
}

/** Presence on a particular outing. Only observations made during this interval can be co-witnessed.
 * The host appends actual observation IDs. Looking at a picture or receiving a retelling is separate. */
export interface WorldAttendance {
  actorId: WorldActorId
  arrival: 'departure' | 'join'
  joinedAtMs: number
  leftAtMs: number | null
  end: 'leave' | 'return' | 'disconnect' | 'interrupted' | null
  witnessedIds: string[]
}

/** A content pool is declarative data. Cooldowns count departed visits to this place, not proposals. */
export interface WorldPoolEntry { id: string; weight: number; cooldownVisits: number }
export interface WorldDetailTemplate extends WorldPoolEntry { text: WorldText }
export interface WorldEventTemplate extends WorldPoolEntry {
  text: WorldText
  /** Empty means any selected detail / any daypart. No executable conditions. */
  detailIds: string[]
  dayparts: Daypart[]
  souvenirId: WorldSouvenirId | null
}
export interface WorldSouvenirTemplate {
  id: WorldSouvenirId
  name: WorldText
  appearances: WorldText[]
}
export interface WorldPlaceContent {
  schemaVersion: 1
  details: WorldDetailTemplate[]
  events: WorldEventTemplate[]
  souvenirs: WorldSouvenirTemplate[]
}

export interface WorldInvitation {
  id: string
  requestedAtMs: number
  requestedPlaceId: WorldPlaceId | null
}
export interface WorldVisitPlan { outingId: string; placeId: WorldPlaceId; notBeforeMs: number; expiresAtMs: number }
interface WorldDecisionBase extends WorldProvenance {
  schemaVersion: 1
  id: string
  ruleVersion: string
  dayKey: string
  decidedAtMs: number
  /** null means autonomous; a suggestion is evidence of an invitation, never of a departure. */
  invitation: WorldInvitation | null
  /** Pre-14 books have no known intended company. */
  intent?: WorldActivityIntent
  reason: WorldDecisionReason
  explanation: string
}
export type WorldVisitDecision = WorldDecisionBase & (
  | { outcome: 'accepted'; plan: WorldVisitPlan; suggestedAtMs: null }
  | { outcome: 'declined'; plan: null; suggestedAtMs: null }
  | { outcome: 'rescheduled'; plan: null; suggestedAtMs: number }
)

/** IDs identify occurrences. Their provenance/world/visit are inherited from the owning outing. */
export interface WorldDetailFact { id: string; templateId: string; atMs: number; text: string }
/** A specific exchange witnessed by Taozi and just this participant.
 * Contacts inherit the source, place and time of the observed event. */
export interface WorldContact {
  schemaVersion: 1
  role: 'keeper' | 'visitor'
  /** A witnessed exchange. Older encounters never acquire one retroactively. */
  exchange?: 'invitation' | 'guidance' | 'friendship'
  firstEventId: string
  previousEventId: string | null
  label: string
  text: string
}
/** A reason for a departure. It says nothing about who will be there. */
export interface WorldChoice {
  schemaVersion: 1
  kind: 'exhibit' | 'leaves' | 'compare' | 'buds'
  causeEventId: string
  reason: string
}
export interface WorldFinding {
  kind: 'guided' | 'solo' | 'curious' | 'rest' | 'friends' | 'apart' | 'buds'
  text: string
}
export interface WorldChoiceView {
  dayKey: string
  causeDayKey: string
  place: WorldPlaceId
  reason: string
  finding?: string
  interrupted: boolean
}
export interface WorldEventFact extends WorldDetailFact {
  detailFactIds: string[]
  contacts?: WorldContact[]
  finding?: WorldFinding
}
export interface WorldEncounterView {
  eventId: string
  dayKey: string
  label: string
  text: string
}
export interface WorldPersonView {
  id: string
  role: WorldContact['role']
  /** Neither participant has introduced themselves by name. */
  name: null
  first: WorldEncounterView
  latest: WorldEncounterView
}
export interface WorldSelectionHistory { visitIndex: number; detailIds: string[]; eventIds: string[] }
export interface WorldVisitSelection {
  ruleVersion: string
  /** sha256 of owner, world, place, day, outing ID and rule version; never expose the owner itself. */
  seed: string
  visitIndex: number
  daypart: Daypart
  /** Bounded cooldown input snapshot, ordered by visit index. */
  recent: WorldSelectionHistory[]
  detailCooldownFallback: boolean
  eventCooldownFallback: boolean
}
export interface WorldSelectedSouvenir { templateId: WorldSouvenirId; name: string; appearance: string }
export interface WorldPlannedEvent {
  templateId: string
  text: string
  atMs: number
  detailFactIds: string[]
  souvenir: WorldSelectedSouvenir | null
}
export interface WorldVisitRecord {
  schemaVersion: 1
  choice?: WorldChoice
  /** An intended encounter only. Knowledge requires the matching observed event. */
  story?: { kind: 'road' | 'meeting' | 'revisit'; causeId: string | null }
  decisionId: string | null
  departedAtMs: number
  selection: WorldVisitSelection
  /** A selected future event is not a fact until its threshold is reached during this visit. */
  plannedEvent: WorldPlannedEvent | null
  details: WorldDetailFact[]
  events: WorldEventFact[]
}
/** Identity, world/source, acquisition timestamp and display location live on WorldItemRecord. */
export interface WorldSouvenirInstance extends WorldSelectedSouvenir {
  schemaVersion: 1
  visitId: string
  eventId: string
  origin: string
}
