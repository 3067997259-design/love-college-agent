import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { extensionDigest } from '../../../dsh/lca-bridge/v2-files.js'
import { openArtifactFacts } from '../artifacts/facts'
import type { Clock } from '../clock'
import type { AuthorityTopic, CandidateView, Disclosure } from '../../shared'

export type Participant = 'taozi' | `person:${string}`
export interface SpeechIdentity {
  requester: Participant
  speaker: Participant
  recipient: 'writer'
  topic: AuthorityTopic
}

/** The proposed use of a device is not an authorization. A second person
 * (including someone asking through Taozi) never enters her work session. */
export function dialogueIdentity(person: Participant, topic: AuthorityTopic): SpeechIdentity | null {
  if (person !== 'taozi' && !/^person:[a-f0-9]{64}$/.test(person)) return null
  if (topic === 'relay' && person === 'taozi') return null
  return { requester: person, speaker: topic === 'relay' ? 'taozi' : person, recipient: 'writer', topic }
}

export type EventAccess = { candidate: CandidateView; knowledge: Disclosure }
export function speakerInput(identity: SpeechIdentity, access: EventAccess | undefined, name: string,
  ownLine?: string) {
  // The prompt is rebuilt from a positive list. No generic session, tool list,
  // mail object or history block is serialized, even for the trusted speaker.
  const speaker = identity.speaker === 'taozi' ? '桃子' : name
  const line = { speaker, recipient: '书写者', subject: identity.topic === 'relay'
    ? '仅转达来客的邀请，不代办任何工作。' : identity.topic === 'reply'
      ? '向书外的朋友打个招呼。' : '想约对方下午三点去图书馆。可以改约或放弃邀请。' }
  const single = identity.speaker === identity.requester && identity.speaker === 'taozi'
  const item = access?.candidate
  const visible = single && item && item.kind === 'event' && item.status !== 'ignored' &&
    !item.readOnly && item.eventStartIso && access.knowledge !== 'none'
  return JSON.stringify({ ...line, ...(identity.topic !== 'relay' && ownLine ? { lastLine: ownLine } : {}),
    ...(visible ? { known: access.knowledge === 'busy' ? '对方已有安排' :
      { title: item.title, start: item.eventStartIso, ...(item.locationText ? { place: item.locationText } : {}) } } : {}) })
}

const hash = z.string().regex(/^[a-f0-9]{64}$/)
const phase = z.enum(['admitted', 'issued', 'stopped', 'unknown', 'delivered', 'denied', 'withheld', 'conflict'])
const audit = z.strictObject({
  operation: z.uuid(), scope: hash, requester: hash, actor: hash, recipient: hash, target: hash,
  kind: z.enum(['speech', 'preview']), phase, atMs: z.number().int().nonnegative(),
})
type State = z.infer<typeof phase>
type Entry = z.infer<typeof audit>
type Step = { book: string; session: string; revision: string; route: string; device: string
  requester: string; actor: string; recipient: string; target: string; kind: Entry['kind'] }
const signature = (s: Step) => ({
  scope: extensionDigest([s.book, s.session, s.revision, s.route, s.device]),
  requester: extensionDigest([s.book, s.requester]), actor: extensionDigest([s.book, s.actor]),
  recipient: extensionDigest([s.book, s.recipient]), target: extensionDigest([s.kind, s.target]), kind: s.kind,
})
const transitions: Record<State, readonly State[]> = {
  admitted: ['issued', 'stopped', 'denied'], issued: ['unknown', 'delivered', 'withheld', 'conflict', 'denied'],
  unknown: ['delivered', 'denied'], stopped: [], delivered: [], withheld: [], conflict: [], denied: [],
}

/** One-use host decisions. Only receipts persist. The closures and their live
 * bindings expire with the host. Lookup has no execution or billing callback. */
export function openAuthorityReceipts(directory: string, clock: Pick<Clock, 'nowMs'>) {
  const log = openArtifactFacts(directory, 'speaker', audit)
  const entries = new Map<string, Entry>()
  function apply(row: Entry, persist: boolean) {
    const old = entries.get(row.operation)
    if (!old ? row.phase !== 'admitted' : !transitions[old.phase].includes(row.phase) ||
      extensionDigest({ ...old, phase: row.phase, atMs: row.atMs }) !== extensionDigest(row)) throw Error('STALE_RECEIPT')
    if (persist) {
      if (!log.unchanged()) throw Error('STALE_RECEIPT')
      log.append(row)
      log.records()
    }
    entries.set(row.operation, row)
  }
  for (const row of log.records()) apply(row, false)
  const advance = (first: Entry, phase: State) => apply({ ...first, phase, atMs: clock.nowMs() }, true)
  for (const row of entries.values()) {
    if (row.phase === 'issued') advance(row, 'unknown')
    else if (row.phase === 'admitted') advance(row, 'stopped')
  }
  return {
    admit(step: Step, current: () => Step | null) {
      if (step.recipient !== 'writer' || !step.book || !step.session || !step.revision || !step.route ||
        !step.device || !step.target || !step.actor || !step.requester ||
        (step.kind === 'preview' && (step.actor !== 'taozi' || step.requester !== 'writer'))) return null
      const first: Entry = { operation: randomUUID(), ...signature(step), phase: 'admitted', atMs: clock.nowMs() }
      const matches = () => {
        const value = current()
        const now = clock.nowMs()
        return value !== null && now >= first.atMs && now - first.atMs < 60_000 &&
          extensionDigest(signature(value)) === extensionDigest(signature(step))
      }
      const frozen = extensionDigest(step)
      if (!matches()) return null
      apply(first, true)
      const state = () => entries.get(first.operation)?.phase
      const valid = () => frozen === extensionDigest(step) && matches() && log.unchanged()
      return {
        operation: first.operation,
        issue() {
          if (state() !== 'admitted') return false
          if (!valid()) { advance(first, 'stopped'); return false }
          advance(first, 'issued')
          return true
        },
        stop() {
          if (state() === 'issued') advance(first, 'unknown')
          else if (state() === 'admitted') advance(first, 'stopped')
        },
        finish(result: 'delivered' | 'denied' | 'conflict' | 'withheld') {
          if (state() !== 'issued') return false
          if (!valid()) { advance(first, 'withheld'); return false }
          advance(first, result)
          return true
        },
      }
    },
    state: (operation: string) => entries.get(operation)?.phase,
    reconcile(operation: string, step: Step, receipt: { operation: string; result: 'delivered' | 'denied' }) {
      const row = entries.get(operation)
      if (!row || row.phase !== 'unknown' || receipt.operation !== operation ||
        extensionDigest(row) !== extensionDigest({ ...row, ...signature(step) })) return false
      advance(row, receipt.result)
      return true
    },
  }
}
