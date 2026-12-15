import Database from 'better-sqlite3'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { LOCAL_WORLD_ID, type WorldLifeState, type WorldOutingRecord, type WorldStoryView } from '../../shared/world'
import type { WorldContact } from '../../shared/world-visits'
import { directory, regular } from '../backup/paths'
import type { Clock } from '../clock'
import type { JournalRecord } from '../journal/schema'
import { continuationPolicy } from '../recontinue/policy'
import type { SessionStore } from '../store/session'
import { currentAppearanceVersion, createLifeLedger, digest, lifeKey, preserveOldPages, type LifeCalendar } from './ledger'
import { coast, shop, storyWindow, type Encounter } from './story'
import { contactId, peopleKey, peopleView, personId, recordContacts } from './people'
import { deliveredStatements } from './sharing'
import { interludeShelf } from './chapters'
import { choicesView, opportunity, stagedChoices } from './choices'

export const recallSchema = z.strictObject({
  kind: z.enum(['visit', 'detail', 'event', 'road', 'meeting', 'revisit', 'return', 'item', 'crease', 'display', 'contact', 'choice', 'finding', 'join', 'leave']).optional(),
  factId: z.string().min(1).max(240).optional(),
  mode: z.enum(['first', 'latest', 'recent', 'at', 'current']),
  observer: z.enum(['taozi', 'shopkeeper', 'shared', 'together', 'person']).optional(),
  inInterlude: z.boolean().optional(),
  witnessId: z.string().regex(/^person:[a-f0-9]{64}$/).optional(),
  atMs: z.number().int().nonnegative().optional(),
  place: z.string().min(1).max(160).optional(), entityId: z.string().min(1).max(200).optional(),
}).refine(query => (query.mode !== 'at' || query.atMs !== undefined) && (query.mode !== 'current' || (!!query.entityId && query.atMs === undefined))
  && (query.observer === 'person') === !!query.witnessId)
type Query = z.infer<typeof recallSchema>
interface Fact {
  id: string
  kind: NonNullable<Query['kind']>
  atMs: number
  place: string
  entityId: string
  causeId: string | null
  text?: string
  display?: 'desk' | 'drawer'
  appearance?: string
  appearanceVersion?: string
  crease?: WorldLifeState['items'][number]['crease']
  souvenir?: string
  shopkeeper?: true
  role?: WorldContact['role']
  label?: string
  sourceEventId?: string
  packId: string
  packVersion: string
  ruleVersion?: string
  sharedDay?: string
  together?: true
  precision?: 'day'
}
type Indexed = Fact & { sessionId: string; seq: number; recordedAtMs: number }
type Frame = { oldItems: Map<string, WorldLifeState['items'][number]>; patch: WorldLifeState; legacy: boolean; gap: boolean; calendar: boolean; book: string; visitorId?: string; sessionId: string; seq: number; atMs: number; hash: string }

