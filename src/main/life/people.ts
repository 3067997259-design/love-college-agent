import { createHash } from 'node:crypto'
import type { Scope, WorldContact, WorldEventFact, WorldLifeState, WorldOutingRecord, WorldPersonView } from '../../shared'
import type { Clock } from '../clock'
import { shop } from './story'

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
  if (!atBookstore(trip) || !visit || !event || event.contacts || event.templateId !== visit.plannedEvent?.templateId) return
  const people = new Map(saved)
  for (const other of staged) for (const seen of other.visit?.events ?? []) for (const contact of seen.contacts ?? []) {
    // An in-flight trip may already have been observed before suspension.
    if (people.get(contact.role)?.latest.eventId !== seen.id) extend(people, seen, contact)
  }
  const contacts: WorldContact[] = []
  const meet = (role: Role, label: string, text: string) => {
    const prior = people.get(role)
    contacts.push({ schemaVersion: 1, role, firstEventId: prior?.first.eventId ?? event.id,
      previousEventId: prior?.latest.eventId ?? null, label, text })
  }
  const keeper = people.get('keeper'), visitor = people.get('visitor')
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
    meet('visitor', '上次那位来客', '来客认出了桃子，摊开那张描图纸，指给她看上次没描完的叶脉。')
  }
  if (contacts.length) event.contacts = contacts
}

export function peopleView(people: People, book: string, clock: Clock): WorldPersonView[] {
  const now = clock.nowMs()
  const brief = ({ eventId, atMs, contact }: Moment) => ({
    eventId, dayKey: clock.iso(atMs + 8 * 3600000).slice(0, 10), label: contact.label, text: contact.text,
  })
  const visible: WorldPersonView[] = []
  for (const [role, { first, latest }] of people) {
    if (first.atMs > now) continue
    visible.push({ id: personId(book, first.contact), role, name: null,
      first: brief(first), latest: brief(latest.atMs <= now ? latest : first) })
  }
  return visible
}
