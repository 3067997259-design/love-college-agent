import { createHash } from 'node:crypto'
import type { WorldChoice, WorldChoiceView, WorldFinding, WorldLifeState, WorldOutingRecord } from '../../shared'
import type { Clock } from '../clock'
import { shop } from './story'

export const swing = 'lca.place.swing'
const day = 86_400_000
const utcOffset = 8 * 3_600_000
const localDay = (ms: number) => Math.floor((ms + utcOffset) / day)
const hash = (args: unknown[]) => createHash('sha256').update(JSON.stringify(args)).digest('hex')
const draw = (...args: unknown[]) => parseInt(hash(args).slice(0, 2), 16)

type Cause = { id: string; atMs: number }
type Step = {
  outingId: string; choice: WorldChoice; start: number; cause: Cause; interruptedAt: number | null
  observed?: Cause & { finding: WorldFinding }
}
// At most one invitation and four departures. Retain them independently of
// the rolling list of recent outings. No ticks, age counters or relationship score.
export type ChoiceHistory = { offer?: Cause; steps: readonly Step[] }
const rules = {
  exhibit: { place: shop, min: 1, days: 14, reason: '来客提过店里的植物小展。桃子想去看看那张没画完的图。' },
  leaves: { place: swing, min: 1, days: 16, reason: '看过展上的叶脉图，桃子想去秋千旁找片真叶子对着看。' },
  compare: { place: shop, min: 1, days: 12, reason: '秋千旁的叶脉和图上有点不同。桃子想回书店，找那位一起看展的来客核对。' },
  buds: { place: swing, min: 14, days: 42, reason: '上次只顾着看叶脉。这回桃子自己想绕去秋千旁，看看树上有没有花芽。' },
} as const
function motivation(kind: WorldChoice['kind'], cause: Cause & { finding?: WorldFinding }) {
  if (kind === 'buds' && cause.finding?.kind === 'friends') {
    return { ...rules.buds, reason: '翻过朋友的速写簿，桃子也想再画一回秋千边的树，看看枝头有没有花芽。' }
  }
  if (kind === 'buds' && cause.finding?.kind === 'apart') return { ...rules.buds, days: 21 }
  return rules[kind]
}
export const choicePlace = (choice: WorldChoice) => rules[choice.kind].place

export function invitationAt(seed: string) {
  return draw('offer-v1', seed) < 160
}

function interest(history: ChoiceHistory) {
  if (!history.offer) return
  const last = history.steps.at(-1)
  if (!last) return { kind: 'exhibit', cause: history.offer } as const
  const cause = last.observed
  if (!cause) return
  switch (cause.finding.kind) {
    case 'solo': case 'guided': return { kind: 'leaves', cause } as const
    case 'curious': return { kind: history.steps[0].observed?.finding.kind === 'guided' ? 'compare' : 'buds', cause } as const
    case 'friends': case 'apart': return { kind: 'buds', cause } as const
  }
}

// The calendar supplies eligible afternoons. A skipped afternoon is not a
// new fact. Both the window and the choice are stable across reopenings.
export function opportunity(history: ChoiceHistory, at: number) {
  const lead = interest(history)
  if (!lead) return
  const { kind, cause } = lead
  const rule = motivation(kind, cause), date = localDay(at)
  const elapsed = date - localDay(cause.atMs)
  if (elapsed > rule.days) return
  if (elapsed < rule.min || draw('leaves-v1', kind, cause.id, date) >= 128) return 'later'
  return { schemaVersion: 1, kind, causeEventId: cause.id, reason: rule.reason } satisfies WorldChoice
}

// These are private observations. An exchange, when there is one, is written
// separately so the other participant cannot learn about a solitary walk.
const outcomes = {
  guided: '两人把描图纸贴在展柜的灯前。来客教桃子沿着主脉往两边看，找到了漏描的一小截。',
  solo: '桃子独自看完了小展。两片轮廓很像的叶子，里面的细线却完全不同。',
  curious: '桃子在树下比了好一会儿。有一条细脉在叶缘拐了弯，和图上画的不一样。',
  rest: '桃子看了几片叶子，还是更想坐在秋千上吹风。辨认叶脉的事就先搁下了。',
  friends: '桃子画出了叶脉转弯的地方，解开了那处疑问。朋友第一次向她翻开了那本从没给旁人看过的速写簿。',
  apart: '这次没遇见那位来客。桃子在图鉴里找到了相似的纹路，把书放回了架上。',
  buds: '桃子沿树枝慢慢找了一圈，记下了枝头的样子。她还分不清哪些芽会开花。',
} as const

export function observeChoice(choice: WorldChoice, seed: string): WorldFinding {
  const pick = draw('finding-v1', choice.kind, choice.causeEventId, seed)
  const kind = choice.kind === 'exhibit' ? (pick < 176 ? 'guided' : 'solo')
    : choice.kind === 'leaves' ? (pick < 192 ? 'curious' : 'rest')
      : choice.kind === 'compare' ? (pick < 160 ? 'friends' : 'apart') : 'buds'
  return { kind, text: outcomes[kind] }
}

