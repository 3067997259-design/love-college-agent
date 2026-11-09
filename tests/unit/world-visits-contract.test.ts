import { describe, expect, expectTypeOf, it } from 'vitest'
import type { WorldPlaceContent, WorldSouvenirInstance, WorldVisitDecision, WorldVisitRecord } from '../../src/shared'
import { worldItemRecordSchema, worldLifeInputSchema, worldOutingRecordSchema, worldPlaceContentSchema, worldPlaceDefinitionSchema, worldSouvenirInstanceSchema, worldVisitDecisionSchema, worldVisitRecordSchema } from '../../src/shared/world-schema'
import legacy from '../fixtures/world-0a/legacy-life.json'

const prefix = 'lca.place.coast'
const source = { worldId: 'local', authority: 'local-rule', source: { kind: 'pack', packId: prefix, packVersion: '1.0.0' } } as const
const content: WorldPlaceContent = {
  schemaVersion: 1,
  details: [{ id: prefix + '.detail.tide', text: { zh: '潮水在石缝里留下一条细线。' }, weight: 1, cooldownVisits: 2 }],
  events: [{ id: prefix + '.event.shell', text: { zh: '从潮线边拾起一枚贝壳。' }, weight: 1, cooldownVisits: 2, dayparts: ['day'], detailIds: [prefix + '.detail.tide'], souvenirId: prefix + '.shell' }],
  souvenirs: [{ id: prefix + '.shell', name: { zh: '潮线贝壳' }, appearances: [{ zh: '壳口有一条浅白的边。' }] }],
}
const base = { ...source, schemaVersion: 1, ruleVersion: '1.0.0', id: 'decision:a', dayKey: '2026-11-10', decidedAtMs: 100, invitation: { id: 'invitation:a', requestedAtMs: 99, requestedPlaceId: prefix }, reason: 'invitation', explanation: '现在有空，可以去走走。' } as const
const decision: WorldVisitDecision = { ...base, outcome: 'accepted', plan: { outingId: 'outing:a', placeId: prefix, notBeforeMs: 100, expiresAtMs: 1000 }, suggestedAtMs: null }
const visit: WorldVisitRecord = {
  schemaVersion: 1, decisionId: decision.id, departedAtMs: 110,
  selection: { ruleVersion: '1.0.0', seed: 'a'.repeat(64), visitIndex: 2, daypart: 'day', recent: [{ visitIndex: 1, detailIds: [], eventIds: [] }], detailCooldownFallback: false, eventCooldownFallback: false },
  plannedEvent: { templateId: content.events[0].id, text: content.events[0].text.zh, atMs: 200, detailFactIds: ['detail:a'], souvenir: { templateId: prefix + '.shell', name: '潮线贝壳', appearance: '壳口有一条浅白的边。' } },
  details: [{ id: 'detail:a', templateId: content.details[0].id, atMs: 110, text: content.details[0].text.zh }],
  events: [{ id: 'event:a', templateId: content.events[0].id, atMs: 200, text: content.events[0].text.zh, detailFactIds: ['detail:a'] }],
}
const outing = { ...source, id: 'outing:a', place: prefix, startsAtMs: 110, returnsAtMs: 300, acquiredAtMs: 200, item: prefix + '.shell', status: 'returned', settledAtMs: 300, offline: false, visit }
const instance: WorldSouvenirInstance = { schemaVersion: 1, ...visit.plannedEvent!.souvenir!, visitId: outing.id, eventId: 'event:a', origin: '从潮线边拾起。' }

