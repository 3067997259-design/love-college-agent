import { createHash } from 'node:crypto'
import type { Scope, WorldContact, WorldEventFact, WorldLifeState, WorldOutingRecord, WorldPersonView } from '../../shared'
import type { Clock } from '../clock'
import { shop } from './story'
import { invitationAt, observeChoice } from './choices'

type Role = WorldContact['role']
type Moment = { eventId: string; atMs: number; contact: WorldContact }
type Person = { first: Moment; latest: Moment }
type People = ReadonlyMap<Role, Person>
const hash = (parts: unknown[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex')

// The book's original page travels with a save. Neither a directory name nor
// the current day's session belongs in the identity.
export function peopleKey(owner: Pick<Scope, 'userId' | 'characterId'>, firstPage: string) {
  return hash(['people-v1', owner.userId, owner.characterId, firstPage])
}
export function personId(book: string, contact: WorldContact) {
  return 'person:' + hash([book, 'local', shop, contact.role, contact.firstEventId])
}
export function contactId(person: string, eventId: string) {
  return 'contact:' + hash([person, eventId])
}

function atBookstore(outing: WorldOutingRecord) {
  return outing.worldId === 'local' && outing.authority === 'local-rule' && outing.place === shop &&
    outing.source.packId === shop && !!outing.visit
}

// The two roles each have a single authored identity in this story. A label
// is never a lookup key. Keep the actual observations, not a mutable bio.
function extend(people: Map<Role, Person>, event: WorldEventFact, contact: WorldContact) {
  const prior = people.get(contact.role)
  if (contact.firstEventId !== (prior?.first.eventId ?? event.id) ||
    contact.previousEventId !== (prior?.latest.eventId ?? null) || (prior && prior.latest.atMs >= event.atMs)) {
    throw new Error('LIFE_CONTACT_CHAIN')
  }
  const moment = { eventId: event.id, atMs: event.atMs, contact }
  people.set(contact.role, { first: prior?.first ?? moment, latest: moment })
}

/** Validate at both the write and archive/replay boundaries. A later return
 * carries the observation unchanged. Eviction from the UI never erases it. */
export function advancePeople(saved: People, before: WorldLifeState | undefined, patch: WorldLifeState, legacy = false): People {
  let updated: Map<Role, Person> | undefined
  for (const trip of patch.outings) {
    const events = trip.visit?.events ?? []
    const old = before?.outings.find(o => o.id === trip.id)?.visit?.events ?? []
    for (const prior of old) if (prior.contacts && JSON.stringify(prior) !== JSON.stringify(events.find(e => e.id === prior.id))) {
      throw new Error('LIFE_CONTACT_CHANGED')
    }
    for (const event of events) {
      if (!event.contacts) continue
      if (legacy || !atBookstore(trip) || event.atMs !== trip.acquiredAtMs || event.atMs > patch.settledUntilMs ||
        event.id !== 'event:' + hash([trip.id, event.templateId])) throw new Error('LIFE_CONTACT_SOURCE')
      const prior = old.find(e => e.id === event.id)
      if (prior) {
        if (!prior.contacts) throw new Error('LIFE_CONTACT_BACKFILL')
        continue
      }
      updated ??= new Map(saved)
      for (const contact of event.contacts) extend(updated, event, contact)
    }
  }
  return updated ?? saved
}

/** Called only after observeVisit has actually appended a new occurrence.
 * Sampling uses the visit seed, never the wake time or a count of launches.
 * The selection rule is not run on history, including books without contacts. */
export function recordContacts(trip: WorldOutingRecord, saved: People, staged: readonly WorldOutingRecord[] = []) {
  const visit = trip.visit, event = visit?.events.at(-1)
  if (!visit || !event || event.contacts || event.finding || event.templateId !== visit.plannedEvent?.templateId) return
  if (visit.choice) event.finding = observeChoice(visit.choice, visit.selection.seed)
  if (!atBookstore(trip)) return
  const people = new Map(saved)
  for (const other of staged) for (const seen of other.visit?.events ?? []) for (const contact of seen.contacts ?? []) {
    // An in-flight trip may already have been observed before suspension.
    if (people.get(contact.role)?.latest.eventId !== seen.id) extend(people, seen, contact)
  }
  const contacts: WorldContact[] = []
  const meet = (role: Role, label: string, text: string, exchange?: WorldContact['exchange']) => {
    const prior = people.get(role)
    contacts.push({ schemaVersion: 1, role, ...(exchange ? { exchange } : {}), firstEventId: prior?.first.eventId ?? event.id,
      previousEventId: prior?.latest.eventId ?? null, label, text })
  }
  const keeper = people.get('keeper'), visitor = people.get('visitor')
  if (visit.choice) {
    if (event.finding?.kind === 'guided') {
      meet('visitor', '一起看展的来客', '来客和桃子在小展上对着光看描图纸，帮她找到了漏描的一截叶脉。', 'guidance')
    } else if (event.finding?.kind === 'friends') {
      meet('visitor', '一起画叶子的朋友', '桃子画出了叶脉转弯的地方。对方把一直不敢给别人看的速写簿翻到第一页，请她做第一个读者。', 'friendship')
    }
    if (contacts.length) event.contacts = contacts
    return
  }
  if (visit.story?.kind === 'meeting') {
    meet('keeper', '店主', '店主和桃子约好，过几天再来看那箱旧书。')
  } else if (visit.story?.kind === 'revisit') {
    meet('keeper', keeper ? '老板' : '店主', keeper
      ? '桃子叫了声「老板」，店主把约好要看的那箱旧书搬到了窗边。'
      : '店主把约好要看的那箱旧书搬到了窗边。')
  }

  // A chance encounter can stay a one-off, even on later trips. Only a
  // reciprocal recognition, never another person's book or name, links it.
  const draw = visitor ? hash(['atlas-return-v1', visitor.first.eventId, visit.selection.seed])
    : hash(['atlas-v1', visit.selection.seed])
  const chance = parseInt(draw.slice(0, 2), 16)
  if (!visitor && chance < 64) {
    meet('visitor', '翻图鉴的来客', '一位来客正翻着植物图鉴。桃子接住了从书页里滑下来的描图纸，递还给对方。')
  } else if (visitor && visitor.first.eventId === visitor.latest.eventId && chance < 96) {
    const offer = invitationAt(visit.selection.seed)
    meet('visitor', '上次那位来客', '来客认出了桃子，摊开那张描图纸，指给她看上次没描完的叶脉。' +
      (offer ? '接下来两周店里有个植物小展，对方邀她有空来看看。' : ''), offer ? 'invitation' : undefined)
  }
  if (contacts.length) event.contacts = contacts
}

export function peopleView(people: People, book: string, clock: Clock, previous: (id: string) =>
  { sourceEventId?: string; atMs: number; label?: string; text?: string } | undefined): WorldPersonView[] {
  const now = clock.nowMs()
  const brief = ({ eventId, atMs, contact }: Moment) => ({
    eventId, dayKey: clock.iso(atMs + 8 * 3600000).slice(0, 10), label: contact.label, text: contact.text,
  })
  const visible: WorldPersonView[] = []
  for (const [role, { first, latest }] of people) {
    if (first.atMs > now) continue
    const id = personId(book, first.contact)
    // A rewound book can now fall between more than two encounters.
    // Only that case needs an index read.
    const at = latest.atMs > now ? previous(id) : undefined
    visible.push({ id, role, name: null, first: brief(first),
      latest: at?.sourceEventId && at.label && at.text
        ? { eventId: at.sourceEventId, dayKey: clock.iso(at.atMs + 8 * 3600000).slice(0, 10), label: at.label, text: at.text }
        : brief(latest.atMs <= now ? latest : first) })
  }
  return visible
}
