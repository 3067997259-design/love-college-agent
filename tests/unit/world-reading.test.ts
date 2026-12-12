import { describe, expect, it } from 'vitest'
import { bookReadingViewSchema, readingBindingSchema, readingChunkSchema, readingGrantSchema, readingMaterialSchema, readingProgressReceiptSchema, summarizeReadingProgress, validateReadingAccess, validateReadingBinding, validateReadingChunk, validateReadingProgress, worldReadingCommandSchema, type ReadingAccessContext, type ReadingBinding, type ReadingGrant, type ReadingMaterial, type ReadingProgressReceipt } from '../../src/shared/world-reading'
import type { SceneFactContext } from '../../src/shared/world-scene-facts'
import { worldPlaceDefinitionSchema } from '../../src/shared/world-schema'
import { materialSchema } from '../../src/main/life/work/schema'
import bookstore from '../../packs/builtin/lca.place.bookstore/place.json'

const hash = 'a'.repeat(64), otherHash = 'b'.repeat(64)
const owner = { userId: 'u', characterId: 'taozi', profileId: 'profile-one', dataRootId: 'root-one' }
const source = { kind: 'pack' as const, packId: 'lca.place.bookstore', packVersion: '1.1.0' }
const provenance = { worldId: 'local', authority: 'local-rule' as const, source }
const bookId = 'lca.place.bookstore.book', conversation = { sessionId: 'dsh-one', revision: 'rev-one', turnId: 'turn-one' }
function fixture() {
  const material: ReadingMaterial = { schemaVersion: 1, id: 'material-one', revision: 1, textSha256: hash, owner: { ...owner }, title: 'Local fixture',
    source: { kind: 'local-text', fileId: 'file-one', sha256: hash, byteLength: 100, mediaType: 'text/plain', totalChars: 100, coverage: 'complete-work', selectionReceiptId: 'selection-one' },
    permitted: { ranges: [{ start: 0, end: 100 }], route: 'follow-main', rightsBasis: 'user-authored', rightsReceiptId: 'rights-one' }, registeredAtMs: 1900, state: 'available' }
  const binding: ReadingBinding = { schemaVersion: 1, id: 'binding-one', owner: { ...owner },
    book: { ...provenance, itemId: 'item-one', visitId: 'visit-one', eventId: 'event-one', placeId: 'lca.place.bookstore', templateId: bookId },
    material: { id: material.id, revision: material.revision, textSha256: material.textSha256 }, boundAtMs: 2000, state: 'bound' }
  const grant: ReadingGrant = { schemaVersion: 1, id: 'grant-one', owner: { ...owner }, bindingId: binding.id, material: { ...binding.material }, activationId: 'activation-one',
    conversation: { ...conversation }, route: 'follow-main', range: { start: 0, end: 50 }, issuedAtMs: 2100, expiresAtMs: 3000 }
  const facts: SceneFactContext = { nowMs: 2200, place: { ...provenance, id: 'lca.place.bookstore', name: { zh: '夹具书店' }, note: { zh: '合成范围' }, walk: true,
    souvenirs: [{ id: bookId, name: { zh: '薄旧书' }, sketch: 'leaf', reading: 'bind-local-text' }], content: { schemaVersion: 1, details: [],
      events: [{ id: 'lca.place.bookstore.event.5', text: { zh: '带回一本书' }, weight: 1, cooldownVisits: 0, detailIds: [], dayparts: [], souvenirId: bookId }],
      souvenirs: [{ id: bookId, name: { zh: '薄旧书' }, appearances: [{ zh: '浅紫封面' }] }] } },
    outing: { ...provenance, id: 'visit-one', place: 'lca.place.bookstore', startsAtMs: 1000, returnsAtMs: 1800, acquiredAtMs: 1500, item: bookId,
      status: 'returned', settledAtMs: 1800, offline: false, visit: { schemaVersion: 1, decisionId: null, departedAtMs: 1000,
        selection: { ruleVersion: '1.0.0', seed: hash, visitIndex: 1, daypart: 'day', recent: [], detailCooldownFallback: false, eventCooldownFallback: false },
        plannedEvent: null, details: [], events: [{ id: 'event-one', templateId: 'lca.place.bookstore.event.5', atMs: 1500, text: '带回一本书', detailFactIds: [] }] } },
    items: [{ ...provenance, id: 'item-one', outingId: 'visit-one', dayKey: '2026-11-10', place: 'lca.place.bookstore', kind: bookId, acquiredAtMs: 1500, display: 'desk',
      instance: { schemaVersion: 1, visitId: 'visit-one', eventId: 'event-one', templateId: bookId, name: '薄旧书', appearance: '浅紫封面', origin: '合成夹具' } }] }
  const access: ReadingAccessContext = { owner: { ...owner }, binding, material, activeGrant: structuredClone(grant), activationId: grant.activationId,
    conversation: { ...conversation }, nowMs: 2200, route: 'follow-main', source: { available: true, fileId: 'file-one', sha256: hash, textSha256: hash, totalChars: 100 } }
  const receipt: ReadingProgressReceipt = { schemaVersion: 1, id: 'receipt-one', owner: { ...owner }, bindingId: binding.id, material: { ...binding.material }, grantId: grant.id,
    workId: 'work-one', conversation: { ...conversation }, range: { ...grant.range }, inputAtMs: 2200, completedAtMs: 2300,
    successfulInputReceiptId: 'input-one', chunkSha256: hash, inputSha256: hash, outputReceiptId: 'output-one', outputSha256: otherHash }
  return { material, binding, grant, facts, access, receipt }
}

