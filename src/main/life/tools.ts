import { together, travelRef } from './attendance'
import { retelling } from './sharing'
import { recallSchema } from './chronicle'
import { z } from 'zod'
import type { HarnessTool } from '../harness/tools'
import type { AppCommand, PublicErrorCode, WorldLifeActionContext } from '../../shared'
import type { LifeService } from './service'
import { worldPlaceIdSchema } from '../../shared/world-schema'
import { decisionReference, outingReference } from './reference'

/**
 * Her own days are hers to move. When the conversation reaches "go out for a while" or "today is a
 * work day", she changes her own state through these tools instead of telling the user to press a
 * button in a panel. They only reach the same dispatch the book's UI uses; permissions do not widen.
 */
const scheduleInput = z.strictObject({ schedule: z.enum(['auto', 'work', 'rest']) })

const rejection: Record<string, string> = {
  unavailable: '现在不能这样安排（可能在忙、在专注、正在外面，或者今天的提议还没结束）。',
  'invalid-command': '这个操作没有被接受。',
}
type Visible = Record<string, string | number | boolean | null>

export function lifeTools(life: LifeService): HarnessTool[] {
  const place = worldPlaceIdSchema.refine((id) => Boolean(life.world.getPlace(id)))
  const outingInput = z.strictObject({
    action: z.enum(['propose', 'depart', 'cancel', 'join', 'leave', 'return']),
    place: place.optional(), party: z.enum(['solo', 'together']).optional(),
    initiator: z.enum(['taozi', 'user']).optional(),
    response: z.enum(['accept', 'decline', 'later']).optional(),
    purpose: z.enum(['walk', 'visit', 'explore']).optional(),
    target: z.string().regex(/^trip-[a-f0-9]{20}$/).optional(),
  }).refine(v => v.action === 'propose' ? !v.target : !v.place && !v.initiator && !v.response && !v.purpose && (v.action === 'depart' || !v.party))
  const sceneInput = z.strictObject({ action: z.enum(['show', 'close']), place: place.optional(), outingId: z.string().min(1).max(100).optional() })
    .refine(v => v.action === 'close' ? !v.place && !v.outingId : !!(v.place || v.outingId))
  // The short form is for two immediate actions by one turn only. Across turns,
  // the model must refer to the actual plan/visit in its current world context.
  let recent: { turnId: string; target: string } | undefined
  const dispatch = (body: Record<string, unknown>, caller?: WorldLifeActionContext): PublicErrorCode | undefined => life.dispatch({ ...body, protocolVersion: 1, requestId: 'life-tool', epoch: 'life-tool' } as AppCommand, caller)
  return [
    {
      get definition() {
        const places = life.world.allPlaces()
        return {
          name: 'life_outing',
          description: 'Decide whether to accept, decline or suggest later, and choose a registered destination. Propose only makes a plan. “你出去走走” is solo; “一起去” is together. If the user clearly invites an immediate walk, you may propose and depart in the same turn; when a plan stays proposed waiting on them, speak naturally in your own voice (never echo mechanical status phrasing like “我已经应下了，你说一声我们就出发”). For your own invitation set initiator=taozi and wait for a user reply. Never speak for the user. Depart only for an agreed plan; specify party at departure, and treat scene details in the receipt as background notes rather than third-person text to copy verbatim into your departure line. Join adds the user to your current trip, leave means the user goes home while you stay. Return ends YOUR outing, cancel drops a plan. Use a current user choice for participation; ordinary conversation, recollections, suggestions or remote work do not move anyone. Use the exact travelRef for later actions. Check ok, decision and actual outing before describing results.',
          parameters: { type: 'object', required: ['action'], additionalProperties: false, properties: {
            action: { type: 'string', enum: ['propose', 'depart', 'cancel', 'join', 'leave', 'return'] },
            initiator: { type: 'string', enum: ['taozi', 'user'], description: 'Who actually proposed this activity? For propose only.' },
            response: { type: 'string', enum: ['accept', 'decline', 'later'], description: 'Your choice for propose only. Objective constraints may override acceptance.' },
            purpose: { type: 'string', enum: ['walk', 'visit', 'explore'], description: 'Optional motive for propose.' },
            party: { type: 'string', enum: ['solo', 'together'], description: 'For propose/depart only. Together requires the user to choose to accompany you.' },
            target: { type: 'string', description: 'Copy travelRef from the plan/active outing. Required after the proposing turn; never retarget a stale action.' },
            place: { type: 'string', enum: places.map((item) => item.id), description: `Only with propose; defaults to a registered walk destination. Places: ${places.map((item) => `${item.id}（${item.name.zh}）`).join('、')}` },
          } },
        }
      },
      templateId: 'life.outing',
      validate: (input) => outingInput.safeParse(input).success,
      run: async (input, context) => {
        context.signal.throwIfAborted()
        const value = outingInput.parse(input)
        const target = value.target ?? (recent?.turnId === context.turnId ? recent.target : undefined)
        const caller = { turnId: context.turnId, userMessageId: context.userMessageId, target, party: value.party }
        let code: PublicErrorCode | undefined
        if (value.action === 'propose') {
          recent = undefined
          code = life.dispatch({ type: 'trip.propose', place: value.place, response: value.response ?? 'accept',
            intent: { schemaVersion: 1, actorId: value.initiator ?? (caller.userMessageId ? 'user' : 'taozi'),
              participantIds: value.party === 'together' ? ['taozi', 'user'] : ['taozi'],
              purpose: value.purpose ?? 'walk' } }, caller)
        } else if (!target) code = 'unavailable'
        else if (value.action === 'depart') {
          const plan = life.view().outings.find(o => o.status === 'proposed' && travelRef(o) === target)
          code = plan ? dispatch({ type: 'life.depart', outingId: plan.id }, caller) : 'unavailable'
        } else if (value.action === 'return') code = dispatch({ type: 'life.return' }, caller)
        else code = life.dispatch({ type: value.action === 'join' ? 'trip.join' : value.action === 'leave' ? 'trip.leave' : 'trip.cancel', target }, caller)
        const view = life.view()
        const current = [...view.outings].reverse().find((outing) => outing.status === 'away' || outing.status === 'proposed')
        const decision = value.action === 'propose' ? view.decisions?.at(-1) : undefined
        if (!code && current && (!decision || decision.outcome === 'accepted')) recent = { turnId: context.turnId, target: travelRef(current) }
        const affected = value.action !== 'propose' ? current ?? view.outings.at(-1)
          : decision?.outcome === 'accepted' ? view.outings.find(outing => outing.id === decision.plan.outingId)
            : decision && ['already-away', 'pending-plan'].includes(decision.reason) ? current : undefined
        const visible: Visible = code ? { ok: false, reason: rejection[code] ?? rejection.unavailable }
          : { ok: true, locationId: view.locationId, decision: decision ? JSON.stringify(decisionReference(decision, view.outings, context.clock, life.world)) : null,
            travelRef: current ? travelRef(current) : null, togetherNow: !!(current && together(current)),
            outing: affected ? JSON.stringify(outingReference(affected, view.items, context.clock, life.world)) : null }
        return { ok: true, raw: visible, visible }
      },
    },
    {
      definition: {
        name: 'life_scene',
        description: 'Show an existing location illustration and notes for a completed outing on request, without travel, changing the current location or claiming shared presence. Use an exact outingId for a particular visit, or place for the latest completed visit there. Close dismisses only the preview. No image generation.',
        parameters: { type: 'object', required: ['action'], additionalProperties: false, properties: {
          action: { type: 'string', enum: ['show', 'close'] }, place: { type: 'string' }, outingId: { type: 'string' },
        } },
      },
      templateId: 'life.scene',
      validate: input => sceneInput.safeParse(input).success,
      run: async (input, context) => {
        context.signal.throwIfAborted()
        const request = sceneInput.parse(input)
        const ok = life.showScene(request.action === 'close' ? null : request, context)
        const scene = ok && request.action === 'show' ? life.view().preview : undefined
        const visible: Visible = { ok, shownVisit: scene?.outingId ?? null, illustration: !!scene?.art, locationChanged: false }
        return { ok: true, raw: visible, visible }
      },
    },
    {
      definition: {
        name: 'life_schedule',
        description: 'Mark how today goes for the two of you: she keeps her own routine under auto, stays in while the user works, or keeps the day free on a rest day. Only for an explicit whole-day instruction. “I am busy”, leaving you outside, and one task are not a work day. This cannot recall you during an outing.',
        parameters: { type: 'object', required: ['schedule'], additionalProperties: false, properties: { schedule: { type: 'string', enum: ['auto', 'work', 'rest'] } } },
      },
      templateId: 'life.schedule',
      validate: (input) => scheduleInput.safeParse(input).success,
      run: async (input, context) => {
        context.signal.throwIfAborted()
        const value = scheduleInput.parse(input)
        const code = dispatch({ type: 'life.schedule', schedule: value.schedule }, { turnId: context.turnId, userMessageId: context.userMessageId })
        const visible: Visible = code ? { ok: false, reason: rejection[code] ?? rejection.unavailable } : { ok: true, schedule: value.schedule }
        return { ok: true, raw: visible, visible }
      },
    },
    {
      definition: {
        name: 'life_recall',
        description: 'Look up personal history on request, never force a reunion or interrupt work. Use inInterlude for days apart. An optional retelling can be woven in as a complete sentence the first time you share that event (no need to repeat it verbatim on follow-ups; digest third-person records into natural first-person speech). Use first, latest, recent (up to 8), at (through atMs) or current (by entityId). A choice explains a departure. A finding requires an observation. Follow causeId with factId. Find people with kind contact. Labels are not names. Check a witness with observer person and their exact entityId as witnessId. Together means actual co-presence or a jointly observed fact. Shared requires a delivered, still visible account. They are independent. Empty means unknown.',
        parameters: { type: 'object', required: ['mode'], additionalProperties: false, properties: {
          mode: { type: 'string', enum: ['first', 'latest', 'recent', 'at', 'current'] },
          inInterlude: { type: 'boolean' },
          observer: { type: 'string', enum: ['taozi', 'shopkeeper', 'shared', 'together', 'person'] },
          witnessId: { type: 'string', pattern: '^person:[a-f0-9]{64}$' },
          kind: { type: 'string', enum: ['visit', 'detail', 'event', 'road', 'meeting', 'revisit', 'return', 'item', 'crease', 'display', 'contact', 'choice', 'finding', 'join', 'leave'] },
          factId: { type: 'string', minLength: 1, maxLength: 240 },
          atMs: { type: 'integer', minimum: 0 }, place: { type: 'string' }, entityId: { type: 'string' },
        } },
      },
      templateId: 'life.recall',
      validate: input => recallSchema.safeParse(input).success,
      run: async (input, context) => {
        context.signal.throwIfAborted()
        const query = recallSchema.parse(input)
        const results = life.recall?.(query) ?? []
        const own = !query.observer || query.observer === 'taozi'
        const facts = results.map(row => {
          const hidden = row.precision === 'day' ? ['sessionId', 'seq', 'atMs', 'recordedAtMs'] : ['sessionId', 'seq']
          if (query.observer === 'person') hidden.push('sourceEventId', 'recordedAtMs')
          const fact = Object.fromEntries(Object.entries(row).filter(([key]) => !hidden.includes(key)))
          if (row.precision === 'day') fact.dayKey = context.clock.iso(row.atMs + 8 * 3600000).slice(0, 10)
          const account = own && retelling(row)
          if (account) fact.retelling = account
          return fact
        })
        const visible: Visible = { ok: true, known: facts.length > 0, facts: JSON.stringify(facts) }
        return { ok: true, raw: visible, visible, ...(own && results.length ? { lifeFactIds: results.map(row => row.id) } : {}) }
      },
    },
  ]
}