describe('0B public facts contract', () => {
  it('accepts all three decisions and distinguishes proposals from experience', () => {
    expectTypeOf(worldVisitDecisionSchema.parse(decision)).toExtend<WorldVisitDecision>()
    expect(worldVisitDecisionSchema.parse({ ...base, outcome: 'declined', reason: 'already-away', plan: null, suggestedAtMs: null }).outcome).toBe('declined')
    expect(worldVisitDecisionSchema.parse({ ...base, outcome: 'rescheduled', reason: 'working', plan: null, suggestedAtMs: 2000 }).outcome).toBe('rescheduled')
    for (const patch of [{ outcome: 'declined' }, { outcome: 'rescheduled', plan: null, suggestedAtMs: 99 }, { plan: { ...decision.plan, expiresAtMs: 99 } }, { invitation: { ...base.invitation, requestedAtMs: 101 } }]) expect(worldVisitDecisionSchema.safeParse({ ...decision, ...patch }).success).toBe(false)
    expect(worldVisitDecisionSchema.safeParse({ ...decision, invitation: null, reason: 'free-time' }).success).toBe(true)
  })
  it.each(['proposed', 'away', 'returned', 'cut_short', 'cancelled'])('keeps a %s outing sample and forbids unstarted visit facts', (status) => {
    const departed = ['away', 'returned', 'cut_short'].includes(status)
    expect(worldOutingRecordSchema.safeParse({ ...outing, status, visit: departed ? visit : undefined, settledAtMs: status === 'away' || status === 'proposed' ? null : 300 }).success).toBe(true)
    if (!departed) expect(worldOutingRecordSchema.safeParse({ ...outing, status }).success).toBe(false)
  })
  it('allows multiple facts per visit with occurrence IDs and causal detail links', () => {
    const multiple = { ...visit, details: [...visit.details, { ...visit.details[0], id: 'detail:b' }], events: [...visit.events, { ...visit.events[0], id: 'event:b', detailFactIds: ['detail:b'] }] }
    expectTypeOf(worldVisitRecordSchema.parse(multiple)).toExtend<WorldVisitRecord>()
    for (const patch of [{ details: [{ ...visit.details[0], id: visit.details[0].templateId }] }, { events: [{ ...visit.events[0], detailFactIds: ['missing'] }] }, { events: [{ ...visit.events[0], atMs: 109 }] }, { selection: { ...visit.selection, recent: [{ visitIndex: 2, detailIds: [], eventIds: [] }] } }]) expect(worldVisitRecordSchema.safeParse({ ...visit, ...patch }).success).toBe(false)
    expect(worldOutingRecordSchema.safeParse({ ...outing, settledAtMs: 150 }).success).toBe(false)
  })
  it('ties a souvenir instance to its original visit and template without depending on installed packs', () => {
    expectTypeOf(worldSouvenirInstanceSchema.parse(instance)).toExtend<WorldSouvenirInstance>()
    const item = { ...source, id: 'item:outing:a', outingId: outing.id, dayKey: '2026-11-10', place: prefix, kind: prefix + '.shell', acquiredAtMs: 200, display: 'desk', instance }
    expect(worldItemRecordSchema.safeParse(item).success).toBe(true)
    expect(worldItemRecordSchema.safeParse({ ...item, instance: { ...instance, visitId: 'outing:elsewhere' } }).success).toBe(false)
    expect(worldItemRecordSchema.safeParse({ ...item, instance: { ...instance, templateId: prefix + '.other' } }).success).toBe(false)
  })
  it('validates bounded declarative pools and reference/namespace integrity', () => {
    expectTypeOf(worldPlaceContentSchema.parse(content)).toExtend<WorldPlaceContent>()
    const place = { id: prefix, name: { zh: '海岸' }, note: { zh: '去散步' }, walk: true, souvenirs: [], content }
    expect(worldPlaceDefinitionSchema.safeParse(place).success).toBe(true)
    for (const patch of [{ script: 'run()' }, { details: [{ ...content.details[0], cooldownVisits: 31 }] }, { events: [{ ...content.events[0], condition: 'true' }] }, { events: [{ ...content.events[0], souvenirId: prefix + '.missing' }] }, { events: [{ ...content.events[0], detailIds: ['missing'] }] }]) expect(worldPlaceContentSchema.safeParse({ ...content, ...patch }).success).toBe(false)
    expect(worldPlaceDefinitionSchema.safeParse({ ...place, content: { ...content, souvenirs: [...content.souvenirs, { ...content.souvenirs[0], id: 'another.place.item' }] } }).success).toBe(false)
  })
  it('leaves old rows and shells without new stories or decisions', () => {
    for (const row of legacy) {
      const parsed = worldLifeInputSchema.parse(row)
      expect(parsed).toEqual(row)
      expect(parsed.decisions).toBeUndefined()
      expect(parsed.outings.every((entry) => !entry.visit)).toBe(true)
      expect(parsed.items.every((entry) => !entry.instance)).toBe(true)
    }
  })
})
