import { createHash } from 'node:crypto'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { AppCommand, WorldLifeInput } from '../../src/shared'
import { createManualClock } from '../../src/main/clock'
import { createScheduler } from '../../src/main/scheduler'
import { journalLocation, openJournal, parseJournalContent } from '../../src/main/journal/file'
import { projectJournal } from '../../src/main/journal/projection'
import type { JournalRecord } from '../../src/main/journal/schema'
import type { SessionStore } from '../../src/main/store/session'
import { createLife } from '../../src/main/life/service'
import { exploresBook, nextBookWindow } from '../../src/main/life/interlude'
import { lifeSchema, normalizeLifeState } from '../../src/main/life/schema'
import { lifeReference } from '../../src/main/life/reference'
import { lifeTools } from '../../src/main/life/tools'
import { createBuiltinWorldRegistry } from '../../src/main/world/builtin'
import { createWorldRegistry } from '../../src/main/world/registry'
import { createAppController } from '../../src/main/bridge/controller'
import { createRoomProjection } from '../../src/main/room/projection'
import { createBinaryAssets } from '../../src/main/storage/assets'
import { createHistoryPhotos } from '../../src/main/history/photos'
import fixtures from '../fixtures/world-0a/legacy-life.json'
import baseline from '../fixtures/world-0a/baseline.json'

const cleanups: (() => void)[] = []
afterEach(() => cleanups.splice(0).reverse().forEach(cleanup => cleanup()))
const owner = { userId: 'world-life-test', characterId: 'character' }
const send = (life: ReturnType<typeof createLife>, body: Record<string, unknown>) => life.dispatch({ ...body, protocolVersion: 1, epoch: 'test', requestId: 'test' } as AppCommand)
function fixture(input: unknown = fixtures[1]) {
  const old = lifeSchema.parse(input)
  const root = mkdtempSync(join(tmpdir(), 'lca-world-life-'))
  cleanups.push(() => { if (!resolve(root).startsWith(join(resolve(tmpdir()), 'lca-world-life-'))) throw new Error('UNSAFE'); rmSync(root, { recursive: true, force: true }) })
  const clock = createManualClock(old.settledUntilMs), scheduler = createScheduler(clock)
  const location = journalLocation(root, owner, clock), file = join(location.folder, location.dayKey + '.jsonl')
  mkdirSync(location.folder, { recursive: true })
  const oldBytes = Buffer.from([
    { version: 1, seq: 1, atMs: clock.nowMs(), type: 'session/header', ...owner, sessionId: 'legacy-session' },
    { version: 1, seq: 2, atMs: clock.nowMs(), type: 'life/state', view: old },
  ].map(row => JSON.stringify(row)).join('\n') + '\n')
  writeFileSync(file, oldBytes)
  const journal = openJournal(root, owner, clock)
  const store: SessionStore = { scope: journal.scope, records: journal.records, append: journal.append, projection: () => projectJournal(journal.records()), close: journal.close }
  const options = { store, clock, scheduler, working: () => false, changed: () => {}, emit: vi.fn() }
  const life = createLife(options); scheduler.cancel('life.settle')
  cleanups.push(journal.close, scheduler.dispose)
  return { root, file, old, oldBytes, clock, scheduler, store, options, life }
}

it.each(fixtures)('normalizes old life records without rewriting the original journal bytes', raw => {
  const f = fixture(raw)
  const bytes = readFileSync(f.file)
  expect(bytes.subarray(0, f.oldBytes.length)).toEqual(f.oldBytes)
  const mixed = parseJournalContent(bytes.toString(), owner)
  expect(mixed[1]).toMatchObject({ type: 'life/state', view: raw })
  expect(mixed[1].type === 'life/state' && mixed[1].view.outings[0]).not.toHaveProperty('source')
  expect(mixed.length).toBeGreaterThan(2)
  expect(f.life.view().outings[0]).toMatchObject({ worldId: 'local', authority: 'local-rule', source: { kind: 'pack', packVersion: '0.0.0' } })
  expect(f.life.view().outings[0].id).toBe(raw.outings[0].id)
  expect(f.life.view().outings[0].place).toMatch(/^lca\.place\./)
  const before = f.life.view()
  const restarted = createLife(f.options); f.scheduler.cancel('life.settle')
  expect(restarted.view()).toEqual(before)
  expect(readFileSync(f.file).subarray(0, f.oldBytes.length)).toEqual(f.oldBytes)
})

