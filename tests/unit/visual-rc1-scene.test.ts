import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { extensionDigest as hash } from '../../dsh/lca-bridge/v2-files.js'
import {
  book, look, observe, qingxi, rc1AisleEvidence, rc1CompiledPlan, rc1DefaultTarget, rc1DemoMapping,
  rc1DuoEvidence, rc1EmptyEvidence, visitor,
} from '../../scripts/fixtures/visual-scenes'
import { adaptSceneRc1 } from '../../src/main/world/atelier/adapt'
import { compileScene } from '../../src/main/world/atelier/compile'
import {
  encodeRc1Request, validateRc1CapabilitiesRaw, validateRc1JobRaw, validateRc1RequestRaw, verifyRc1Png,
} from '../../src/main/world/atelier/rc1-wire'
import type { VisualSource } from '../../src/shared/visual-scene'

const rc1Dir = join(import.meta.dirname, '../../scripts/fixtures/atelier-rc1')
const rawFile = (name: string) => readFileSync(join(rc1Dir, name))
const sha256 = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex')
const fixtures = JSON.parse(rawFile('fixtures.json').toString('utf8'))
const extended = JSON.parse(rawFile('extended-vectors.json').toString('utf8'))

function applyJsonPointer(root: unknown, pointer: string, value: unknown): unknown {
  const copy = structuredClone(root) as Record<string, unknown>
  const parts = pointer.split('/').slice(1).map(s => s.replaceAll('~1', '/').replaceAll('~0', '~'))
  let cursor: Record<string, unknown> | unknown[] = copy
  for (let i = 0; i < parts.length - 1; i++) {
    const key = parts[i]
    cursor = (Array.isArray(cursor) ? cursor[Number(key)] : cursor[key]) as Record<string, unknown> | unknown[]
  }
  const last = parts[parts.length - 1]
  if (Array.isArray(cursor)) cursor[Number(last)] = value
  else cursor[last] = value
  return copy
}

describe('V04-A1 frozen RC1 contract integrity', () => {
  it('matches exact byte-for-byte SHA-256 of the three RC1 contract files and extended vectors', () => {
    expect(sha256(rawFile('fixtures.json'))).toBe('9db9b90dd02c95b39b314d44404850986fd89d23df8b8641e76f5719047b708a')
    expect(sha256(rawFile('scene-v1.schema.json'))).toBe('944dd118a2778582c62afa1f166c0cefa7f30735377a6cc62105a06f52ab398a')
    expect(sha256(rawFile('job-v1.schema.json'))).toBe('f05e6b3411418bb041528f996a6c327a2be32d473893bc067741d75d91a6bee8')
    expect(sha256(rawFile('extended-vectors.json'))).toBe('18b1fb3fd0277fbb23f3017a4e9bd5adc7bd91533be5ff82b1904449fab7543f')
  })
})

