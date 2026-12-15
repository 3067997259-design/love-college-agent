import { createHash, randomUUID } from 'node:crypto'
import { constants, copyFileSync, existsSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Scope, WorldLifeState } from '../../shared'
import { worldLifeStateSchema } from '../../shared/world-schema'
import { directory, regular } from '../backup/paths'
import type { JournalInput, JournalRecord } from '../journal/schema'
import { normalizeLifeState } from './schema'
import { checkAttendance } from './attendance'
import { advancePeople } from './people'
import { advanceChoices, type ChoiceHistory } from './choices'

type Owner = Pick<Scope, 'userId' | 'characterId'>
type Delta = Extract<JournalInput, { type: 'life/delta' }>
export type LifeCalendar = NonNullable<Delta['calendar']>
export type LifePatch = Pick<Delta, 'patch' | 'removed'>
export const digest = (data: string | Buffer) => createHash('sha256').update(data).digest('hex')
export const appearanceVersion = (item: WorldLifeState['items'][number]) =>
  digest(JSON.stringify([item.kind, item.source, item.instance?.appearance]))
// Scene briefs are for the acquisition visit and keep using the original hash.
export const currentAppearanceVersion = (item: WorldLifeState['items'][number]) =>
  item.crease ? digest(JSON.stringify([appearanceVersion(item), 'crease-v1', item.crease.corner, item.crease.atMs])) : appearanceVersion(item)
export const lifeKey = (owner: Owner) => digest(JSON.stringify([owner.userId, owner.characterId]))

function diff<T extends { id: string }>(prior: readonly T[], current: readonly T[]) {
  const rows = new Map(prior.map(row => [row.id, row]))
  const changed = current.filter(row => {
    const old = rows.get(row.id)
    rows.delete(row.id)
    return !old || JSON.stringify(old) !== JSON.stringify(row)
  })
  return { changed, removed: [...rows.keys()] }
}

export function changes(previous: WorldLifeState | undefined, current: WorldLifeState): LifePatch | undefined {
  const outings = diff(previous?.outings ?? [], current.outings)
  const items = diff(previous?.items ?? [], current.items)
  const decisions = diff(previous?.decisions ?? [], current.decisions ?? [])
  const removed = { outings: outings.removed, items: items.removed, decisions: decisions.removed }
  if (previous && !outings.changed.length && !items.changed.length && !decisions.changed.length &&
    !removed.outings.length && !removed.items.length && !removed.decisions.length &&
    current.dayKey === previous.dayKey && current.userSchedule === previous.userSchedule && current.locationId === previous.locationId &&
    current.settledUntilMs === previous.settledUntilMs && JSON.stringify(current.agenda) === JSON.stringify(previous.agenda)) return
  const patch = { ...current, outings: outings.changed, items: items.changed,
    ...(current.decisions ? { decisions: decisions.changed } : {}) }
  return { patch, removed }
}

function merge<T extends { id: string }>(prior: readonly T[], changed: readonly T[], removed: string[]) {
  const rows = new Map(prior.map(row => [row.id, row]))
  const seen = new Set<string>()
  for (const id of removed) {
    if (!rows.delete(id)) throw new Error('LIFE_INVALID_EVICTION')
    seen.add(id)
  }
  for (const row of changed) {
    if (seen.has(row.id)) throw new Error('LIFE_DUPLICATE_CHANGE')
    seen.add(row.id)
    rows.set(row.id, row)
  }
  if (rows.size > 500) throw new Error('LIFE_INVALID_PROJECTION')
  return [...rows.values()]
}

export function mergeChanges(prior: WorldLifeState | undefined, { patch, removed }: LifePatch): WorldLifeState {
  const decisions = merge(prior?.decisions ?? [], patch.decisions ?? [], removed.decisions)
  return { ...patch,
    outings: merge(prior?.outings ?? [], patch.outings, removed.outings),
    items: merge(prior?.items ?? [], patch.items, removed.items),
    ...(decisions.length || patch.decisions ? { decisions } : {}),
  }
}

