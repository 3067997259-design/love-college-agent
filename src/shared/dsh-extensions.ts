/** Private, main-owned management IPC. Never accept this shape from renderer or a model. */
export type DshExtensionRequest =
  | { action: 'list' }
  | { action: 'skills'; cwd: string }
  | { action: 'skill-inspect'; directory: string }
  | { action: 'reconcile' | 'cancel'; operationId: string }
  | { action: 'install'; operationId: string; spec: string; fingerprint: string; approvedBuilds?: string[]; v2?: import('./extension-runtime').DshExtensionPackageProof }
  | { action: 'enable' | 'disable' | 'remove'; operationId: string; target: string; fingerprint: string }
  | { action: 'bridge'; input: import('./extension-runtime').ExtensionRuntimeControl }

export interface DshExtensionItem {
  name: string
  version: string | null
  fingerprint: string
  installed: boolean
  enabled: boolean
  applied: 'ready' | 'disabled' | 'failed' | 'unknown'
  protected: boolean
  builtin: boolean
  restartRequired: boolean
  /** Optional v2 observation; absence is the old DSH bundle management contract. */
  bridge?: import('./extension-contract').ExtensionLifecycle
  configSchema?: import('./extension-contract').ExtensionConfigField[]
}
export interface DshExtensionResult {
  operationId: string
  outcome: 'pending' | 'succeeded' | 'cancelled' | 'failed' | 'unknown'
  restartRequired: boolean
  error?: 'protected' | 'stale' | 'busy' | 'invalid' | 'stop-profile' | 'build-blocked' | 'timeout' | 'unavailable' | 'failed'
  pendingBuilds?: string[]
}
export interface DshExtensionReply {
  items: DshExtensionItem[]
  bridge?: import('./extension-runtime').ExtensionRuntimeReply
  operation?: DshExtensionResult
  /** Private locations are used only to validate main-owned import/removal; never projected verbatim. */
  skills?: { complete: boolean; items: (Omit<import('./skills').SkillView, 'removable'> & { path?: string })[] }
}
