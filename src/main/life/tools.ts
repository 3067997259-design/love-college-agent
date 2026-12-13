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
  const outingInput = z.strictObject({ action: z.enum(['propose', 'depart', 'return']), place: place.optional() })
  const dispatch = (body: Record<string, unknown>, caller?: WorldLifeActionContext): PublicErrorCode | undefined => life.dispatch({ ...body, protocolVersion: 1, requestId: 'life-tool', epoch: 'life-tool' } as AppCommand, caller)
  return [
    {
      get definition() {
        const places = life.world.allPlaces()
        return {
          name: 'life_outing',
          description: 'Handle a user invitation to go out, leave for an accepted proposal, or come back early. Propose records a code-decided acceptance, refusal or suggested later time with a reason; read the decision before speaking. A suggested time needs a fresh invitation and never starts a trip automatically. Only depart confirms an existing accepted plan; never treat propose as travel or claim a souvenir without a returned-item record.',
          parameters: { type: 'object', required: ['action'], additionalProperties: false, properties: {
            action: { type: 'string', enum: ['propose', 'depart', 'return'], description: 'propose a new outing, leave for the pending proposal, or return from the current one' },
            place: { type: 'string', enum: places.map((item) => item.id), description: `Only with propose; defaults to a registered walk destination. Places: ${places.map((item) => `${item.id}（${item.name.zh}）`).join('、')}` },
          } },
        }
      },
      templateId: 'life.outing',
      validate: (input) => outingInput.safeParse(input).success,
      run: async (input, context) => {
        context.signal.throwIfAborted()
        const caller = { turnId: context.turnId }
        const value = outingInput.parse(input)
        let code: PublicErrorCode | undefined
        if (value.action === 'propose') code = dispatch({ type: 'life.propose', ...(value.place ? { place: value.place } : {}) }, caller)
        else if (value.action === 'depart') {
          const pending = [...life.view().outings].reverse().find((outing) => outing.status === 'proposed')
          code = pending ? dispatch({ type: 'life.depart', outingId: pending.id }, caller) : 'unavailable'
        } else code = dispatch({ type: 'life.return' }, caller)
        const view = life.view()
        const current = [...view.outings].reverse().find((outing) => outing.status === 'away' || outing.status === 'proposed')
        const decision = value.action === 'propose' ? view.decisions?.at(-1) : undefined
        const recent = value.action !== 'propose' ? current ?? view.outings.at(-1)
          : decision?.outcome === 'accepted' ? view.outings.find(outing => outing.id === decision.plan.outingId)
            : decision && ['already-away', 'pending-plan'].includes(decision.reason) ? current : undefined
        const visible: Visible = code ? { ok: false, reason: rejection[code] ?? rejection.unavailable }
          : { ok: true, locationId: view.locationId, decision: decision ? JSON.stringify(decisionReference(decision, view.outings, context.clock, life.world)) : null,
            outing: recent ? JSON.stringify(outingReference(recent, view.items, context.clock, life.world)) : null }
        return { ok: true, raw: visible, visible }
      },
    },
    {
      definition: {
        name: 'life_schedule',
        description: 'Mark how today goes for the two of you: she keeps her own routine under auto, stays in while the user works, or keeps the day free on a rest day. Only when the user says so or clearly implies it.',
        parameters: { type: 'object', required: ['schedule'], additionalProperties: false, properties: { schedule: { type: 'string', enum: ['auto', 'work', 'rest'] } } },
      },
      templateId: 'life.schedule',
      validate: (input) => scheduleInput.safeParse(input).success,
      run: async (input, context) => {
        context.signal.throwIfAborted()
        const value = scheduleInput.parse(input)
        const code = dispatch({ type: 'life.schedule', schedule: value.schedule })
        const visible: Visible = code ? { ok: false, reason: rejection[code] ?? rejection.unavailable } : { ok: true, schedule: value.schedule }
        return { ok: true, raw: visible, visible }
      },
    },
    {
      definition: {
        name: 'life_recall',
        description: 'Look up personal history on request, never force a reunion or interrupt work. Use inInterlude for days apart. An optional retelling can be used as a complete paragraph if you choose to tell it. Use first, latest, recent (up to 8), at (through atMs) or current (by entityId). A choice explains a departure. A finding requires an observation. Follow causeId with factId. Find people with kind contact. Labels are not names. Check a witness with observer person and their exact entityId as witnessId. Shared requires a delivered, still visible account. Empty means unknown.',
        parameters: { type: 'object', required: ['mode'], additionalProperties: false, properties: {
          mode: { type: 'string', enum: ['first', 'latest', 'recent', 'at', 'current'] },
          inInterlude: { type: 'boolean' },
          observer: { type: 'string', enum: ['taozi', 'shopkeeper', 'shared', 'person'] },
          witnessId: { type: 'string', pattern: '^person:[a-f0-9]{64}$' },
          kind: { type: 'string', enum: ['visit', 'detail', 'event', 'road', 'meeting', 'revisit', 'return', 'item', 'crease', 'display', 'contact', 'choice', 'finding'] },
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