it('keeps missing-place history and provenance readable, rejects new proposals, and supplies safe fallback facts', () => {
  const old = normalizeLifeState(fixtures[0])
  old.locationId = old.outings[0].place = 'acme.removed.garden'
  old.outings[0].source = { kind: 'pack', packId: 'acme.removed', packVersion: '3.2.1' }
  old.items[0].kind = 'acme.removed.garden.stone'
  old.items[0].place = 'acme.removed.garden'
  old.items[0].source = { ...old.outings[0].source }
  const f = fixture(old)
  expect(f.life.view().locationId).toBe('acme.removed.garden')
  expect(f.life.view().outings[0].source).toEqual(old.outings[0].source)
  expect(send(f.life, { type: 'life.propose', place: 'acme.removed.garden' })).toBe('invalid-command')
  const controller = createAppController(f.clock, undefined, f.store); controller.attachLife(f.life)
  expect(controller.getSnapshot().companion.awayArt).toBeNull()
  expect(controller.getSnapshot().life?.locationId).toBe('acme.removed.garden')
  const facts = lifeReference(f.life.view(), f.clock, f.life.world)
  expect(facts.worldFacts.currentOutings[0].placeName).toBe('别处')
  expect(facts.worldFacts.items[0].name).toBe('纪念品')
  expect(JSON.stringify(facts)).not.toMatch(/packVersion|sha256|\.png|\.json/)
  const withoutSource = lifeSchema.parse(old)
  for (const outing of withoutSource.outings) { delete outing.source; delete outing.worldId; delete outing.authority }
  expect(normalizeLifeState(withoutSource).outings[0].source.packId).toBe('lca.legacy-unknown')
})

it('reads aliases, writes canonical facts, and refuses an empty registry without creating a trip', () => {
  const f = fixture({ ...fixtures[1], outings: [], items: [] })
  expect(send(f.life, { type: 'life.propose', place: 'shore' })).toBeUndefined()
  const outing = f.life.view().outings[0]
  expect(outing).toMatchObject({ place: 'lca.place.coast', item: null, source: { kind: 'pack', packId: 'lca.place.coast', packVersion: '1.1.0' } })
  expect(send(f.life, { type: 'life.depart', outingId: outing.id })).toBeUndefined()
  f.clock.advanceBy(60 * 60000); f.life.reconcile()
  const completed = f.life.view().outings[0]
  expect(completed.visit?.events).toHaveLength(1)
  expect(f.life.view().items).toHaveLength(completed.item ? 1 : 0)
  if (completed.item) expect(f.life.view().items[0]).toMatchObject({ id: 'item:' + outing.id, outingId: outing.id, kind: completed.item, worldId: outing.worldId, authority: outing.authority, source: outing.source })
  const empty = createLife({ ...f.options, world: createWorldRegistry([]) }); f.scheduler.cancel('life.settle')
  const count = empty.view().outings.length
  expect(send(empty, { type: 'life.propose' })).toBe('unavailable')
  expect(empty.view().outings).toHaveLength(count)
})

