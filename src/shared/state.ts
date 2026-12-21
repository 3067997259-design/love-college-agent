/** Public, serializable UI projections. Never put credentials or raw tool results here. */
import type { CollaborationView } from './collaboration'
import type { ContinuousWorksView } from './continuity'
import type { ExtensionsView } from './extensions'
import type { ExtensionFocusLink } from './extension-ports'
import type { SkillsView } from './skills'
import type { WorldAwayArt, WorldLifeView, WorldOutingRecord, WorldPlaceId, WorldView } from './world'
import type { MemoryEngineStatus, MemoryFactView, MemoryReviewView, MemorySettingsView, RootCompactionOutcome } from './continuity'
export const PROTOCOL_VERSION = 1 as const
export const EXPRESSION_IDS = ['calm', 'smile', 'think', 'worried'] as const
export const DEFAULT_EXPRESSION = 'calm' as const
export const POSE_IDS = ['desk-computer', 'desk-writing', 'facing-user', 'sleeping'] as const
export type KnownExpressionId = typeof EXPRESSION_IDS[number]
export type KnownPoseId = typeof POSE_IDS[number]
export type Daypart = 'morning' | 'day' | 'evening' | 'night'
export type InteractionMode = 'work' | 'quiet' | 'rest'
export type Availability = 'unavailable' | 'unconfigured' | 'connecting' | 'ready' | 'failed'
export type TaskStatus = 'queued' | 'running' | 'waiting-user' | 'cancelling' | 'completed' | 'aborted' | 'failed'
export const PUBLIC_ERROR_CODES = ['invalid-command', 'stale-epoch', 'unavailable', 'not-configured', 'permission-denied', 'connection-failed', 'privacy-unavailable', 'internal',
  'configuration-failed', 'upstream-busy', 'quota-exhausted', 'stream-interrupted', 'invalid-model-output', 'step-limit', 'repeat-limit', 'budget-exceeded',
  'privacy-invalid-output', 'evidence-unavailable', 'stale-candidate', 'export-failed', 'source-blocked',
  'unsupported-file', 'file-too-large', 'file-unreadable', 'document-parse-failed', 'document-interrupted', 'memory-invalid-output', 'context-too-large',
  'mcp-invalid-result', 'operation-cancelled', 'backup-invalid', 'backup-scope-mismatch', 'backup-no-space', 'restore-failed', 'command-encoding-unsupported', 'content-filtered'] as const
export type PublicErrorCode = typeof PUBLIC_ERROR_CODES[number]

export interface PublicError {
  code: PublicErrorCode
  retryable: boolean
  /** Opaque local diagnostic reference, never an exception message or remote response. */
  detailsId?: string
}

/**
 * Scrubbed, user-inspectable diagnostic detail fetched on demand via `readErrorDetail(detailsId)`.
 * Implements the Cherry Studio inline error contract: concise human summary + expandable raw status/code/requestId.
 * Never carries API keys, Bearer tokens, cookies, local user secrets, or full unredacted file paths.
 */
export interface DiagnosticErrorDetail {
  detailsId: string
  recordedAtMs: number
  code: PublicErrorCode
  /** Concise human-readable reason (1–2 sentences, no customer-service boilerplate). */
  summary: string
  /** True when the user's draft text / local files remain intact and untouched. */
  draftPreserved: boolean
  /** Optional explicit safety note (e.g., "你的草稿仍保留在输入框中"). */
  safetyNote?: string
  httpStatus?: number
  /** Upstream provider error code, DSH failure code, or transport code (e.g., ECONNREFUSED, ETIMEDOUT). */
  providerCode?: string
  requestId?: string
  /** Masked host or route identifier only (never secret query strings or full credentials). */
  endpointHost?: string
  model?: string
  /** Bounded, scrubbed excerpt of upstream/runtime diagnostic output (max ~800 chars, secrets redacted). */
  rawExcerpt?: string
  retryable: boolean
}

