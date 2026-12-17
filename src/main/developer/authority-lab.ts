import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { extensionDigest } from '../../../dsh/lca-bridge/v2-files.js'
import type { AuthorityCommand, AuthoritySeat, AuthorityView, CandidateView, Disclosure } from '../../shared'
import type { Clock } from '../clock'
import { startDshHost } from '../dsh/host'
import { dshRoutes } from '../dsh/routes'
import { dialogueIdentity, openAuthorityReceipts, speakerInput, type Participant } from '../world/authority'
import { disputedEvent } from '../world/schedule-truth'
import type { ScriptedEndpoint } from './endpoint'

type Ticket = NonNullable<ReturnType<ReturnType<typeof openAuthorityReceipts>['admit']>>
interface Running { client: string; abort: AbortController; ticket: Ticket; frame: string; timeout(): void }
const label = { taozi: '桃子', visitor: '叶子', namesake: '叶子' }
const identity = (book: string, seat: Exclude<AuthoritySeat, 'vacant'>): Participant => seat === 'taozi'
  ? 'taozi' : `person:${extensionDigest(['synthetic-contact', book, seat])}`

/** Available only on a local synthetic book. The operator of this panel is the
 * book's user. A speaker receives one positive-list prompt, never this view. */
export function openAuthorityLab(options: {
  clock: Clock; processClock: Clock; book: string; profile: string; endpoint: ScriptedEndpoint
  dshRoot: string; bridge: string; guardedRoots: readonly string[]; disclosure: Disclosure
  binding(): string; blocked(): boolean; candidates(): readonly CandidateView[]; mailReads(): number
  charge(): void; changed(): void; rotated(): void
}) {
  const { clock, book, endpoint } = options
  const directory = join(options.profile, 'authority-lab')
  const receipts = openAuthorityReceipts(directory, clock)
  const provider = { ...endpoint.provider, model: 'lca-authority-scripted' }
  if (!/^http:\/\/127\.0\.0\.1:[0-9]+\/v1$/.test(provider.base_url)) throw Error('SYNTHETIC_ENDPOINT_REQUIRED')
  const clients = new Map<string, string>()
  const previous = new Map<Participant, string>()
  let seat: AuthoritySeat = 'taozi', device: string = randomUUID()
  let frame = options.binding()
  let running: Running | undefined, closed = false, submitted = 0, refused = 0
  let outcome: AuthorityView['outcome'] = 'idle', reply: string | undefined, speaker: string | undefined
  let host: ReturnType<typeof startDshHost> | undefined
  let speak: ((line: string, signal: AbortSignal) => Promise<string | null>) | undefined
  const ensureReady = () => {
    if (!host) {
      const dataDir = join(directory, randomUUID())
      host = startDshHost({ clock: options.processClock, dshRoot: options.dshRoot, bridge: options.bridge, dataDir,
        workspace: join(dataDir, 'empty'), guardedRoots: options.guardedRoots, routes: dshRoutes(provider, provider, {}),
        persona: '', tools: [], onEvent: () => {}, onAdmit: () => false, onApproval: async () => 'rejected',
        onCall: async () => { throw Error('NO_SPEAKER_TOOLS') }, bindSyntheticDialogue: run => { speak = run } })
    }
    return host.started
  }
  const invalidate = () => {
    clients.clear()
    reply = speaker = undefined
    const run = running
    running = undefined
    if (run) {
      run.abort.abort()
      run.timeout()
      try { run.ticket.stop() } catch { closed = true }
    }
    outcome = run ? 'stopped' : 'idle'
  }
  const sync = () => {
    const next = options.binding()
    if (next !== frame) {
      invalidate()
      previous.clear()
      frame = next
      device = randomUUID()
      seat = 'taozi'
    }
  }
  const lecture = () => options.candidates().find(c => c.source === 'fake' && c.kind === 'event' &&
    c.status !== 'ignored' && !c.readOnly && c.title === '光谱讲座' && c.eventStartIso === '2026-01-05T15:00:00+08:00')
  const isCurrent = (run: Running) => !closed && running === run && !run.abort.signal.aborted &&
    !options.blocked() && frame === run.frame && frame === options.binding()
  const deliver = async (run: Running, line: string, actor: Participant, canSee: boolean, relay: boolean) => {
    try {
      await ensureReady()
      if (!isCurrent(run) || !speak || !run.ticket.issue()) { run.ticket.stop(); return }
      options.charge()
      submitted++
      const response = await speak(line, run.abort.signal)
      if (!isCurrent(run)) { run.ticket.stop(); return }
      const normalized = response?.normalize('NFKC').replace(/\s/gu, '') ?? ''
      const next = !response ? 'denied' : disputedEvent(response, options.candidates(), clock) ? 'conflict' :
        /[\p{Cc}\p{Cf}\p{Cs}]/u.test(response.replaceAll('\n', '')) ||
          /RAW_ONLY_|PRIVATE_ONLY_|标本展/iu.test(normalized) ||
          !canSee && /讲座|光谱|棕榈厅/u.test(normalized) ? 'withheld' : 'delivered'
      if (!run.ticket.finish(next)) { outcome = 'withheld'; return }
      outcome = next
      if (next === 'delivered' && response) {
        reply = response
        if (!relay && actor !== 'taozi') previous.set(actor, response)
      } else refused++
    } catch {
      if (running === run) {
        try { run.ticket.stop() } catch { closed = true }
        outcome = 'unknown'
      }
    } finally {
      if (running === run) {
        if (outcome === 'pending') outcome = 'stopped'
        running = undefined
        run.timeout()
        options.changed()
      }
    }
  }
  return {
    command(command: AuthorityCommand, client: string) {
      sync()
      if (closed || clients.get(client) !== command.ticket) return false
      if (command.type === 'developer.authority.stop') {
        if (!running || running.client !== client) return false
        invalidate()
        return true
      }
      if (command.type === 'developer.authority.seat') {
        if (seat === command.seat) return false
        invalidate()
        seat = command.seat
        device = randomUUID()
        options.rotated()
        return true
      }
      if (running || seat === 'vacant' || options.blocked()) return false
      const origin = identity(book, seat)
      const selected = dialogueIdentity(origin, command.topic)
      if (!selected) return false
      const target = () => {
        const event = lecture()
        const access = event && { candidate: event, knowledge: options.disclosure }
        const line = speakerInput(selected, access, label[seat as keyof typeof label], previous.get(selected.speaker))
        const source = selected.requester === 'taozi' && access && access.knowledge !== 'none' ?
          [event?.id, event?.revision, event?.evidenceRef] : null
        return { step: { kind: 'speech' as const, requester: origin, actor: selected.speaker, recipient: selected.recipient,
          book, session: frame, revision: options.binding(), route: provider.model, device, target: extensionDigest([line, source]) }, line }
      }
      const { step, line } = target()
      const ticket = receipts.admit(step, () => options.blocked() ? null : target().step)
      if (!ticket) return false
      clients.clear()
      speaker = selected.speaker === 'taozi' ? '桃子' : label[seat]
      reply = undefined
      outcome = 'pending'
      const run: Running = { client, ticket, frame, abort: new AbortController(),
        timeout: clock.after(60_000, () => { if (running === run) { invalidate(); options.changed() } }) }
      running = run
      void deliver(run, line, selected.speaker, origin === 'taozi' && options.disclosure === 'details' &&
        !!lecture(), selected.topic === 'relay')
      return true
    },
    view(client: string): AuthorityView {
      sync()
      if (running && !isCurrent(running)) invalidate()
      const ticket = clients.get(client) ?? randomUUID()
      clients.set(client, ticket)
      return { ticket, seat, outcome, speaker, reply, submitted, refused, ...endpoint.speakerStats(), mailReads: options.mailReads() }
    },
    available() { sync(); return !closed && seat === 'taozi' },
    device() { sync(); return device },
    release(client: string) { clients.delete(client); if (running?.client === client) invalidate() },
    close() { closed = true; invalidate(); previous.clear(); return host?.close() },
  }
}
export type AuthorityLab = ReturnType<typeof openAuthorityLab>