describe('WB12-I1 real reading material contracts', () => {
  it('enables bind-local-text only on bookstore book while keeping legacy fake materials untouched', () => {
    expect(worldPlaceDefinitionSchema.parse(bookstore)).toEqual(bookstore)
    expect(bookstore.souvenirs.find(s => s.id === 'lca.place.bookstore.book')?.reading).toBe('bind-local-text')
    expect(bookstore.souvenirs.filter(s => s.id !== 'lca.place.bookstore.book').every(s => !('reading' in s))).toBe(true)
    const legacy = { id: hash, path: `合成材料/${hash}.md`, text: 'local synthetic material', sha256: hash, source: 'fake' }
    expect(materialSchema.parse(legacy)).toEqual(legacy)
    expect(materialSchema.safeParse({ ...legacy, source: 'real' }).success).toBe(false)
    expect(worldPlaceDefinitionSchema.safeParse(fixture().facts.place).success).toBe(false) // provenance is not content
    const place = Object.fromEntries(Object.entries(fixture().facts.place).filter(([key]) => !['worldId', 'authority', 'source'].includes(key)))
    expect(worldPlaceDefinitionSchema.safeParse(place).success).toBe(true)
  })
  it('requires actual local text identity, explicit rights and bounded ordered ranges; rejects original prose or paths', () => {
    const { material } = fixture()
    expect(readingMaterialSchema.parse(material)).toEqual(material)
    for (const bad of [ { title: 'Fictional cover' }, { ...material, text: 'PRIVATE' }, { ...material, path: 'C:/private.txt' },
      { ...material, source: { ...material.source, kind: 'cover' } }, { ...material, permitted: { ...material.permitted, rightsReceiptId: '' } },
      { ...material, permitted: { ...material.permitted, ranges: [{ start: 0, end: 101 }] } },
      { ...material, permitted: { ...material.permitted, ranges: [{ start: 0, end: 30 }, { start: 20, end: 70 }] } },
      { ...material, source: { ...material.source, fileId: 'C:/private.txt' } } ]) expect(readingMaterialSchema.safeParse(bad).success).toBe(false)
  })
  it('binds an acquired book to exact historical visit, event, material version and owner', () => {
    const f = fixture(), before = JSON.stringify(f)
    expect(validateReadingBinding(f.binding, f.material, owner, f.facts)).toEqual(f.binding)
    expect(JSON.stringify(f)).toBe(before)
    for (const change of [
      (x: ReturnType<typeof fixture>) => { x.facts.items = [] },
      (x: ReturnType<typeof fixture>) => { x.facts.outing.visit!.events = [] },
      (x: ReturnType<typeof fixture>) => { delete x.facts.items[0].instance },
      (x: ReturnType<typeof fixture>) => { x.facts.items[0].acquiredAtMs = 2500 },
      (x: ReturnType<typeof fixture>) => { x.binding.book.visitId = 'same-place-other-visit' },
      (x: ReturnType<typeof fixture>) => { x.binding.book.source = { ...source, packVersion: '9.0.0' } },
      (x: ReturnType<typeof fixture>) => { delete x.facts.place.souvenirs[0].reading },
      (x: ReturnType<typeof fixture>) => { x.material.revision++ },
      (x: ReturnType<typeof fixture>) => { x.material.state = 'revoked' },
      (x: ReturnType<typeof fixture>) => { x.binding.owner.userId = 'someone-else' },
    ]) { const x = fixture(); change(x); expect(() => validateReadingBinding(x.binding, x.material, owner, x.facts)).toThrow() }
  })
  it('checks all owner dimensions, current DSH turn and activation; saved approvals never restart a step', () => {
    const f = fixture(); expect(validateReadingAccess(f.grant, f.access)).toEqual(f.grant)
    for (const dimension of ['userId', 'characterId', 'profileId', 'dataRootId'] as const) {
      const x = fixture(); x.access.owner[dimension] = 'other'; expect(() => validateReadingAccess(x.grant, x.access)).toThrow('SCOPE')
    }
    for (const change of [
      (x: ReturnType<typeof fixture>) => { x.access.activeGrant = null },
      (x: ReturnType<typeof fixture>) => { x.access.activationId = 'after-restart-or-restore' },
      (x: ReturnType<typeof fixture>) => { x.access.conversation.revision = 'after-recontinue' },
      (x: ReturnType<typeof fixture>) => { x.access.conversation.turnId = 'next-turn' },
      (x: ReturnType<typeof fixture>) => { x.access.activeGrant!.range.end = 75 },
      (x: ReturnType<typeof fixture>) => { x.access.nowMs = x.grant.expiresAtMs },
    ]) { const x = fixture(); change(x); expect(() => validateReadingAccess(x.grant, x.access)).toThrow() }
  })
  it('refuses changed or missing sources, revoked bindings, wider scope and changed privacy routing', () => {
    for (const change of [
      (x: ReturnType<typeof fixture>) => { x.access.source.sha256 = otherHash },
      (x: ReturnType<typeof fixture>) => { x.access.source.textSha256 = otherHash },
      (x: ReturnType<typeof fixture>) => { x.access.source.available = false },
      (x: ReturnType<typeof fixture>) => { x.access.source.fileId = 'different-file' },
      (x: ReturnType<typeof fixture>) => { x.binding.state = 'revoked' },
      (x: ReturnType<typeof fixture>) => { x.material.revision++ },
      (x: ReturnType<typeof fixture>) => { x.material.state = 'revoked' },
      (x: ReturnType<typeof fixture>) => { x.material.permitted.ranges = [{ start: 25, end: 100 }] },
      (x: ReturnType<typeof fixture>) => { x.access.route = 'isolated' },
    ]) { const x = fixture(); change(x); expect(() => validateReadingAccess(x.grant, x.access)).toThrow() }
    const { grant } = fixture()
    expect(readingGrantSchema.safeParse({ ...grant, range: { start: 0, end: 12001 } }).success).toBe(false)
    expect(readingGrantSchema.safeParse({ ...grant, text: 'not a grant field' }).success).toBe(false)
  })
  it('requires exact DSH input and output evidence instead of self-reported progress', () => {
    const { receipt, grant } = fixture()
    expect(validateReadingProgress(receipt, grant, receipt)).toEqual(receipt)
    for (const change of [
      (r: ReadingProgressReceipt) => { r.successfulInputReceiptId = 'invented' },
      (r: ReadingProgressReceipt) => { r.outputSha256 = hash },
      (r: ReadingProgressReceipt) => { r.range.end = 100 },
      (r: ReadingProgressReceipt) => { r.material.revision++ },
      (r: ReadingProgressReceipt) => { r.inputAtMs = grant.expiresAtMs },
    ]) { const r = structuredClone(receipt); change(r); expect(() => validateReadingProgress(r, grant, receipt)).toThrow() }
    expect(readingProgressReceiptSchema.safeParse({ ...receipt, modelSaysReadFullBook: true }).success).toBe(false)
  })
  it('bounds private chunks in both UTF-16 units and UTF-8 bytes, tied to the exact live grant', () => {
    const { grant } = fixture()
    const chunk = { grantId: grant.id, material: grant.material, range: grant.range, text: '中'.repeat(50), sha256: hash }
    expect(validateReadingChunk(chunk, grant, hash)).toEqual(chunk)
    expect(() => validateReadingChunk(chunk, grant, otherHash)).toThrow('CHUNK')
    expect(() => validateReadingChunk({ ...chunk, grantId: 'retired-grant' }, grant, hash)).toThrow('CHUNK')
    expect(readingChunkSchema.safeParse({ ...chunk, range: { start: 0, end: 5000 }, text: '中'.repeat(5000) }).success).toBe(false)
    expect(readingChunkSchema.safeParse({ ...chunk, range: { start: 0, end: 49 } }).success).toBe(false)
    for (const text of ['\uD800', '\uDC00', 'a\uD800b', '\uDC00\uD800']) {
      expect(readingChunkSchema.safeParse({ ...chunk, text, range: { start: 0, end: text.length } }).success).toBe(false)
    }
    expect(readingChunkSchema.safeParse({ ...chunk, text: '书📖', range: { start: 0, end: 3 } }).success).toBe(true)
  })
  it('unions exact-version completed ranges without double-counting; excerpts never imply a whole book', () => {
    const { binding, material, receipt } = fixture()
    expect(summarizeReadingProgress(binding, material, [])).toMatchObject({ completedChars: 0, state: 'unread', completeWorkCoverage: false })
    expect(summarizeReadingProgress(binding, material, [receipt, receipt])).toMatchObject({ completedChars: 50, state: 'partial' })
    const next = { ...receipt, id: 'receipt-two', range: { start: 40, end: 100 } }
    expect(summarizeReadingProgress(binding, material, [next, receipt])).toEqual({ completedChars: 100, permittedChars: 100, state: 'permitted-range-complete', completeWorkCoverage: true })
    expect(summarizeReadingProgress(binding, { ...material, source: { ...material.source, coverage: 'excerpt' } }, [next, receipt]).completeWorkCoverage).toBe(false)
    expect(summarizeReadingProgress(binding, material, [{ ...receipt, material: { ...receipt.material, revision: 2 } }, { ...receipt, owner: { ...owner, dataRootId: 'other' } }]).completedChars).toBe(0)
    expect(() => summarizeReadingProgress(binding, material, [receipt, { ...next, id: receipt.id }])).toThrow('RECEIPT_CONFLICT')
    expect(readingBindingSchema.safeParse({ ...binding, grant: fixture().grant }).success).toBe(false)
    // Historical progress remains readable after withdrawal; it supplies no live grant.
    expect(summarizeReadingProgress({ ...binding, state: 'revoked' }, { ...material, state: 'revoked' }, [receipt]).completedChars).toBe(50)
  })
})

