import { randomUUID } from 'node:crypto'
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createManualClock } from '../../src/main/clock'
import type { JournalRecord } from '../../src/main/journal/schema'
import type { IllustrationScene, WorldContact, WorldOutingRecord } from '../../src/shared'
import { ARTIFACT_CHUNK_BYTES } from '../../src/shared/artifact-providers'
import { markedPng } from '../../src/main/developer/illustration-png'
import { managedArtifactsRuntimePath } from '../../src/main/artifacts/managed-store'
import { digest } from '../../src/main/life/ledger'
import { peopleKey, personId } from '../../src/main/life/people'
import { archiveIllustrationParents, illustrationMoment, illustrationOrigins } from '../../src/main/world/illustration-origin'
import { cleanPlatePng } from '../../src/main/world/illustration-image'
import { createIllustrationAlbum, type IllustrationAlbum } from '../../src/main/world/illustrations'
import { exportWorldScenesHistory, inspectWorldScenesHistory, scenesHistoryBlobPath,
  scenesHistoryPath, worldScenesRuntimePath } from '../../src/main/world/scenes-history'

const owner = { userId: 'local-user', characterId: 'default-character' }
const scope = { ...owner, sessionId: 'first-page' }
const book = peopleKey(scope, scope.sessionId)
const contact = (role: WorldContact['role']): WorldContact => ({
  schemaVersion: 1, role, firstEventId: 'event-1', previousEventId: null, label: '晴汐', text: '从书架边走过。',
})
const twins = [contact('visitor'), contact('keeper')]
const event = { id: 'event-1', atMs: 40, contacts: twins }
const trip = { id: 'trip-1', place: 'lca.place.bookstore', worldId: 'local', authority: 'local-rule', status: 'returned',
  source: { packId: 'lca.place.bookstore', packVersion: '1.0.0' }, settledAtMs: 55,
  visit: { departedAtMs: 20, details: [], plannedEvent: { id: 'plan-2' }, events: [event] } } as unknown as WorldOutingRecord
const header = { type: 'session/header', ...scope, atMs: 1, version: 1, seq: 1 } as const
const delta = { type: 'life/delta', patch: { outings: [trip] }, atMs: 60, seq: 2 } as unknown as JournalRecord
const moment: IllustrationScene = { schemaVersion: 1, ...illustrationMoment(book, trip, 'event', event), observer: 'taozi', subjects: [] }
const input = { scene: moment, source: 'fixture', intentHash: digest('visual intent'), release: 'V1' } as const
const raw = markedPng(96, 60, 0, true)
const dirs: string[] = []
afterEach(() => { for (const path of dirs.splice(0)) rmSync(path, { recursive: true, force: true }) })
function setup() {
  const root = mkdtempSync(join(tmpdir(), 'plate-'))
  dirs.push(root)
  const clock = createManualClock(100)
  const rows: JournalRecord[] = [header, delta]
  const origins = illustrationOrigins({ scope, records: () => rows }, clock)
  const options = { root, owner, clock, review: true, title: (s: IllustrationScene) => origins.allows(s) ? '旧书店' : null,
    blocked: () => false }
  return { options, rows, root, clock, album: createIllustrationAlbum(options) }
}
const card = (album: IllustrationAlbum, client = 'book', index = 0) => album.view(client)!.cards[index]
const read = (album: IllustrationAlbum, viewToken: string, client = 'book', offset = 0) =>
  album.readUser({ viewToken, offset }, client)
function keep(album: IllustrationAlbum, index = 0) {
  const { viewToken } = card(album, 'book', index)
  expect(read(album, viewToken).ok).toBe(true)
  expect(album.command({ type: 'illustration.decide', viewToken, action: 'keep' }, 'book')).toBe(true)
}