// A journal page supplies the owner and sequence. The chain spans page changes.
// Checkpoints update presence only and are deliberately outside this chain.
export function createLifeLedger(owner: Owner) {
  const key = lifeKey(owner)
  let people: ReturnType<typeof advancePeople> = new Map()
  let choices: ChoiceHistory = { steps: [] }
  const applied = new Set<string>()
  let state: WorldLifeState | undefined, head: string | null = null
  let legacy = false
  let calendar: { opening: string; sources: string } | undefined
  let restoring = false
  const fingerprint = (row: Omit<Delta, 'id'>) => digest(JSON.stringify([key, row.schemaVersion, row.base, row.turnId, row.patch, row.removed,
    ...(row.calendar ? [row.calendar] : [])]))
  function checkCalendar(row: Omit<Delta, 'id'>) {
    const span = row.calendar
    const until = row.patch.settledUntilMs
    if (calendar && state && until < state.settledUntilMs) throw new Error('LIFE_CLOCK_REVERSED')
    if (!span) return
    if (span.kind === 'gap') {
      if (!calendar || restoring || span.sources !== calendar.sources || span.fromMs !== state?.settledUntilMs || span.fromMs >= until) {
        throw new Error('LIFE_INVALID_INTERVAL')
      }
    } else if (span.fromMs !== until) throw new Error('LIFE_INVALID_ANCHOR')
  }
  const ingest = (row: JournalRecord) => {
    if (row.type === 'save/restored') restoring = true
    if (row.type === 'life/checkpoint' && state) state.settledUntilMs = Math.max(state.settledUntilMs, row.atMs)
    if (row.type === 'life/state') {
      const normalized = normalizeLifeState(row.view)
      if (normalized.outings.some(o => o.attendance) || state?.outings.some(o => o.attendance) ||
        normalized.decisions?.some(d => d.intent)) throw Error('LIFE_INVALID_LEGACY_PARTICIPATION')
      advancePeople(people, state, normalized, true)
      advanceChoices(choices, state, normalized, true)
      if (normalized.items.some(item => item.crease) || state?.items.some(item => item.crease)) throw new Error('LIFE_INVALID_CREASE')
      const patch = changes(state, normalized)?.patch
      head = digest(JSON.stringify([key, 'legacy', normalized]))
      legacy = true
      calendar = undefined
      state = normalized
      return patch
    }
    if (row.type !== 'life/delta') return
    if (row.id !== fingerprint(row)) throw new Error('LIFE_DELTA_HASH')
    if (applied.has(row.id)) return
    if (row.base !== head) throw new Error('LIFE_DELTA_GAP')
    checkCalendar(row)
    for (const item of row.patch.items) {
      const prior = state?.items.find(old => old.id === item.id)
      if (!prior?.crease && !item.crease) continue
      // A crease requires an earlier acquisition. Moving to a drawer may carry
      // it forward but cannot create a second crease or replace the original.
      if (!prior || !item.crease || (prior.crease
        ? prior.crease.atMs !== item.crease.atMs || prior.crease.corner !== item.crease.corner
        : item.crease.atMs > row.atMs || item.crease.atMs < state!.settledUntilMs) ||
        JSON.stringify({ ...prior, display: item.display, crease: undefined }) !==
        JSON.stringify({ ...item, crease: undefined })) throw new Error('LIFE_INVALID_CREASE')
    }
    checkAttendance(state, row.patch, !!row.calendar)
    const nextPeople = advancePeople(people, state, row.patch)
    const nextChoices = advanceChoices(choices, state, row.patch)
    state = mergeChanges(state, row)
    people = nextPeople
    choices = nextChoices
    if (row.calendar) {
      calendar = { opening: calendar?.opening ?? state.dayKey, sources: row.calendar.sources }
      restoring = false
    }
    head = row.id
    applied.add(head)
    legacy = false
    return row.patch
  }
  return {
    ingest, get state() { return state }, get head() { return head }, get legacy() { return legacy },
    get calendar() { return calendar }, get restoring() { return restoring },
    get people() { return people },
    get choices() { return choices },
    prepare(next: WorldLifeState, turnId?: string, span?: LifeCalendar): Delta | undefined {
      // Even an unchanged legacy snapshot needs a single, verifiable transition.
      const change = changes(state, next) ?? (legacy || span ? {
        patch: { ...next, outings: [], items: [], ...(next.decisions ? { decisions: [] } : {}) },
        removed: { outings: [], items: [], decisions: [] },
      } : undefined)
      if (!change) return
      const frame = { type: 'life/delta' as const, schemaVersion: 1 as const, base: head,
        ...(turnId ? { turnId } : {}), patch: worldLifeStateSchema.parse(change.patch), removed: change.removed,
        ...(span ? { calendar: span } : {}) }
      checkCalendar(frame)
      checkAttendance(state, frame.patch, !!span)
      advancePeople(people, state, frame.patch)
      advanceChoices(choices, state, frame.patch)
      return { ...frame, id: fingerprint(frame) }
    },
  }
}

export function replayLife(rows: readonly JournalRecord[], owner: Owner) {
  const ledger = createLifeLedger(owner)
  for (const row of rows) ledger.ingest(row)
  // The merge reuses event objects from immutable pages. An editable view of
  // an old book must never be able to change the source of a later replay.
  return ledger.state && structuredClone(ledger.state)
}

// Retain an exact pre-delta journal set once, scoped to the local profile.
// This is a rollback source for the old reader, not an independently importable save.
export function preserveOldPages(root: string, owner: Owner, day: string, head: string) {
  const key = lifeKey(owner)
  const source = join(root, 'journals', key)
  const parent = directory(root, join(root, 'backups', 'life-v1', key))
  const names = readdirSync(source).filter(name => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(name) && name <= day + '.jsonl').sort()
  if (!names.length) throw new Error('LIFE_BACKUP_MISSING')
  const files = names.map(name => {
    const path = regular(root, join(source, name), Number.MAX_SAFE_INTEGER)
    const bytes = readFileSync(path)
    return { name, bytes: bytes.length, sha256: digest(bytes) }
  })
  const index = JSON.stringify({ version: 1, key, head, files })
  const final = join(parent, digest(index))
  const existing = existsSync(final)
  const folder = existing ? final : directory(root, join(parent, randomUUID()))
  for (const file of files) {
    const copy = join(folder, file.name)
    if (!existing) copyFileSync(join(source, file.name), copy, constants.COPYFILE_EXCL)
    if (digest(readFileSync(regular(root, copy, file.bytes))) !== file.sha256) throw new Error('LIFE_BACKUP_FAILED')
  }
  const manifest = join(folder, 'index.json')
  if (!existing) writeFileSync(manifest, index, { flag: 'wx', mode: 0o600, flush: true })
  if (readFileSync(regular(root, manifest, Buffer.byteLength(index)), 'utf8') !== index) throw new Error('LIFE_BACKUP_FAILED')
  if (!existing) renameSync(folder, final)
}