function facts(frame: Frame) {
  const result: Fact[] = []
  for (const outing of frame.patch.outings) {
    if (outing.worldId !== LOCAL_WORLD_ID || outing.authority !== 'local-rule' || ['cancelled', 'proposed'].includes(outing.status)) continue
    const { visit, place, source } = outing
    const start = 'visit:' + outing.id
    const fields = { ...(frame.calendar && outing.offline ? { precision: 'day' as const } : {}), place, entityId: outing.id, packId: source.packId, packVersion: source.packVersion, ruleVersion: visit?.selection.ruleVersion }
    const choice = visit?.choice, decision = 'choice:' + outing.id
    if (choice) {
      const causeId = choice.kind === 'exhibit' ? contactId(frame.visitorId!, choice.causeEventId) : 'finding:' + choice.causeEventId
      result.push({ ...fields, id: decision, kind: 'choice', atMs: outing.startsAtMs, causeId, text: choice.reason })
    }
    const segments = (outing.attendance ?? []).filter(a => a.actorId === 'user')
    const seen = new Set(segments.flatMap(a => a.witnessedIds))
    const joint = { together: true as const }
    result.push({ ...fields, id: start, kind: 'visit', atMs: outing.startsAtMs, causeId: choice ? decision : null,
      ...(segments[0]?.arrival === 'departure' ? joint : {}) })
    for (const [index, row] of segments.entries()) {
      const id = 'presence:' + outing.id + ':' + index
      // A person can join a trip begun during a gap. The join itself is a live event.
      const here = { ...fields, precision: undefined, ...joint }
      result.push({ ...here, id, kind: 'join', atMs: row.joinedAtMs, causeId: start,
        text: row.arrival === 'departure' ? '两人一起出发。' : '中途会合，从这里开始同行。' })
      if (row.leftAtMs !== null && row.end) {
        const endText = { leave: '你先离开，她继续留在外面。', return: '两人一起回来了。',
          disconnect: '此后没有同行记录。', interrupted: '这次同行提前结束。' }
        result.push({ ...here, id: id + ':end', kind: 'leave', atMs: row.leftAtMs, causeId: id, text: endText[row.end] })
      }
    }
    for (const detail of visit?.details ?? []) result.push({ ...fields, ...(seen.has(detail.id) ? joint : {}), id: detail.id, kind: 'detail', atMs: detail.atMs, text: detail.text, causeId: start })
    for (const event of visit?.events ?? []) {
      const observed = frame.gap ? { ...fields, precision: 'day' as const } : fields
      const story = !frame.legacy && (!outing.offline || frame.calendar) && event.templateId === visit?.plannedEvent?.templateId ? visit?.story : undefined
      const witnessed = story && (story.kind === 'meeting' || story.kind === 'revisit') && place === shop
      result.push({ ...observed, ...(seen.has(event.id) ? joint : {}), id: event.id, kind: story?.kind ?? 'event', atMs: event.atMs, text: event.text,
        causeId: story?.causeId ?? start, ...(witnessed ? { shopkeeper: true, entityId: shop + '.keeper' } : {}) })
      if (event.finding) result.push({ ...observed, id: 'finding:' + event.id, kind: 'finding',
        atMs: event.atMs, causeId: decision, sourceEventId: event.id, text: event.finding.text })
      for (const contact of event.contacts ?? []) {
        const person = personId(frame.book, contact)
        result.push({ ...observed, id: contactId(person, event.id), kind: 'contact', entityId: person,
          role: contact.role, label: contact.label, text: contact.text, atMs: event.atMs, sourceEventId: event.id,
          causeId: contact.previousEventId ? contactId(person, contact.previousEventId) : null })
      }
    }
    if (outing.settledAtMs !== null && (outing.status === 'returned' || outing.status === 'cut_short')) {
      result.push({ ...fields, ...(segments.at(-1)?.end === 'return' ? joint : {}), id: 'return:' + outing.id, kind: 'return', atMs: outing.settledAtMs, causeId: start })
    }
  }
  for (const item of frame.patch.items) {
    if (item.worldId !== LOCAL_WORLD_ID || item.authority !== 'local-rule') continue
    const old = frame.oldItems.get(item.id)
    const folded = old && !old.crease && item.crease
    const outing = frame.patch.outings.find(row => row.id === item.outingId)
    // A planned acquisition threshold cannot establish ownership. Until a
    // recorded return, only the observation itself is available.
    const acquired = Math.max(item.acquiredAtMs, outing?.settledAtMs ?? frame.atMs)
    const appearance = item.instance?.appearance
    result.push({ id: folded ? 'crease:' + item.id : old ? 'display:' + digest(frame.hash + item.id) : item.id,
      kind: folded ? 'crease' : old ? 'display' : 'item',
      ...(frame.calendar && outing?.offline && !old ? { precision: 'day' as const } : {}),
      entityId: item.id, place: item.place, atMs: folded ? folded.atMs : old ? frame.atMs : acquired, display: item.display,
      causeId: old ? item.id : item.instance?.eventId ?? null, souvenir: item.kind,
      packId: item.source.packId, packVersion: item.source.packVersion,
      ...(item.crease ? { crease: item.crease } : {}),
      ...(folded ? { text: '书签的右下角压出了一道折痕。' } : {}),
      ...(appearance ? { appearance: item.crease ? '拿到时，' + appearance + ' 后来右下角有了一道折痕。' : appearance,
        appearanceVersion: currentAppearanceVersion(item) } : {}) })
  }
  return result
}