function extend(history: ChoiceHistory, trip: WorldOutingRecord): ChoiceHistory {
  const visit = trip.visit, event = visit?.events[0], choice = visit?.choice
  const offer = event?.contacts?.find(c => c.exchange === 'invitation')
  if (event && offer && !history.offer) return { offer: { id: event.id, atMs: event.atMs }, steps: [] }
  if (!choice) return history
  const prior = history.steps.at(-1)
  const same = prior?.outingId === trip.id
  const cause = same ? prior.cause : interest(history)?.cause
  if (!cause) throw new Error('LIFE_CHOICE_CAUSE')
  const step: Step = { outingId: trip.id, choice, start: trip.startsAtMs, cause,
    interruptedAt: trip.status === 'cut_short' && !event ? trip.settledAtMs : null,
    ...(event?.finding ? { observed: { id: event.id, atMs: event.atMs, finding: event.finding } } : {}) }
  return { ...history, steps: [...(same ? history.steps.slice(0, -1) : history.steps), step] }
}

export function stagedChoices(saved: ChoiceHistory, staged: readonly WorldOutingRecord[] = []) {
  return staged.reduce(extend, saved)
}

// Check immutable sources on both writes and replay. Never re-run the random
// selection on old books or infer an invitation from matching prose.
export function advanceChoices(saved: ChoiceHistory, before: WorldLifeState | undefined, patch: WorldLifeState, legacy = false) {
  let history = saved
  for (const trip of patch.outings) {
    const visit = trip.visit, choice = visit?.choice
    const prior = before?.outings.find(o => o.id === trip.id)
    const old = prior?.visit
    if (prior && old?.choice && (JSON.stringify(old.choice) !== JSON.stringify(choice) ||
      prior.status !== 'away' || prior.startsAtMs !== trip.startsAtMs || prior.acquiredAtMs !== trip.acquiredAtMs ||
      prior.offline !== trip.offline || old.decisionId !== visit?.decisionId ||
      JSON.stringify(old.plannedEvent) !== JSON.stringify(visit?.plannedEvent) ||
      JSON.stringify(old.selection) !== JSON.stringify(visit?.selection) ||
      (old.events.length && JSON.stringify(old.events) !== JSON.stringify(visit?.events)))) throw new Error('LIFE_CHOICE_CHANGED')
    const event = visit?.events[0], finding = event?.finding
    const exchange = event?.contacts?.find(c => c.exchange)
    if (!choice && !exchange && !finding) continue
    if (legacy || !visit || trip.authority !== 'local-rule' || trip.worldId !== 'local' || trip.source.packId !== trip.place ||
      !['away', 'returned', 'cut_short'].includes(trip.status) || trip.startsAtMs !== visit.departedAtMs ||
      trip.startsAtMs > patch.settledUntilMs || (event && (event.atMs !== trip.acquiredAtMs ||
      event.atMs > patch.settledUntilMs || event.id !== 'event:' + hash([trip.id, event.templateId])))) throw new Error('LIFE_CHOICE_SOURCE')
    if (!choice) {
      if (exchange?.exchange !== 'invitation' || exchange.previousEventId !== exchange.firstEventId ||
        trip.place !== shop || (history.offer && history.offer.id !== event!.id)) throw new Error('LIFE_CHOICE_OFFER')
    } else {
      if (!old?.choice) {
        const cause = interest(history)
        const decision = patch.decisions?.find(d => d.id === visit.decisionId)
        if (prior || !cause || choice.causeEventId !== cause.cause.id || choice.kind !== cause.kind ||
          decision?.outcome !== 'accepted' || decision.invitation || decision.reason !== 'free-time' ||
          decision.plan.outingId !== trip.id || decision.plan.placeId !== trip.place || decision.decidedAtMs !== trip.startsAtMs ||
          decision.explanation !== choice.reason) throw new Error('LIFE_CHOICE_CAUSE')
        const rule = motivation(choice.kind, cause.cause)
        const elapsed = localDay(trip.startsAtMs) - localDay(cause.cause.atMs)
        if (elapsed < rule.min || elapsed > rule.days) throw new Error('LIFE_CHOICE_TIME')
        if (choice.reason !== rule.reason) throw new Error('LIFE_CHOICE_REASON')
      } else if (history.steps.at(-1)?.outingId !== trip.id) throw new Error('LIFE_CHOICE_ORDER')
      if (trip.place !== choicePlace(choice)) throw new Error('LIFE_CHOICE_PLACE')
      if (event) {
        const allowed = { exhibit: ['guided', 'solo'], leaves: ['rest', 'curious'], compare: ['friends', 'apart'], buds: ['buds'] }
        const expected = finding?.kind === 'guided' ? 'guidance' : finding?.kind === 'friends' ? 'friendship' : undefined
        if (!finding || !allowed[choice.kind].includes(finding.kind) || finding.text !== outcomes[finding.kind] ||
          exchange?.exchange !== expected || (event.contacts?.length ?? 0) !== (expected ? 1 : 0)) throw new Error('LIFE_CHOICE_RESULT')
      }
    }
    history = extend(history, trip)
  }
  return history
}

export function choicesView(history: ChoiceHistory, clock: Clock): WorldChoiceView[] {
  const now = clock.nowMs(), date = (at: number) => clock.iso(at + utcOffset).slice(0, 10)
  return history.steps.filter(step => step.start <= now).map(step => ({
    dayKey: date(step.start), causeDayKey: date(step.cause.atMs), place: choicePlace(step.choice),
    reason: step.choice.reason, interrupted: step.interruptedAt !== null && step.interruptedAt <= now,
    ...(step.observed && step.observed.atMs <= now ? { finding: step.observed.finding.text } : {}),
  }))
}