describe('WB12-I2 reading command and safe projection contracts', () => {
  it('accepts book-only reading commands without local paths, raw text, grants or owners', () => {
    const valid = [
      { type: 'world.reading.bind', itemId: 'item-one', coverage: 'complete-work', rightsBasis: 'user-authored' },
      { type: 'world.reading.bind', itemId: 'item-one', coverage: 'excerpt', rightsBasis: 'licensed', ranges: [{ start: 0, end: 120 }, { start: 200, end: 360 }] },
      { type: 'world.reading.revoke', bindingId: 'binding-one' },
      { type: 'world.reading.read', bindingId: 'binding-one' },
      { type: 'world.reading.open', bindingId: 'binding-one' },
    ] as const
    for (const command of valid) expect(worldReadingCommandSchema.parse(command)).toEqual(command)
    for (const bad of [
      { type: 'world.reading.bind', itemId: 'item-one', coverage: 'complete-work', rightsBasis: 'user-authored', path: 'C:/secret.txt' },
      { type: 'world.reading.bind', itemId: 'item-one', coverage: 'complete-work', rightsBasis: 'user-authored', text: 'raw book prose' },
      { type: 'world.reading.bind', itemId: 'C:/secret.txt', coverage: 'complete-work', rightsBasis: 'user-authored' },
      { type: 'world.reading.bind', itemId: 'item-one', coverage: 'excerpt', rightsBasis: 'public-domain', ranges: [{ start: 40, end: 40 }] },
      { type: 'world.reading.bind', itemId: 'item-one', coverage: 'excerpt', rightsBasis: 'public-domain', ranges: [{ start: 0, end: 50 }, { start: 50, end: 90 }] },
      { type: 'world.reading.read', bindingId: 'binding-one', grantId: 'grant-one' },
      { type: 'world.reading.open', bindingId: 'binding-one', owner },
      { type: 'world.reading.unknown', bindingId: 'binding-one' },
    ]) expect(worldReadingCommandSchema.safeParse(bad).success).toBe(false)
  })

  it('keeps BookReadingView strictly free of paths, hashes, grants, owners and inconsistent progress', () => {
    const unbound = {
      bindingId: 'unbound:item-one',
      itemId: 'item-one',
      title: '薄旧书',
      state: 'needs-material' as const,
      progress: { completedChars: 0, permittedChars: 0, state: 'unread' as const, completeWorkCoverage: false },
    }
    const ready = {
      bindingId: 'binding-one',
      itemId: 'item-one',
      title: '薄旧书 · 本地节选',
      state: 'ready' as const,
      progress: { completedChars: 120, permittedChars: 120, state: 'permitted-range-complete' as const, completeWorkCoverage: false },
    }
    expect(bookReadingViewSchema.parse(unbound)).toEqual(unbound)
    expect(bookReadingViewSchema.parse(ready)).toEqual(ready)
    for (const bad of [
      { ...ready, path: 'D:/books/note.md' },
      { ...ready, fileId: 'file-one' },
      { ...ready, textSha256: hash },
      { ...ready, owner },
      { ...unbound, progress: { completedChars: 10, permittedChars: 10, state: 'permitted-range-complete', completeWorkCoverage: true } },
      { ...ready, progress: { completedChars: 121, permittedChars: 120, state: 'permitted-range-complete', completeWorkCoverage: false } },
      { ...ready, progress: { completedChars: 60, permittedChars: 120, state: 'permitted-range-complete', completeWorkCoverage: false } },
      { ...ready, progress: { completedChars: 60, permittedChars: 120, state: 'partial', completeWorkCoverage: true } },
    ]) expect(bookReadingViewSchema.safeParse(bad).success).toBe(false)
  })
})
