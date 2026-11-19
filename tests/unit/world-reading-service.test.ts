import { createHash, randomUUID } from 'node:crypto'
import { copyFileSync, readdirSync, existsSync, fstatSync, linkSync, lstatSync, mkdtempSync, mkdirSync, readFileSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AppCommand, DeliveryView, PublicErrorCode, WorldItemRecord, WorldOutingRecord } from '../../src/shared'
import {
  READING_MAX_CHARS,
  readingBindingSchema,
  readingMaterialSchema,
  type ReadingBinding,
  type ReadingMaterial,
} from '../../src/shared/world-reading'
import { createManualClock } from '../../src/main/clock'
import { startDshHost } from '../../src/main/dsh/host'
import { privateRoots } from '../../src/main/dsh/private-roots'
import { createDesk } from '../../src/main/legacy-flow/desk'
import { calendarDay } from '../../src/main/life/service'
import { builtinWorldPacks, createBuiltinWorldRegistry } from '../../src/main/world/builtin'
import { createWorldRegistry, type WorldRegistry } from '../../src/main/world/registry'
import {
  assertCodePointRangeBoundaries,
  createDshReadingRunner,
  createWorldReading,
  nextReadingChunkRange,
  readVerifiedLocalText,
  removeRunTreeWithoutFollowingLinks,
  type ReadingStepRunner,
} from '../../src/main/world/reading'
import { worldReadingRuntimePath, exportWorldReadingHistory } from '../../src/main/world/reading-history'
import { exportPrivateSave, stagePrivateSave, validatePrivateSave } from '../../src/main/backup/archive'
import { applyPendingRestore, queueRestore } from '../../src/main/backup/restore'
import { openSessionStore } from '../../src/main/store/session'
import { openMemoryRepository } from '../../src/main/memory/repository'
import { openEvidenceVault } from '../../src/main/mail/evidence-vault'
import { openDocumentVault } from '../../src/main/documents/vault'

vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>()
  return { ...fs, fstatSync: vi.fn(fs.fstatSync) }
})

vi.mock('../../src/main/dsh/host', async (importOriginal) => {
  const host = await importOriginal<typeof import('../../src/main/dsh/host')>()
  return { ...host, startDshHost: vi.fn(host.startDshHost) }
})

const sha256 = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex')
const tempDirs: string[] = []
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  vi.mocked(startDshHost).mockReset()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    removeRunTreeWithoutFollowingLinks(dir)
  }
})

function builtinBookstoreRegistry(): WorldRegistry {
  return createBuiltinWorldRegistry({ mode: 'strict' })
}

function makeAcquiredBookFacts(packVersion = '1.2.0', kind: 'book' | 'bookmark' = 'book'): {
  outings: WorldOutingRecord[]
  items: WorldItemRecord[]
} {
  const templateId = kind === 'book' ? 'lca.place.bookstore.book' : 'lca.place.bookstore.bookmark'
  const eventTemplateId = kind === 'book' ? 'lca.place.bookstore.event.5' : 'lca.place.bookstore.event.1'
  const outingId = `outing-bookstore-${kind}`
  const eventId = `event-${kind}-1`
  const outing: WorldOutingRecord = {
    id: outingId,
    place: 'lca.place.bookstore',
    worldId: 'local',
    authority: 'local-rule',
    source: { kind: 'pack', packId: 'lca.place.bookstore', packVersion },
    startsAtMs: 1_000,
    returnsAtMs: 2_000,
    acquiredAtMs: 1_500,
    item: templateId,
    status: 'returned',
    settledAtMs: 2_000,
    offline: false,
    visit: {
      schemaVersion: 1,
      decisionId: null,
      departedAtMs: 1_000,
      selection: {
        ruleVersion: '1.0.0',
        seed: 'a'.repeat(64),
        visitIndex: 1,
        daypart: 'day',
        recent: [],
        detailCooldownFallback: false,
        eventCooldownFallback: false,
      },
      plannedEvent: null,
      details: [],
      events: [{
        id: eventId,
        templateId: eventTemplateId,
        atMs: 1_500,
        text: kind === 'book' ? '挑回一本薄薄的旧书' : '夹回一枚浅色纸书签',
        detailFactIds: [],
      }],
    },
  }
  const item: WorldItemRecord = {
    id: `item-${kind}-1`,
    outingId: outing.id,
    dayKey: '2026-11-12',
    place: 'lca.place.bookstore',
    kind: templateId,
    worldId: 'local',
    authority: 'local-rule',
    source: { kind: 'pack', packId: 'lca.place.bookstore', packVersion },
    acquiredAtMs: 1_500,
    display: 'desk',
    instance: {
      schemaVersion: 1,
      visitId: outing.id,
      eventId,
      templateId,
      name: kind === 'book' ? '薄旧书' : '纸书签',
      appearance: kind === 'book' ? '浅紫布脊薄册' : '压着细纹的素色长签',
      origin: '2026年11月12日，从旧书店带回',
    },
  }
  return { outings: [outing], items: [item] }
}

const cmd = (body: Record<string, unknown>): AppCommand =>
  ({ ...body, protocolVersion: 1, epoch: 'test-epoch', requestId: randomUUID() }) as AppCommand

