import type { Rc1Capabilities, Rc1Job, Rc1Target } from '../../../shared/atelier-rc1'

export type AtelierClientKind = 'memory-mock' | 'fake-process' | 'render-cli'

export type AtelierClientErrorCategory =
  | 'input_invalid'
  | 'offline_or_auth'
  | 'http_rejected'
  | 'terminal_no_image'
  | 'timeout'
  | 'receipt_or_io'
  | 'process_crashed'
  | 'root_invalid'

export interface AtelierClientFailure {
  ok: false
  category: AtelierClientErrorCategory
  exitCode?: number | null
  http?: number
  cause?: string
  /** True ONLY when locally rejected or HTTP 4xx proved no remote order was created. */
  definiteNotSent: boolean
  /** Preserved when a non-zero exit (e.g. exit 5 or 7) still carried a validated job or run id. */
  job?: Rc1Job
  knownId?: string
  recordedState?: 'delivered'
}

export type AtelierClientResult<T> =
  | { ok: true; value: T; http?: number; exitCode: number }
  | AtelierClientFailure

export interface AtelierSubmitSuccess {
  http: 200 | 202
  job: Rc1Job
}

export interface AtelierLookupSuccess {
  http: 200
  job: Rc1Job
}

export interface AtelierStatusSuccess {
  http: 200
  job: Rc1Job
}

export interface AtelierImageSuccess {
  path: string
  width: number
  height: number
  bytes: number
  sha256: string
}

/**
 * Five-operation transport interface shared identically by:
 * 1. Deterministic memory mock (A2 / unit tests)
 * 2. Fake Render CLI subprocess (A3 / A4 / A6)
 * 3. Trusted real Render CLI subprocess (V04-B, never invoked in V04-A)
 */
export interface AtelierClient {
  readonly kind: AtelierClientKind
  /** Stable fingerprint of the client binary/root or mock instance. */
  readonly identity: string
  capabilities(signal: AbortSignal, opAlias?: string): Promise<AtelierClientResult<Rc1Capabilities>>
  submit(
    key: string,
    body: string,
    signal: AbortSignal,
    options?: { beforeSend?: () => void; opAlias?: string },
  ): Promise<AtelierClientResult<AtelierSubmitSuccess>>
  lookup(
    key: string,
    body: string,
    signal: AbortSignal,
    opAlias?: string,
  ): Promise<AtelierClientResult<AtelierLookupSuccess>>
  status(
    id: string,
    expectedTarget: Rc1Target,
    signal: AbortSignal,
    opAlias?: string,
  ): Promise<AtelierClientResult<AtelierStatusSuccess>>
  image(
    id: string,
    expectedJob: Rc1Job,
    outPath: string,
    signal: AbortSignal,
    opAlias?: string,
  ): Promise<AtelierClientResult<AtelierImageSuccess>>
}
