import type { Daypart, PublicError } from './state'
import type { VisualLateReason } from './atelier-rc1'
import type { WorldDraftStage, WorldDraftSurfaceTrace } from './world-runtime'

/**
 * Unified dual-tier visual slot (Tier 0 offline paper + Tier 1 async Atelier RC1),
 * four-purpose spoiler-free Lightbox contract, and product-level Atelier settings view.
 */

export interface Tier0PaperArtifactSpec {
  entityId: string
  stateRevision: number
  /** Parameterized offline paper variant (e.g. 'bookmark-flat', 'bookmark-creased', 'oak-leaf-half-penciled', 'oak-leaf-colored', 'footpath-pencil-draft', 'hanaikada-band'). */
  variant: string
  label: string
  /** High-contrast dark ink outline guarantee for red-green color-weakness readability. */
  contrastOutline: true
  caption?: string
}

export interface Tier0PaperSpec {
  backdropKey: string
  backdropMediaUrl?: string | null
  placeId: string
  placeLabel: string
  daypart: Daypart
  weather?: string
  artifacts: readonly Tier0PaperArtifactSpec[]
  worldDraftStage?: WorldDraftStage
  surfaceTraces?: readonly WorldDraftSurfaceTrace[]
}

export interface Tier1CandidateView {
  candidateId: string
  runId?: string
  /** Opaque client-scoped token fetched via bridge.readAtelierAsset; never a filesystem path. */
  viewToken: string
  mediaUrl?: string | null
  width: number
  height: number
  sceneId: string
  sceneRevision: number
  intentGen: number
  placement: 'current-candidate' | 'historical-late'
  lateReason?: VisualLateReason
  status: 'pending_review' | 'adopted' | 'stashed' | 'rejected'
  createdAtMs: number
  /** Pending first-appearance residents in this candidate eligible for reference solidification. */
  debutCharacters?: readonly { externalId: string; label: string }[]
  /** Smart framing default: true for clear face/portrait shots, false for distant ELS/LS or headless CU shots. */
  defaultSolidifyDebut?: boolean
}

export type Tier1AtelierStatus =
  | 'off'
  | 'idle'
  | 'queued'
  | 'rendering'
  | 'ready_candidate'
  | 'adopted'
  | 'refused_local_only'
  | 'failed'

export interface Tier1AtelierState {
  status: Tier1AtelierStatus
  adoptedCandidate?: Tier1CandidateView | null
  pendingCandidates: readonly Tier1CandidateView[]
  historicalLateCount: number
  activeRunId?: string | null
  refusalReason?: string
  error?: PublicError
}

export interface PageVisualSlot {
  slotId: string
  worldId: string
  branchId: string
  epoch: number
  dayOfBook: number
  atTick: number
  eventId: string | null
  sceneId: string
  sceneRevision: number
  observerId: string
  perspective: 'first_person' | 'third_person'
  /** Always-present offline paper representation. Full storytelling works with Atelier off. */
  tier0Paper: Tier0PaperSpec
  /** Asynchronous Atelier RC1 illustration state for this exact page slot. */
  tier1Atelier: Tier1AtelierState
  canRequestRender: boolean
  /** Read-only fallback for legacy history/photo PNGs preserved in older .lca-save archives. */
  legacyHistoryPhotoUrl?: string | null
}

export type LightboxPurpose =
  | 'inspect_original'
  | 'review_candidate'
  | 'receive_gift'
  | 'propose_world_detail'

/**
 * Strictly typed by opening purpose so historical inspection (inspect_original)
 * never ships future revision tabs or spoilers into the DOM.
 */