describe('V04-A1 compiling empty, aisle and duo from controlled observations', () => {
  it.each(['empty', 'aisle', 'duo'] as const)('compiles %s matching fixtures.orders.%s field-for-field', kind => {
    const plan = rc1CompiledPlan(kind)
    expect(plan.kind).toBe('ready')
    if (plan.kind !== 'ready') throw new Error('expected ready plan')
    expect(plan.payload).toEqual(fixtures.orders[kind])
    // Deterministic & reproducible body
    const again = rc1CompiledPlan(kind)
    expect(again.kind).toBe('ready')
    if (again.kind === 'ready') {
      expect(again.body).toBe(plan.body)
      expect(again.bodySha256).toBe(plan.bodySha256)
    }
    // Never leaks private fields, emotions, internal hashes or paths
    expect(plan.body).not.toMatch(/person:|appearanceHash|decisionHash|referenceHash|unexpected-reunion|迟疑|context/)
    expect(Object.keys(JSON.parse(plan.body))).toEqual(['schema', 'workflow', 'target', 'request', 'scene', 'camera', 'characters'])
  })

  it('swaps action attribution cleanly when character order & roles swap in duo', () => {
    const swappedEvidence = rc1DuoEvidence(book, qingxi, true)
    const compiled = observe(swappedEvidence, null)!
    const plan = adaptSceneRc1(compiled, rc1DemoMapping('duo'), rc1DefaultTarget)
    expect(plan.kind).toBe('ready')
    if (plan.kind !== 'ready') throw new Error('expected ready')
    expect(plan.payload.camera).toEqual({ perspective: 'third_person' })
    expect(plan.payload.characters).toEqual([
      { id: 'qingxi', visible: true, action: '在左侧接书' },
      { id: 'taozi', visible: true, action: '从右侧递书' },
    ])
    expect(plan.payload.request).toBe('晴汐站在左边，桃子从右边把一本书递给她。')
  })

  it('preserves local 32-subject capacity while refusing >8 RC1 characters without truncating', () => {
    const makeSource = (visibleCount: number, firstPerson: boolean): VisualSource => {
      const cast = [
        ...(firstPerson ? [{ actorId: 'taozi' as const, label: '桃子', revision: 1, appearanceHash: look.taozi, position: 'aisle' as const, action: 'wait' as const }] : []),
        ...Array.from({ length: visibleCount }, (_, i) => ({
          actorId: ('person:' + hash(['crowd', i])) as `person:${string}`,
          label: `人${i + 1}`, revision: 1, appearanceHash: hash(['look', i]),
          position: 'aisle' as const, action: 'wait' as const,
        })),
      ]
      return {
        origin: {
          schemaVersion: 1, book, worldId: 'local', packId: 'lca.place.library', packVersion: '1.0.0',
          placeId: 'lca.place.library', visitId: 'visit-crowd', occurrence: 'event', occurrenceId: 'evt-crowd', atMs: 90,
        },
        revision: 1, sequence: 10, environment: { kind: 'library', time: 'afternoon' },
        cast,
        views: [{
          observer: firstPerson ? 'taozi' : null,
          visible: cast.filter(c => !firstPerson || c.actorId !== 'taozi').map(c => c.actorId),
          framing: firstPerson ? 'eye-level' : 'third-person',
          emotion: null, object: null,
        }],
      }
    }
    const buildMapping = (src: VisualSource) => ({
      book, worldId: 'demo', branchId: 'main', eventId: 'evt-crowd', sceneId: 'library', slotId: 'slot-1',
      placeId: 'library',
      actors: src.cast.map((c, idx) => ({ actorId: c.actorId, publicId: c.actorId === 'taozi' ? 'taozi' : `actor-${idx}`, displayName: c.label })),
    })

    // 8 visible third_person -> allowed
    const src8 = makeSource(8, false)
    const c8 = observe({ source: src8, contacts: [] }, null)!
    expect(adaptSceneRc1(c8, buildMapping(src8), rc1DefaultTarget).kind).toBe('ready')

    // 7 visible + 1 invisible first_person (8 total) -> allowed
    const src7fp = makeSource(7, true)
    const c7fp = observe({ source: src7fp, contacts: [] }, 'taozi')!
    const p7fp = adaptSceneRc1(c7fp, buildMapping(src7fp), rc1DefaultTarget)
    expect(p7fp.kind).toBe('ready')
    if (p7fp.kind === 'ready') expect(p7fp.payload.characters).toHaveLength(8)

    // 8 visible + 1 invisible first_person (9 total) -> blocked, not truncated
    const src8fp = makeSource(8, true)
    const c8fp = observe({ source: src8fp, contacts: [] }, 'taozi')!
    expect(adaptSceneRc1(c8fp, buildMapping(src8fp), rc1DefaultTarget)).toMatchObject({ kind: 'unsupported', limitations: ['subjects'] })

    // 9 visible third_person -> blocked
    const src9 = makeSource(9, false)
    const c9 = observe({ source: src9, contacts: [] }, null)!
    expect(adaptSceneRc1(c9, buildMapping(src9), rc1DefaultTarget)).toMatchObject({ kind: 'unsupported', limitations: ['subjects'] })

    // Local 32 visible subjects still compiles cleanly into lca.visual-scene/1
    const src32 = makeSource(32, false)
    const c32 = observe({ source: src32, contacts: [] }, null)
    expect(c32?.snapshot.figures).toHaveLength(32)
  })

  it('never merges same-name distinct actors, preserves old outfit on change, omits ambiguous encounter and blocks external/bookstore->library', () => {
    // Same displayName, distinct actorId & publicId -> allowed; duplicate publicId -> blocked
    const ev = rc1DuoEvidence()
    ev.source.cast[1].label = '桃子'
    const compiledSameName = observe(ev, null)!
    const dupPublicMap = rc1DemoMapping('duo')
    dupPublicMap.actors[1].publicId = 'taozi'
    expect(adaptSceneRc1(compiledSameName, dupPublicMap, rc1DefaultTarget)).toMatchObject({ kind: 'unsupported', limitations: ['ambiguous'] })

    // Outfit change creates new revision without altering old scene
    const aisleOld = rc1AisleEvidence()
    const oldPlan = adaptSceneRc1(observe(aisleOld, 'taozi')!, rc1DemoMapping('aisle'), rc1DefaultTarget)
    const aisleNew = rc1AisleEvidence()
    aisleNew.source.revision = 4
    aisleNew.source.cast[1].outfit = 'winter'
    aisleNew.source.cast[1].appearanceHash = look.changed
    const newMap = rc1DemoMapping('aisle')
    newMap.actors[1].outfitId = 'winter'
    const newPlan = adaptSceneRc1(observe(aisleNew, 'taozi')!, newMap, rc1DefaultTarget)
    expect(oldPlan.kind === 'ready' && oldPlan.payload.characters[1].outfit).toBe('summer')
    expect(newPlan.kind === 'ready' && newPlan.payload.characters[1].outfit).toBe('winter')

    // Unknown encounter omitted
    const noEncounterEv = rc1AisleEvidence()
    noEncounterEv.contacts.length = 0
    const noEncPlan = adaptSceneRc1(observe(noEncounterEv, 'taozi')!, rc1DemoMapping('aisle'), rc1DefaultTarget)
    expect(noEncPlan.kind === 'ready' && 'encounter' in noEncPlan.payload.scene).toBe(false)

    // Multi-pair ambiguous encounter omitted
    const multiEv = rc1AisleEvidence()
    multiEv.source.cast.push({ actorId: visitor, label: '叶子', revision: 1, appearanceHash: look.visitor, position: 'window', action: 'wait' })
    multiEv.source.views[0].visible.push(visitor)
    const multiMap = rc1DemoMapping('aisle')
    multiMap.actors.push({ actorId: visitor, publicId: 'yezi', displayName: '叶子' })
    const multiPlan = adaptSceneRc1(observe(multiEv, 'taozi')!, multiMap, rc1DefaultTarget)
    expect(multiPlan.kind === 'ready' && 'encounter' in multiPlan.payload.scene).toBe(false)

    // External target blocked locally by default
    expect(adaptSceneRc1(observe(rc1EmptyEvidence(), null)!, rc1DemoMapping('empty'), {
      ...rc1DefaultTarget, mode: 'external',
    })).toMatchObject({ kind: 'unsupported', limitations: ['permission'] })

    // Bookstore must not map to library
    const shopEv = rc1EmptyEvidence()
    shopEv.source.environment.kind = 'bookstore'
    const shopCompiled = observe(shopEv, null)!
    const shopMap = { ...rc1DemoMapping('empty'), omitPlace: false, placeId: 'library' }
    expect(adaptSceneRc1(shopCompiled, shopMap, rc1DefaultTarget)).toMatchObject({ kind: 'unsupported', limitations: ['place'] })
  })

  it('rejects compileScene when third-person framing includes an observer or eye-level omits observer', () => {
    const badTp = rc1DuoEvidence()
    badTp.source.views[0].observer = 'taozi'
    expect(compileScene({ origin: badTp.source.origin, revision: badTp.source.revision, observer: 'taozi' }, {
      book, clock: { nowMs: () => 100 }, read: () => badTp, allows: () => true,
    })).toBeNull()
  })
})

