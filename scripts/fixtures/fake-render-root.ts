// @ts-expect-error untyped mjs helper shared with Node acceptance scripts
import { createFakeRenderInstall as createRaw, ensureFakePythonShimExe as ensureRaw } from './fake-render-root.mjs'
import type { Rc1Target } from '../../src/shared/atelier-rc1'

export interface FakeRenderControl {
  target?: Rc1Target
  schemas?: string[]
  noRelease?: boolean
  legacyOnly?: boolean
  offline?: boolean
  authError?: 401 | 403 | null
  legacyOldClient?: boolean
  hangMs?: number
  crashImmediately?: boolean
  crashExitCode?: number
  corruptStdout?: null | 'empty' | 'multiline' | 'mixed' | 'dup-key' | 'oversized' | 'bad-outer-inner' | 'bad-http' | 'bad-key' | 'missing-job'
  submitFault?: null | 'drop-receipt' | '409-schema-unavailable' | '409-target-changed' | '429-budget' | '503' | '422'
  imageFault?: null | '410-missing' | 'corrupt-png' | 'wrong-path'
  terminalState?: 'delivered' | 'failed' | 'rejected' | 'unknown' | 'failed-recorded-delivered'
  submitImmediateTerminal?: boolean
  delayMs?: number
  realDelayMs?: number
  virtualNowMs?: number
  pngBase64?: string
  workspaces?: Record<string, { target: Rc1Target; schemas?: string[]; noRelease?: boolean; legacyOnly?: boolean; offline?: boolean }>
  workspacesByLower?: Record<string, { target: Rc1Target; schemas?: string[]; noRelease?: boolean; legacyOnly?: boolean; offline?: boolean }>
  sequenceOverride?: {
    submitJob: unknown
    lookupJob: unknown
    statusJob: unknown
    pngBase64: string
    dropSubmitReceipt?: boolean
  } | null
}

export interface FakeRenderInstall {
  installRoot: string
  ledgerDir: string
  pythonPath: string
  renderPyPath: string
  controlPath: string
  ledgerPath: string
  invocationsPath: string
  readControl(): FakeRenderControl
  setControl(patch: Partial<FakeRenderControl>): FakeRenderControl
  readLedger(): {
    version: 1
    counters: { capabilities: number; submit: number; accepted: number; lookup: number; status: number; image: number }
    ordersById: Record<string, unknown>
    idByWorkspaceKey: Record<string, string>
    trace: Array<{ op: string; atMs: number; outcome: string }>
  }
  readInvocations(): Array<{
    atMs: number
    cwd: string
    rawPythonArgv: string[]
    args: string[]
    atelierV2Home: string | null
    hasPythonPath: boolean
    hasProxy: boolean
  }>
}

export function ensureFakePythonShimExe(): string {
  return ensureRaw() as string
}

export function createFakeRenderInstall(options: {
  installRoot: string
  ledgerDir: string
  initialControl?: FakeRenderControl
}): FakeRenderInstall {
  return createRaw(options) as FakeRenderInstall
}
