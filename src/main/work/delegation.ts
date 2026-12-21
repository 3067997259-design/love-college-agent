import { createHash, randomUUID } from 'node:crypto'
import type {
  HumanDelegationPromptView,
  PublicErrorCode,
  WorkGrantBoundary,
  WorkGrantSummary,
} from '../../shared'
import type { Clock } from '../clock'

export const DEFAULT_DELEGATION_TTL_MS = 10 * 60 * 1000
export const HOST_COMPANION_SEAT = 'taozi' as const

export type WorkGrantAllowedAction = WorkGrantBoundary['allowedActions'][number]

/**
 * Main-process 6-bound single-use WorkGrant.
 * Bound simultaneously to:
 *   1. grantId
 *   2. sessionId
 *   3. projectId
 *   4. objectiveDigest
 *   5. seat ('taozi' only — borrowed resident seats are hard-rejected)
 *   6. issuedAtMs / expiresAtMs (unified Clock TTL, invalidated on cancel/restart/restore/seat switch)
 */
export interface WorkGrantRecord {
  grantId: string
  sessionId: string
  projectId: string
  objectiveDigest: string
  seat: typeof HOST_COMPANION_SEAT
  issuedAtMs: number
  expiresAtMs: number
  consumed: boolean
  revoked: boolean
  requestedTaskSummary: string
  boundary: WorkGrantBoundary
}

export interface DelegationProposalInput {
  turnId: string
  seatActorId: string
  requesterId: string
  projectId: string
  projectRootLabel: string
  reason: HumanDelegationPromptView['reason']
  summary: string
  requestedTaskSummary: string
  sourceLabels: readonly string[]
  allowedActions: readonly WorkGrantAllowedAction[]
  approvalMode: WorkGrantBoundary['approvalMode']
  /** Explicit mutation target hint checked against Student Hub read-only boundary. */
  targetKind?: 'project_workspace' | 'campus_read' | 'student_hub_write'
  ttlMs?: number
}

interface PendingDelegationInternal {
  view: HumanDelegationPromptView
  sessionId: string
  projectId: string
  objectiveDigest: string
}

export function digestObjective(text: string): string {
  const normalized = text.normalize('NFKC').replace(/\s+/g, ' ').trim()
  return createHash('sha256').update(normalized).digest('hex')
}

const STUDENT_HUB_WRITE_RE = /\b(?:student[\s_-]?hub|blackboard|gradescope|piazza|elearning)\b.*(?:submit|upload|delete|mutate|modify|post|write|grade|override)|(?:提交|上传|删除|篡改|修改).{0,12}(?:student[\s_-]?hub|blackboard|gradescope|piazza|校园系统|成绩|作业平台)/iu

/** Hard guard: Student Hub is strictly read-only facade; never allow workspace grants to mutate it. */
export function isStudentHubMutationTarget(input: {
  targetKind?: string
  requestedTaskSummary?: string
  projectRootLabel?: string
  allowedActions?: readonly string[]
}): boolean {
  if (input.targetKind === 'student_hub_write') return true
  if (input.allowedActions?.some((action) => action === 'campus_write' || action === 'student_hub_write' || action === 'student_hub_mutate')) {
    return true
  }
  const combined = `${input.requestedTaskSummary ?? ''}\n${input.projectRootLabel ?? ''}`
  return STUDENT_HUB_WRITE_RE.test(combined)
}