const schema = `
  CREATE TABLE IF NOT EXISTS progress (singleton INTEGER PRIMARY KEY, cursor INTEGER, chain TEXT, proof TEXT);
  CREATE TABLE IF NOT EXISTS facts (id TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS observed_time ON facts(json_extract(value,'$.atMs'));
  CREATE INDEX IF NOT EXISTS kind_time ON facts(json_extract(value,'$.kind'), json_extract(value,'$.atMs'));
  CREATE INDEX IF NOT EXISTS entity_time ON facts(json_extract(value,'$.entityId'), json_extract(value,'$.atMs'));
  CREATE INDEX IF NOT EXISTS place_time ON facts(json_extract(value,'$.place'), json_extract(value,'$.atMs'));
`
function openCache(store: SessionStore) {
  if (store.dataDir) {
    let db: Database.Database | undefined
    try {
      const folder = directory(store.dataDir, join(store.dataDir, 'world-index'))
      const file = join(folder, lifeKey(store.scope) + '.sqlite')
      if (existsSync(file)) regular(store.dataDir, file, Number.MAX_SAFE_INTEGER)
      db = new Database(file)
      db.pragma('trusted_schema = OFF')
      if (db.pragma('quick_check', { simple: true }) !== 'ok') throw new Error('WORLD_INDEX_INVALID')
      db.exec(schema)
      return db
    } catch { db?.close() }
  }
  // Invalid or unwritable cache files cannot make unavailable facts true.
  const memory = new Database(':memory:')
  memory.exec(schema)
  return memory
}

const initial = { cursor: 0, chain: '', proof: '' }
const advance = (chain: string, frame: Frame) => digest(JSON.stringify([chain, frame.gap, frame.book, frame.sessionId, frame.seq, frame.atMs, frame.hash]))
function indexWriter(db: Database.Database) {
  const put = db.prepare('INSERT OR IGNORE INTO facts(id,value) VALUES (?,?)')
  const progress = db.prepare('INSERT OR REPLACE INTO progress VALUES(1,?,?,?)')
  let mark = { ...initial }
  const insert = (frame: Frame) => {
    for (const fact of facts(frame)) {
      const json = JSON.stringify({ ...fact, sessionId: frame.sessionId, seq: frame.seq, recordedAtMs: frame.atMs })
      if (put.run(fact.id, json).changes) mark.proof = digest(mark.proof + json)
    }
    mark.chain = advance(mark.chain, frame)
    mark.cursor++
    progress.run(mark.cursor, mark.chain, mark.proof)
  }
  return {
    resume(frames: Frame[]) {
      const saved = db.prepare('SELECT cursor, chain, proof FROM progress WHERE singleton=1').get() as typeof initial | undefined
      if (saved && saved.cursor >= 0 && saved.cursor <= frames.length && frames.slice(0, saved.cursor).reduce(advance, '') === saved.chain) {
        let proof = ''
        for (const row of db.prepare('SELECT id,value FROM facts ORDER BY rowid').iterate() as Iterable<{id: string; value: string}>) {
          if (JSON.parse(row.value).id !== row.id) { proof = 'invalid'; break }
          proof = digest(proof + row.value)
        }
        if (proof === saved.proof) { mark = saved; return mark.cursor }
      }
      db.exec('DELETE FROM progress; DELETE FROM facts')
      return 0
    },
    append: db.transaction(insert),
  }
}

