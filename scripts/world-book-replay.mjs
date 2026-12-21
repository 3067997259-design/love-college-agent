// Reproducible life input only. No production profile, model configuration or network.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { createServer } from 'vite'
import { newBook } from './world-book-fixture.mjs'

const owner = { userId: 'local-user', characterId: 'default-character' }
const sha = value => createHash('sha256').update(value).digest('hex')
const hash = value => sha(JSON.stringify(value))
const dayMs = 86400000, minute = 60000
// With the builtin place list this seed's twelfth afternoon leads to the coast.
// No product rule uses a test date, destination override or pre-populated item.
const start = Date.parse('2026-03-09T08:00:00+08:00')
const fixtureDay = n => start + (n - 1) * dayMs
const folder = hash([owner.userId, owner.characterId])
export const journals = profile => join(profile, 'journals', folder)
export const round = value => Math.round(value * 1000) / 1000

export { owner, fixtureDay, hash }
export function replayServer() {
  return createServer({ configFile: false, appType: 'custom', logLevel: 'error',
    server: { middlewareMode: true, watch: null, hmr: false, ws: false }, optimizeDeps: { noDiscovery: true, include: [] } })
}

export async function runReplay() {
  const server = await replayServer()
  const load = name => server.ssrLoadModule('/src/main/' + name + '.ts')
  const previousFetch = globalThis.fetch
  try {
    const { createManualClock } = await load('clock/index')
    const { createScheduler } = await load('scheduler/index')
    const { createLife } = await load('life/service')
    const { inputSchema } = await load('journal/schema')
    const { openSessionStore } = await load('store/session')
    const { openChronicle } = await load('life/chronicle')
    const { createArtifactHub } = await load('artifacts/hub')
    const { openArtifactBudget } = await load('artifacts/budget')
    const { createWorldScenes } = await load('world/scenes')
    const { exportWorldScenesHistory } = await load('world/scenes-history')
    const { readPaperCloseup } = await load('world/paper')
    const texture = await readFile('src/renderer/src/assets/character/taozi/souvenirs/lca.place.bookstore.bookmark.png')
    const clockAt = async (book, nowMs) => writeFile(join(book.profile, 'clock.json'), JSON.stringify({ nowMs, frozen: true, rate: 1 }))
    async function images(clock, life, mode) {
      const dataDir = (await newBook()).profile
      const atomic = fn => fn()
      const budget = openArtifactBudget({ root: join(dataDir, 'budget'), clock, atomic })
      const scope = worldId => ({ owner: { ...owner, profileId: 'fixture-profile', dataRootId: 'fixture-root' }, worldId, projectId: null })
      const hub = createArtifactHub({ dataDir, clock, budget, scope: () => scope(null), historyOwner: () => owner,
        conversation: () => null, blocked: () => false, quiet: () => false, safeText: text => text, changed() {},
        sourceAllowed: () => true, fallbackAllowed: id => life.world.hasAdoptedAsset(id),
        worldAllowed: id => life.world.hasWorld(id), worldScope: scope, request: async () => assert.fail('Unexpected extension') })
      let calls = 0
      globalThis.fetch = async url => {
        assert.equal(String(url), 'https://fixture.invalid/v1/images/generations')
        calls++
        // The identical trip receives a damaged PNG instead of a valid one.
        const bytes = mode === 'fault' ? texture.subarray(0, 33) : texture
        return new Response(JSON.stringify({ data: [{ b64_json: bytes.toString('base64') }] }))
      }
      const scenes = createWorldScenes({ dataDir, clock, atomic, budget, hub, life, registry: life.world,
        worldScope: scope, readImageService: async () => ({ baseUrl: 'https://fixture.invalid/v1', model: 'fixture', apiKey: 'unused' }), changed() {} })
      await scenes.syncImageProvider()
      if (mode !== 'off') assert.equal(scenes.command({ type: 'world.scenes.configure', expectedRevision: 0,
        enabled: true, target: { kind: 'service' }, limit: { mode: 'count', dailyCalls: 2 } }, 'book:replay'), undefined)
      return {
        async settle() { scenes.reconcile(); await scenes.idle() },
        inspect(trip) {
          const view = scenes.view('book:replay')
          assert.ok(view.items.length <= 64)
          const card = view.items.find(row => row.visitId === trip)
          assert.equal(card?.bookmark?.paper, 'grey-punched')
          assert.equal(card.daypart, 'day')
          assert.equal(card.status, mode === 'normal' ? 'ready' : 'static-fallback')
          const records = scenes.exportHistoricalRecords(), blobs = hub.archiveWorldArtifacts()
          const files = exportWorldScenesHistory(dataDir, owner, records, blobs)
          if (mode === 'normal') {
            assert.ok(card.viewToken && card.artifact)
            const png = [...files].find(([name]) => name.endsWith('/' + card.artifact.sha256 + '.blob'))?.[1]
            assert.ok(png && sha(png) === card.artifact.sha256)
            assert.deepEqual(readPaperCloseup(png), { paper: 'grey-punched', daypart: 'day' })
          } else {
            assert.equal(card.viewToken, null)
            assert.equal(card.artifact, null)
            assert.equal(blobs.length, 0)
            assert.ok(card.fallbackAssetKey)
          }
          return { card, files }
        },
        counts() {
          const records = scenes.exportHistoricalRecords()
          const approved = hub.archiveWorldArtifacts()
          assert.equal(records.length, calls)
          assert.equal(approved.length, mode === 'normal' ? calls : 0)
          assert.ok(mode === 'off' ? calls === 0 : calls > 0)
          assert.ok(records.every(r => r.status === (mode === 'normal' ? 'ready' : 'static-fallback')))
          return { calls, approved: approved.length, fallback: records.filter(r => r.status === 'static-fallback').length,
            pngBytes: approved.reduce((n, row) => n + row.descriptor.bytes, 0) }
        },
        close() { scenes.close(); hub.close() },
      }
    }

    // Use the actual writer's input schema and sequence numbers. Batch only the
    // physical writes per closed day. Disk replay below uses the normal reader.
    async function simulate(mode) {
      const annual = mode === 'annual', clock = createManualClock(start)
      const scheduler = createScheduler(clock)
      const scope = { ...owner }
      const pages = new Map(), history = [], daily = [], moments = [], samples = []
      let rows, life, visual, target, first, meeting, crease, originalImage
      let checkpoints = 0, deltas = 0, checkpointBytes = 0, deltaBytes = 0
      const store = {
        scope, records: () => rows, history: () => history,
        projection: () => ({ lightsOut: false, sleeping: false, mode: 'rest', pomodoro: { status: 'idle' } }),
        append(input) {
          const row = { ...inputSchema.parse(input), version: 1, seq: rows.length + 1, atMs: clock.nowMs() }
          rows.push(row)
          history.push(row)
          if (row.type === 'life/delta') { deltas++; deltaBytes += Buffer.byteLength(JSON.stringify(row)) + 1 }
          else if (row.type === 'life/checkpoint') { checkpoints++; checkpointBytes += Buffer.byteLength(JSON.stringify(row)) + 1 }
          else assert.equal(row.type, 'session/header')
        },
      }
      const step = to => { clock.advanceBy(to - clock.nowMs()); life.reconcile() }
      const writeBook = async files => {
        const book = await newBook()
        await clockAt(book, clock.nowMs())
        await mkdir(journals(book.profile), { recursive: true })
        for (const [name, bytes] of pages) await writeFile(join(journals(book.profile), name), bytes, { flag: 'wx' })
        for (const [name, bytes] of files) {
          const path = join(book.profile, name)
          await mkdir(dirname(path), { recursive: true })
          await writeFile(path, bytes, { flag: 'wx' })
        }
        return book
      }
      try {
        for (let day = 1; day <= (annual ? 365 : 100); day++) {
          const am = fixtureDay(day)
          clock.advanceBy(am - clock.nowMs())
          rows = []
          scope.sessionId = '00000000-0000-4000-8000-' + String(day).padStart(12, '0')
          store.append({ type: 'session/header', ...scope })
          if (!life) {
            life = createLife({ clock, scheduler, store, working: () => false, changed() {}, emit() {} })
            scheduler.cancel('life.settle')
            assert.deepEqual(life.facts(), { outings: [], items: [] })
            if (!annual) visual = await images(clock, life, mode)
          } else life.reconcile()
          // Keep the original controlled coast / promise / bookmark prefix
          // under the new passive calendar. No further interaction after day 14.
          if (day <= 14) assert.equal(life.dispatch({ type: 'life.schedule', schedule: 'rest' }), undefined)
          if (annual) {
            for (let m = 1; m < 480; m++) step(am + m * minute)
          } else {
            step(am + 360 * minute)
            if (life.facts().outings.at(-1)?.status !== 'away') step(am + 390 * minute)
            const away = life.facts().outings.at(-1)
            assert.equal(away.status, 'away')
            step(away.acquiredAtMs)
            step(away.returnsAtMs)
            step(am + 479 * minute)
          }
          const trip = life.facts().outings.at(-1)
          assert.ok(trip.status === 'returned' && trip.startsAtMs >= am && !trip.offline, 'missing trip ' + day)
          if (day === 12) assert.equal(life.story()?.pending, 'meet')
          if (day === 13) {
            meeting = life.recall({ mode: 'first', kind: 'meeting' })[0]
            assert.equal(meeting.causeId, life.recall({ mode: 'first', kind: 'road' })[0].id)
            target = life.facts().items.find(item => item.outingId === trip.id)
            assert.ok(target?.instance.appearance.includes('圆孔'))
            assert.equal(target.instance.eventId, meeting.id)
            first = life.recall({ mode: 'first', entityId: target.id })[0]
            assert.equal(first.causeId, meeting.id)
          }
          if (day === 14) assert.equal(life.recall({ mode: 'first', kind: 'revisit' })[0].causeId, meeting.id)
          if (day === 64) {
            assert.ok(life.recordBookmarkCrease(target.id))
            assert.equal(life.recordBookmarkCrease(target.id), false)
            crease = life.recall({ mode: 'first', kind: 'crease', entityId: target.id })[0]
            assert.equal(crease.crease.corner, 'bottom-right')
            assert.notEqual(crease.appearanceVersion, first.appearanceVersion)
          }
          if (!annual && day === 100) step(am + 13 * 3600000)
          const before = life.view()
          if (visual) {
            await visual.settle()
            assert.deepEqual(life.view(), before)
            daily.push({ world: hash(before), ownership: hash(before.items), deltas: hash(rows), thread: hash(life.story() ?? null) })
          }
          pages.set(before.dayKey + '.jsonl', Buffer.from(rows.map(row => JSON.stringify(row) + '\n').join('')))
          if ([13, 64, 100].includes(day) || day === 365) {
            const current = checkHistory(life.recall, target, first, meeting, crease)
            assert.equal(before.items.filter(item => item.id === target.id).length, 1)
            assert.deepEqual(before.items.find(item => item.id === target.id).instance, target.instance)
            if (visual) {
              const { card, files } = visual.inspect(target.outingId)
              assert.equal(card.bookmark.version, first.appearanceVersion)
              if (day === 13) originalImage = card.artifact?.sha256 ?? null
              assert.equal(card.artifact?.sha256 ?? null, originalImage)
              moments.push({ day, current: current.appearanceVersion, original: card.bookmark.version,
                status: card.status, originalImage, corner: current.crease?.corner ?? null })
              if (mode === 'normal' || day === 100) samples.push({ mode, day, book: await writeBook(files), target, originalImage })
            }
          }
        }
        const metrics = { days: pages.size, deltas, deltaBytes, checkpoints, checkpointBytes, lifeBytes: deltaBytes + checkpointBytes }
        if (annual) {
          assert.equal(pages.size, 365)
          assert.ok(metrics.lifeBytes < 20 * 1024 ** 2)
          return { book: await writeBook([]), metrics, pages, now: clock.nowMs(), target, meeting, first, crease, facts: life.facts() }
        }
        return { daily, samples, summary: { mode, ...metrics, ...visual.counts(), moments, items: life.facts().items.length,
          stateHash: hash(daily), ownershipHash: hash(daily.map(row => row.ownership)), itemId: target.id } }
      } finally { visual?.close(); life?.close(); scheduler.dispose() }
    }

    function checkHistory(lookup, target, first, meeting, crease) {
      const query = { kind: 'item', entityId: target.id }
      assert.deepEqual(lookup({ ...query, mode: 'first' }), [first])
      assert.deepEqual(lookup({ mode: 'first', kind: 'meeting', observer: 'shopkeeper' }), [meeting])
      assert.deepEqual(lookup({ mode: 'at', ...query, atMs: first.atMs - 1 }), [])
      assert.deepEqual(lookup({ mode: 'at', ...query, atMs: first.atMs }), [first])
      const current = lookup({ mode: 'current', ...query })[0]
      assert.equal(current.appearanceVersion, (crease ?? first).appearanceVersion)
      if (crease) {
        assert.equal(lookup({ mode: 'at', ...query, atMs: crease.atMs - 1 })[0].appearanceVersion, first.appearanceVersion)
        assert.deepEqual(lookup({ mode: 'at', ...query, atMs: crease.atMs }), [crease])
        assert.deepEqual(lookup({ mode: 'recent', kind: 'crease', entityId: target.id }), [crease])
        for (const observer of ['shopkeeper', 'shared']) assert.deepEqual(lookup({ mode: 'recent', kind: 'crease', observer }), [])
      }
      return current
    }
    const runs = [], samples = []
    let expected
    for (const mode of ['off', 'normal', 'fault']) {
      const row = await simulate(mode)
      if (expected) assert.deepEqual(row.daily, expected, 'life divergence in ' + mode)
      else expected = row.daily
      samples.push(...row.samples)
      runs.push(row.summary)
      console.log('100 days:', mode, row.summary.calls, 'requests,', row.summary.approved, 'approved,', row.summary.fallback, 'fallback')
    }
    assert.equal(runs[1].calls, runs[2].calls)
    const annual = await simulate('annual')
    console.log('365 days:', annual.metrics.lifeBytes, 'life bytes')
    const verifyIndex = profile => {
      const clock = createManualClock(annual.now)
      const start = performance.now()
      const store = openSessionStore(profile, owner, clock)
      const log = openChronicle(store, clock)
      const openMs = round(performance.now() - start)
      const rawRows = store.pages().reduce((n, p) => n + p.records.length, 0)
      const projectedRows = store.history().length
      assert.ok(projectedRows < rawRows / 10)
      try {
        const { target, first, meeting, crease } = annual
        checkHistory(log.lookup, target, first, meeting, crease)
        const queries = [
          { mode: 'first', kind: 'meeting', observer: 'shopkeeper' },
          { mode: 'at', entityId: target.id, atMs: first.atMs },
          { mode: 'current', entityId: target.id },
          { mode: 'recent', place: 'lca.place.bookstore' },
        ]
        const times = []
        for (let n = 0; n < 400; n++) {
          const query = queries[n % queries.length], from = performance.now()
          const result = log.lookup(query)
          times.push(performance.now() - from)
          assert.ok(result.length > 0 && result.length <= 8)
        }
        times.sort((a, b) => a - b)
        return { openMs, rawRows, projectedRows, queries: times.length, p50Ms: round(times[199]), p95Ms: round(times[379]), maxMs: round(times[399]) }
      } finally { log.close(); store.close() }
    }
    return { runs, samples, annual, verifyIndex }
  } finally { globalThis.fetch = previousFetch; await server.close() }
}