function setupReading(overrides: Partial<Parameters<typeof createWorldReading>[0]> = {}) {
  const dataDir = makeTempDir('lca-reading-svc-')
  const bookFile = join(makeTempDir('lca-reading-books-'), 'book.md')
  const text = 'Reading fixture for a bound local book.'
  writeFileSync(bookFile, text)
  const facts = makeAcquiredBookFacts()
  const owner = { userId: 'user', characterId: 'taozi', dataRootId: 'root' }
  const context: { owner: typeof owner; route: 'follow-main' | 'isolated'; revision: string } =
    { owner: { ...owner }, route: 'follow-main', revision: 'rev-1' }
  const clock = createManualClock(10_000)
  const options: Parameters<typeof createWorldReading>[0] = {
    dataDir, clock, world: builtinBookstoreRegistry(), desk: createDesk(join(dataDir, 'desk')), guardedRoots: [dataDir],
    owner: () => context.owner, route: () => context.route, routeReady: () => true, revision: () => context.revision,
    admitBudget: () => null, blocked: () => false, availableForBackground: () => true, facts: () => facts,
    chooseFile: async () => bookFile, runner: async () => { throw new Error('Unexpected reading run') },
    openNote: vi.fn(), changed: vi.fn(),
    ...overrides,
  }
  const service = createWorldReading(options)
  const bind = cmd({ type: 'world.reading.bind', itemId: facts.items[0].id, coverage: 'complete-work', rightsBasis: 'user-authored' })
  const runtime = join(dataDir, worldReadingRuntimePath(owner))
  return {
    service, options, context, bind, bookFile, text,
    ledgerPath: join(runtime, 'ledger.json'),
    sourcesPath: join(runtime, 'private-sources.json'),
  }
}