export function openChronicle(store: SessionStore, clock: Clock) {
  let shelf = interludeShelf(clock)
  let ledger = createLifeLedger(store.scope)
  const firstPage = (store.history?.() ?? store.records()).find(r => r.type === 'session/header')
  const book = peopleKey(store.scope, firstPage?.sessionId ?? store.scope.sessionId)
  const invitations = new Map<string, string>()
  const endedWhileAway = new Set<string>()
  const noteOrigins = (row: JournalRecord) => {
    if (row.type === 'life/delta' && row.turnId) for (const decision of row.patch.decisions ?? []) {
      if (decision.invitation) invitations.set(decision.id, row.turnId)
    }
  }
  const makeFrame = (row: JournalRecord, sessionId: string) => {
    const previous = ledger.state
    const patch = ledger.ingest(row)
    if (!patch) return
    const gap = row.type === 'life/delta' && row.calendar?.kind === 'gap'
    if (gap) shelf.append(row.calendar!.fromMs, patch, previous)
    if (row.type === 'life/delta') {
      for (const id of row.removed.outings) endedWhileAway.delete(id)
      if (row.calendar) for (const trip of patch.outings) {
        if (!trip.offline && trip.settledAtMs !== null) endedWhileAway.add(trip.id)
      }
    }
    noteOrigins(row)
    const oldItems = new Map<string, WorldLifeState['items'][number]>()
    for (const item of patch.items) {
      const prior = previous?.items.find(old => old.id === item.id)
      if (prior) oldItems.set(item.id, prior)
    }
    const visitor = ledger.people.get('visitor')
    return { patch, oldItems, book, gap, visitorId: visitor && personId(book, visitor.first.contact),
      sessionId, seq: row.seq, atMs: row.atMs, legacy: row.type === 'life/state', calendar: !!ledger.calendar, hash: ledger.head! }
  }
  const readFrames = () => {
    shelf = interludeShelf(clock)
    const frames: Frame[] = []
    let page = store.scope.sessionId
    for (const row of store.history?.() ?? store.records()) {
      if (row.type === 'session/header') page = row.sessionId
      const frame = makeFrame(row, page)
      if (frame) frames.push(frame)
    }
    return frames
  }
  let db = openCache(store)
  function rebuild(frames: Frame[]) {
    const writer = indexWriter(db)
    db.transaction(() => {
      const resume = writer.resume(frames)
      for (let n = resume; n < frames.length; n++) writer.append(frames[n])
    })()
    return writer
  }
  function inMemory(frames: Frame[]) {
    db.close()
    db = new Database(':memory:')
    db.exec(schema)
    return rebuild(frames)
  }
  function start() {
    const frames = readFrames()
    try { return rebuild(frames) } catch { return inMemory(frames) }
  }
  let writer = start()
  // Session pages are immutable after rotation. Only a fresh recontinuation
  // can change eligibility, not an ordinary minute tick or a calendar change.
  let tail = store.records().length
  let page = store.scope.sessionId
  function readPolicy() {
    const { turns, withdrawn } = continuationPolicy(store.history?.() ?? store.records())
    return { turns, withdrawn }
  }
  let policy = readPolicy()
  function eligibility() {
    const records = store.records()
    if (page !== store.scope.sessionId) { page = store.scope.sessionId; tail = 0 }
    if (records.length > tail && records.slice(tail).some(r => r.type === 'conversation/recontinued' || r.type === 'conversation/recontinue-undone')) {
      policy = readPolicy()
    }
    tail = records.length
    return policy
  }

  // Build this list lazily and retain references to the journal rows only.
  // Ordinary ticks and repeated queries do not re-scan earlier conversations.
  let statements = deliveredStatements()
  let sharedPage: string | undefined, sharedTail = 0
  function refreshStatements() {
    const current = store.records()
    if (sharedPage === store.scope.sessionId && sharedTail === current.length) return
    const samePage = sharedPage === store.scope.sessionId
    if (!samePage) statements = deliveredStatements()
    for (const row of samePage ? current.slice(sharedTail) : store.history?.() ?? current) statements.ingest(row)
    sharedPage = store.scope.sessionId
    sharedTail = current.length
  }
  const lookup = (query: Query) => {
    const at = Math.min(clock.nowMs(), query.atMs ?? clock.nowMs())
    const params: (number | string)[] = [at]
    let where = "json_extract(value,'$.atMs') <= ?"
    if (query.inInterlude !== undefined) where += " AND json_extract(value,'$.precision') IS " + (query.inInterlude ? "'day'" : 'NULL')
    if (query.factId) { where += ' AND id = ?'; params.push(query.factId) }
    for (const key of ['kind', 'place', 'entityId'] as const) if (query[key]) {
      if (key === 'kind' && query.kind === 'item' && (query.mode === 'at' || query.mode === 'current')) {
        where += " AND json_extract(value,'$.kind') IN ('item','display','crease')"
        continue
      }
      where += " AND json_extract(value,'$." + key + "') = ?"
      params.push(query[key])
    }
    if (query.observer === 'person') {
      if (!query.witnessId) return []
      where += " AND json_extract(value,'$.kind') = 'contact' AND json_extract(value,'$.entityId') = ?"
      params.push(query.witnessId)
    } else if (query.witnessId) return []
    if (query.observer === 'together') where += " AND json_extract(value,'$.together') = 1"
    if (query.observer === 'shopkeeper') where += query.kind === 'contact'
      ? " AND json_extract(value,'$.role') = 'keeper'" : " AND json_extract(value,'$.shopkeeper') = 1"
    const order = query.mode === 'first' ? 'ASC' : 'DESC'
    const limit = query.mode === 'recent' ? 8 : 1
    const sql = "SELECT value FROM facts WHERE " + where + " ORDER BY json_extract(value,'$.atMs') " + order + ', rowid ' + order
    if (query.observer !== 'shared') {
      return (db.prepare(sql + ' LIMIT ?').all(...params, limit) as { value: string }[]).map(row => JSON.parse(row.value) as Indexed)
    }
    // Only a completed, delivered, still-visible statement is evidence of
    // sharing. No private transcript is copied into the index or the result.
    const policy = eligibility()
    refreshStatements()
    const found: Indexed[] = []
    for (const row of db.prepare(sql).iterate(...params) as Iterable<{ value: string }>) {
      const fact = JSON.parse(row.value) as Indexed
      const delivered = statements.shared(fact, at, policy.withdrawn)
      if (delivered !== undefined) found.push({ ...fact, sharedDay: clock.iso(delivered + 8 * 3600000).slice(0, 10) })
      if (found.length >= limit) break
    }
    return found
  }
  // A first observation is immutable for this journal. Cache the three
  // qualifying rows until the next durable change, still honoring clock seeks.
  const beginnings = new Map<string, Indexed | undefined>()
  const first = (kind: NonNullable<Query['kind']>, at: number) => {
    if (!beginnings.has(kind)) {
      const row = db.prepare("SELECT value FROM facts WHERE json_extract(value,'$.kind') = ? ORDER BY json_extract(value,'$.atMs'), rowid LIMIT 1")
        .get(kind) as { value: string } | undefined
      beginnings.set(kind, row && JSON.parse(row.value) as Indexed)
    }
    const event = beginnings.get(kind)
    return event && event.atMs <= at ? event : undefined
  }
  // Only observations since this settlement started can supplement the index.
  // No speculative plan or legacy outing is reinterpreted as a new encounter.
  function thread(at: number, observed: readonly WorldLifeState['outings'][number][] = []) {
    function earliest(kind: Encounter['kind']) {
      const saved = first(kind, at)
      if (saved) return saved
      for (const { visit } of observed) {
        if (visit?.story?.kind !== kind) continue
        const event = visit.events.find(e => e.atMs <= at && e.templateId === visit.plannedEvent?.templateId)
        if (event) return event
      }
    }
    const meeting = earliest('meeting'), road = earliest('road'), revisit = earliest('revisit')
    const cause = revisit ? undefined : meeting ?? road
    const active = cause && at < cause.atMs + storyWindow ? cause : undefined
    const pending = active ? (meeting ? 'revisit' : 'meet') : null
    return { meeting, road, revisit, pending, active } as const
  }
  return {
    initial: ledger.state && structuredClone(ledger.state),
    people: () => peopleView(ledger.people, book, clock, entityId => lookup({ mode: 'latest', kind: 'contact', entityId })[0]),
    choices: () => choicesView(ledger.choices, clock),
    opportunity: (at: number, staged?: readonly WorldOutingRecord[]) => opportunity(stagedChoices(ledger.choices, staged), at),
    observe: (trip: WorldOutingRecord, staged?: readonly WorldOutingRecord[]) => recordContacts(trip, ledger.people, staged),
    lookup,
    interludes: () => shelf.view(),
    get calendar() { return ledger.calendar },
    get restoring() { return ledger.restoring },
    endedWhileAway: (id: string) => endedWhileAway.has(id),
    checkpoint() {
      store.append({ type: 'life/checkpoint' })
      const row = store.records().at(-1)
      if (row?.type !== 'life/checkpoint') throw new Error('LIFE_CHECKPOINT_MISSING')
      ledger.ingest(row)
      return ledger.state!.settledUntilMs
    },
    thread,
    // The most recent three trips may no longer include either observation.
    // Only the indexed encounter can resolve the promise. Visiting the same
    // shop again for another reason does not count. This says nothing about delivery.
    closedAppointment() {
      const { meeting, revisit, pending } = thread(clock.nowMs())
      if (!meeting || pending) return
      const day = (at: number) => clock.iso(at + 8 * 3600000).slice(0, 10)
      return {
        agreedDay: day(meeting.atMs), agreement: meeting.text,
        ...(revisit ? { outcome: '已赴约', day: day(revisit.atMs), observation: revisit.text }
          : { outcome: '约定已过期，没有赴约记录' }),
      }
    },
    story(): WorldStoryView | undefined {
      const { meeting, road, revisit, pending } = thread(clock.nowMs())
      const latest = revisit ?? meeting ?? road
      const brief = (fact: Pick<Indexed, 'id' | 'text' | 'atMs' | 'precision'>) => ({ id: fact.id, text: fact.text!, atMs: fact.atMs,
        ...(fact.precision === 'day' ? { dayOnly: true } : {}) })
      if (latest) return { pending, ...(meeting ? { firstMeeting: brief(meeting) } : {}), latest: brief(latest) }
    },
    encounter(place: string, invited: boolean, at = clock.nowMs(), observed?: WorldLifeState['outings']): Encounter | undefined {
      const { meeting, road, pending, active } = thread(at, observed)
      if (!invited && place === coast && !road && !meeting) return { kind: 'road', causeId: null }
      if (place === shop && !meeting) return { kind: 'meeting', causeId: active?.id ?? null }
      if (place === shop && pending === 'revisit') return { kind: 'revisit', causeId: active!.id }
    },
    withdrawn(decisionId: string) {
      const turn = invitations.get(decisionId)
      return !!turn && eligibility().turns.has(turn)
    },
    persist(next: WorldLifeState, turnId?: string, span?: LifeCalendar) {
      const input = ledger.prepare(next, turnId, span)
      if (!input) return
      if (store.dataDir && ledger.legacy) preserveOldPages(store.dataDir, store.scope, store.dayKey!(), ledger.head!)
      store.append(input)
      const last = store.records().at(-1)
      const row: JournalRecord = last?.type === 'life/delta' && last.id === input.id ? last :
        { ...input, version: 1, seq: store.records().length, atMs: clock.nowMs() }
      const frame = makeFrame(row, store.scope.sessionId)!
      beginnings.clear()
      try { writer.append(frame) } catch {
        // The journal already committed. Rebuild once without replaying the action.
        ledger = createLifeLedger(store.scope)
        writer = inMemory(readFrames())
      }
    },
    close: () => { if (db.open) db.close() },
  }
}
