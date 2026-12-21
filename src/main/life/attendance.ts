import { createHash } from 'node:crypto'
import type { WorldAttendance, WorldLifeState, WorldOutingInput, WorldOutingRecord } from '../../shared'

/** Bind delayed actions to the current plan and participation revision. A new
 * observation need not invalidate a pending leave, but a rejoin must. */
export function travelRef(trip: WorldOutingInput) {
  return 'trip-' + createHash('sha256').update(JSON.stringify([
    trip.id, trip.status, trip.startsAtMs, trip.place, trip.worldId, trip.visit?.decisionId,
    trip.attendance?.map(row => [row.actorId, row.joinedAtMs, row.leftAtMs]),
  ])).digest('hex').slice(0, 20)
}
export function together(trip: WorldOutingInput) {
  return trip.attendance?.findLast(a => a.actorId === 'user' && a.end === null)
}
export function joinTrip(trip: WorldOutingRecord, at: number, arrival: WorldAttendance['arrival']) {
  if (trip.status !== 'away' || !trip.visit || at >= trip.returnsAtMs || at < trip.startsAtMs ||
    together(trip) || (trip.attendance?.length ?? 0) >= 32) return false
  const row: WorldAttendance = { actorId: 'user', arrival, joinedAtMs: at, leftAtMs: null, end: null,
    witnessedIds: arrival === 'departure' ? trip.visit.details.map(d => d.id) : [] }
  trip.attendance ??= []
  trip.attendance.push(row)
  return true
}
export function endPresence(trip: WorldOutingRecord, at: number, reason: NonNullable<WorldAttendance['end']>) {
  const row = together(trip)
  if (!row) return false
  row.leftAtMs = Math.min(trip.returnsAtMs, Math.max(row.joinedAtMs, at))
  row.end = reason
  return true
}

/** An old observation must never be backfilled as a joint one, even if
 * two operations have the same timestamp or we are replaying an archive. */
export function checkAttendance(state: WorldLifeState | undefined, patch: WorldLifeState, boundary: boolean) {
  for (const trip of patch.outings) {
    const prior = state?.outings.find(row => row.id === trip.id)
    if (!trip.attendance && !prior?.attendance) continue
    const before = prior?.attendance ?? [], after = trip.attendance ?? []
    if (after.length < before.length || after.length > before.length + 1) throw Error('LIFE_INVALID_PARTICIPANTS')
    for (const [index, row] of after.entries()) {
      const old = before[index]
      if (old && old.end !== null) {
        if (JSON.stringify(row) !== JSON.stringify(old)) throw Error('LIFE_CHANGED_ATTENDANCE')
        continue
      }
      if (row.actorId !== 'user' || row.joinedAtMs > patch.settledUntilMs || (row.leftAtMs ?? 0) > patch.settledUntilMs) throw Error('LIFE_INVALID_PARTICIPANT')
      if (!old) {
        if (boundary || row.joinedAtMs !== patch.settledUntilMs || row.end !== null ||
          (row.arrival === 'departure' ? prior?.status !== 'proposed' : prior?.status !== 'away')) throw Error('LIFE_INVALID_ARRIVAL')
        const initial = row.arrival === 'departure' ? trip.visit!.details.map(d => d.id) : []
        if (JSON.stringify(initial) !== JSON.stringify(row.witnessedIds)) throw Error('LIFE_INVALID_FIRST_WITNESS')
        continue
      }
      if (old.joinedAtMs !== row.joinedAtMs || old.arrival !== row.arrival || old.actorId !== row.actorId ||
        (row.leftAtMs !== null && row.leftAtMs < Math.min(state!.settledUntilMs, trip.returnsAtMs)) ||
        (boundary && row.end !== 'disconnect')) throw Error('LIFE_INVALID_ATTENDANCE_UPDATE')
      const priorEvents = new Set(prior?.visit?.events.map(e => e.id))
      const added = trip.visit!.events.filter(e => !priorEvents.has(e.id) && e.atMs >= row.joinedAtMs)
      const expected = row.end === 'disconnect' && boundary ? old.witnessedIds : [...old.witnessedIds, ...added.map(e => e.id)]
      if (JSON.stringify(expected) !== JSON.stringify(row.witnessedIds)) throw Error('LIFE_INVALID_WITNESS')
    }
  }
}