export type LightboxOpenPayload =
  | {
      purpose: 'inspect_original'
      slotId: string
      entityId: string
      stateRevision: number
      artifactVariant: string
      labelAtPage: string
      pageDay: number
      caption?: string
      mediaUrl?: string | null
      todayMarginalia?: { recognizedLabel: string; recognizedDay: number; note?: string }
    }
  | {
      purpose: 'review_candidate'
      slotId: string
      pageDay: number
      candidate: Tier1CandidateView
      tier0FallbackLabel: string
    }
  | {
      purpose: 'receive_gift'
      giftId: string
      label: string
      status: 'proposed' | 'making' | 'ready' | 'given'
      mediaUrl?: string | null
      sourceSummary?: string
    }
  | {
      purpose: 'propose_world_detail'
      enabled: false
      reason: 'disabled-in-v1'
    }

export type AtelierMode = 'off' | 'manual_stamp' | 'daily_budget_auto'
export type AtelierConnectionStatus =
  | 'disconnected'
  | 'connecting'
  | 'ready_local'
  | 'ready_external'
  | 'paused_external_escalation'
  | 'error'

export type VisualSnapshotV2Role = 'place' | 'person' | 'prop' | 'phenomenon'

export interface VisualSnapshotV2Summary {
  snapshotId: string
  format: 'visual-snapshot/2'
  placeId: string
  observerId?: string
  viewMode: 'first_person' | 'third_person'
  roleCounts: Record<VisualSnapshotV2Role, number>
  distribution: 'local_only' | 'atelier_rc1_eligible'
}

export interface AtelierSettingsView {
  /** Safe display folder label only; never exposes DPAPI tokens or full secret paths. */
  workspaceLabel: string | null
  /** Active installation source: built-in packaged runtime vs user-picked external folder. */
  source?: 'builtin' | 'external' | 'none'
  /** True when bundled/staged built-in Atelier runtime is available on disk. */
  builtinAvailable?: boolean
  /** True when the managed built-in Atelier Python daemon is currently awake on loopback. */
  daemonRunning?: boolean
  connected: boolean
  status: AtelierConnectionStatus
  mode: AtelierMode
  targetMode?: 'local' | 'external' | null
  release?: string | null
  targetEpoch?: number | null
  dailyCap: number
  usedToday: number
  inFlightCount: number
  pendingReviewCount: number
  recoveredOrderCount?: number
  unreconciledOrderCount?: number
  lastError?: PublicError
}

export interface AtelierAssetRead {
  viewToken: string
  mime: 'image/png' | 'image/webp'
  dataUrl: string
  width: number
  height: number
}

export type WorldAtelierCommand =
  | { type: 'atelier.workspace.pick' }
  | { type: 'atelier.workspace.use_builtin' }
  | { type: 'atelier.workspace.disconnect' }
  | { type: 'atelier.studio.open' }
  | { type: 'atelier.mode.set'; mode: AtelierMode; dailyCap?: number }
  | { type: 'atelier.external.confirm'; confirm: boolean }
  | {
      type: 'atelier.slot.render'
      slotId: string
      branchId?: string
      dayOfBook?: number
      atTick?: number
      eventId?: string
      observerId?: string
    }
  | {
      type: 'atelier.candidate.decide'
      slotId: string
      candidateId: string
      decision: 'adopt' | 'stash' | 'reject'
      /** Explicit user override on whether adopting this candidate also solidifies debut character sheets. */
      solidifyDebut?: boolean
    }

export type BookmarkPaper = 'ivory-rounded' | 'brown-pressed' | 'grey-punched'

/** Maps canonical bookstore bookmark appearance text to its Tier 0 paper variant (renderer-safe, zero Zod). */
export function bookmarkPaper(item: import('./world').WorldItemRecord): BookmarkPaper | undefined {
  if (item.kind !== 'lca.place.bookstore.bookmark' || item.source.packId !== 'lca.place.bookstore' ||
    item.worldId !== 'local' || item.authority !== 'local-rule' || item.instance?.templateId !== item.kind) return
  switch (item.instance.appearance) {
    case '米白纸面有细细的纤维，顶端剪成圆角。': return 'ivory-rounded'
    case '浅褐色的窄纸条，边沿略有压痕。': return 'brown-pressed'
    case '淡灰纸面很平整，一端留着小小的圆孔。': return 'grey-punched'
  }
}