export interface Scope { userId: string; characterId: string; sessionId: string }
export interface ClockView { nowMs: number; timeZone: string; rate: number; frozen: boolean }
/** D3 attention: the single place that decides what she currently has in hand. */
export type AttentionKind = 'rest' | 'user' | 'task' | 'gift' | 'life' | 'idle'
export interface AttentionView {
  kind: AttentionKind
  pose: 'sleeping' | 'facing-user' | 'desk-computer' | 'desk-writing'
  focusRunning: boolean
}
export interface CompanionView {
  mode: InteractionMode
  lightsOut: boolean
  /** Main-owned sleep, separate from lights/pause. Older snapshots may omit it (awake). */
  sleeping?: boolean
  locationId: string
  pose: string
  expression: string
  daypart: Daypart
  /** Main-owned world projection. Absent on older fixtures; null means no outside art. */
  awayArt?: WorldAwayArt | null
  /** Main-owned finite scene animation projection. Absent on older fixtures; null means static away art only. */
  awayAnimation?: import('./world-animations').WorldSceneAnimationView | null
  /** Meaningful only while the mail capability is ready. Failure is not zero new mail. */
  mailboxUnseen: number
}
export interface PomodoroView {
  phase: 'idle' | 'focus' | 'short-break' | 'long-break'
  status: 'idle' | 'running' | 'paused'
  remainingMs: number
  endsAtMs: number | null
  focusIndex: number
  /** Main derives completed focuses, excluding a currently running/paused focus. Old fixtures may omit it. */
  completedCount?: number
  phaseDurationMs: number
  plannedCount: number
  /** Only confirmed or finished plans; replacing a proposal never changes this field or the current phase. */
  plan?: PomodoroPlanView
  /** Pending user confirmation; a new proposal replaces only this draft. */
  proposal?: PomodoroPlanView
}
export interface PomodoroPlanItem {
  /** Short single-line text, at most 40 Unicode code points; main validates it. */
  text: string
  /** Positive integer; all item counts must sum exactly to plannedCount. */
  count: number
  assist: boolean
}
export interface PomodoroPlanInput {
  label: string
  plannedCount: number
  /** Optional daily tasks; counts include completed and currently running focuses and sum to plannedCount. */
  items?: readonly PomodoroPlanItem[]
  focusDurationMs: number
  shortBreakDurationMs: number
  longBreakDurationMs: number
  longBreakEvery: number
  timing: 'standard' | 'demo' | 'custom'
}
export interface PomodoroPlanView extends PomodoroPlanInput {
  id: string
  createdAtMs: number
  status: 'proposed' | 'confirmed' | 'finished'
  source: 'user' | 'assistant'
  /** Main-bound immutable schedule snapshot. Not accepted in user/model plan input or an external write grant. */
  external?: ExtensionFocusLink
}
export interface PluginView {
  id: string
  name: string
  version: string
  /** One-line manifest description; absent for built-ins without a curated description. */
  description?: string
  source: 'builtin' | 'folder'
  status: 'enabled' | 'disabled' | 'needs-approval' | 'incompatible' | 'failed'
  tools: readonly string[]
  privacy: 'none' | 'optional' | 'always'
  /** Mandatory source isolation cannot be weakened by a plugin preference. */
  privacyLocked?: boolean
  permissions: readonly ('local-code' | 'network' | 'filesystem')[]
  /** Consent is bound to this exact manifest/code revision, never only a plugin name. */
  fingerprint: string
}
export interface RuntimeView {
  plugins: readonly PluginView[]
  developer: {
    mode: 'normal' | 'developer' | 'booth'
    requestedEnabled: boolean
    restartRequired: boolean
    mcpPort?: number
    cdpPort?: number
    sceneId?: string
    error?: PublicError
  }
}
export interface PlanStep { id: string; text: string; status: 'pending' | 'active' | 'done' | 'failed' }
export interface TaskView {
  id: string
  status: TaskStatus
  steps: readonly PlanStep[]
  error?: PublicError
}
/** D2 safety state for the currently running turn: third-party originals were part of its request. */
export interface DegradedView { active: boolean; turnId: string; sources: readonly ('mail' | 'document' | 'web' | 'mcp' | 'plugin' | 'member')[] }
export interface MessageView {
  /** Read-only historical version, excluded from all model context. */
  withdrawn?: boolean
  id: string
  role: 'user' | 'assistant' | 'narrator'
  text: string
  createdAtMs: number
  status: 'streaming' | 'complete' | 'interrupted' | 'undelivered'
  emotion?: string
  /** Code-owned failure narration. No exception body, provider config or model reasoning. */
  failure?: ModelFailureView
  /** An approval LCA asked on her behalf (DSH permissions), and the user's chosen answer: not her words or a typed line. */
  kind?: 'approval' | 'approval-answer'
  /** The user's latest memory-source verdict for one of her replies. */
  feedback?: 'good' | 'bad'
}
export interface ModelFailureView {
  turnId: string
  code: PublicErrorCode
  category: 'configuration' | 'network' | 'upstream' | 'quota' | 'budget' | 'content-filtered' | 'interrupted' | 'invalid-response' | 'execution-guard' | 'internal'
  attemptCount: number
  toolsExecuted: boolean
  httpStatus?: number
  /** Optional original request already visible to the book user. Resending requires user review. */
  sourceMessageId?: string
  /** Original user-selected seen reference. Restore the quote with the question;
   * sending still creates a fresh history.recall and revalidates scope and budgets. */
  sourceRecallAnchor?: RecallAnchor
}
export interface ActivityView {
  id: string
  taskId: string
  toolCallId: string
  templateId: string
  status: 'running' | 'completed' | 'failed' | 'cancelled' | 'unknown'
  /** Validated short fields for a display template; no arguments or raw output. */
  fields: Readonly<Record<string, string | number | boolean>>
  error?: PublicError
  /** When the call started; places a finished turn's folded activities at their spot in the day. */
  startedAtMs?: number
}
export interface CandidateView {
  /** Host projection only. Historical records stay readable without accepting new decisions/exports. */
  readOnly?: boolean
  urgency?: 'normal' | 'reply-today' | 'location-change'
  id: string
  createdAtMs: number
  kind: 'deadline' | 'event'
  title: string
  deadlineIso: string | null
  plannedCompletionIso: string | null
  status: 'candidate' | 'confirmed' | 'changed' | 'ignored'
  eventStartIso?: string
  eventEndIso?: string
  locationText?: string
  /** Present on real IPC snapshots; optional only for older UI fixtures. */
  revision?: number
  source?: 'real' | 'fake'
  /** A changed proposal leaves the previously accepted schedule in force until confirmed. */
  change?: { previousDeadlineIso: string | null; previousEventStartIso?: string; previousEvidenceRef: string }
  /** Validated short label, not a raw subject or sender address. */
  sourceLabel: string
  /** Evidence is fetched separately for the user, never carried into model context. */
  evidenceRef: string
}
export interface DeliveryView {
  id: string
  createdAtMs: number
  artifactId: string
  displayName: string
  kind: 'calendar' | 'markdown' | 'document' | 'gift'
  status: 'ready' | 'failed'
  sourceRefs: readonly string[]
  source?: 'real' | 'fake'
}
export interface EvidenceView {
  subject: string
  senderName: string
  receivedAtMs: number
  excerpt: string
  /** UTF-16 offsets into excerpt; start inclusive, end exclusive. */
  highlights: readonly { start: number; end: number; field: 'deadlineIso' | 'eventStartIso' | 'eventEndIso' | 'locationText' | 'title' }[]
}
export const MAIL_SCENARIO_IDS = ['initial', 'deadline-change', 'malicious', 'privacy-failure', 'empty'] as const
export type MailScenarioId = typeof MAIL_SCENARIO_IDS[number]
export interface MailboxView {
  status: 'blocked' | 'idle' | 'scanning' | 'ready' | 'failed' | 'disabled'
  source: 'real' | 'fake'
  folderLabel: '桃子'
  /** Null means not observed; failure is never converted to zero unread. */
  unseenCount: number | null
  lastAttemptAtMs: number | null
  lastSuccessAtMs: number | null
  processedCount: number
  pendingReviewCount: number
  scenarioId?: MailScenarioId
  error?: PublicError
}
export interface CapabilityView {
  id: 'chat' | 'pomodoro' | 'mail' | 'privacy' | 'memory' | 'backup' | 'mcp' | 'rodin'
  status: Availability
  source: 'real' | 'fake' | 'none'
  error?: PublicError
}
export type DocumentFormat = 'pdf' | 'text' | 'markdown'
export const DOCUMENT_SCENARIO_IDS = ['ready', 'privacy-failure', 'malicious'] as const
export type DocumentScenarioId = typeof DOCUMENT_SCENARIO_IDS[number]
export interface FileAttachmentView {
  id: string
  candidateId?: string
  /** Code-generated label, never an original attachment name or local path. */
  displayName: string
  byteLength: number
  format: DocumentFormat
  source: 'real' | 'fake'
}
export interface DocumentView {
  id: string
  createdAtMs: number
  updatedAtMs: number
  displayName: string
  origin: 'mail-attachment' | 'drop'
  format: DocumentFormat
  byteLength: number
  source: 'real' | 'fake'
  status: 'staged' | 'queued' | 'processing' | 'ready' | 'failed' | 'cancelled'
  pageCount: number | null
  deadlineIso: string | null
  error?: PublicError
}
export interface DocumentsView {
  jobs: readonly DocumentView[]
  attachments: readonly FileAttachmentView[]
  privacyAvailable: boolean
  scenarioId?: DocumentScenarioId
}
export interface FileImportAck {
  acceptedIds: readonly string[]
  rejectedCount: number
  error?: PublicError
}
export interface MemoryItemView {
  id: string
  text: string
  kind: 'fact' | 'experience'
  tier: 'short_term' | 'long_term'
  reviewStatus: 'unreviewed'
  createdAtMs: number
  accessCount: number
  sourceSessionCount: number
  supersededBy?: string
}
export interface MemoryView {
  engine?: MemoryEngineStatus
  facts?: readonly MemoryFactView[]
  operations?: readonly MemoryReviewView[]
  compaction?: { rootSessionId: string; outcome: RootCompactionOutcome; atMs: number }
  status: 'unconfigured' | 'idle' | 'extracting' | 'compacting' | 'failed'
  source: 'real' | 'fake' | 'none'
  shortTermCount: number
  longTermCount: number
  summaryCounts?: { day: number; week: number; month: number }
  contextChars: number
  lastExtractedAtMs: number | null
  lastCompactedAtMs: number | null
  /** Bounded display of safe, unreviewed memories; never original private source material. */
  items: readonly MemoryItemView[]
  scenarioId?: 'ready' | 'failure' | 'invalid'
  error?: PublicError
}
export interface SessionPageInfo { sessionId: string; dayKey: string; messageCount: number; summarized: boolean }
export interface SessionView {
  dayKey: string
  rolloverPending: boolean
  /** Metadata only; user-only page reads are separate from the model context. */
  pages: readonly SessionPageInfo[]
}
export interface SessionPage {
  sessionId: string; dayKey: string; messages: readonly MessageView[]; truncated: boolean
  /** Main verifies successful model-input visibility; archive visibility alone does not authorize recall. */
  recallableMessageIds?: readonly string[]
  photo?: HistoryPhotoView
}
/** Half-open UTF-16 offsets into the archived message. Main resolves and validates the text. */
export interface RecallAnchor { sessionId: string; messageId: string; start: number; end: number }
export interface HistoryPhotoView {
  id: string; sessionId: string; dayKey: string; capturedAtMs: number
  reason: 'manual' | 'gift' | 'outing' | 'work' | 'day-end'
  imageUrl: string; width: number; height: number
}
export interface RecallView {
  status: 'idle' | 'recalling' | 'ready' | 'failed'
  requestId?: string; anchor?: RecallAnchor; dayKey?: string; sourceCount?: number
  photo?: HistoryPhotoView; error?: PublicError
}
export interface HistoryView {
  photos: readonly HistoryPhotoView[]
  captureStatus: 'idle' | 'capturing' | 'failed'
  captureError?: PublicError
  /** Metadata only. Historical excerpts are resolved in main and never copied into snapshots. */
  recall: RecallView
}
export type OpticalTier = 'large' | 'base' | 'small' | 'tiny'
export interface OpticalMemoryView {
  enabled: boolean
  source: 'real' | 'fake' | 'none'
  status: 'idle' | 'processing' | 'failed' | 'unconfigured'
  frames: readonly { id: string; sessionId: string; createdAtMs: number; sourceCount: number; pageIndex: number; pageCount: number }[]
  impressions: readonly { frameId: string; tier: OpticalTier; createdAtMs: number; status: 'guarded' | 'rejected'; verifiedLineCount: number; rejectedLineCount: number }[]
  error?: PublicError
}
/** Book-user lookup only. Page and guarded fragments are absent from ordinary snapshots/debug. */
export interface OpticalMemoryRead {
  frameId: string
  imageUrl: string
  impressions: readonly { tier: OpticalTier; status: 'guarded' | 'rejected'; fragments: readonly string[]; rejectedLineCount: number }[]
  uncertainty: 'unreviewed-impression'
}
export interface McpServerView {
  id: string
  transport: 'stdio' | 'http'
  status: 'disconnected' | 'connecting' | 'ready' | 'failed'
  source: 'real' | 'fake'
  /** Consent binds the private configuration and selected tool allowlist. No config values are exposed. */
  fingerprint: string
  privacy: 'none' | 'always'
  tools: readonly string[]
  error?: PublicError
}
export interface McpView { servers: readonly McpServerView[]; error?: PublicError }
export interface SaveSummary { savedAtMs: number; source: 'real' | 'fake'; pageCount: number; messageCount: number; memoryCount: number; deliveryCount: number }
export interface SaveCapacity {
  formatVersion: 1 | 2 | 3
  archiveBytes: number
  unpackedBytes: number
  fileCount: number
  blockCount: number
}
export interface BackupView {
  capacity?: SaveCapacity
  status: 'idle' | 'exporting' | 'exported' | 'validating' | 'awaiting-confirmation' | 'restoring' | 'restored' | 'failed'
  operationId?: string
  archiveId?: string
  exportedAtMs?: number
  restoreId?: string
  incoming?: SaveSummary
  safetyBackupId?: string
  error?: PublicError
}
export interface QuillView {
  id: string
  state: 'ready' | 'given'
  createdAtMs: number
  givenAtMs: number | null
  sourceMemoryId: string
  sourceEventId: string
  /** Built-in first gift. Live Rodin generation is a later feature. */
  kind: 'quill'
}
export interface DiagnosticsView {
  contextSource: 'last-successful-input' | 'not-yet-sent'
  context: readonly { role: 'system' | 'user' | 'assistant' | 'tool'; layer: 'policy' | 'summary' | 'conversation' | 'recall'; text: string }[]
  contextTruncated: boolean
  turns: readonly { id: string; startedAtMs: number; endedAtMs: number | null; status: string; inputTokens: number | null; outputTokens: number | null; durationMs: number | null; firstTokenLatencyMs: number | null; cachedInputTokens: number | null; cost: number | null }[]
  queue: readonly { id: string; atMs: number; everyMs?: number; paused: boolean }[]
  inbox: readonly { id: string; source: string }[]
  memoryScores: readonly { id: string; score: number; relevance: number; tier: 'short_term' | 'long_term' }[]
  privacy: { mailStatus: string; fileFilteringEnabled: boolean; pendingFiles: number; evidenceAccess: 'user-only' }
}
export type ModelProviderSlot = 'chat' | 'work' | 'background' | 'chat_google' | 'chat_claude' | 'privacy'
export interface ModelRouting { background: 'follow-main' | 'independent'; privacy: 'follow-main' | 'independent'; work: 'follow-main' | 'independent' }
/** Thinking levels in escalation order (DSH / pi-ai). A model offers some of them; none means the provider decides. */
export type ReasoningEffort = 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'
/** What the book may show about a configured slot: a known vendor's name or a masked host, and the model id. Never the URL path or key. */
export interface ModelSlotDetail {
  vendor: string | null; host: string; model: string
  /** Opaque equality reference for the current connection/model, never a credential or editable address. */
  modelRef?: string
  capabilities?: import('./model-capabilities').ModelCapabilityView
}
/** A closed reason for a failed connection test; the settings show one plain sentence per kind. */
export type ConnectionIssueKind = 'key-rejected' | 'forbidden' | 'model-not-found' | 'endpoint-not-found' | 'bad-request' | 'quota' | 'rate-limited'
  | 'server-error' | 'dns' | 'refused' | 'tls' | 'timeout' | 'bad-response' | 'engine-unavailable' | 'unknown'
