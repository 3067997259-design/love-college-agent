import { z } from 'zod'

const opaqueToken = z.string().min(8).max(128).regex(/^[A-Za-z0-9:_-]+$/)
const eventKeySchema = z.string().min(1).max(96).regex(/^[A-Za-z0-9:_-]+$/)
const orderIdSchema = z.uuid()

export const visualAtelierEventKindSchema = z.enum(['empty', 'aisle', 'duo', 'after-duo', 'unrelated'])
export type VisualAtelierEventKind = z.infer<typeof visualAtelierEventKindSchema>

/**
 * Isolated V04-A developer-book-only commands.
 * Main process owns native path pickers, trusted install root verification,
 * confirmation tokens, compilation and RC1 transport; renderer never sends
 * filesystem paths, keys, prompts or raw targets.
 */
export const visualAtelierCommandSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('developer.visual04a.pick-root') }),
  z.strictObject({ type: z.literal('developer.visual04a.pick-workspace') }),
  z.strictObject({ type: z.literal('developer.visual04a.clear-workspace') }),
  z.strictObject({ type: z.literal('developer.visual04a.unbind-root') }),
  z.strictObject({ type: z.literal('developer.visual04a.check-capabilities') }),
  z.strictObject({
    type: z.literal('developer.visual04a.set-enabled'),
    enabled: z.boolean(),
    confirmToken: opaqueToken.optional(),
  }),
  z.strictObject({ type: z.literal('developer.visual04a.set-paused'), paused: z.boolean() }),
  z.strictObject({ type: z.literal('developer.visual04a.emit-event'), event: visualAtelierEventKindSchema }),
  z.strictObject({ type: z.literal('developer.visual04a.select-event'), eventKey: eventKeySchema }),
  z.strictObject({
    type: z.literal('developer.visual04a.submit'),
    confirmToken: opaqueToken,
    redraw: z.boolean().optional(),
  }),
  z.strictObject({
    type: z.literal('developer.visual04a.reconcile'),
    orderId: orderIdSchema,
    manualUnknown: z.boolean().optional(),
  }),
  z.strictObject({ type: z.literal('developer.visual04a.reclaim'), orderId: orderIdSchema }),
  z.strictObject({ type: z.literal('developer.visual04a.arm-drop-duo'), armed: z.boolean() }),
])

export type VisualAtelierCommand = z.infer<typeof visualAtelierCommandSchema>

export interface VisualAtelierCapabilitySummary {
  protocol: string
  workflow: string
  supportsScene: boolean
  /** First 8 hex chars of workspace_id only; never the full raw workspace id or path. */
  workspaceShort: string
  release: string
  epoch: number
  mode: 'local' | 'external'
  checkedAtMs: number
}

export interface VisualAtelierErrorNotice {
  /** Concise human-readable cause (Cherry Studio pattern). */
  summary: string
  /** Stable machine code for expansion panel; never includes secrets or OS paths. */
  code: string
  http?: number | null
  detail?: string
}

export interface VisualAtelierEventItem {
  eventKey: string
  kind: VisualAtelierEventKind
  label: string
  sceneId: string
  revision: number
  atMs: number
  orderable: boolean
}

export interface VisualAtelierSelectedSummary {
  eventKey: string
  label: string
  placeTitle: string
  perspective: 'first_person' | 'third_person'
  subjectsCount: number
  slotId: string
  revision: number
  intentGen: number
  canSubmit: boolean
  reason?: string
}

export interface VisualAtelierOrderSummary {
  orderId: string
  opAliasShort: string
  label: string
  slotId: string
  sceneId: string
  revision: number
  intentGen: number
  perspective: 'first_person' | 'third_person'
  state: string
  placement: 'current-candidate' | 'historical-late' | null
  lateReason: 'event-advanced' | 'revision-superseded' | 'intent-replaced' | null
  release: string | null
  hasRunId: boolean
  errorCategory: string | null
  cause: string | null
  httpStatus: number | null
  recordedState: 'delivered' | null
  canReconcile: boolean
  canReclaim: boolean
  atMs: number
}

/**
 * Safe book-only projection for the V04-A / V04-B isolated Atelier lab.
 * Absent from normal books, mini window, overlays, debug MCP, models and plugins.
 */
export interface VisualAtelierView {
  /** Only set for the dedicated, per-scene external lab. Never a supplier credential. */
  external?: { scene: 'aisle' | 'duo'; remaining: 0 | 1; confirming: boolean; reason: string | null }
  enabled: boolean
  paused: boolean
  rootBound: boolean
  rootFingerprintShort: string | null
  workspaceBound: boolean
  workspaceShortId: string | null
  capabilities: VisualAtelierCapabilitySummary | null
  blockedReason: string | null
  lastError: VisualAtelierErrorNotice | null
  /** Opaque confirmation token bound to the current verified target, client window and selected intent. */
  confirmToken: string | null
  oneShotDropDuoArmed: boolean
  activeBranchId: string
  liveSlot: {
    slotId: string
    eventId: string
    sceneId: string
    revision: number
    intentGen: number
    label: string
  } | null
  selectedEventKey: string | null
  selectedSummary: VisualAtelierSelectedSummary | null
  events: readonly VisualAtelierEventItem[]
  orders: readonly VisualAtelierOrderSummary[]
  counts: {
    capabilities: number
    submitAttempts: number
    accepted: number
    lookup: number
    status: number
    image: number
    currentCandidates: number
    historicalLate: number
  }
}
