import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { artifactBudgetPolicySchema, artifactReservationSchema, type ArtifactBudgetPolicy, type ArtifactReservation } from '../../shared/artifact-providers'
import { extensionTimeSchema } from '../../shared/extension-contract'
import type { Clock } from '../clock'
import { openArtifactFacts } from './facts'
import { ArtifactFailure } from './managed-store'

const fact = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('policy'), policy: artifactBudgetPolicySchema, atMs: extensionTimeSchema }),
  z.strictObject({ kind: z.literal('reservation'), reservation: artifactReservationSchema, atMs: extensionTimeSchema }),
])
type Atomic = <T>(body: () => T) => T
const empty: ArtifactBudgetPolicy = { dailyCalls: 0, dailyMaximum: null }
const transitions: Record<ArtifactReservation['state'], ArtifactReservation['state'][]> = { reserved: ['charged', 'released'], charged: ['uncertain'], uncertain: ['charged'], released: [] }

/** Root is outside all private-book restore targets; caller supplies the native cross-process mutex. */
export function openArtifactBudget(options: { root: string; clock: Clock; atomic: Atomic }) {
  const ledger = options.atomic(() => openArtifactFacts(options.root, 'usage', fact)), { clock, atomic } = options
  let projected: { rows: ReturnType<typeof ledger.records>; policy: ArtifactBudgetPolicy; reservations: Map<string, ArtifactReservation>; tasks: Map<string, string> } | undefined
  const state = () => {
    const rows = ledger.records()
    if (projected?.rows === rows) return projected
    let policy = empty; const reservations = new Map<string, ArtifactReservation>(), tasks = new Map<string, string>()
    for (const row of rows) {
      if (row.kind === 'policy') { policy = row.policy; continue }
      const value = row.reservation, old = reservations.get(value.id)
      if (value.ledgerId !== ledger.id || row.atMs < value.atMs || old && (old.taskId !== value.taskId || old.dayKey !== value.dayKey || old.atMs !== value.atMs || JSON.stringify(old.maximum) !== JSON.stringify(value.maximum)
        || !transitions[old.state].includes(value.state))
        || !old && (value.state !== 'reserved' || tasks.has(value.taskId))) throw new ArtifactFailure('unavailable')
      reservations.set(value.id, value); tasks.set(value.taskId, value.id)
    }
    projected = { rows, policy, reservations, tasks }; return projected
  }
  const change = (id: string, next: ArtifactReservation['state']) => atomic(() => {
    const value = state().reservations.get(id); if (!value) throw new ArtifactFailure('not-found')
    if (value.state === next) return value
    if (!transitions[value.state].includes(next) || clock.nowMs() < value.atMs) throw new ArtifactFailure('conflict')
    const reservation = { ...value, state: next }; ledger.append({ kind: 'reservation', reservation, atMs: clock.nowMs() }); return reservation
  })
  return {
    id: ledger.id,
    // An unchanged view takes no write lock. Changed/cross-process files still
    // refresh under the mutex and undergo full chain verification.
    policy: () => projected && ledger.unchanged() ? projected.policy : atomic(() => state().policy),
    /** Main-owned configuration only; no plugin, tool, restore, or renderer budget field is accepted. */
    configure: (raw: ArtifactBudgetPolicy) => atomic(() => { const policy = artifactBudgetPolicySchema.parse(raw); state(); ledger.append({ kind: 'policy', policy, atMs: clock.nowMs() }) }),
    get: (id: string) => atomic(() => state().reservations.get(id)),
    getByTaskId: (taskId: string) => atomic(() => {
      const current = state(), id = current.tasks.get(taskId)
      return id ? current.reservations.get(id) : undefined
    }),
    reserve: (taskId: string, maximum: ArtifactReservation['maximum'] = null): ArtifactReservation => atomic(() => {
      const now = clock.nowMs(), dayKey = clock.iso(now + 8 * 3600000).slice(0, 10), current = state()
      if (current.tasks.has(taskId)) throw new ArtifactFailure('idempotency-conflict')
      const reservation = artifactReservationSchema.parse({ id: randomUUID(), ledgerId: ledger.id, taskId, dayKey, calls: 1, maximum, state: 'reserved', atMs: now })
      const today = [...current.reservations.values()].filter(value => value.dayKey === dayKey && value.state !== 'released')
      if (!current.policy.unlimited) {
        if (today.length >= current.policy.dailyCalls) throw new ArtifactFailure('quota-exhausted')
        const cap = current.policy.dailyMaximum
        if (cap) {
          if (!maximum || maximum.currency !== cap.currency || today.some(value => !value.maximum || value.maximum.currency !== cap.currency)) throw new ArtifactFailure('permission-denied')
          if (today.reduce((total, value) => total + BigInt(value.maximum!.micros), BigInt(maximum.micros)) > BigInt(cap.micros)) throw new ArtifactFailure('quota-exhausted')
        }
      }
      ledger.append({ kind: 'reservation', reservation, atMs: now }); return reservation
    }),
    todaySummary: () => atomic(() => {
      const now = clock.nowMs(), dayKey = clock.iso(now + 8 * 3600000).slice(0, 10), current = state()
      const today = [...current.reservations.values()].filter(value => value.dayKey === dayKey && value.state !== 'released')
      const cap = current.policy.dailyMaximum
      const reservedMicros = cap
        ? { currency: cap.currency, micros: today.reduce((total, value) => (value.maximum && value.maximum.currency === cap.currency ? total + value.maximum.micros : total), 0) }
        : null
      return { dayKey, reservedCalls: today.length, reservedMicros, policy: current.policy }
    }),
    charge: (id: string) => change(id, 'charged'), uncertain: (id: string) => change(id, 'uncertain'), release: (id: string) => change(id, 'released'),
  }
}
export type ArtifactBudget = ReturnType<typeof openArtifactBudget>