/**
 * What one connection test did, as far as the snapshot may say: the path, the DSH route name, a closed reason and codes.
 * Chat and work are tested through DSH, the path her turns use; memory, diary and the privacy filter through LCA's
 * own client. Addresses and the provider's own text stay out; the book reads them on demand (`readConnectionTest`).
 */
export interface ConnectionProbeDetail {
  path: 'dsh' | 'direct'
  /** The DSH provider route, a route name such as `lca-chat` or `deepseek-official`. */
  adapter?: string
  durationMs: number
  issue?: {
    kind: ConnectionIssueKind
    httpStatus?: number
    /** DSH failure code, provider error code, or network code such as ENOTFOUND. */
    code?: string
  }
}
/** The user's own read of a slot's latest test, fetched when they open its details. Key-redacted; never a key. */
export interface ConnectionTestRead {
  slot: ModelProviderSlot
  atMs: number
  model: string
  /** The URL that was called, when LCA knows it. A native vendor's DSH adapter calls its own endpoint instead. */
  endpoint?: string
  /** The provider's or the transport's own message. */
  message?: string
  /** Start of the raw error response. */
  body?: string
  requestId?: string
}
export interface ModelSettingsView {
  routing?: ModelRouting
  details?: Partial<Record<ModelProviderSlot, ModelSlotDetail>>
  /** Chosen thinking level per role; absent means the provider's default. Work keeps its own level when it follows the chat model. */
  efforts?: { chat?: ReasoningEffort; work?: ReasoningEffort }
  /** Levels DSH can send for the role's model; absent while unknown (DSH not running) or when the model offers none. */
  levels?: { chat?: readonly ReasoningEffort[]; work?: readonly ReasoningEffort[] }
  status: 'idle' | 'selecting' | 'saved' | 'failed'
  configuredSlots: readonly ModelProviderSlot[]
  restartRequired: boolean
  /** Latest user-requested connection test. `detail` carries no address, provider text or key. */
  probe?: { slot: ModelProviderSlot; status: 'testing' | 'ok' | 'failed'; code?: PublicErrorCode; detail?: ConnectionProbeDetail; atMs: number }
  /** Presence only: never URLs, mail user, voices or keys. */
  services?: { tts: boolean; rodin: boolean; mail: boolean; image?: boolean }
  /** Masked display metadata for the configured image generation service; never a key or full URL. */
  imageService?: { vendor: string | null; host: string; model: string }
  error?: PublicError
}
export interface WindowsView {
  mode: 'book' | 'mini'
  diagnosticsOpen?: boolean
  miniPresentation?: 'transparent' | 'opaque'
  miniFallbackReason?: 'forced' | 'gpu-unavailable' | 'black-background' | 'gpu-crash' | null
  miniBounds: { x: number; y: number; width: number; height: number } | null
  miniAlwaysOnTop: boolean
  miniClickThrough: boolean
}
export interface OnboardingView {
  status: 'needed' | 'completed'
  userName: string | null
  characterName: string
  /**
   * What the user chose to tell her about themselves, in their own words. Absent when they wrote nothing,
   * so older journals and saves stay valid. It belongs to the user's profile, never to the character card.
   */
  aboutUser?: string
  completedAtMs: number | null
}

