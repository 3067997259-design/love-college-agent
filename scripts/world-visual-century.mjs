// The 100-day input used in world-book-replay. Each book has its own sessions,
// journal, owner-bound evidence, drawing ledger and storage. Only the schedule is shared.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fixtureDay, hash, journals, owner, replayServer } from './world-book-replay.mjs'
import { newBook } from './world-book-fixture.mjs'
import { minute, setOffline, sha } from './world-visual-fixture.mjs'
import { markedPng } from '../src/main/developer/illustration-png.ts'

export async function century(mode) {
  assert.ok(['plain', 'same', 'distinct'].includes(mode))
  const book = await newBook()
  const server = await replayServer()
  const load = name => server.ssrLoadModule('/src/main/' + name + '.ts')
  const before = globalThis.fetch
  let calls = 0, work = 0, life, scheduler, album
  try {
    const { createManualClock } = await load('clock/index')
    const { createScheduler } = await load('scheduler/index')
    const { createLife } = await load('life/service')
    const { inputSchema } = await load('journal/schema')
    const { createIllustrationAlbum } = await load('world/illustrations')
    const { illustrationOrigins, illustrationMoment } = await load('world/illustration-origin')
    const { exportWorldScenesHistory } = await load('world/scenes-history')
    const { checkBookSize } = await load('backup/blocks')
    const { MAX_UNPACKED_BYTES } = await load('backup/schema')
    globalThis.fetch = async () => { calls++; throw Error('offline replay') }
    const clock = createManualClock(fixtureDay(1))
    scheduler = createScheduler(clock)
    const scope = { ...owner }
    const history = [], plates = [], events = []
    let rows, origins
    const store = {
      scope, records: () => rows, history: () => history,
      projection: () => ({ lightsOut: false, sleeping: false, mode: 'rest', pomodoro: { status: 'idle' } }),
      append(input) {
        const row = { ...inputSchema.parse(input), version: 1, seq: rows.length + 1, atMs: clock.nowMs() }
        rows.push(row)
        history.push(row)
      },
    }
    await mkdir(journals(book.profile), { recursive: true })
    const step = to => { clock.advanceBy(to - clock.nowMs()); life.reconcile() }
    for (let day = 1; day <= 100; day++) {
      const am = fixtureDay(day)
      clock.advanceBy(am - clock.nowMs())
      rows = []
      scope.sessionId = randomUUID()
      store.append({ type: 'session/header', ...scope })
      if (!life) {
        life = createLife({ clock, scheduler, store, working: () => false, changed() {}, emit() { work++ } })
        scheduler.cancel('life.settle')
        origins = illustrationOrigins(store, clock)
        album = createIllustrationAlbum({ root: book.profile, owner, clock, review: true, blocked: () => false,
          title: scene => origins.allows(scene) ? life.world.getPlace(scene.placeId, scene.worldId)?.name.zh ?? null : null })
      } else life.reconcile()
      if (day <= 14) assert.equal(life.dispatch({ type: 'life.schedule', schedule: 'rest' }), undefined)
      step(am + 360 * minute)
      if (life.facts().outings.at(-1)?.status !== 'away') step(am + 390 * minute)
      const away = life.facts().outings.at(-1)
      assert.equal(away.status, 'away')
      step(away.acquiredAtMs)
      step(away.returnsAtMs)
      step(am + 479 * minute)
      if (day === 100) step(am + 13 * 3600000)
      const trip = life.facts().outings.at(-1)
      assert.ok(trip.status === 'returned' && trip.startsAtMs >= am && !trip.offline)
      const detail = trip.visit.details[0]
      events.push([trip.dayKey, trip.place, trip.status, trip.startsAtMs, trip.returnsAtMs, detail.text])
      const state = life.view()
      if (mode !== 'plain') {
        const scene = { schemaVersion: 1, ...illustrationMoment(origins.book, trip, 'detail', detail), observer: 'taozi', subjects: [] }
        const png = markedPng(480, 320, mode === 'same' ? 1 : day, true, true)
        const plate = album.stage({ scene, source: 'fixture', release: 'V1', intentHash: hash([day, detail.id]) }, png)
        const { viewToken } = album.view('fixture').cards[0]
        const parts = []
        let offset = 0
        while (offset < plate.bytes) {
          const result = album.readUser({ viewToken, offset }, 'fixture')
          assert.ok(result.ok && result.offset === offset)
          const part = Buffer.from(result.base64, 'base64')
          assert.ok(part.length)
          parts.push(part)
          offset += part.length
        }
        assert.equal(sha(Buffer.concat(parts)), plate.sha256)
        assert.equal(album.command({ type: 'illustration.decide', action: 'keep', viewToken }, 'fixture'), true)
        plates.push(plate)
      }
      assert.deepEqual(life.view(), state)
      await writeFile(join(journals(book.profile), state.dayKey + '.jsonl'), rows.map(r => JSON.stringify(r) + '\n').join(''), { flag: 'wx' })
    }
    assert.equal(calls, 0)
    const kept = album.archive()
    assert.equal(kept.length, plates.length)
    const hashes = new Map(plates.map(plate => [plate.sha256, plate.bytes]))
    assert.equal(hashes.size, { plain: 0, same: 1, distinct: 100 }[mode])
    const uniqueBytes = [...hashes.values()].reduce((n, x) => n + x, 0)
    const files = exportWorldScenesHistory(book.profile, owner, [], [], undefined, kept)
    assert.equal(files.size, hashes.size + Number(kept.length > 0))
    const entries = [...files].map(([path, content]) => ({ path, bytes: content.length, sha256: sha(content) }))
    const folderBytes = checkBookSize(entries)
    if (folderBytes) {
      const tooBig = e => e.code === 'file-too-large'
      assert.throws(() => exportWorldScenesHistory(book.profile, owner, [], [], folderBytes - 1, kept), tooBig)
      assert.equal(exportWorldScenesHistory(book.profile, owner, [], [], folderBytes, kept).size, files.size)
      // Exercise the real v3 limit with a manifest, not a half-gigabyte allocation.
      const fill = MAX_UNPACKED_BYTES - folderBytes
      const extra = Array.from({ length: 5 }, (_, i) => ({ path: 'data/' + i, bytes: Math.floor(fill / 5) + Number(i < fill % 5), sha256: '0'.repeat(64) }))
      assert.equal(checkBookSize([...entries, ...extra]), MAX_UNPACKED_BYTES)
      extra[4].bytes++
      assert.throws(() => checkBookSize([...entries, ...extra]), tooBig)
      assert.equal(album.archive().length, kept.length)
    }
    await setOffline(book, clock.nowMs())
    return { book, now: clock.nowMs(), plates, stats: { mode, days: events.length, schedule: hash(events), uniqueBytes,
      records: plates.length, unique: hashes.size, metadataBytes: folderBytes - uniqueBytes, calls, notifications: work } }
  } finally {
    album?.close()
    life?.close()
    scheduler?.dispose()
    globalThis.fetch = before
    await server.close()
  }
}