describe('WB12 main-process world reading service', () => {
  it('reuses source metadata across views and reopens changed or newly linked sources safely', async () => {
    const h = setupReading()
    expect(h.service.dispatch(h.bind)).toBeUndefined()
    await h.service.idle()
    const stat = vi.mocked(fstatSync)
    stat.mockClear()
    expect(h.service.view()[0].state).toBe('ready')
    const opens = stat.mock.calls.length
    expect(opens).toBe(1)
    expect(h.service.view()[0].state).toBe('ready')
    expect(h.service.view()[0].state).toBe('ready')
    expect(stat).toHaveBeenCalledTimes(opens)

    writeFileSync(h.bookFile, h.text + ' Changed.')
    expect(h.service.view()[0].state).toBe('unavailable')
    expect(stat).toHaveBeenCalledTimes(opens + 1)
    expect(h.service.view()[0].state).toBe('unavailable')
    expect(stat).toHaveBeenCalledTimes(opens + 1)
    writeFileSync(h.bookFile, h.text)
    expect(h.service.view()[0].state).toBe('ready')
    const hardLink = h.bookFile + '.link'
    linkSync(h.bookFile, hardLink)
    expect(h.service.view()[0].state).toBe('unavailable')
    unlinkSync(hardLink)
    expect(h.service.view()[0].state).toBe('ready')
    await h.service.close()
  })

  it('fully verifies grant issuance and step admission even when source metadata still matches the view cache', async () => {
    const admissions: boolean[] = []
    const runner = vi.fn<ReadingStepRunner>()
    const h = setupReading({ runner })
    expect(h.service.dispatch(h.bind)).toBeUndefined()
    await h.service.idle()
    // Align mtime to a whole second so Windows and POSIX can restore the same timestamp.
    utimesSync(h.bookFile, 1_700_000_000, 1_700_000_000)
    const bindingId = h.service.view()[0].bindingId
    const altered = h.text.replace('Reading', 'Altered')
    const replace = (text: string) => {
      writeFileSync(h.bookFile, text)
      utimesSync(h.bookFile, 1_700_000_000, 1_700_000_000)
    }
    runner.mockImplementationOnce(async input => {
      replace(altered)
      expect(h.service.view()[0].state).toBe('ready')
      expect(() => input.bindSession('stale-source')).toThrow()
      replace(h.text)
      throw new Error('Test turn ended without a grant')
    }).mockImplementationOnce(async input => {
      input.bindSession('edited-after-grant')
      replace(altered)
      admissions.push(input.admitStep('edited-after-grant', 1))
      throw new Error('Test turn ended after admission')
    })
    for (let step = 0; step < 2; step++) {
      expect(h.service.dispatch(cmd({ type: 'world.reading.read', bindingId }))).toBeUndefined()
      await h.service.idle()
    }
    expect(runner).toHaveBeenCalledTimes(2)
    expect(admissions).toEqual([false])
    expect(h.service.archiveEntries()[0].receipts).toEqual([])
    await h.service.close()
  })

  it('persists revocation and aborts the matching reading while DSH still holds a grant', async () => {
    const onAbort = vi.fn()
    const runner: ReadingStepRunner = async input => {
      input.bindSession('reading-session')
      expect(input.admitStep('reading-session', 1)).toBe(true)
      await new Promise<void>(resolve => input.signal.addEventListener('abort', () => {
        onAbort(input.admitStep('reading-session', 1))
        resolve()
      }, { once: true }))
      throw new Error('Cancelled reading')
    }
    const h = setupReading({ runner })
    expect(h.service.dispatch(h.bind)).toBeUndefined()
    await h.service.idle()
    const bindingId = h.service.view()[0].bindingId
    expect(h.service.dispatch(cmd({ type: 'world.reading.read', bindingId }))).toBeUndefined()
    expect(h.service.activeGrantCount()).toBe(1)
    expect(h.service.dispatch(cmd({ type: 'world.reading.revoke', bindingId }))).toBeUndefined()
    expect(onAbort).toHaveBeenCalledExactlyOnceWith(false)
    expect(h.service.activeGrantCount()).toBe(0)
    await h.service.idle()
    expect(h.service.view()[0].state).toBe('revoked')
    expect(JSON.parse(readFileSync(h.sourcesPath, 'utf8')).files).toEqual({})
    expect(JSON.parse(readFileSync(h.ledgerPath, 'utf8')).entries[0]).toMatchObject({
      binding: { state: 'revoked' }, material: { state: 'revoked' }, receipts: [], notes: [],
    })
    await h.service.close()
  })

  it.each(['route', 'owner', 'data root', 'revision', 'retirement', 'close'] as const)(
    'discards a picker result after %s changes its authorization', async change => {
      let select!: (path: string) => void
      const h = setupReading({ chooseFile: () => new Promise(resolve => { select = resolve }) })
      const before = [h.ledgerPath, h.sourcesPath].map(path => readFileSync(path, 'utf8'))
      expect(h.service.dispatch(h.bind)).toBeUndefined()
      if (change === 'route') h.context.route = 'isolated'
      if (change === 'owner') h.context.owner.characterId = 'sibling'
      if (change === 'data root') h.context.owner.dataRootId = 'restored-root'
      if (change === 'revision') h.context.revision = 'rev-2'
      if (change === 'retirement') h.service.retireConversation()
      const closing = change === 'close' ? h.service.close() : undefined
      select(h.bookFile)
      await h.service.idle()
      expect([h.ledgerPath, h.sourcesPath].map(path => readFileSync(path, 'utf8'))).toEqual(before)
      await (closing ?? h.service.close())
    },
  )

  it.each([false, true])('enforces capacity before rebinding with prune candidates present: %s', async pruneable => {
    const h = setupReading()
    expect(h.service.dispatch(h.bind)).toBeUndefined()
    await h.service.idle()
    const original = h.service.archiveEntries()[0]
    await h.service.close()
    const seed = JSON.parse(readFileSync(h.ledgerPath, 'utf8'))
    const extra = Array.from({ length: 511 }, (_, i) => ({
      ...original,
      binding: { ...original.binding, id: `binding-extra-${i}`, state: pruneable && i < 2 ? 'revoked' : 'bound',
        book: { ...original.binding.book, itemId: `item-extra-${i}` } },
      material: { ...original.material, state: pruneable && i < 2 ? 'revoked' : 'available',
        source: { ...original.material.source, fileId: `file-extra-${i}` } },
    }))
    const ledger = JSON.stringify({ ...seed, entries: [...extra, original] })
    writeFileSync(h.ledgerPath, ledger)
    const sources = readFileSync(h.sourcesPath, 'utf8')
    const service = createWorldReading(h.options)
    expect(service.dispatch(h.bind)).toBeUndefined()
    await service.idle()
    if (pruneable) {
      const entries = service.archiveEntries()
      expect(entries).toHaveLength(512)
      expect(entries[0].binding.id).toBe('binding-extra-1')
      expect(entries.at(-2)?.binding).toMatchObject({ id: original.binding.id, state: 'revoked' })
      expect(entries.at(-1)?.material.revision).toBe(2)
      expect(JSON.parse(readFileSync(h.sourcesPath, 'utf8')).files).not.toHaveProperty(original.material.source.fileId)
    } else {
      expect(readFileSync(h.ledgerPath, 'utf8')).toBe(ledger)
      expect(readFileSync(h.sourcesPath, 'utf8')).toBe(sources)
    }
    await service.close()
    const reopened = createWorldReading(h.options)
    const book = reopened.view().find(item => item.itemId === original.binding.book.itemId)
    expect(book?.state).toBe('ready')
    expect(book?.bindingId === original.binding.id).toBe(!pruneable)
    expect(reopened.archiveEntries()).toHaveLength(512)
    await reopened.close()
  })

  it.each(['abort', 'host-unavailable'] as const)('observes turn rejection during host.open() after %s', async reason => {
    const h = setupReading()
    expect(h.service.dispatch(h.bind)).toBeUndefined()
    await h.service.idle()
    const { binding } = h.service.archiveEntries()[0]
    const clock = h.options.clock
    const controller = new AbortController()
    let rejectOpen!: (error: Error) => void
    const open = vi.fn(() => new Promise<string>((_, reject) => { rejectOpen = reject }))
    const close = vi.fn(async () => {})
    const send = vi.fn()
    vi.mocked(startDshHost).mockReturnValueOnce({ open, close, send } as unknown as ReturnType<typeof startDshHost>)
    const runner = createDshReadingRunner({
      clock, processClock: clock, dataDir: h.options.dataDir,
      dshRoot: 'unused', dshBridge: 'unused', deskRoot: join(h.options.dataDir, 'desk'), guardedRoots: [],
      persona: () => 'test',
      providerForRoute: () => ({ base_url: 'https://reading.example.test', api_key: 'fixture', model: 'fixture' }),
    })
    const bindSession = vi.fn()
    const running = runner({
      owner: binding.owner, workId: 'work-1', route: 'follow-main', bucket: 'work',
      bookTitle: 'Fixture', stepIndex: 1, turnId: 'turn-1', revision: 'rev-1', signal: controller.signal,
      chunk: { grantId: 'fixture', material: binding.material, range: { start: 0, end: h.text.length }, text: h.text, sha256: sha256(h.text) },
      bindSession, admitStep: vi.fn(),
    })
    const settled = expect(running).rejects.toThrow('Host open failed')
    expect(open).toHaveBeenCalledTimes(1)
    if (reason === 'abort') controller.abort()
    else vi.mocked(startDshHost).mock.calls.at(-1)![0].onEvent({ t: 'host-unavailable' })
    // Leave open pending through Node's unhandled-rejection check.
    await new Promise<void>(resolve => setImmediate(resolve))
    rejectOpen(new Error('Host open failed'))
    await settled
    expect(close).toHaveBeenCalledTimes(1)
    expect(bindSession).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
    await h.service.close()
  })

  it('guards all world data and history directories under each private root', () => {
    const dataRoot = makeTempDir('lca-world-private-')
    const dataDir = join(dataRoot, 'profile')
    const guardedRoots = privateRoots(dataRoot, dataDir)
    const worldDirectories = [
      'world-reading', 'world-reading-history', 'world-scenes', 'world-scenes-history',
      'content-packs', 'content-pack-history',
    ]
    expect(guardedRoots).toEqual(expect.arrayContaining(
      [dataRoot, dataDir].flatMap(root => worldDirectories.map(name => join(root, name))),
    ))
  })

  it('wires autonomous reading to its own desk availability check while life work checks reading activity', () => {
    const main = readFileSync(new URL('../../src/main/index.ts', import.meta.url), 'utf8')
    expect(main).toMatch(/\(caller === 'worldReading' \|\| !worldReading\?\.busy\(\)\)/)
    expect(main).toMatch(/availableForBackground: \(\) => deskWorkAvailable\('worldReading'\) && !herBusy\(\) && !lifeWork\?\.active\(\)/)
    expect(main).toMatch(/createLifeWork\([\s\S]*?available: deskWorkAvailable,/)
  })

  it('verifies local UTF-8 text files and rejects guarded roots, hardlinks, binaries, invalid UTF-8 and oversized inputs', () => {
    const dir = makeTempDir('lca-reading-src-')
    const guarded = join(dir, 'guarded-secrets')
    mkdirSync(guarded, { recursive: true })
    const validMd = join(dir, 'notes.md')
    writeFileSync(validMd, '# 序章\n清晨的阳光落在书页上 📖。\n', 'utf8')
    const verified = readVerifiedLocalText(validMd, [guarded])
    expect(verified.mediaType).toBe('text/markdown')
    expect(verified.text).toContain('📖')
    expect(verified.totalChars).toBe(verified.text.length)

    const insideGuarded = join(guarded, 'secret.txt')
    writeFileSync(insideGuarded, 'PRIVATE', 'utf8')
    expect(() => readVerifiedLocalText(insideGuarded, [guarded])).toThrow(/permission-denied/)

    const pdfPath = join(dir, 'book.pdf')
    writeFileSync(pdfPath, '%PDF-1.7', 'utf8')
    expect(() => readVerifiedLocalText(pdfPath, [guarded])).toThrow(/unsupported-file/)

    const nulPath = join(dir, 'nul.txt')
    writeFileSync(nulPath, Buffer.from('abc\0def', 'utf8'))
    expect(() => readVerifiedLocalText(nulPath, [guarded])).toThrow(/unsupported-file/)

    const badUtf8 = join(dir, 'bad-utf8.txt')
    writeFileSync(badUtf8, Buffer.from([0xff, 0xfe, 0xfd]))
    expect(() => readVerifiedLocalText(badUtf8, [guarded])).toThrow(/unsupported-file/)

    const hardlinkPath = join(dir, 'hardlink.md')
    try {
      linkSync(validMd, hardlinkPath)
      expect(() => readVerifiedLocalText(hardlinkPath, [guarded])).toThrow(/file-unreadable/)
    } catch {
      /* Skip hardlink check only on filesystems disallowing linkSync */
    }

    const hugeChars = join(dir, 'huge.txt')
    writeFileSync(hugeChars, 'a'.repeat(READING_MAX_CHARS + 1), 'utf8')
    expect(() => readVerifiedLocalText(hugeChars, [guarded])).toThrow(/file-too-large/)
  })

  it('reads a matching file handle and rejects a handle with a different inode', () => {
    const path = join(makeTempDir('lca-reading-identity-'), 'notes.txt')
    writeFileSync(path, 'verified text', 'utf8')
    expect(readVerifiedLocalText(path, []).text).toBe('verified text')

    const opened = lstatSync(path, { bigint: true })
    opened.ino += 1n
    vi.mocked(fstatSync).mockReturnValueOnce(opened)
    expect(() => readVerifiedLocalText(path, [])).toThrow(/file-unreadable/)
  })

  it('enforces surrogate-safe UTF-16 and 12 KB UTF-8 chunk boundaries across fragmented ranges', () => {
    const emojiText = '甲📖乙丙'
    expect(() => assertCodePointRangeBoundaries(emojiText, [{ start: 0, end: 2 }])).toThrow()
    expect(() => assertCodePointRangeBoundaries(emojiText, [{ start: 2, end: 4 }])).toThrow()
    expect(() => assertCodePointRangeBoundaries(emojiText, [{ start: 1, end: 3 }])).not.toThrow()

    const cjkText = '读'.repeat(5_000)
    const textSha = sha256(Buffer.from(cjkText, 'utf8'))
    const owner = { userId: 'u', characterId: 'c', profileId: 'p', dataRootId: 'r' }
    const material: ReadingMaterial = readingMaterialSchema.parse({
      schemaVersion: 1,
      id: 'mat-1',
      revision: 1,
      textSha256: textSha,
      owner,
      title: '测试长文',
      source: {
        kind: 'local-text',
        fileId: 'file-1',
        sha256: textSha,
        byteLength: Buffer.byteLength(cjkText, 'utf8'),
        mediaType: 'text/plain',
        totalChars: cjkText.length,
        coverage: 'complete-work',
        selectionReceiptId: 'sel-1',
      },
      permitted: {
        ranges: [{ start: 0, end: 10 }, { start: 20, end: 5_000 }],
        route: 'follow-main',
        rightsBasis: 'user-authored',
        rightsReceiptId: 'rights-1',
      },
      registeredAtMs: 1_000,
      state: 'available',
    })
    const binding: ReadingBinding = readingBindingSchema.parse({
      schemaVersion: 1,
      id: 'bind-1',
      owner,
      book: {
        worldId: 'local',
        authority: 'local-rule',
        source: { kind: 'pack', packId: 'lca.place.bookstore', packVersion: '1.2.0' },
        itemId: 'item-1',
        visitId: 'visit-1',
        eventId: 'event-1',
        placeId: 'lca.place.bookstore',
        templateId: 'lca.place.bookstore.book',
      },
      material: { id: material.id, revision: material.revision, textSha256: material.textSha256 },
      boundAtMs: 1_100,
      state: 'bound',
    })

    const first = nextReadingChunkRange(cjkText, material.permitted.ranges, [], binding, material)
    expect(first).toEqual({ start: 0, end: 10 })

    const second = nextReadingChunkRange(cjkText, [{ start: 0, end: 5_000 }], [], binding, {
      ...material,
      permitted: { ...material.permitted, ranges: [{ start: 0, end: 5_000 }] },
    })
    // 4,000 three-byte CJK chars = exactly 12,000 UTF-8 bytes (READING_MAX_CHUNK_BYTES)
    expect(second).toEqual({ start: 0, end: 4_000 })
  })

  it('migrates only the selected reading entries, private file references and verified notes', async () => {
    const root = makeTempDir('lca-mixed-reading-'), external = makeTempDir('lca-reading-source-')
    const facts = makeAcquiredBookFacts(), clock = createManualClock(10_000)
    const service = (dataDir: string, characterId: string) => createWorldReading({
      dataDir, clock, world: builtinBookstoreRegistry(), desk: createDesk(join(dataDir, 'desk')), guardedRoots: [root],
      owner: () => ({ userId: 'user', characterId, dataRootId: 'root' }), route: () => 'follow-main', routeReady: () => true,
      revision: () => 'initial', admitBudget: () => null, blocked: () => false, availableForBackground: () => true,
      facts: () => facts, chooseFile: async () => join(external, characterId + '.md'), openNote: () => {}, changed: () => {},
      runner: async input => {
        input.bindSession('s')
        if (!input.admitStep('s', 1)) throw new Error('unexpected denial')
        return { sessionId: 's', inputAtMs: clock.nowMs(), completedAtMs: clock.nowMs(), successfulInputReceiptId: 'receipt',
          inputSha256: sha256(input.chunk.text), noteMarkdown: 'Note for ' + characterId }
      },
    })
    const legacy = join(root, 'world-reading')
    mkdirSync(join(legacy, 'notes'), { recursive: true })
    const seeds = []
    for (const characterId of ['first', 'second']) {
      const dataDir = makeTempDir('lca-reading-seed-')
      writeFileSync(join(external, characterId + '.md'), 'Source for ' + characterId)
      const path = join(dataDir, worldReadingRuntimePath({ userId: 'user', characterId }))
      mkdirSync(path, { recursive: true })
      writeFileSync(join(path, 'ledger.json'), JSON.stringify({ version: 1, profileId: 'shared-profile', entries: [] }))
      const s = service(dataDir, characterId)
      expect(s.dispatch(cmd({ type: 'world.reading.bind', itemId: facts.items[0].id, coverage: 'complete-work', rightsBasis: 'user-authored' }))).toBeUndefined()
      await s.idle()
      expect(s.dispatch(cmd({ type: 'world.reading.read', bindingId: s.view()[0].bindingId }))).toBeUndefined()
      await s.idle()
      await s.close()
      const ledger = JSON.parse(readFileSync(join(path, 'ledger.json'), 'utf8'))
      const sources = JSON.parse(readFileSync(join(path, 'private-sources.json'), 'utf8'))
      const notes = readdirSync(join(path, 'notes'))
      expect(notes).toHaveLength(1)
      copyFileSync(join(path, 'notes', notes[0]), join(legacy, 'notes', notes[0]))
      seeds.push({ ledger, sources, notes, characterId })
    }
    const ledgerText = JSON.stringify({ ...seeds[0].ledger, entries: seeds.flatMap(seed => seed.ledger.entries) })
    const sourceText = JSON.stringify({ version: 1, files: Object.assign({}, ...seeds.map(seed => seed.sources.files)) })
    writeFileSync(join(legacy, 'ledger.json'), ledgerText)
    writeFileSync(join(legacy, 'private-sources.json'), sourceText)
    for (const { ledger, sources, notes, characterId } of seeds) {
      const s = service(root, characterId)
      expect(s.view()[0]).toMatchObject({ state: 'ready', bindingId: ledger.entries[0].binding.id })
      const path = join(root, worldReadingRuntimePath({ userId: 'user', characterId }))
      expect(JSON.parse(readFileSync(join(path, 'ledger.json'), 'utf8')).entries).toEqual(ledger.entries)
      expect(JSON.parse(readFileSync(join(path, 'private-sources.json'), 'utf8'))).toEqual(sources)
      expect(readdirSync(join(path, 'notes'))).toEqual(notes)
      expect(readFileSync(join(path, 'notes', notes[0]))).toEqual(readFileSync(join(legacy, 'notes', notes[0])))
      await s.close()
    }
    expect(readFileSync(join(legacy, 'ledger.json'), 'utf8')).toBe(ledgerText)
    expect(readFileSync(join(legacy, 'private-sources.json'), 'utf8')).toBe(sourceText)
  })

  it('distinguishes excerpt vs complete-work coverage, checks provenance, detects source edits, isolates privacy routes and retires grants', async () => {
    const root = makeTempDir('lca-reading-svc-')
    const externalDir = makeTempDir('lca-reading-books-')
    const bookFile = join(externalDir, 'essay.md')
    const fullText = '春夜读记：' + '文字'.repeat(2_200) // 4,405 chars (> 1 chunk of 3-byte UTF-8)
    writeFileSync(bookFile, fullText, 'utf8')

    const clock = createManualClock(10_000)
    const desk = createDesk(join(root, 'desk'))
    let world = builtinBookstoreRegistry()
    let facts = makeAcquiredBookFacts('1.2.0', 'bookmark')
    let route: 'follow-main' | 'isolated' = 'follow-main'
    let isolatedReady = false
    let selectedFile: string | null = bookFile
    const openedNotes: { view: DeliveryView; text: string }[] = []
    const observedRoutes: string[] = []
    const readingBusyAtBackgroundChecks: boolean[] = []
    let pauseNext = false

    const runner: ReadingStepRunner = async (input) => {
      // DSH reaches autonomous admission after the service marks the run active.
      if (input.bucket === 'autonomous') await Promise.resolve()
      observedRoutes.push(input.route)
      const sessionId = 'dsh-session-' + randomUUID()
      input.bindSession(sessionId)
      if (!input.admitStep(sessionId, 1)) throw new Error('ADMIT_DENIED')
      if (pauseNext) {
        pauseNext = false
        await new Promise<void>((resolve) => {
          input.signal.addEventListener('abort', () => resolve(), { once: true })
          if (input.signal.aborted) resolve()
        })
      }
      if (input.signal.aborted) throw new Error('ABORTED')
      const inputAtMs = clock.nowMs()
      clock.advanceBy(50)
      return {
        sessionId,
        inputAtMs,
        completedAtMs: clock.nowMs(),
        successfulInputReceiptId: 'dsh-in-' + randomUUID(),
        inputSha256: sha256(Buffer.from(input.chunk.text, 'utf8')),
        noteMarkdown: `读完了第 ${input.stepIndex} 段，记下一点安静的感想。`,
      }
    }

    const makeService = () => createWorldReading({
      dataDir: root,
      clock,
      world,
      desk,
      guardedRoots: [root],
      owner: () => ({ userId: 'u1', characterId: 'taozi', dataRootId: 'root1' }),
      route: () => route,
      routeReady: (r) => r === 'follow-main' ? true : isolatedReady,
      revision: () => 'rev-1',
      admitBudget: (): PublicErrorCode | null => null,
      blocked: () => false,
      availableForBackground: () => {
        readingBusyAtBackgroundChecks.push(service.busy())
        return true
      },
      facts: () => facts,
      chooseFile: async () => selectedFile,
      openNote: (view, text) => { openedNotes.push({ view, text }) },
      runner,
      changed: () => {},
    })

    let service = makeService()
    // 1. Bookmark has no reading capability
    expect(service.view()).toEqual([])
    expect(service.dispatch(cmd({
      type: 'world.reading.bind',
      itemId: facts.items[0].id,
      coverage: 'complete-work',
      rightsBasis: 'user-authored',
    }))).toBe('invalid-command')

    // 2. Book from mismatched historical pack version (1.1.0 vs active 1.2.0) is refused
    facts = makeAcquiredBookFacts('1.1.0', 'book')
    expect(service.view()).toEqual([])
    expect(service.dispatch(cmd({
      type: 'world.reading.bind',
      itemId: facts.items[0].id,
      coverage: 'complete-work',
      rightsBasis: 'user-authored',
    }))).toBe('invalid-command')

    // 3. Valid acquired v1.2.0 book starts in needs-material while same-pack bookmark stays excluded
    const bookmarkFacts = makeAcquiredBookFacts('1.2.0', 'bookmark')
    const bookFacts = makeAcquiredBookFacts('1.2.0', 'book')
    facts = {
      outings: [...bookmarkFacts.outings, ...bookFacts.outings],
      items: [...bookmarkFacts.items, ...bookFacts.items],
    }
    const itemId = bookFacts.items[0].id
    expect(service.view()).toHaveLength(1)
    expect(service.view()[0]).toMatchObject({
      itemId,
      state: 'needs-material',
      progress: { state: 'unread', completedChars: 0, permittedChars: 0, completeWorkCoverage: false },
    })

    // 4. Bind as excerpt ([0, 120]) -> read -> permitted-range-complete with completeWorkCoverage === false
    expect(service.dispatch(cmd({
      type: 'world.reading.bind',
      itemId,
      coverage: 'excerpt',
      rightsBasis: 'licensed',
      ranges: [{ start: 0, end: 120 }],
    }))).toBeUndefined()
    await service.idle()
    const excerptBindingId = service.view()[0].bindingId
    expect(service.view()[0]).toMatchObject({
      state: 'ready',
      progress: { state: 'unread', completedChars: 0, permittedChars: 120, completeWorkCoverage: false },
    })
    expect(service.dispatch(cmd({ type: 'world.reading.read', bindingId: excerptBindingId }))).toBeUndefined()
    await service.idle()
    expect(service.view()[0]).toMatchObject({
      state: 'ready',
      progress: { state: 'permitted-range-complete', completedChars: 120, permittedChars: 120, completeWorkCoverage: false },
    })
    expect(service.dispatch(cmd({ type: 'world.reading.open', bindingId: excerptBindingId }))).toBeUndefined()
    expect(openedNotes).toHaveLength(1)
    expect(openedNotes[0].text).toContain('读完了第 1 段')
    expect(openedNotes[0].text).not.toContain(bookFile)

    // 5. Revoke excerpt -> state becomes revoked, note remains openable, reading is refused
    expect(service.dispatch(cmd({ type: 'world.reading.revoke', bindingId: excerptBindingId }))).toBeUndefined()
    expect(service.view()[0].state).toBe('revoked')
    expect(service.dispatch(cmd({ type: 'world.reading.read', bindingId: excerptBindingId }))).toBe('unavailable')
    expect(service.dispatch(cmd({ type: 'world.reading.open', bindingId: excerptBindingId }))).toBeUndefined()
    expect(openedNotes).toHaveLength(2)

    // 6. Bind as complete-work -> takes 2 steps to reach completeWorkCoverage === true
    expect(service.dispatch(cmd({
      type: 'world.reading.bind',
      itemId,
      coverage: 'complete-work',
      rightsBasis: 'user-authored',
    }))).toBeUndefined()
    await service.idle()
    const fullBindingId = service.view()[0].bindingId
    expect(service.dispatch(cmd({ type: 'world.reading.read', bindingId: fullBindingId }))).toBeUndefined()
    await service.idle()
    expect(service.view()[0].progress).toEqual({
      state: 'partial',
      completedChars: 4_000,
      permittedChars: fullText.length,
      completeWorkCoverage: false,
    })

    // Upgrade active registry to 1.3.0: existing 1.2.0 binding keeps its snapshotted provenance and completes step 2!
    const upgradedPacks = builtinWorldPacks().map((pack) => {
      if (pack.directoryId !== 'lca.place.bookstore') return pack
      const manifest = JSON.parse(pack.files['manifest.json'] as string) as Record<string, unknown>
      const scene = JSON.parse(pack.files['scene.json'] as string) as { location: Record<string, unknown> } & Record<string, unknown>
      const animations = typeof pack.files['animations.json'] === 'string'
        ? JSON.parse(pack.files['animations.json']) as { location: Record<string, unknown> } & Record<string, unknown>
        : null
      return {
        ...pack,
        files: {
          ...pack.files,
          'manifest.json': JSON.stringify({ ...manifest, version: '1.3.0' }),
          'scene.json': JSON.stringify({ ...scene, location: { ...scene.location, packVersion: '1.3.0' } }),
          ...(animations
            ? { 'animations.json': JSON.stringify({ ...animations, location: { ...animations.location, packVersion: '1.3.0' } }) }
            : {}),
        },
      }
    })
    world = createWorldRegistry(upgradedPacks, { mode: 'strict' })
    await service.close()
    service = makeService()
    expect(service.view()[0].state).toBe('ready')
    clock.advanceBy(24 * 3600_000)
    expect(service.view()[0].bindingId).toBe(fullBindingId)
    expect(service.ensureDailyRead(calendarDay(clock, clock.nowMs()))).toBe(true)
    await service.idle()
    expect(readingBusyAtBackgroundChecks).toEqual([false, true])
    expect(service.view()[0].progress).toEqual({
      state: 'permitted-range-complete',
      completedChars: fullText.length,
      permittedChars: fullText.length,
      completeWorkCoverage: true,
    })

    // 7. Reset registry to 1.2.0, test in-flight grant retirement via retireConversation()
    world = builtinBookstoreRegistry()
    await service.close()
    service = makeService()
    expect(service.dispatch(cmd({ type: 'world.reading.revoke', bindingId: fullBindingId }))).toBeUndefined()
    expect(service.dispatch(cmd({
      type: 'world.reading.bind',
      itemId,
      coverage: 'complete-work',
      rightsBasis: 'public-domain',
    }))).toBeUndefined()
    await service.idle()
    const interruptBindingId = service.view()[0].bindingId
    pauseNext = true
    expect(service.dispatch(cmd({ type: 'world.reading.read', bindingId: interruptBindingId }))).toBeUndefined()
    expect(service.activeGrantCount()).toBe(1)
    service.retireConversation()
    expect(service.activeGrantCount()).toBe(0)
    await service.idle()
    expect(service.view()[0].progress.completedChars).toBe(0)

    // 8. Local file edit invalidates binding -> unavailable in view, file-unreadable on step
    writeFileSync(bookFile, fullText + '\n新增一行', 'utf8')
    expect(service.view()[0].state).toBe('unavailable')
    expect(service.dispatch(cmd({ type: 'world.reading.read', bindingId: interruptBindingId }))).toBe('file-unreadable')

    // 9. Restore file, then switch route to isolated -> existing follow-main binding becomes needs-authorization
    writeFileSync(bookFile, fullText, 'utf8')
    expect(service.view()[0].state).toBe('ready')
    route = 'isolated'
    isolatedReady = false
    expect(service.view()[0].state).toBe('needs-authorization')
    expect(service.dispatch(cmd({ type: 'world.reading.read', bindingId: interruptBindingId }))).toBe('permission-denied')

    // 10. Re-bind under isolated while privacy model is unconfigured -> unavailable / privacy-unavailable (zero fallback to main)
    expect(service.dispatch(cmd({
      type: 'world.reading.bind',
      itemId,
      coverage: 'excerpt',
      rightsBasis: 'user-authored',
      ranges: [{ start: 0, end: 80 }],
    }))).toBeUndefined()
    await service.idle()
    const isolatedBindingId = service.view()[0].bindingId
    expect(service.view()[0].state).toBe('unavailable')
    expect(service.dispatch(cmd({ type: 'world.reading.read', bindingId: isolatedBindingId }))).toBe('privacy-unavailable')

    // Enable privacy provider -> ready and executes on isolated route
    isolatedReady = true
    expect(service.view()[0].state).toBe('ready')
    observedRoutes.length = 0
    expect(service.dispatch(cmd({ type: 'world.reading.read', bindingId: isolatedBindingId }))).toBeUndefined()
    await service.idle()
    expect(observedRoutes).toEqual(['isolated'])
    expect(service.view()[0].progress.completedChars).toBe(80)

    selectedFile = null
    await service.close()
  })

  it('exports and restores reading history in .lca-save without leaking local paths, prose or live grants', async () => {
    const root = makeTempDir('lca-reading-backup-')
    const externalDir = makeTempDir('lca-reading-backup-src-')
    const secretBookPath = join(externalDir, 'SECRET_PATH_CANARY_BOOK.md')
    const secretProse = 'PRIVATE_BOOK_PROSE_CANARY_998877665544'
    writeFileSync(secretBookPath, secretProse, 'utf8')

    const clock = createManualClock(0)
    clock.advanceBy(clock.parse('2026-11-12T15:00:00+08:00'))
    const owner = { userId: 'local-user', characterId: 'default-character' }
    const store = openSessionStore(root, owner, clock)
    const memory = openMemoryRepository(root, store)
    const evidence = openEvidenceVault(root, owner)
    const documents = openDocumentVault(root, owner)
    const desk = createDesk(join(root, 'desk'))
    const world = builtinBookstoreRegistry()
    const facts = makeAcquiredBookFacts('1.2.0', 'book')

    const reading = createWorldReading({
      dataDir: root,
      clock,
      world,
      desk,
      guardedRoots: [root],
      owner: () => ({ ...owner, dataRootId: 'root-backup' }),
      route: () => 'follow-main',
      routeReady: () => true,
      revision: () => 'rev-save',
      admitBudget: () => null,
      blocked: () => false,
      availableForBackground: () => true,
      facts: () => facts,
      chooseFile: async () => secretBookPath,
      openNote: () => {},
      runner: async (input) => {
        const sessionId = 'dsh-save-1'
        input.bindSession(sessionId)
        if (!input.admitStep(sessionId, 1)) throw new Error('ADMIT_FAILED')
        const inputAtMs = clock.nowMs()
        clock.advanceBy(100)
        return {
          sessionId,
          inputAtMs,
          completedAtMs: clock.nowMs(),
          successfulInputReceiptId: 'in-save-1',
          inputSha256: sha256(Buffer.from(input.chunk.text, 'utf8')),
          noteMarkdown: '这是可以进入私人存档的随笔摘要。',
        }
      },
      changed: () => {},
    })

    let savedBindingId: string
    let staged: Awaited<ReturnType<typeof stagePrivateSave>> | undefined
    let safetyArchiveId: string
    try {
      expect(reading.dispatch(cmd({
        type: 'world.reading.bind',
        itemId: facts.items[0].id,
        coverage: 'complete-work',
        rightsBasis: 'user-authored',
      }))).toBeUndefined()
      await reading.idle()
      savedBindingId = reading.view()[0].bindingId
      expect(reading.dispatch(cmd({ type: 'world.reading.read', bindingId: savedBindingId }))).toBeUndefined()
      await reading.idle()
      expect(reading.view()[0].progress).toEqual({
        state: 'permitted-range-complete',
        completedChars: secretProse.length,
        permittedChars: secretProse.length,
        completeWorkCoverage: true,
      })

      const saved = await exportPrivateSave({
        root,
        store,
        clock,
        source: 'fake',
        fileFilteringEnabled: false,
        readingHistory: () => exportWorldReadingHistory(root, owner, reading.archiveEntries()),
      })
      const validated = await validatePrivateSave(saved.bytes, owner, 'fake')
      for (const [archivePath, fileBytes] of validated.files) {
        const text = fileBytes.toString('utf8')
        expect(archivePath).not.toContain('SECRET_PATH_CANARY')
        expect(text).not.toContain('SECRET_PATH_CANARY')
        expect(text).not.toContain(secretProse)
      }

      staged = await stagePrivateSave(root, saved.bytes, owner, 'fake')
      // Keep a pre-migration copy in the same profile. A successful rewind must not seed it again on restart.
      for (const name of ['ledger.json', 'private-sources.json']) {
        copyFileSync(join(root, worldReadingRuntimePath(owner), name), join(root, 'world-reading', name))
      }
      writeFileSync(join(root, worldReadingRuntimePath(owner), 'post-save-canary.txt'), 'POST_SAVE_LIVE_STATE', 'utf8')
      const safety = await exportPrivateSave({ root, store, clock, source: 'fake', fileFilteringEnabled: false })
      safetyArchiveId = safety.manifest.archiveId
    } finally {
      await reading.close()
      memory.close()
      evidence.close()
      documents.close()
      store.close()
    }

    queueRestore(root, staged!.restoreId, safetyArchiveId)
    clock.advanceBy(3_600_000)
    const receipt = await applyPendingRestore(root, owner, 'fake', clock)
    expect(receipt?.status).toBe('restored')
    expect(existsSync(join(root, worldReadingRuntimePath(owner), 'post-save-canary.txt'))).toBe(false)

    const openedAfterRestore: string[] = []
    const restoredDesk = createDesk(join(root, 'restored-desk'))
    const restoredReading = createWorldReading({
      dataDir: root,
      clock,
      world,
      desk: restoredDesk,
      guardedRoots: [root],
      owner: () => ({ ...owner, dataRootId: 'root-after-restore' }),
      route: () => 'follow-main',
      routeReady: () => true,
      revision: () => 'rev-restored',
      admitBudget: () => null,
      blocked: () => false,
      availableForBackground: () => true,
      facts: () => facts,
      chooseFile: async () => null,
      openNote: (_view, text) => { openedAfterRestore.push(text) },
      runner: async () => { throw new Error('MUST_NOT_RUN_ON_RESTORED_ARCHIVE_ENTRY') },
      changed: () => {},
    })
    expect(JSON.parse(readFileSync(join(root, worldReadingRuntimePath(owner), 'ledger.json'), 'utf8')).entries).toEqual([])
    expect(JSON.parse(readFileSync(join(root, 'world-reading', 'ledger.json'), 'utf8')).entries).toHaveLength(1)
    restoredReading.rebuild()
    const restoredView = restoredReading.view()
    expect(restoredView).toHaveLength(1)
    expect(restoredView[0]).toMatchObject({
      bindingId: savedBindingId,
      state: 'unavailable',
      progress: {
        state: 'permitted-range-complete',
        completedChars: secretProse.length,
        permittedChars: secretProse.length,
        completeWorkCoverage: true,
      },
    })
    expect(restoredReading.dispatch(cmd({ type: 'world.reading.read', bindingId: savedBindingId }))).toBe('unavailable')
    expect(restoredReading.dispatch(cmd({ type: 'world.reading.open', bindingId: savedBindingId }))).toBeUndefined()
    expect(openedAfterRestore).toHaveLength(1)
    expect(openedAfterRestore[0]).toContain('这是可以进入私人存档的随笔摘要。')
    await restoredReading.close()
  })

  it('removes ephemeral DSH run trees without recursing into directory junctions', () => {
    const sharedBridgeTarget = makeTempDir('lca-bridge-target-')
    const sentinel = join(sharedBridgeTarget, 'index.js')
    writeFileSync(sentinel, 'export const alive = true\n', 'utf8')

    const runDir = makeTempDir('lca-reading-run-')
    const profileNodeModules = join(runDir, 'dsh-home', 'profiles', 'lca', 'node_modules', '@lca')
    mkdirSync(profileNodeModules, { recursive: true })
    writeFileSync(join(runDir, 'dsh-home', 'session.jsonl'), '{"ephemeral":true}\n', 'utf8')
    symlinkSync(sharedBridgeTarget, join(profileNodeModules, 'dsh-bridge'), 'junction')

    removeRunTreeWithoutFollowingLinks(runDir)

    expect(existsSync(runDir)).toBe(false)
    expect(existsSync(sentinel)).toBe(true)
    expect(readFileSync(sentinel, 'utf8')).toBe('export const alive = true\n')
  })
})