export const GIFT_OBJECT_IDS = ['cup', 'paper-bridge', 'leaf', 'shell', 'quill'] as const
export type GiftObjectId = typeof GIFT_OBJECT_IDS[number]
export type GiftMotif = 'plain' | 'sakura' | 'stars'
export interface GeneratedGiftView {
  id: string
  sourceMemoryId: string
  objectId: GiftObjectId
  motif: GiftMotif
  status: 'proposed' | 'making' | 'ready' | 'given' | 'failed' | 'cancelled'
  source: 'real' | 'fake'
  /** User said yes; actual making still waits for focus. Not proof of generation. */
  acceptedAtMs?: number
  createdAtMs: number
  readyAtMs: number | null
  givenAtMs: number | null
  /** Content-addressed local resource; never an upstream job token, signed URL or filesystem path. */
  assetRef?: string
  assetUrl?: string
  error?: PublicError
}
/** Safe text of currently permitted experience evidence, with no raw source bodies. */
export interface GiftSourceView { id: string; text: string }
export interface GiftsView { configured: boolean; dailyLimit: number; items: readonly GeneratedGiftView[]; sources?: readonly GiftSourceView[] }

export interface AppSnapshot {
  recontinue?: import('./recontinue').RecontinueView
  /** Absent until the 1.2 adapters are available; absence never means an empty ready catalog. */
  extensions?: ExtensionsView
  /** Generic extension content; absent until the host ports are enabled. No original bodies. */
  extensionPorts?: import('./extension-ports').ExtensionPortsView
  skills?: SkillsView
  collaboration?: CollaborationView
  continuousWorks?: ContinuousWorksView
  characterPack?: CharacterPackView
  notifications?: NotificationsView
  diary?: DiaryView
  life?: LifeView
  /** Registered safe metadata; never pack paths, hashes or executable definitions. */
  world?: WorldView
  /** Installable local content pack lifecycle, pending fingerprint proposal & missing historical pack state. */
  contentPacks?: import('./content-packs').ContentPacksView
  /** Old heart-flow sessions, readable as history (the user settings page). */
  legacyFlows?: readonly LegacyFlowSessionView[]
  protocolVersion: typeof PROTOCOL_VERSION
  epoch: string
  revision: number
  scope: Scope
  clock: ClockView
  companion: CompanionView
  pomodoro: PomodoroView
  task: TaskView | null
  /** D2: present while the running turn's request contains third-party originals. */
  degraded?: DegradedView
  /** D3: what she currently has in hand; derived in main, never a permission grant. */
  attention?: AttentionView
  messages: readonly MessageView[]
  activities: readonly ActivityView[]
  candidates: readonly CandidateView[]
  deliveries: readonly DeliveryView[]
  capabilities: readonly CapabilityView[]
  privacy: { mode: 'follow-main' | 'isolated'; fileFilteringEnabled: boolean }
  /** Optional for older renderer fixtures; the real runtime supplies this. Never contains credentials. */
  runtime?: RuntimeView
  /** Source health and counts only; no message headers or bodies. */
  mailbox?: MailboxView
  /** Metadata only. Neither extracted text nor generated document contents belong here. */
  documents?: DocumentsView
  memory?: MemoryView
  session?: SessionView
  history?: HistoryView
  /** Optional optical impressions; default text memory remains authoritative. No OCR prose/page text here. */
  opticalMemory?: OpticalMemoryView
  voice?: VoiceView
  /** Local resource admissions survive private-book restore. No prices, provider names or secrets. */
  resources?: ResourceBudgetView
  /** A single current model question. Queued questions expose no prompt until rest. */
  question?: UserQuestionView
  /** DSH work: the folder she works in, her desk and recent projects. Absent when DSH is off. */
  work?: WorkProjectsView
  /** Main-owned optional game context. No MCP launch config, URLs, tokens or raw game transcript. */
  minecraft?: MinecraftView
  mcp?: McpView
  backup?: BackupView
  quill?: QuillView
  modelSettings?: ModelSettingsView
  memorySettings?: MemorySettingsView
  windows?: WindowsView
  /** Main-owned, persisted per private profile/owner. Booth always projects completed. */
  onboarding?: OnboardingView
  gifts?: GiftsView
  /** Optional until IM02: bounded metadata only; no input text, output bytes, paths or credentials. */
  artifactProviders?: import('./artifact-providers').ArtifactProvidersView
  /** Optional until IM03: safe scene vignette projections and D5 runtime settings. */
  worldScenes?: import('./world-scenes').WorldScenesView
  /** Always-on living world runtime projection (worldNow, Taozi occupation, terminal seat, chronicle). */
  worldLive?: import('./world-runtime').WorldLiveView
  /** Unified current-moment visual slot (Tier 0 paper + Tier 1 Atelier state). */
  liveVisualSlot?: import('./world-atelier').PageVisualSlot
  /** Product-level local Atelier connection and render budget projection. */
  atelier?: import('./world-atelier').AtelierSettingsView
}
export interface CharacterPackView {
  activeId: string
  name: string
  /** Owned local URLs only. Missing pose -> same-pose calm -> facing-user calm -> built-in fallback. */
  images: Readonly<Record<string, string>>
  installed: readonly { id: string; name: string; builtin: boolean }[]
  status: 'idle' | 'importing' | 'exporting' | 'failed'
  restartRequired: boolean
  selectedId: string
}
export interface NotificationRule { id: string; sourceRole: 'any' | 'teaching-assistant' | 'student-club' | 'library' | 'other'; keyword: string }
export interface NotificationsView { rules: readonly NotificationRule[]; proposal?: NotificationRule; pendingCount: number; sentLastHour: number; delivery: 'native' | 'synthetic' }
export interface DiaryView { status: 'idle' | 'writing' | 'failed' | 'unconfigured'; source: 'real' | 'fake' | 'none'; entries: readonly { id: string; dayKey: string; createdAtMs: number; unlocked: boolean; clue: 'next-bookmark'; source: 'real' | 'fake' }[] }
/** Explicit user-only read, absent from snapshots, debug MCP, model contexts and memory. */
export interface DiaryRead { id: string; dayKey: string; text: string; key: string; subjective: true; sceneVisitIds?: readonly string[] }
/** Active consumers use the world contracts introduced by WB01. Legacy journal input stays separate. */
export type OutingPlace = WorldPlaceId
export type OutingView = WorldOutingRecord
export type LifeView = WorldLifeView
export type LifeWorkKind = 'read' | 'write'
export interface LifeWorkItem {
  id: string
  dayKey: string
  kind: LifeWorkKind
  source: 'real' | 'fake'
  materialId: string
  status: 'queued' | 'running' | 'paused' | 'interrupted' | 'failed' | 'completed'
  completedSteps: number
  totalSteps: number
  createdAtMs: number
  updatedAtMs: number
  completedAtMs: number | null
  /** Codes only; never provider errors, input excerpts or generated prose. */
  reason?: 'user' | 'interrupted' | 'busy' | 'lights' | 'conflict' | 'model' | 'budget'
  /** Latest verified, immutable checkpoint in her desk; present even before the whole work completes. */
  output?: { path: string; sha256: string; byteLength: number }
}
export interface LifeWorkView {
  enabled: boolean
  source: 'real' | 'fake' | 'none'
  runningId: string | null
  attemptsToday: number
  dailyAttemptLimit: number
  /** Explicitly registered materials only; no recursive reading of arbitrary desk files. */
  materials: readonly { id: string; path: string; sha256: string; source: 'fake' }[]
  jobs: readonly LifeWorkItem[]
}
/** A session of the retired heart flow (releases before 1.1): history only. */
export interface LegacyFlowSessionView { id: string; startedAtMs: number; endedAtMs: number | null; summary: string | null }
/** Explicit user lookup only. Raw desk diffs never enter snapshots, debug MCP or ordinary memory. */
export interface HeartFlowInspection {
  flowId: string
  section: 'status' | 'permissions' | 'diff'
  mode: 'plan' | 'execute'
  scope: 'desk-only'
  approval: 'each-run'
  execution: 'javascript-sandbox' | 'disabled'
  contextChars: number
  inputTokens: number | null
  outputTokens: number | null
  /** Unknown pricing is null, never a fabricated zero. No private provider/model values. */
  cost: number | null
  changes: readonly { id: string; path: string; before: string | null; after: string | null; current: boolean; undone: boolean; shadow?: DeskShadowView }[]
  truncated: boolean
}
/** Independent private Git copy; never stages or commits into the user's repository. Journal snapshots remain authoritative. */
export interface DeskShadowView { status: 'committed' | 'not-git' | 'unavailable' | 'failed'; commit?: string }
export interface MinecraftScope {
  radiusBlocks: number; durationMs: number; allowChat: boolean
  /** Explicit round consent; absent means false, independent of MCP connection approval. */
  allowScreenshots?: boolean
  allowMining?: boolean
}
export const MINECRAFT_FEATURES = ['inventory', 'scene', 'look', 'screenshot', 'mining'] as const
export type MinecraftFeature = typeof MINECRAFT_FEATURES[number]
export interface VoiceView {
  enabled: boolean
  available: boolean
  source: 'real' | 'fake' | 'none'
  /** Output speech only; no microphone or voice cloning. Audio is ephemeral and never replayed after restart. */
  utterance?: { id: string; messageId: string; status: 'synthesizing' | 'ready' | 'cancelled' | 'failed';
    playback: 'idle' | 'playing' | 'ended' | 'failed'; chunkCount: number; byteLength: number; createdAtMs: number }
  error?: PublicError
}
/** Why a paid model call happened. Only spontaneous background work is charged to the
 * autonomous budget; a user's own message or an explicit retry is not. */
