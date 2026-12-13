import type { BookLabView, WorldLifeState } from '../../shared/world'
import { LOCAL_WORLD_ID } from '../../shared/world'
import { worldLifeStateSchema } from '../../shared/world-schema'
import type { Clock } from '../clock'
import type { SessionStore } from '../store/session'
import type { RegisteredWorldPlace } from '../world/registry'

import { changes, digest, mergeChanges } from './ledger'
import { coast, shop, bookmark, storyPlace, storyWindow } from './story'
import { chapterView } from './interlude'

const dayMs = 86_400_000
type Entry = BookLabView['entries'][number]

export function openBookLab(store: SessionStore, clock: Clock, interludes = false) {
  let saved: WorldLifeState | undefined
  let mentioned: string | undefined
  let firstDay: string | undefined
  let period: { fromMs: number; untilMs: number } | undefined
  for (const row of store.history?.() ?? store.records()) {
    if (row.type === 'life/state' || row.type === 'life/delta') throw new Error('BOOK_LAB_REQUIRES_FRESH_PROFILE')
    if (row.type === 'developer/book-mention') mentioned = row.dayKey
    if (interludes && row.type === 'life/checkpoint' && saved) saved.settledUntilMs = Math.max(saved.settledUntilMs, row.atMs)
    if (row.type !== 'developer/book-delta') continue
    saved = mergeChanges(saved, row)
    firstDay ??= saved.dayKey
    if (row.interludeFromMs !== undefined) {
      if (!interludes || row.interludeFromMs >= saved.settledUntilMs) throw new Error('BOOK_LAB_INTERVAL_INVALID')
      period = { fromMs: row.interludeFromMs, untilMs: saved.settledUntilMs }
    }
  }
  if (saved) saved = worldLifeStateSchema.parse(saved)
  // One optional idea for this demonstration. Neither reopening nor waiting
  // longer rolls it again. An explicit invitation can still start the story.
  const opening = firstDay ?? clock.iso(clock.nowMs() + 8 * 3600000).slice(0, 10)
  const idea = digest(JSON.stringify(['book-08', store.scope.userId, store.scope.characterId, opening]))
  const explore = !interludes || parseInt(idea.slice(0, 2), 16) % 4 !== 0

  const persist = (current: WorldLifeState, interludeFromMs?: number) => {
    const change = changes(saved, current)
    if (!change) return
    store.append({ type: 'developer/book-delta', ...change, ...(interludeFromMs !== undefined ? { interludeFromMs } : {}) })
    if (interludeFromMs !== undefined) period = { fromMs: interludeFromMs, untilMs: current.settledUntilMs }
    saved = structuredClone(current)
  }

  // Derive the one unfinished thread from observed events. A selected future
  // event, the invitation itself and an early return never constitute a meeting.
  function thread(state: WorldLifeState, asOf = clock.nowMs()) {
    const entries: Entry[] = []
    let pending: BookLabView['pending'] = explore ? 'explore' : null
    let cause: Entry | undefined
    let met = false
    const expire = (atMs: number) => {
      if (!cause || !pending) return
      const until = cause.atMs + storyWindow
      if (atMs < until) return
      entries.push({ kind: 'expired', id: cause.id + ':expired', atMs: until, witnesses: ['taozi'],
        text: pending === 'revisit' ? '一连几天没能过去。下次碰见店主，再问问那箱书还在不在吧。' : '过了几天，她决定暂时不去找那家店了。' })
      pending = null
      cause = undefined
    }
    for (const outing of state.outings) {
      if (outing.worldId !== LOCAL_WORLD_ID || !outing.visit || (outing.offline && !interludes) || outing.status === 'cancelled' || outing.startsAtMs > asOf) continue
      expire(outing.startsAtMs)
      const event = outing.visit.events[0]
      if (event && event.atMs > asOf) continue
      if (event && interludes) expire(event.atMs)
      if (event && outing.place === coast && !met && (pending === 'explore' || !cause)) {
        cause = { id: event.id, kind: 'road', atMs: event.atMs, witnesses: ['taozi'],
          text: event.text }
        entries.push(cause)
        pending = 'meet'
      }
      if (event && outing.place === shop) {
        if (!met) {
          met = true
          cause = { id: event.id, kind: 'meeting', atMs: event.atMs, witnesses: ['taozi', 'shopkeeper'],
            text: event.text }
          entries.push(cause)
          pending = 'revisit'
        } else if (pending === 'revisit') {
          entries.push({ id: event.id, kind: 'revisit', atMs: event.atMs, witnesses: ['taozi', 'shopkeeper'],
            text: event.text })
          cause = undefined
          pending = null
        }
        const item = state.items.find(value => value.kind === bookmark && value.outingId === outing.id && value.instance?.eventId === event.id)
        if (item?.instance && outing.settledAtMs !== null && outing.settledAtMs <= asOf) {
          entries.push({ id: item.id, kind: 'bookmark', atMs: outing.settledAtMs, witnesses: ['taozi'],
            text: '她把书签带回了房间。' + item.instance.appearance })
        }
      }
      if (!event && outing.status === 'cut_short' && outing.settledAtMs !== null && outing.settledAtMs <= asOf && [coast, shop].includes(outing.place)) {
        const interrupted: Entry = { id: outing.id, kind: 'interruption', atMs: outing.settledAtMs,
          witnesses: ['taozi'], text: outing.place === shop ? '她提前回来了，还没来得及跟店主说话。' : '她在半路折返，打算下次再走完那条路。' }
        entries.push(interrupted)
        if (!cause && !met) {
          pending = outing.place === shop ? 'meet' : 'explore'
          cause = interrupted
        }
      }
    }
    expire(asOf)
    return { entries, pending, causeId: cause?.id ?? null, met, expires: cause ? cause.atMs + storyWindow : undefined }
  }

  return {
    initial: saved && structuredClone(saved),
    persist,
    mention(day: string) {
      if (day === mentioned) return
      store.append({ type: 'developer/book-mention', dayKey: day })
      mentioned = day
    },
    walk(state: WorldLifeState, durationMs: number, atMs = clock.nowMs(), day = state.dayKey) {
      const { pending, expires } = thread(state, atMs)
      const duration = durationMs + (pending === 'explore' && mentioned === day ? 10 * 60000 : 0)
      if (interludes && expires !== undefined && atMs + Math.round(duration * 0.6) >= expires) return
      // A passing remark can cost her a detour on this walk, never a booking.
      if (pending === 'explore') return { place: coast, durationMs: duration }
      if (pending === 'meet' || pending === 'revisit') return { place: shop, durationMs }
      return undefined
    },
    // Narrow the existing fixture pools without mutating a pack. Normal visit
    // selection, observation thresholds and settlement still grant the item.
    place(state: WorldLifeState, place: RegisteredWorldPlace, invited: boolean, atMs: number, day: string): RegisteredWorldPlace {
      if (!place.content || place.worldId !== LOCAL_WORLD_ID || ![shop, coast].includes(place.id)) return place
      const { pending, met } = thread(state, atMs)
      const kind = place.id === coast ? 'road' : !met ? 'meeting' : pending === 'revisit' ? 'revisit' : null
      if (!kind) return place
      const selected = storyPlace(place, kind, !invited && mentioned === day)
      if (!selected) throw new Error('BOOK_LAB_TEMPLATE_MISMATCH')
      return selected
    },
    view(state: WorldLifeState): BookLabView {
      const { entries, pending, causeId } = thread(state)
      const now = clock.nowMs()
      const today = clock.parse(state.dayKey + 'T10:00:00+08:00')
      const afternoon = today + 4.5 * 3600000
      const away = state.outings.findLast(row => row.status === 'away')
      const proposed = state.outings.some(row => row.status === 'proposed')
      const walked = state.outings.some(row => row.startsAtMs >= today - 10 * 3600000 && row.status !== 'cancelled')
      const busy = state.userSchedule === 'work'
      const remarkToday = mentioned === state.dayKey
      const plan = pending === 'revisit' ? '她还惦记着店主答应留给她看的那箱书。'
        : pending === 'meet' ? '她想去旧书店看看，接着上次没走完的路。'
          : pending === 'explore' ? (remarkToday ? '你随口说起了海边的书店。她想先沿海堤散散步。' : '桌上的书快翻完了。她想出去走走，找找能看书的地方。')
            : '今天没有约定。她想留在桌边，把自己的事慢慢做完。'
      const walking = remarkToday && state.decisions?.some(d => d.id === away?.visit?.decisionId && !d.invitation)
        ? '她想绕到海堤下的石阶边看看，今天会多走十分钟。' : '她沿着海堤往前走。'
      const thought = away ? (away.place === coast ? walking : away.place === shop ? '她在旧书店的书架间停下了。' : '她出门走走。')
        : busy ? '今天先忙工作，外出的事搁一搁。' : proposed ? '她接受了邀请，还没出发。' : plan
      const next = away ? { atMs: away.returnsAtMs, label: '等她回来' }
        : now < afternoon && !walked && !busy ? { atMs: afternoon, label: '到午后' }
          : { atMs: today + dayMs, label: '到次日早上' }
      return { remarkToday, pending, causeId, entries: entries.slice(-6), thought, next,
        ...(interludes ? { interlude: chapterView(now, entries, period) } : {}) }
    },
  }
}