it('exposes registered tool choices while accepting old callers and rejecting unknown IDs', () => {
  const f = fixture(), outing = lifeTools(f.life)[0]
  expect(outing.validate({ action: 'propose', place: 'coast' })).toBe(true)
  expect(outing.validate({ action: 'propose', place: 'lca.place.cafe' })).toBe(true)
  expect(outing.validate({ action: 'propose', place: 'acme.missing' })).toBe(false)
  expect(JSON.stringify(outing.definition)).toContain('lca.place.bookstore（旧书店）')
  expect(outing.definition.parameters).toMatchObject({ properties: { place: { enum: f.life.world.allPlaces().map(place => place.id) } } })
  expect(JSON.stringify(outing.definition)).not.toMatch(/sha256|\.png|packVersion/)
})

it.each(['rest', 'auto'] as const)('covers all six destinations over 1000 days with the %s schedule and only acquires event-backed items', schedule => {
  const registry = createBuiltinWorldRegistry(), clock = createManualClock(Date.parse(baseline.walks.from + 'T14:00:00+08:00'))
  const scheduler = createScheduler(clock); cleanups.push(scheduler.dispose)
  const walks = []
  for (let index = 0; index < baseline.walks.days; index++) {
    const day = clock.iso(clock.nowMs() + 8 * 3600000).slice(0, 10)
    const rows: JournalRecord[] = [{ type: 'session/header', version: 1, seq: 1, atMs: clock.nowMs(), userId: baseline.walks.userId, characterId: baseline.walks.characterId, sessionId: 'synthetic' }]
    const store: SessionStore = { scope: { userId: baseline.walks.userId, characterId: baseline.walks.characterId, sessionId: 'synthetic' }, records: () => rows,
      projection: () => projectJournal(rows), append: input => { rows.push({ ...structuredClone(input), version: 1, seq: rows.length + 1, atMs: clock.nowMs() }) }, close: () => {} }
    const life = createLife({ store, clock, scheduler, world: registry, working: () => false, changed: () => {}, emit: () => {} }); scheduler.cancel('life.settle')
    if (schedule === 'rest') expect(life.dispatch({ type: 'life.schedule', schedule } as AppCommand)).toBeUndefined()
    const draw = (date: string) => createHash('sha256').update(JSON.stringify([store.scope.userId, store.scope.characterId, date])).digest('hex')
    const slot = nextBookWindow(clock.nowMs(), at => draw(clock.iso(at + 8 * 3600000).slice(0, 10)))
    const story = schedule === 'auto' && exploresBook(store.scope, day) && slot === clock.nowMs() + 30 * 60000
    const ordinary = registry.walkPlaces()[parseInt(draw(day).slice(0, 2), 16) % registry.walkPlaces().length]
    clock.advanceBy(16 * 60000); life.reconcile()
    if (story) {
      expect(life.view().outings).toHaveLength(0)
      clock.advanceBy(14 * 60000); life.reconcile()
    }
    const outing = life.view().outings[0]
    expect(outing.status).toBe('away')
    expect(outing.id).toBe('outing:' + draw(day))
    expect(outing.place).toBe(story ? 'lca.place.coast' : ordinary.id)
    walks.push({ day, id: outing.id, place: outing.place.replace('lca.place.', '') })
    clock.advanceBy(60 * 60000); life.reconcile(); life.reconcile()
    const completed = life.view().outings[0]
    expect(completed.visit?.events).toHaveLength(1)
    expect(life.view().items).toHaveLength(completed.item ? 1 : 0)
    if (completed.item) expect(life.view().items[0]).toMatchObject({ id: 'item:' + outing.id, instance: { visitId: outing.id, eventId: completed.visit!.events[0].id } })
    life.close(); clock.advanceBy(86400000 - (story ? 90 : 76) * 60000)
  }
  expect(new Set(walks.map((walk) => walk.place)).size).toBe(6)
  // Explicit free days keep the original six-place reference unchanged.
  if (schedule === 'rest') expect(createHash('sha256').update(JSON.stringify(walks)).digest('hex')).toBe('6a888d5f0918171f09ad8dab620f523edd4320535daf5308b08575f266ea7f17')
}, 30000)