export type CoreResourcePurpose = 'memory' | 'diary' | 'mail' | 'desk' | 'other'
export type ResourcePurpose = CoreResourcePurpose | 'world'
export type ResourcePurposeBreakdown = Record<CoreResourcePurpose, number> & { world?: number }
export interface ResourceBudgetView {
  status: 'ready' | 'unavailable'
  /** Conservative reservations before dispatch; never actual billing or fabricated currency cost. */
  accounting: 'reserved-units'
  /** The user (or a booth operator) can change the daily caps in settings. */
  configurable: boolean
  model: {
    dayKey: string
    totalReservedUnits: number | null
    autonomousReservedUnits: number | null
    totalLimitUnits: number
    autonomousLimitUnits: number
    attemptCount: number | null
    legacyReservedUnits: number | null
    /** Autonomous spend split by the kind of background work. */
    autonomousBreakdown: ResourcePurposeBreakdown
    /** Effective per-purpose ceilings derived from the autonomous cap. */
    autonomousPurposeLimits: ResourcePurposeBreakdown
  }
  speech: {
    dayKey: string
    reservedChars: number | null
    charLimit: number
    attemptCount: number | null
    attemptLimit: number
  }
}
export interface WorkProjectView {
  /** Absolute folder path; shown as a tooltip. */
  path: string
  /** `书桌` for her desk, otherwise the folder name. */
  name: string
  desk: boolean
  /** The user trusted this project: commands run without the OS sandbox, risky ones still ask. */
  trusted: boolean
}
export interface WorkProjectsView {
  current: WorkProjectView
  desk: WorkProjectView
  recent: readonly WorkProjectView[]
  status: 'idle' | 'picking'
  /** Last choice refused: not a usable folder, holds LCA's private data, or she is mid-turn. */
  error?: 'project-invalid' | 'project-private' | 'project-busy'
}
/** One of the questions she asks you at once (DSH ask_user_question). Her words; main has bounded every field. */
export interface QuestionItemView {
  id: string
  /** A few words naming the question, such as 截止时间. */
  header?: string
  question: string
  /** Empty: answered in your own words only. */
  options: readonly { label: string; description?: string }[]
  /** Several options may be picked. */
  multiSelect: boolean
}
/** Your answer to one of them: picked option labels and your own words. Neither one is a skip. */
export interface QuestionAnswer {
  id: string
  selected: readonly string[]
  custom?: string
}
export type UserQuestionView = {
  id: string
  taskId: string
  createdAtMs: number
  /** `approval`: LCA asks on her behalf (DSH permissions); only the choices answer it. */
  kind?: 'approval'
} & ({ status: 'queued' } | {
  status: 'waiting'
  /** An approval's question, or her first question. */
  question: string
  /** An approval's choices; empty for her questions. */
  choices: readonly string[]
  /** Her questions, one to four (absent on an approval): answered together with `question.answer` `answers`. */
  items?: readonly QuestionItemView[]
  /** Main-owned ten-minute visible-time deadline; quiet/focus time does not consume it. */
  expiresAtMs: number
})
export interface VoiceRead {
  utteranceId: string
  format: 'pcm_s16le'
  sampleRate: 24000
  channels: 1
  /** At most eight chunks per read, each <= 16 KiB. No provider configuration or source text. */
  chunks: readonly { index: number; pcmBase64: string }[]
  done: boolean
}
export interface MinecraftView {
  status: 'idle' | 'checking' | 'ready' | 'playing' | 'paused' | 'stopping' | 'failed'
  source: 'real' | 'fake' | 'none'
  serverId: string | null
  pilot?: { uuid: string; name: string; dimension: string; position: { x: number; y: number; z: number } }
  scope?: MinecraftScope
  roundId: string | null
  endsAtMs: number | null
  actionsUsed: number
  maxActions: number
  chatSeen: number
  /** Only a matching release/ownership observation may set true; RPC cancellation alone is insufficient. */
  stopVerified: boolean
  checks?: { commandsDisabled: boolean; worldWriteDisabled: boolean; worldBound: boolean }
  /** Optional endpoint tools whose schemas were checked. Round scope still controls their use. */
  features?: readonly MinecraftFeature[]
  lastAction?: { kind: 'navigate' | 'chat' | 'look' | 'mine'; status: 'running' | 'succeeded' | 'failed' | 'cancelled' | 'unknown'; atMs: number }
  error?: PublicError
}
