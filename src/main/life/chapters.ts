import { LOCAL_WORLD_ID, type WorldInterludeView, type WorldLifeState } from '../../shared/world'
import type { Clock } from '../clock'

/** Only committed observations enter the book. No reconstruction from plans,
 * conversation, model output or scene descriptions. The ledger keeps all gaps. */
export function interludeShelf(clock: Clock) {
  const pages: { until: number; view: WorldInterludeView }[] = []
  const day = (at: number) => clock.iso(at + 8 * 3600000).slice(0, 10)
  function append(from: number, patch: WorldLifeState, previous?: WorldLifeState) {
    const until = patch.settledUntilMs
    const entries = patch.outings.flatMap(trip => {
      if (trip.worldId !== LOCAL_WORLD_ID || trip.authority !== 'local-rule' || !trip.visit ||
        trip.status === 'cancelled' || trip.status === 'proposed') return []
      const seen = previous?.outings.find(o => o.id === trip.id)?.visit?.events
      return trip.visit.events.filter(e => e.atMs > from && e.atMs <= until && !seen?.some(old => old.id === e.id))
        .map(e => ({
          visitId: trip.id, dayKey: day(e.atMs), place: trip.place,
          text: [e.finding?.text ?? e.text, ...(e.finding ? [] : (e.contacts ?? []).filter(c => c.role === 'visitor').map(c => c.text))].join(''),
        }))
    })
    if (!entries.length && until - from < 86400000) return
    pages.unshift({ until, view: { fromDay: day(from), untilDay: day(until), entries } })
    if (pages.length > 12) pages.pop()
  }
  return { append, view: () => pages.filter(p => p.until <= clock.nowMs()).map(p => p.view) }
}