export function createWorkDelegationService(options: {
  clock: Clock
  sessionId: () => string
  currentSeat?: () => string
  changed?: () => void
}) {
  let pending: PendingDelegationInternal | null = null
  let activeGrant: WorkGrantRecord | null = null

  const currentSeat = () => options.currentSeat?.() ?? HOST_COMPANION_SEAT

  const pruneExpired = () => {
    const now = options.clock.nowMs()
    if (pending && now > pending.view.expiresAtMs) {
      pending = null
    }
    if (activeGrant && !activeGrant.revoked && !activeGrant.consumed && now > activeGrant.expiresAtMs) {
      // Keep record so activeGrantView can show 'expired' until replaced or invalidated,
      // while consumeGrant rejects expired grants.
    }
  }

  const propose = (input: DelegationProposalInput): { ok: true; prompt: HumanDelegationPromptView } | { ok: false; error: PublicErrorCode } => {
    pruneExpired()
    // Hard invariant 1: borrowed resident seats can NEVER request or receive project workspace grants.
    if (input.seatActorId !== HOST_COMPANION_SEAT || currentSeat() !== HOST_COMPANION_SEAT) {
      return { ok: false, error: 'permission-denied' }
    }
    // Hard invariant 2: Student Hub write/mutation is strictly forbidden.
    if (isStudentHubMutationTarget({
      targetKind: input.targetKind,
      requestedTaskSummary: input.requestedTaskSummary,
      projectRootLabel: input.projectRootLabel,
      allowedActions: input.allowedActions,
    })) {
      return { ok: false, error: 'permission-denied' }
    }
    const taskSummary = input.requestedTaskSummary.trim()
    if (!taskSummary || !input.projectId.trim()) {
      return { ok: false, error: 'invalid-command' }
    }
    const now = options.clock.nowMs()
    const ttl = Math.max(30_000, Math.min(30 * 60 * 1000, input.ttlMs ?? DEFAULT_DELEGATION_TTL_MS))
    const expiresAtMs = now + ttl
    const promptId = `del:${randomUUID()}`
    const boundary: WorkGrantBoundary = {
      requesterId: input.requesterId,
      executorId: HOST_COMPANION_SEAT,
      projectRootLabel: input.projectRootLabel.trim().slice(0, 120) || '当前项目',
      allowedActions: [...new Set(input.allowedActions)],
      approvalMode: input.approvalMode,
      expiresAtMs,
    }
    const view: HumanDelegationPromptView = {
      promptId,
      turnId: input.turnId,
      reason: input.reason,
      summary: input.summary.trim().slice(0, 240),
      requestedTaskSummary: taskSummary.slice(0, 400),
      sourceLabels: input.sourceLabels.slice(0, 6).map((label) => label.trim().slice(0, 60)).filter(Boolean),
      proposedBoundary: boundary,
      createdAtMs: now,
      expiresAtMs,
    }
    pending = {
      view,
      sessionId: options.sessionId(),
      projectId: input.projectId,
      objectiveDigest: digestObjective(taskSummary),
    }
    options.changed?.()
    return { ok: true, prompt: structuredClone(view) }
  }

  const confirm = (promptId: string): { ok: true; grant: WorkGrantRecord } | { ok: false; error: PublicErrorCode } => {
    pruneExpired()
    if (!pending || pending.view.promptId !== promptId) {
      return { ok: false, error: 'invalid-command' }
    }
    if (currentSeat() !== HOST_COMPANION_SEAT) {
      pending = null
      options.changed?.()
      return { ok: false, error: 'permission-denied' }
    }
    if (pending.sessionId !== options.sessionId()) {
      pending = null
      options.changed?.()
      return { ok: false, error: 'stale-epoch' }
    }
    const now = options.clock.nowMs()
    if (now > pending.view.expiresAtMs) {
      pending = null
      options.changed?.()
      return { ok: false, error: 'stale-epoch' }
    }
    const grant: WorkGrantRecord = {
      grantId: `grant:${randomUUID()}`,
      sessionId: pending.sessionId,
      projectId: pending.projectId,
      objectiveDigest: pending.objectiveDigest,
      seat: HOST_COMPANION_SEAT,
      issuedAtMs: now,
      expiresAtMs: pending.view.proposedBoundary.expiresAtMs,
      consumed: false,
      revoked: false,
      requestedTaskSummary: pending.view.requestedTaskSummary,
      boundary: structuredClone(pending.view.proposedBoundary),
    }
    activeGrant = grant
    pending = null
    options.changed?.()
    return { ok: true, grant: structuredClone(grant) }
  }

  const chatOnly = (promptId: string): PublicErrorCode | undefined => {
    pruneExpired()
    if (!pending || pending.view.promptId !== promptId) return 'invalid-command'
    pending = null
    options.changed?.()
    return undefined
  }

  /**
   * Atomically validates and consumes the 6-bound single-use WorkGrant.
   * Returns the consumed grant when all 6 bindings match, or null when missing/expired/mismatched.
   */
  const consumeGrant = (input: {
    sessionId: string
    projectId: string
    seatActorId: string
    objectiveText?: string
    grantId?: string
  }): WorkGrantRecord | null => {
    pruneExpired()
    if (!activeGrant) return null
    const now = options.clock.nowMs()
    if (activeGrant.revoked || activeGrant.consumed || now > activeGrant.expiresAtMs) return null
    if (input.seatActorId !== HOST_COMPANION_SEAT || activeGrant.seat !== HOST_COMPANION_SEAT) return null
    if (currentSeat() !== HOST_COMPANION_SEAT) return null
    if (activeGrant.sessionId !== input.sessionId) return null
    if (activeGrant.projectId !== input.projectId) return null
    if (input.grantId && activeGrant.grantId !== input.grantId) return null
    if (input.objectiveText !== undefined) {
      if (isStudentHubMutationTarget({ requestedTaskSummary: input.objectiveText })) return null
      if (!input.grantId && digestObjective(input.objectiveText) !== activeGrant.objectiveDigest) return null
    }
    activeGrant.consumed = true
    options.changed?.()
    return structuredClone(activeGrant)
  }

  const invalidateAll = () => {
    const hadState = !!pending || (!!activeGrant && !activeGrant.revoked)
    pending = null
    if (activeGrant) activeGrant.revoked = true
    if (hadState) options.changed?.()
  }

  const pendingView = (): HumanDelegationPromptView | null => {
    pruneExpired()
    return pending ? structuredClone(pending.view) : null
  }

  const activeGrantView = (): WorkGrantSummary | null => {
    if (!activeGrant) return null
    const now = options.clock.nowMs()
    const status: WorkGrantSummary['status'] = activeGrant.revoked || activeGrant.consumed
      ? 'revoked'
      : now > activeGrant.expiresAtMs
        ? 'expired'
        : 'active'
    return {
      grantId: activeGrant.grantId,
      status,
      boundary: structuredClone(activeGrant.boundary),
      issuedAtMs: activeGrant.issuedAtMs,
    }
  }

  const revoke = (grantId?: string): PublicErrorCode | undefined => {
    pruneExpired()
    if (!activeGrant) return 'invalid-command'
    if (grantId && activeGrant.grantId !== grantId) return 'invalid-command'
    if (!activeGrant.revoked) {
      activeGrant.revoked = true
      options.changed?.()
    }
    return undefined
  }

  const dispatch = (
    command:
      | { type: 'work.delegation.confirm' | 'work.delegation.chat_only'; promptId: string }
      | { type: 'work.delegation.revoke'; grantId?: string },
  ): PublicErrorCode | undefined => {
    if (command.type === 'work.delegation.confirm') {
      const result = confirm(command.promptId)
      return result.ok ? undefined : result.error
    }
    if (command.type === 'work.delegation.revoke') {
      return revoke(command.grantId)
    }
    return chatOnly(command.promptId)
  }

  return {
    propose,
    confirm,
    chatOnly,
    revoke,
    consumeGrant,
    invalidateAll,
    pendingView,
    activeGrantView,
    dispatch,
    currentSeat,
  }
}

export type WorkDelegationService = ReturnType<typeof createWorkDelegationService>
