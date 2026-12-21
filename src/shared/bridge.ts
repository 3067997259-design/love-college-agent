import type { AppCommand, CommandAck } from './commands'
import type { AppEvent } from './events'
import type { AgentAddress, MemberStepsRead } from './collaboration'
import type { AppSnapshot, ConnectionTestRead, DiagnosticErrorDetail, DiagnosticsView, EvidenceView, FileImportAck, ModelProviderSlot, SessionPage, DiaryRead, HeartFlowInspection, OpticalMemoryRead, VoiceRead } from './state'

export interface AppBridge {
  getSnapshot(): Promise<AppSnapshot>
  subscribe(listener: (event: AppEvent) => void): () => void
  dispatch(command: AppCommand): Promise<CommandAck>
  /** User-only evidence view. Never feed this return value to model context. */
  readEvidence(evidenceRef: string): Promise<EvidenceView>
  /** User-only, current book-client token; never a model input or general source-read capability. */
  readExtensionOriginal?(viewToken: string): Promise<import('./extension-ports').ExtensionOriginalView>
  /** User-only, current book-client token for SHA-256 verified raster pack assets (PNG/WebP). */
  readExtensionAsset?(assetToken: string): Promise<import('./extension-views').ExtensionAssetRead>
  /** User-only, current book-client grant; fixed bounded chunk. IM01 declares, IM02 implements. */
  readArtifact?(viewToken: string, offset: number): Promise<import('./artifact-providers').ArtifactUserRead>
  /** User drop/chooser only. Preload resolves native File handles; paths never return to renderer.
   * Optional solely for older UI fixtures. Real preload supplies this method. */
  importFiles?(files: readonly File[], epoch: string): Promise<FileImportAck>
  /** User-only chat archive. Not a raw journal, tool evidence or model read API. */
  readSession?(sessionId: string): Promise<SessionPage>
  /** Developer mode only; safe projections and counters, never raw evidence or configuration. */
  readDiagnostics?(): Promise<DiagnosticsView>
  readDiary?(diaryId: string): Promise<DiaryRead>
  readHeartFlow?(input: { section: 'status' | 'permissions' | 'diff'; flowId?: string }): Promise<HeartFlowInspection>
  readOpticalMemory?(frameId: string): Promise<OpticalMemoryRead>
  /** Book-only output audio; source text and credentials never cross this method. afterChunk is the last consumed index, initially -1. */
  readVoice?(input: { utteranceId: string; afterChunk: number }): Promise<VoiceRead>
  /** Book-only: the latest connection test of a slot, with the URL and the provider's words. Never a key. */
  readConnectionTest?(slot: ModelProviderSlot): Promise<ConnectionTestRead>
  /** Book-only: a helper's recent steps, read when her card opens. Rejects when the member is gone or stale. */
  readMemberSteps?(address: AgentAddress): Promise<MemberStepsRead>
  /** Book-only: read a dual-time historical or live book page projection for a given day/tick/observer. */
  readBookPage?(query: import('./world-runtime').BookPageQuery): Promise<import('./world-runtime').BookPageView | null>
  /** Book-only: fetch a verified Atelier candidate/adopted raster asset by opaque viewToken. */
  readAtelierAsset?(viewToken: string): Promise<import('./world-atelier').AtelierAssetRead | null>
  /** Book-only: fetch scrubbed Cherry Studio diagnostic details for a PublicError.detailsId. */
  readErrorDetail?(detailsId: string): Promise<DiagnosticErrorDetail | null>
}

export const IPC_CHANNELS = {
  snapshot: 'lca:snapshot',
  event: 'lca:event',
  command: 'lca:command',
  evidence: 'lca:user-evidence',
  extensionOriginal: 'lca:user-extension-original',
  extensionAsset: 'lca:extension-asset',
  artifact: 'lca:user-artifact',
  files: 'lca:user-files',
  session: 'lca:user-session',
  diagnostics: 'lca:diagnostics',
  diary: 'lca:user-diary',
  heartFlow: 'lca:user-heart-flow',
  opticalMemory: 'lca:user-optical-memory',
  voice: 'lca:voice-audio',
  connectionTest: 'lca:user-connection-test',
  memberSteps: 'lca:user-member-steps',
  bookPage: 'lca:user-book-page',
  atelierAsset: 'lca:user-atelier-asset',
  errorDetail: 'lca:user-error-detail',
} as const