describe('V04-A1 RC1 wire validator against all 13 fixtures invalidRequests and extended vectors', () => {
  it('validates all 13 RC1 invalidRequests with exact HTTP status and error code', () => {
    expect(fixtures.invalidRequests).toHaveLength(13)
    for (const item of fixtures.invalidRequests) {
      const mutated = applyJsonPointer(fixtures.orders.aisle, item.pointer, item.value)
      const res = validateRc1RequestRaw(JSON.stringify(mutated), fixtures.capabilities.target)
      expect(res.ok, `${item.pointer} should fail`).toBe(false)
      if (!res.ok) {
        expect(res.http, `${item.pointer} http`).toBe(item.http)
        expect(res.code, `${item.pointer} code`).toBe(item.code)
      }
    }
  })

  it('validates extended valid scenes, raw JSON lexical/BOM/dup-key rejections and extra invalid requests', () => {
    for (const [id, scene] of Object.entries(extended.extraValidScenes)) {
      if (id === 'ext-valid-04-legacy-minimal') continue
      const res = validateRc1RequestRaw(JSON.stringify(scene), fixtures.capabilities.target)
      expect(res.ok, id).toBe(true)
    }
    for (const rawCase of extended.extraInvalidRawJson) {
      const res = validateRc1RequestRaw(Buffer.from(rawCase.raw, 'utf8'), fixtures.capabilities.target)
      expect(res.ok, rawCase.id).toBe(false)
      if (!res.ok) {
        expect(res.http, rawCase.id).toBe(rawCase.http)
        expect(res.code, rawCase.id).toBe(rawCase.code)
      }
    }
    for (const reqCase of extended.extraInvalidRequests) {
      const base = fixtures.orders[reqCase.base]
      const mutated = applyJsonPointer(base, reqCase.pointer, reqCase.value)
      const res = validateRc1RequestRaw(JSON.stringify(mutated), fixtures.capabilities.target)
      expect(res.ok, reqCase.id).toBe(false)
      if (!res.ok) {
        expect(res.http, reqCase.id).toBe(reqCase.http)
        expect(res.code, reqCase.id).toBe(reqCase.code)
      }
    }
  })

  it('normalizes CRLF only before freezing and enforces request size/line/unicode limits', () => {
    const withCrlf = { ...fixtures.orders.empty, request: '第一行\r\n第二行' }
    const encoded = encodeRc1Request(withCrlf, fixtures.capabilities.target)
    expect(encoded.ok).toBe(true)
    if (encoded.ok) {
      expect(encoded.value.request).toBe('第一行\n第二行')
      expect(encoded.canonicalBody).not.toContain('\\r')
    }
    // Raw CRLF still rejected on frozen raw wire bytes (CR is 0x0d control char)
    const rawCr = validateRc1RequestRaw(JSON.stringify({ ...fixtures.orders.empty, request: 'a\r\nb' }), fixtures.capabilities.target)
    expect(rawCr.ok).toBe(false)

    // 8192 4-byte emoji exceeds 32 KiB UTF-8 byte limit (8192 * 4 = 32768 OK; 8193 fails; 8192 emoji + 'a' fails)
    expect(encodeRc1Request({ ...fixtures.orders.empty, request: '🍑'.repeat(8192) }, fixtures.capabilities.target).ok).toBe(true)
    expect(encodeRc1Request({ ...fixtures.orders.empty, request: '🍑'.repeat(8192) + 'a' }, fixtures.capabilities.target).ok).toBe(false)
    // 127 LF = 128 lines OK; 128 LF = 129 lines fails
    expect(encodeRc1Request({ ...fixtures.orders.empty, request: 'x' + '\n'.repeat(127) }, fixtures.capabilities.target).ok).toBe(true)
    expect(encodeRc1Request({ ...fixtures.orders.empty, request: 'x' + '\n'.repeat(128) }, fixtures.capabilities.target).ok).toBe(false)
  })

  it('validates capabilities, all 15 extended receipt vectors and all 12 extended PNG vectors', () => {
    const caps = validateRc1CapabilitiesRaw(JSON.stringify(fixtures.capabilities))
    expect(caps.ok).toBe(true)

    for (const vec of extended.receiptVectors) {
      const res = validateRc1JobRaw(JSON.stringify(vec.receipt))
      expect(res.ok, vec.id).toBe(vec.expected_valid)
      if (!res.ok) expect(res.reason, vec.id).toBe(vec.expected_reason)
    }

    // Fixture sequence[3] 69-byte PNG passes
    const seqPng = Buffer.from(fixtures.sequence[3].base64, 'base64')
    expect(seqPng.length).toBe(69)
    expect(verifyRc1Png(seqPng, fixtures.sequence[2].body, fixtures.sequence[3].mime)).toMatchObject({ ok: true, width: 1, height: 1, bytes: 69 })

    for (const vec of extended.pngVectors) {
      const bytes = Buffer.from(vec.base64, 'base64')
      const res = verifyRc1Png(bytes, vec.declared, vec.mime)
      expect(res.ok, vec.id).toBe(vec.expected_valid)
      if (!res.ok) expect(res.reason, vec.id).toBe(vec.expected_reason)
    }
  })
})
