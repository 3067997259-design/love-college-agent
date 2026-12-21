import { createHash } from 'node:crypto'
import type { Daypart, WorldOutingRecord, WorldPoolEntry, WorldSelectionHistory, WorldVisitRecord } from '../../shared'
import { WORLD_VISIT_RULE_VERSION } from '../../shared'
import type { RegisteredWorldPlace } from '../world/registry'

const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const ordinal = <T extends { id: string }>(entries: readonly T[]) => [...entries].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

/** Cooldown fallback keeps compatibility filters; it never turns an ineligible event into a fact. */
export function selectFromPool<T extends WorldPoolEntry>(entries: readonly T[], recent: readonly WorldSelectionHistory[], visitIndex: number, key: 'detailIds' | 'eventIds', seed: string): { entry?: T; fallback: boolean } {
  const lastSeen = (id: string) => recent.findLast((visit) => visit[key].includes(id))?.visitIndex ?? 0
  let candidates = ordinal(entries).filter((entry) => !lastSeen(entry.id) || visitIndex - lastSeen(entry.id) > entry.cooldownVisits)
  const fallback = entries.length > 0 && candidates.length === 0
  if (fallback) {
    const oldest = Math.min(...entries.map((entry) => lastSeen(entry.id)))
    candidates = ordinal(entries).filter((entry) => lastSeen(entry.id) === oldest)
  }
  const total = candidates.reduce((sum, entry) => sum + entry.weight, 0)
  let pick = parseInt(hash([seed, key]).slice(0, 12), 16) % total
  for (const entry of candidates) { if (pick < entry.weight) return { entry, fallback }; pick -= entry.weight }
  return { fallback }
}

export function createVisit(outing: WorldOutingRecord, destination: RegisteredWorldPlace, history: readonly WorldOutingRecord[], owner: { userId: string; characterId: string }, dayKey: string, daypart: Daypart, decisionId: string, relevant?: (visit: WorldOutingRecord) => boolean): WorldVisitRecord {
  const previous = history.filter((entry) => entry.worldId === outing.worldId && entry.place === outing.place && entry.authority === 'local-rule' && entry.visit && entry.id !== outing.id)
    .sort((a, b) => a.visit!.selection.visitIndex - b.visit!.selection.visitIndex)
  const visitIndex = (previous.at(-1)?.visit?.selection.visitIndex ?? 0) + 1
  const content = destination.content
  const window = Math.max(0, ...(content?.details ?? []).map((entry) => entry.cooldownVisits), ...(content?.events ?? []).map((entry) => entry.cooldownVisits))
  // A visit that only supplied online scenery must not change the template
  // (and therefore the identity) of a later authored encounter. Keep true
  // visit indices for provenance and count cooldowns within the chosen pool.
  const pool = relevant ? previous.filter(relevant) : previous
  const recent = (window ? pool.slice(-window) : []).map((entry) => ({ visitIndex: entry.visit!.selection.visitIndex, detailIds: entry.visit!.details.map((fact) => fact.templateId), eventIds: entry.visit!.events.map((fact) => fact.templateId) }))
  const cooldown = relevant ? recent.map((row, i) => ({ ...row, visitIndex: visitIndex - recent.length + i })) : recent
  const seed = hash([owner.userId, owner.characterId, outing.worldId, outing.place, dayKey, outing.id, WORLD_VISIT_RULE_VERSION])
  const detail = selectFromPool(content?.details ?? [], cooldown, visitIndex, 'detailIds', seed)
  const details = detail.entry ? [{ id: 'detail:' + hash([outing.id, detail.entry.id]), templateId: detail.entry.id, text: detail.entry.text.zh, atMs: outing.startsAtMs }] : []
  const eligible = (content?.events ?? []).filter((entry) => (!entry.dayparts.length || entry.dayparts.includes(daypart)) && (!entry.detailIds.length || entry.detailIds.includes(detail.entry?.id ?? '')))
  const event = selectFromPool(eligible, cooldown, visitIndex, 'eventIds', seed)
  const souvenir = content?.souvenirs.find((entry) => entry.id === event.entry?.souvenirId)
  return {
    schemaVersion: 1, decisionId, departedAtMs: outing.startsAtMs,
    selection: { ruleVersion: WORLD_VISIT_RULE_VERSION, seed, visitIndex, daypart, recent, detailCooldownFallback: detail.fallback, eventCooldownFallback: event.fallback },
    plannedEvent: event.entry ? { templateId: event.entry.id, text: event.entry.text.zh, atMs: outing.acquiredAtMs,
      detailFactIds: details.map((fact) => fact.id), souvenir: souvenir ? { templateId: souvenir.id, name: souvenir.name.zh, appearance: souvenir.appearances[parseInt(hash([seed, 'appearance', souvenir.id]).slice(0, 12), 16) % souvenir.appearances.length].zh } : null } : null,
    details, events: [],
  }
}

/** Call only for a departed outing. A cancelled invitation never reaches this function. */
export function observeVisit(outing: WorldOutingRecord, atMs: number): boolean {
  const visit = outing.visit, planned = visit?.plannedEvent
  if (outing.status !== 'away' || !visit || !planned || atMs < planned.atMs) return false
  const id = 'event:' + hash([outing.id, planned.templateId])
  if (visit.events.some((event) => event.id === id)) return false
  visit.events.push({ id, templateId: planned.templateId, text: planned.text, atMs: planned.atMs, detailFactIds: [...planned.detailFactIds] })
  return true
}