describe('A1–A4 complete plate and historical album', () => {
  it('keeps raw and safe digests separate, rejects malformed, oversized, animated and trailing data', () => {
    const { album } = setup()
    const plate = album.stage(input, raw)
    expect(plate).toMatchObject({ originalHash: digest(raw), width: 96, height: 60, sha256: digest(markedPng(96, 60)) })
    expect(cleanPlatePng(raw).clean.includes('fixture-metadata')).toBe(false)
    const crc = Buffer.from(raw); crc[30] ^= 1
    const apng = Buffer.from(raw); apng.write('acTL', 37)
    for (const value of [crc, apng, raw.subarray(2), raw.subarray(0, -1), Buffer.concat([raw, Buffer.alloc(1)]),
      Buffer.alloc(16 * 1024 * 1024 + 1)]) expect(() => album.stage(input, value)).toThrow()
    expect(album.archive()).toEqual([])
    expect(album.view('book')?.total).toBe(1)
    expect(JSON.stringify(album.view('book'))).not.toContain('sha256')
  })

  it('requires a complete review by this window, withdraws across all windows and preserves immutable choices', () => {
    const { album, clock, options } = setup()
    const original = album.stage(input, raw)
    const ticket = card(album).viewToken
    const request = { type: 'illustration.decide', viewToken: ticket, action: 'keep' } as const
    expect(album.command(request, 'book')).toBe(false)
    expect(read(album, ticket, 'other').ok).toBe(false)
    expect(read(album, ticket, 'book', 5).ok).toBe(false)
    keep(album)
    expect(read(album, ticket).ok).toBe(false)
    const other = card(album, 'other')
    const hide = { ...request, viewToken: card(album).viewToken, action: 'hide' as const }
    expect(album.command(hide, 'book')).toBe(true)
    expect(read(album, other.viewToken, 'other').ok).toBe(false)
    expect(album.command(hide, 'book')).toBe(false)
    expect(album.archive()[0]).toMatchObject({ hidden: true, plate: original })
    const hidden = card(album)
    expect(read(album, hidden.viewToken).ok).toBe(false)
    expect(album.command({ ...hide, viewToken: hidden.viewToken, action: 'show' }, 'book')).toBe(true)
    const ttl = card(album).viewToken
    clock.advanceBy(300_000)
    expect(read(album, ttl).ok).toBe(false)
    const next = album.stage({ ...input, release: 'V2' }, markedPng(80, 128))
    expect(next.previousId).toBe(original.id)
    keep(album)
    const withdrawn = card(album).viewToken
    expect(album.command({ ...hide, action: 'withdraw', viewToken: withdrawn }, 'book')).toBe(true)
    expect(read(album, withdrawn).ok).toBe(false)
    expect(album.archive().map(row => row.plate)).toEqual([original])
    album.close()
    expect(album.view('book')).toBeUndefined()
    const reopened = createIllustrationAlbum({ ...options, review: false })
    expect(card(reopened)).toMatchObject({ status: 'selected', id: original.id })
    expect(() => reopened.stage(input, raw)).toThrow()
    expect(reopened.archive()[0].plate).toEqual(original)
  })

  it('never approves a first chunk or resumes halfway after revocation', () => {
    const { album } = setup()
    const plate = album.stage(input, markedPng(960, 720, 0, false, true))
    expect(plate.bytes).toBeGreaterThan(ARTIFACT_CHUNK_BYTES)
    const ticket = card(album).viewToken
    expect(read(album, ticket).ok).toBe(true)
    expect(album.command({ type: 'illustration.decide', viewToken: ticket, action: 'keep' }, 'book')).toBe(false)
    album.releaseClient('book')
    expect(read(album, ticket, 'book', ARTIFACT_CHUNK_BYTES).ok).toBe(false)
    const renewed = card(album).viewToken
    for (let offset = 0; offset < plate.bytes; offset += ARTIFACT_CHUNK_BYTES) expect(read(album, renewed, 'book', offset).ok).toBe(true)
    expect(album.command({ type: 'illustration.decide', viewToken: renewed, action: 'keep' }, 'book')).toBe(true)
  })

  it('separates same-name contacts, revisions, viewpoint and two-person composition without auto-approval', () => {
    const { album, options } = setup()
    const [a, b] = twins.map(c => ({ actorId: personId(book, c), appearanceHash: digest('old') }))
    expect(a.actorId).not.toBe(b.actorId)
    const renamed = { ...twins[0], label: '晴' }
    const revised = { actorId: personId(book, renamed), appearanceHash: digest('new') }
    expect(a.actorId).toBe(revised.actorId)
    for (const subjects of [[], [a], [revised], [a, b]]) {
      const plate = album.stage({ ...input, scene: { ...moment, subjects } }, raw)
      expect(plate.scene.subjects).toEqual(subjects)
      expect(card(album).status).toBe('candidate')
      expect(album.archive()).toHaveLength(0)
    }
    expect(createIllustrationAlbum({ ...options, review: false }).view('ordinary')).toBeUndefined()
    keep(album, 3)
    keep(album, 1)
    expect(album.archive().map(row => row.plate.scene.subjects)).toEqual([[], [a, b]])
    expect(card(album).status).toBe('selected')
    expect(album.archive()[1].plate.scene.observer).toBe('taozi')
  })

  it('rejects foreign books, future/planned, wrong actor, date, content revision and revoked observations', () => {
    const { album, rows, options } = setup()
    for (const bad of [{ book: 'b'.repeat(64) }, { occurrenceId: 'plan-2' }, { visitId: 'trip-2' }, { placeId: 'lca.place.library' },
      { atMs: 101 }, { atMs: 39 }, { packVersion: '2.0.0' }, { observer: 'person:' + 'a'.repeat(64) }]) {
      expect(() => album.stage({ ...input, scene: { ...moment, ...bad } }, raw)).toThrow()
    }
    const other = illustrationOrigins({ scope: { ...scope, sessionId: 'second' },
      records: () => [{ ...header, sessionId: 'second' }, delta] }, options.clock)
    expect(other.allows(moment)).toBe(false)
    album.stage(input, raw)
    keep(album)
    const ticket = card(album).viewToken
    const saved = album.archive()
    const check = (list: JournalRecord[]) => {
      const parents = archiveIllustrationParents(saved, owner, 101)!
      list.forEach(parents.ingest)
      parents.verify(list.filter(row => row.type !== 'life/delta'))
    }
    expect(() => check(rows)).not.toThrow()
    expect(() => check([header])).toThrow()
    expect(() => check([{ ...header, sessionId: 'second' }, delta])).toThrow()
    rows.push({ type: 'conversation/recontinued', operationId: randomUUID(), fromSeq: 2, throughSeq: 2, seq: 3 } as JournalRecord)
    expect(read(album, ticket).ok).toBe(false)
    expect(album.view('book')).toBeUndefined()
    expect(() => check(rows)).toThrow()
  })

  it('caps snapshots and revokes readers when changing page, closing a window or retiring a scope', () => {
    const { album } = setup()
    for (let i = 0; i < 10; i++) album.stage(input, raw)
    expect(album.view('book')).toMatchObject({ total: 10, page: 0, pages: 2 })
    expect(album.view('book')?.cards.length).toBe(8)
    const first = card(album).viewToken
    expect(album.command({ type: 'illustration.page', page: 2 }, 'book')).toBe(false)
    expect(album.command({ type: 'illustration.page', page: 1 }, 'book')).toBe(true)
    expect(read(album, first).ok).toBe(false)
    const second = card(album).viewToken
    album.releaseClient('book')
    expect(read(album, second).ok).toBe(false)
    const third = card(album).viewToken
    album.retire()
    expect(read(album, third).ok).toBe(false)
  })

  it('accepts old books, deduplicates content, rejects over-budget, missing and substituted images and forged decisions', () => {
    const { album, root, options } = setup()
    expect(inspectWorldScenesHistory(new Map(), owner).illustrations).toBeUndefined()
    for (let i = 0; i < 2; i++) { album.stage(input, raw); keep(album) }
    album.stage({ ...input, release: 'V3' }, markedPng(100, 50))
    const saved = album.archive()
    const files = exportWorldScenesHistory(root, owner, [], [], undefined, saved)
    const size = [...files.values()].reduce((n, bytes) => n + bytes.length, 0)
    expect(files.size).toBe(2)
    expect(() => exportWorldScenesHistory(root, owner, [], [], size - 1, saved)).toThrow()
    expect(exportWorldScenesHistory(root, owner, [], [], size, saved)).toEqual(files)
    const rows = inspectWorldScenesHistory(files, owner).illustrations!
    expect(rows).toHaveLength(2)
    const hist = createIllustrationAlbum({ ...options, root: setup().root, history: rows })
    expect(read(hist, card(hist).viewToken).ok).toBe(false)
    expect(hist.command({ type: 'illustration.decide', action: 'withdraw', viewToken: card(hist).viewToken }, 'book')).toBe(false)
    const path = scenesHistoryBlobPath(saved[0].plate.sha256)
    const cut = new Map(files)
    cut.delete(path)
    expect(() => inspectWorldScenesHistory(cut, owner)).toThrow()
    cut.set(path, markedPng(96, 60, 5))
    expect(() => inspectWorldScenesHistory(cut, owner)).toThrow()
    const index = scenesHistoryPath(owner)
    const forged = JSON.parse(files.get(index)!.toString())
    forged.illustrations[0].plate.release = 'V4'
    expect(() => inspectWorldScenesHistory(new Map(files).set(index, Buffer.from(JSON.stringify(forged))), owner)).toThrow()
    expect(() => inspectWorldScenesHistory(files, { ...owner, userId: 'other' })).toThrow()
    expect(JSON.stringify(forged)).not.toMatch(/prompt|credentials|base64|fixture-metadata|viewToken|V3/)
  })

  it('does not accept a corrupted candidate after preview, even when its log is intact', () => {
    const { album, root } = setup()
    const plate = album.stage(input, raw)
    const ticket = card(album).viewToken
    expect(read(album, ticket).ok).toBe(true)
    writeFileSync(join(root, managedArtifactsRuntimePath(owner), 'blobs', plate.sha256 + '.blob'), markedPng(96, 60, 5))
    expect(album.command({ type: 'illustration.decide', viewToken: ticket, action: 'keep' }, 'book')).toBe(false)
    expect(read(album, ticket).ok).toBe(false)
    expect(album.archive()).toEqual([])
    appendFileSync(join(root, worldScenesRuntimePath(owner), 'illustrations.jsonl'), 'damaged')
    expect(album.view('book')).toBeUndefined()
    expect(() => album.archive()).toThrow()
  })
})