it('publishes current-place art only after updating the clock and location', () => {
  const raw = lifeSchema.parse(fixtures[0]); raw.outings[0].returnsAtMs = raw.settledUntilMs + 6 * 3600000
  const f = fixture(raw), controller = createAppController(f.clock, undefined, f.store)
  controller.attachLife(f.life)
  const before = controller.getSnapshot()
  expect(before.world?.places).toHaveLength(6)
  expect(before.companion.awayArt).toEqual(f.life.world.artForPlace(before.companion.locationId, before.companion.daypart))
  f.clock.advanceBy(3 * 3600000)
  controller.refresh('mode')
  const after = controller.getSnapshot()
  expect(after.companion.daypart).not.toBe(before.companion.daypart)
  expect(after.companion.awayArt).toEqual(f.life.world.artForPlace(after.companion.locationId, after.companion.daypart))
  f.life.returnEarly(); controller.refresh('task')
  expect(controller.getSnapshot().companion.awayArt).toBeNull()
  expect(JSON.stringify(after.world)).not.toMatch(/sha256|builtin|packVersion/)
})

it('projects canonical souvenirs into the room catalog without dropping unknown items', () => {
  const raw = normalizeLifeState(fixtures[1]); raw.items[0].kind = 'acme.missing.flower'
  const f = fixture(raw), assets = createBinaryAssets(f.root, f.store)
  const room = createRoomProjection(join(f.root, 'room'), f.store, assets, f.clock, 'world-test')
  const catalog = JSON.parse(readFileSync(join(room.root, '带回来的东西/catalog.json'), 'utf8'))
  expect(catalog).toEqual(f.life.view().items)
  expect(catalog[0].kind).toBe('acme.missing.flower')
  expect(catalog[0].source).toBeDefined()
})

it('does not borrow local art for an identically named place in another world', () => {
  const raw = normalizeLifeState(fixtures[0]); raw.outings[0].worldId = 'remote.fixture'; raw.outings[0].authority = 'external-observation'
  const f = fixture(raw), controller = createAppController(f.clock, undefined, f.store)
  controller.attachLife(f.life)
  expect(controller.getSnapshot().companion.locationId).toBe('lca.place.coast')
  expect(controller.getSnapshot().companion.awayArt).toBeNull()
  expect(lifeReference(f.life.view(), f.clock, f.life.world).worldFacts.currentOutings[0]).toMatchObject({ placeName: '别处', worldId: 'remote.fixture', authority: 'external-observation' })
})

it.each(['legacy', 'canonical'])('keeps photo eligibility based on return, offline flag and day for %s records', async format => {
  const raw = lifeSchema.parse(fixtures[1]), f = fixture({ ...raw, outings: [], items: [] })
  const assets = createBinaryAssets(f.root, f.store), png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a7ioAAAAASUVORK5CYII=', 'base64')
  const capture = vi.fn(async () => ({ png, width: 1, height: 1 }))
  const photos = createHistoryPhotos({ store: f.store, clock: f.clock, assets, capture, canCapture: () => true, changed: () => {} })
  const append = (status: WorldLifeInput['outings'][number]['status'], offline: boolean, at: number) => {
    const view = { ...raw, outings: [{ ...raw.outings[0], id: 'photo-' + status + offline + at, status, offline, settledAtMs: at }] }
    f.store.append({ type: 'life/state', view: format === 'legacy' ? view : normalizeLifeState(view) })
  }
  append('cut_short', false, f.clock.nowMs()); append('returned', true, f.clock.nowMs()); append('returned', false, f.clock.nowMs() - 86400000)
  photos.reconcile(); await photos.idle(); expect(capture).not.toHaveBeenCalled()
  append('returned', false, f.clock.nowMs()); photos.reconcile(); await photos.idle()
  expect(capture).toHaveBeenCalledOnce(); expect(photos.photos()[0].reason).toBe('outing')
  photos.reconcile(); await photos.idle(); expect(capture).toHaveBeenCalledOnce(); await photos.close()
})
