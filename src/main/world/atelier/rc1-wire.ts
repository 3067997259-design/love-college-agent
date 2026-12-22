import { createHash } from 'node:crypto'
import { inflateSync } from 'node:zlib'
import type { VisualSnapshotV2 } from 'lca-entelecheia'
import {
  RC1_MAX_BODY_BYTES, RC1_MAX_CHARACTERS, RC1_MAX_INT32, RC1_MAX_PNG_BYTES, RC1_MAX_PNG_SIDE,
  RC1_MAX_REQUEST_BYTES, RC1_MAX_REQUEST_CHARS, RC1_MAX_REQUEST_LINES, RC1_MAX_RESPONSE_BYTES,
  RC1_PROTOCOL, RC1_RESERVED_KEYS, RC1_SCHEMA, RC1_WORKFLOW, SNAPSHOT_V2_SCHEMA,
  type Rc1Capabilities, type Rc1Job, type Rc1SceneRequest, type Rc1Target,
} from '../../../shared/atelier-rc1'

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/
const WORKSPACE_RE = /^[0-9a-f]{32}$/
const RUN_ID_RE = /^[0-9a-f]{32}$/
const RELEASE_RE = /^V[1-9][0-9]{0,9}$/
const SHA256_RE = /^[0-9a-f]{64}$/
const LEX_INT_RE = /^-?(?:0|[1-9][0-9]*)$/

function hasUnsafeText(value: string, allowLf: boolean): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code <= 0x1f) {
      if (!(allowLf && code === 0x0a)) return true
    } else if ((code >= 0x7f && code <= 0x9f) || (code >= 0x202a && code <= 0x202e) || (code >= 0x2066 && code <= 0x2069)) {
      return true
    } else if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(i + 1)
      if (next >= 0xdc00 && next <= 0xdfff) i++
      else return true
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true
    }
  }
  return false
}

const VALID_STATES = new Set(['queued', 'running', 'delivered', 'failed', 'rejected', 'unknown'])
const ALLOWED_TOP_KEYS = new Set(['schema', 'workflow', 'target', 'request', 'scene', 'camera', 'characters'])
const ALLOWED_TARGET_KEYS = new Set(['workspace_id', 'release', 'epoch', 'mode'])
const ALLOWED_SCENE_KEYS = new Set(['world_id', 'branch_id', 'event_id', 'id', 'revision', 'place', 'time', 'encounter'])
const ALLOWED_CHAR_KEYS = new Set(['id', 'visible', 'action', 'outfit'])

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = (c & 1) ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

export interface StrictJsonResult {
  value: unknown
  lexInts: ReadonlySet<string>
}

function escapePointer(segment: string): string {
  return segment.replaceAll('~', '~0').replaceAll('/', '~1')
}

/**
 * Strict RFC 8259 JSON parser that rejects UTF-8 BOM, duplicate object keys,
 * lone surrogates, non-finite numbers, excessive nesting, and tracks exact
 * JSON Pointers whose numeric tokens are strict lexical integers (no `.` or `e`/`E`).
 */
export function parseStrictJson(raw: Buffer | string, maxBytes = RC1_MAX_BODY_BYTES): StrictJsonResult {
  let text: string
  if (typeof raw === 'string') {
    if (raw.startsWith('\uFEFF')) throw new Error('bad_json:bom')
    if (Buffer.byteLength(raw, 'utf8') > maxBytes) throw new Error('bad_json:size')
    text = raw
  } else {
    if (raw.length > maxBytes) throw new Error('bad_json:size')
    if (raw.length >= 3 && raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf) throw new Error('bad_json:bom')
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(raw)
    } catch {
      throw new Error('bad_json:utf8')
    }
  }

  let pos = 0
  const len = text.length
  const lexInts = new Set<string>()

  const skipWs = () => {
    while (pos < len) {
      const ch = text.charCodeAt(pos)
      if (ch === 0x20 || ch === 0x09 || ch === 0x0a || ch === 0x0d) pos++
      else break
    }
  }

  const parseHex4 = (): number => {
    if (pos + 4 > len) throw new Error('bad_json:escape')
    let code = 0
    for (let i = 0; i < 4; i++) {
      const ch = text.charCodeAt(pos + i)
      const digit = ch >= 48 && ch <= 57 ? ch - 48
        : ch >= 65 && ch <= 70 ? ch - 55
          : ch >= 97 && ch <= 102 ? ch - 87 : -1
      if (digit < 0) throw new Error('bad_json:escape')
      code = (code << 4) | digit
    }
    pos += 4
    return code
  }

  const parseString = (): string => {
    if (text.charCodeAt(pos) !== 0x22) throw new Error('bad_json:string')
    pos++
    let out = ''
    while (pos < len) {
      const ch = text.charCodeAt(pos)
      if (ch === 0x22) { pos++; return out }
      if (ch < 0x20) throw new Error('bad_json:control')
      if (ch === 0x5c) {
        pos++
        if (pos >= len) throw new Error('bad_json:escape')
        const esc = text.charCodeAt(pos++)
        if (esc === 0x22) out += '"'
        else if (esc === 0x5c) out += '\\'
        else if (esc === 0x2f) out += '/'
        else if (esc === 0x62) out += '\b'
        else if (esc === 0x66) out += '\f'
        else if (esc === 0x6e) out += '\n'
        else if (esc === 0x72) out += '\r'
        else if (esc === 0x74) out += '\t'
        else if (esc === 0x75) {
          const u1 = parseHex4()
          if (u1 >= 0xd800 && u1 <= 0xdbff) {
            if (text.charCodeAt(pos) !== 0x5c || text.charCodeAt(pos + 1) !== 0x75) throw new Error('bad_json:surrogate')
            pos += 2
            const u2 = parseHex4()
            if (u2 < 0xdc00 || u2 > 0xdfff) throw new Error('bad_json:surrogate')
            out += String.fromCharCode(u1, u2)
          } else if (u1 >= 0xdc00 && u1 <= 0xdfff) {
            throw new Error('bad_json:surrogate')
          } else {
            out += String.fromCharCode(u1)
          }
        } else {
          throw new Error('bad_json:escape')
        }
      } else {
        if (ch >= 0xd800 && ch <= 0xdbff) {
          const next = text.charCodeAt(pos + 1)
          if (next < 0xdc00 || next > 0xdfff) throw new Error('bad_json:surrogate')
          out += text.slice(pos, pos + 2)
          pos += 2
        } else if (ch >= 0xdc00 && ch <= 0xdfff) {
          throw new Error('bad_json:surrogate')
        } else {
          out += text[pos++]
        }
      }
    }
    throw new Error('bad_json:unterminated_string')
  }

  const parseNumber = (pointer: string): number => {
    const start = pos
    if (text.charCodeAt(pos) === 0x2d) pos++
    if (pos >= len) throw new Error('bad_json:number')
    if (text.charCodeAt(pos) === 0x30) {
      pos++
      if (pos < len && text.charCodeAt(pos) >= 0x30 && text.charCodeAt(pos) <= 0x39) throw new Error('bad_json:leading_zero')
    } else if (text.charCodeAt(pos) >= 0x31 && text.charCodeAt(pos) <= 0x39) {
      while (pos < len && text.charCodeAt(pos) >= 0x30 && text.charCodeAt(pos) <= 0x39) pos++
    } else {
      throw new Error('bad_json:number')
    }
    if (pos < len && text.charCodeAt(pos) === 0x2e) {
      pos++
      const fracStart = pos
      while (pos < len && text.charCodeAt(pos) >= 0x30 && text.charCodeAt(pos) <= 0x39) pos++
      if (pos === fracStart) throw new Error('bad_json:number')
    }
    if (pos < len && (text.charCodeAt(pos) === 0x65 || text.charCodeAt(pos) === 0x45)) {
      pos++
      if (pos < len && (text.charCodeAt(pos) === 0x2b || text.charCodeAt(pos) === 0x2d)) pos++
      const expStart = pos
      while (pos < len && text.charCodeAt(pos) >= 0x30 && text.charCodeAt(pos) <= 0x39) pos++
      if (pos === expStart) throw new Error('bad_json:number')
    }
    const token = text.slice(start, pos)
    const num = Number(token)
    if (!Number.isFinite(num)) throw new Error('bad_json:number')
    if (LEX_INT_RE.test(token) && Number.isSafeInteger(num)) {
      lexInts.add(pointer)
    }
    return num
  }

  const parseValue = (pointer: string, depth: number): unknown => {
    if (depth > 64) throw new Error('bad_json:depth')
    skipWs()
    if (pos >= len) throw new Error('bad_json:eof')
    const ch = text.charCodeAt(pos)
    if (ch === 0x7b) {
      pos++
      skipWs()
      const obj: Record<string, unknown> = {}
      const seen = new Set<string>()
      if (pos < len && text.charCodeAt(pos) === 0x7d) { pos++; return obj }
      while (true) {
        skipWs()
        const key = parseString()
        if (seen.has(key)) throw new Error('bad_json:duplicate_key')
        seen.add(key)
        skipWs()
        if (text.charCodeAt(pos) !== 0x3a) throw new Error('bad_json:colon')
        pos++
        const child = parseValue(`${pointer}/${escapePointer(key)}`, depth + 1)
        Object.defineProperty(obj, key, { value: child, enumerable: true, writable: true, configurable: true })
        skipWs()
        if (text.charCodeAt(pos) === 0x2c) { pos++; continue }
        if (text.charCodeAt(pos) === 0x7d) { pos++; return obj }
        throw new Error('bad_json:object')
      }
    }
    if (ch === 0x5b) {
      pos++
      skipWs()
      const arr: unknown[] = []
      if (pos < len && text.charCodeAt(pos) === 0x5d) { pos++; return arr }
      let idx = 0
      while (true) {
        arr.push(parseValue(`${pointer}/${idx++}`, depth + 1))
        skipWs()
        if (text.charCodeAt(pos) === 0x2c) { pos++; continue }
        if (text.charCodeAt(pos) === 0x5d) { pos++; return arr }
        throw new Error('bad_json:array')
      }
    }
    if (ch === 0x22) return parseString()
    if (ch === 0x74 && text.startsWith('true', pos)) { pos += 4; return true }
    if (ch === 0x66 && text.startsWith('false', pos)) { pos += 5; return false }
    if (ch === 0x6e && text.startsWith('null', pos)) { pos += 4; return null }
    if (ch === 0x2d || (ch >= 0x30 && ch <= 0x39)) return parseNumber(pointer)
    throw new Error('bad_json:token')
  }

  const value = parseValue('', 0)
  skipWs()
  if (pos !== len) throw new Error('bad_json:trailing')
  return { value, lexInts }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  if (proto !== Object.prototype && proto !== null) return false
  for (const key of Reflect.ownKeys(value)) {
    const d = Object.getOwnPropertyDescriptor(value, key)
    if (typeof key !== 'string' || !d?.enumerable || !('value' in d) || d.value === undefined) return false
  }
  return true
}

function isValidId(value: unknown): value is string {
  return typeof value === 'string' && ID_RE.test(value) && !RC1_RESERVED_KEYS.has(value)
}

function isValidSingleLine(value: unknown, maxCodePoints: number): value is string {
  return typeof value === 'string'
    && value.trim().length > 0
    && [...value].length <= maxCodePoints
    && !hasUnsafeText(value, false)
}

function checkLexInt(value: unknown, pointer: string, lexInts: ReadonlySet<string> | null, min: number, max: number): value is number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) return false
  if (lexInts && !lexInts.has(pointer)) return false
  return true
}

function checkTargetObject(
  value: unknown,
  prefix: string,
  lexInts: ReadonlySet<string> | null,
): Rc1Target | null {
  if (!isPlainRecord(value)) return null
  const keys = Object.keys(value)
  if (keys.length !== 4 || keys.some(k => !ALLOWED_TARGET_KEYS.has(k))) return null
  if (typeof value.workspace_id !== 'string' || !WORKSPACE_RE.test(value.workspace_id)) return null
  if (typeof value.release !== 'string' || !RELEASE_RE.test(value.release)) return null
  if (!checkLexInt(value.epoch, `${prefix}/epoch`, lexInts, 1, RC1_MAX_INT32)) return null
  if (value.mode !== 'local' && value.mode !== 'external') return null
  return {
    workspace_id: value.workspace_id,
    release: value.release,
    epoch: value.epoch,
    mode: value.mode,
  }
}

export function sameRc1Target(a: Rc1Target, b: Rc1Target): boolean {
  return a.workspace_id === b.workspace_id
    && a.release === b.release
    && a.epoch === b.epoch
    && a.mode === b.mode
}

export type Rc1ValidationResult<T> =
  | { ok: true; value: T; canonicalBody: string; sha256: string }
  | { ok: false; http: 409 | 422; code: 'bad_json' | 'unsupported_schema' | 'extra_field' | 'bad_text' | 'bad_scene' | 'target_changed'; detail: string }

function validateRc1RequestParsed(
  value: unknown,
  lexInts: ReadonlySet<string> | null,
  currentTarget?: Rc1Target,
): Rc1ValidationResult<Rc1SceneRequest> {
  if (!isPlainRecord(value)) {
    return { ok: false, http: 422, code: 'bad_json', detail: 'root must be JSON object' }
  }
  const keys = Object.keys(value)
  if (value.schema !== RC1_SCHEMA) {
    return { ok: false, http: 422, code: 'unsupported_schema', detail: 'unsupported schema' }
  }
  for (const key of keys) {
    if (!ALLOWED_TOP_KEYS.has(key)) {
      return { ok: false, http: 422, code: 'extra_field', detail: `unexpected top-level field: ${key}` }
    }
  }
  if (keys.length !== ALLOWED_TOP_KEYS.size) {
    return { ok: false, http: 422, code: 'bad_scene', detail: 'missing required top-level field' }
  }
  if (value.workflow !== RC1_WORKFLOW) {
    return { ok: false, http: 422, code: 'bad_scene', detail: 'invalid workflow' }
  }

  const target = checkTargetObject(value.target, '/target', lexInts)
  if (!target) {
    return { ok: false, http: 422, code: 'bad_scene', detail: 'invalid target object' }
  }

  const req = value.request
  if (typeof req !== 'string'
    || req.trim().length === 0
    || [...req].length > RC1_MAX_REQUEST_CHARS
    || Buffer.byteLength(req, 'utf8') > RC1_MAX_REQUEST_BYTES
    || req.split('\n').length > RC1_MAX_REQUEST_LINES
    || hasUnsafeText(req, true)) {
    return { ok: false, http: 422, code: 'bad_text', detail: 'invalid request text' }
  }

  const sc = value.scene
  if (!isPlainRecord(sc)) return { ok: false, http: 422, code: 'bad_scene', detail: 'scene must be object' }
  for (const k of Object.keys(sc)) {
    if (!ALLOWED_SCENE_KEYS.has(k)) return { ok: false, http: 422, code: 'bad_scene', detail: `extra scene key: ${k}` }
  }
  if (!isValidId(sc.world_id) || !isValidId(sc.branch_id) || !isValidId(sc.event_id) || !isValidId(sc.id)) {
    return { ok: false, http: 422, code: 'bad_scene', detail: 'invalid scene id' }
  }
  if (!checkLexInt(sc.revision, '/scene/revision', lexInts, 1, RC1_MAX_INT32)) {
    return { ok: false, http: 422, code: 'bad_scene', detail: 'invalid scene revision' }
  }
  if ('place' in sc && !isValidId(sc.place)) {
    return { ok: false, http: 422, code: 'bad_scene', detail: 'invalid scene place' }
  }
  if ('time' in sc && !isValidSingleLine(sc.time, 64)) {
    return { ok: false, http: 422, code: 'bad_scene', detail: 'invalid scene time' }
  }
  if ('encounter' in sc && !checkLexInt(sc.encounter, '/scene/encounter', lexInts, 1, 9999)) {
    return { ok: false, http: 422, code: 'bad_scene', detail: 'invalid scene encounter' }
  }

  const charsRaw = value.characters
  if (!Array.isArray(charsRaw) || charsRaw.length > RC1_MAX_CHARACTERS) {
    return { ok: false, http: 422, code: 'bad_scene', detail: 'invalid characters array' }
  }
  const seenChars = new Map<string, { visible: boolean }>()
  const characters: Rc1SceneRequest['characters'] = []
  for (let i = 0; i < charsRaw.length; i++) {
    const ch = charsRaw[i]
    if (!isPlainRecord(ch)) return { ok: false, http: 422, code: 'bad_scene', detail: `character ${i} must be object` }
    for (const k of Object.keys(ch)) {
      if (!ALLOWED_CHAR_KEYS.has(k)) return { ok: false, http: 422, code: 'bad_scene', detail: `extra character key: ${k}` }
    }
    if (!isValidId(ch.id) || typeof ch.visible !== 'boolean') {
      return { ok: false, http: 422, code: 'bad_scene', detail: `invalid character ${i}` }
    }
    if (seenChars.has(ch.id)) {
      return { ok: false, http: 422, code: 'bad_scene', detail: 'duplicate character id' }
    }
    if ('action' in ch && !isValidSingleLine(ch.action, 240)) {
      return { ok: false, http: 422, code: 'bad_scene', detail: 'invalid character action' }
    }
    if ('outfit' in ch && !isValidId(ch.outfit)) {
      return { ok: false, http: 422, code: 'bad_scene', detail: 'invalid character outfit' }
    }
    seenChars.set(ch.id, { visible: ch.visible })
    characters.push({
      id: ch.id,
      visible: ch.visible,
      ...('action' in ch ? { action: ch.action as string } : {}),
      ...('outfit' in ch ? { outfit: ch.outfit as string } : {}),
    })
  }

  const cam = value.camera
  if (!isPlainRecord(cam)) return { ok: false, http: 422, code: 'bad_scene', detail: 'camera must be object' }
  let camera: Rc1SceneRequest['camera']
  if (cam.perspective === 'first_person') {
    const camKeys = Object.keys(cam)
    if (camKeys.length !== 2 || !('observer' in cam) || !isValidId(cam.observer)) {
      return { ok: false, http: 422, code: 'bad_scene', detail: 'invalid first_person camera' }
    }
    const obs = seenChars.get(cam.observer)
    if (!obs || obs.visible !== false) {
      return { ok: false, http: 422, code: 'bad_scene', detail: 'observer must exist with visible=false' }
    }
    camera = { perspective: 'first_person', observer: cam.observer }
  } else if (cam.perspective === 'third_person') {
    if (Object.keys(cam).length !== 1) {
      return { ok: false, http: 422, code: 'bad_scene', detail: 'third_person forbids observer/extra keys' }
    }
    camera = { perspective: 'third_person' }
  } else {
    return { ok: false, http: 422, code: 'bad_scene', detail: 'invalid camera perspective' }
  }

  if (currentTarget && !sameRc1Target(target, currentTarget)) {
    return { ok: false, http: 409, code: 'target_changed', detail: 'target does not match active capabilities' }
  }

  const normalized: Rc1SceneRequest = {
    schema: RC1_SCHEMA,
    workflow: RC1_WORKFLOW,
    target,
    request: req,
    scene: {
      world_id: sc.world_id,
      branch_id: sc.branch_id,
      event_id: sc.event_id,
      id: sc.id,
      revision: sc.revision as number,
      ...('place' in sc ? { place: sc.place as string } : {}),
      ...('time' in sc ? { time: sc.time as string } : {}),
      ...('encounter' in sc ? { encounter: sc.encounter as number } : {}),
    },
    camera,
    characters,
  }
  const canonicalBody = JSON.stringify(normalized)
  if (Buffer.byteLength(canonicalBody, 'utf8') > RC1_MAX_BODY_BYTES) {
    return { ok: false, http: 422, code: 'bad_json', detail: 'body exceeds 512 KiB' }
  }
  return {
    ok: true,
    value: normalized,
    canonicalBody,
    sha256: createHash('sha256').update(canonicalBody, 'utf8').digest('hex'),
  }
}

export function validateRc1RequestRaw(raw: Buffer | string, currentTarget?: Rc1Target): Rc1ValidationResult<Rc1SceneRequest> {
  let parsed: StrictJsonResult
  try {
    parsed = parseStrictJson(raw, RC1_MAX_BODY_BYTES)
  } catch (error) {
    return { ok: false, http: 422, code: 'bad_json', detail: error instanceof Error ? error.message : 'bad_json' }
  }
  return validateRc1RequestParsed(parsed.value, parsed.lexInts, currentTarget)
}

export function encodeRc1Request(input: unknown, currentTarget?: Rc1Target): Rc1ValidationResult<Rc1SceneRequest> {
  if (!isPlainRecord(input)) {
    return { ok: false, http: 422, code: 'bad_json', detail: 'plain object required' }
  }
  const cloned = { ...input }
  if (typeof cloned.request === 'string') {
    cloned.request = cloned.request.replaceAll('\r\n', '\n')
  }
  const precheck = validateRc1RequestParsed(cloned, null, currentTarget)
  if (!precheck.ok) return precheck
  return validateRc1RequestRaw(Buffer.from(precheck.canonicalBody, 'utf8'), currentTarget)
}

export function canonicalJsonForIdempotency(raw: Buffer | string): string {
  const { value } = parseStrictJson(raw, RC1_MAX_BODY_BYTES)
  const sort = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(sort)
    if (node && typeof node === 'object') {
      const out: Record<string, unknown> = {}
      for (const k of Object.keys(node as Record<string, unknown>).sort()) {
        out[k] = sort((node as Record<string, unknown>)[k])
      }
      return out
    }
    return node
  }
  return JSON.stringify(sort(value))
}

export type Rc1CapabilitiesResult =
  | { ok: true; value: Rc1Capabilities }
  | { ok: false; reason: string }

export function validateRc1CapabilitiesRaw(raw: Buffer | string): Rc1CapabilitiesResult {
  let parsed: StrictJsonResult
  try {
    parsed = parseStrictJson(raw, RC1_MAX_RESPONSE_BYTES)
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : 'bad_json' }
  }
  return validateRc1CapabilitiesValue(parsed.value, parsed.lexInts)
}

export function validateRc1CapabilitiesValue(value: unknown, lexInts: ReadonlySet<string> | null = null): Rc1CapabilitiesResult {
  if (!isPlainRecord(value)) return { ok: false, reason: 'not_object' }
  if (value.protocol !== RC1_PROTOCOL) return { ok: false, reason: 'bad_protocol' }
  if (value.workflow !== RC1_WORKFLOW) return { ok: false, reason: 'bad_workflow' }
  if (!Array.isArray(value.schemas) || !value.schemas.every(s => typeof s === 'string')) {
    return { ok: false, reason: 'bad_schemas' }
  }
  const target = checkTargetObject(value.target, '/target', lexInts)
  if (!target) return { ok: false, reason: 'bad_target' }
  return {
    ok: true,
    value: {
      protocol: RC1_PROTOCOL,
      workflow: RC1_WORKFLOW,
      schemas: [...value.schemas],
      target,
    },
  }
}

export type Rc1JobCheckResult =
  | { ok: true; job: Rc1Job }
  | { ok: false; reason: string }

export function validateRc1JobRaw(
  raw: Buffer | string,
  options?: { expectedId?: string; expectedTarget?: Rc1Target },
): Rc1JobCheckResult {
  let parsed: StrictJsonResult
  try {
    parsed = parseStrictJson(raw, RC1_MAX_RESPONSE_BYTES)
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : 'bad_json' }
  }
  return validateRc1JobValue(parsed.value, parsed.lexInts, options)
}

export function validateRc1JobValue(
  value: unknown,
  lexInts: ReadonlySet<string> | null = null,
  options?: { expectedId?: string; expectedTarget?: Rc1Target },
): Rc1JobCheckResult {
  if (!isPlainRecord(value)) return { ok: false, reason: 'not_object' }
  if (value.schema !== RC1_SCHEMA && value.schema !== SNAPSHOT_V2_SCHEMA) return { ok: false, reason: 'bad_schema' }
  const target = checkTargetObject(value.target, '/target', lexInts)
  if (!target) return { ok: false, reason: 'bad_target' }

  const id = value.id
  if (typeof id !== 'string' || !RUN_ID_RE.test(id)) return { ok: false, reason: 'bad_id' }
  if (options?.expectedId && id !== options.expectedId) return { ok: false, reason: 'id_mismatch' }

  const release = value.release
  if (typeof release !== 'string' || !RELEASE_RE.test(release)) return { ok: false, reason: 'bad_release' }
  if (release !== target.release) return { ok: false, reason: 'release_target_mismatch' }
  if (options?.expectedTarget && !sameRc1Target(target, options.expectedTarget)) {
    return { ok: false, reason: 'target_mismatch' }
  }

  const state = value.state
  if (typeof state !== 'string' || !VALID_STATES.has(state)) return { ok: false, reason: 'bad_state' }
  if (value.status_url !== `/v1/renders/${id}` || value.image_url !== `/v1/renders/${id}/image`) {
    return { ok: false, reason: 'url_id_mismatch' }
  }

  const shouldBePending = state === 'queued' || state === 'running'
  if (typeof value.pending !== 'boolean' || value.pending !== shouldBePending) {
    return { ok: false, reason: 'pending_state_mismatch' }
  }
  const shouldBeReady = state === 'delivered'
  if (typeof value.ready !== 'boolean' || value.ready !== shouldBeReady) {
    return { ok: false, reason: 'ready_state_mismatch' }
  }
  if (value.can_retry !== false) return { ok: false, reason: 'can_retry_must_be_false' }

  if (typeof value.created !== 'string' || value.created.length < 1) return { ok: false, reason: 'missing_created' }
  if (typeof value.updated !== 'string' || value.updated.length < 1) return { ok: false, reason: 'missing_updated' }

  if ('recordedState' in value) {
    if (value.recordedState !== 'delivered') return { ok: false, reason: 'recorded_state_invalid_value' }
    if (state !== 'failed') return { ok: false, reason: 'recorded_state_requires_failed' }
  }

  let width: number | undefined
  let height: number | undefined
  let bytes: number | undefined
  let sha256: string | undefined

  if (state === 'delivered') {
    if (!('bytes' in value)) return { ok: false, reason: 'missing_bytes' }
    if (!checkLexInt(value.width, '/width', lexInts, 1, RC1_MAX_PNG_SIDE)) return { ok: false, reason: 'invalid_integer_type' }
    if (!checkLexInt(value.height, '/height', lexInts, 1, RC1_MAX_PNG_SIDE)) return { ok: false, reason: 'invalid_integer_type' }
    if (!checkLexInt(value.bytes, '/bytes', lexInts, 1, RC1_MAX_PNG_BYTES)) return { ok: false, reason: 'invalid_integer_type' }
    if (typeof value.sha256 !== 'string' || !SHA256_RE.test(value.sha256)) return { ok: false, reason: 'bad_sha256' }
    width = value.width
    height = value.height
    bytes = value.bytes
    sha256 = value.sha256
  }

  const job: Rc1Job = {
    schema: value.schema as Rc1Job['schema'],
    target,
    id,
    release,
    state: state as Rc1Job['state'],
    status_url: value.status_url,
    image_url: value.image_url,
    pending: value.pending,
    ready: value.ready,
    can_retry: false,
    created: value.created,
    updated: value.updated,
    ...(width !== undefined ? { width } : {}),
    ...(height !== undefined ? { height } : {}),
    ...(bytes !== undefined ? { bytes } : {}),
    ...(sha256 !== undefined ? { sha256 } : {}),
    ...(typeof value.code === 'string' ? { code: value.code } : {}),
    ...(typeof value.error === 'string' ? { error: value.error } : {}),
    ...(value.recordedState === 'delivered' ? { recordedState: 'delivered' as const } : {}),
  }
  return { ok: true, job }
}

export type Rc1PngCheckResult =
  | { ok: true; width: number; height: number; bytes: number; sha256: string }
  | { ok: false; reason: string }

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

export function verifyRc1Png(
  raw: Buffer,
  declared: { width: number; height: number; bytes: number; sha256: string },
  mime = 'image/png',
): Rc1PngCheckResult {
  if (mime !== 'image/png') return { ok: false, reason: 'mime_mismatch' }
  if (!Number.isInteger(declared.width) || declared.width < 1 || declared.width > RC1_MAX_PNG_SIDE) {
    return { ok: false, reason: 'bad_width' }
  }
  if (!Number.isInteger(declared.height) || declared.height < 1 || declared.height > RC1_MAX_PNG_SIDE) {
    return { ok: false, reason: 'bad_height' }
  }
  if (!Number.isInteger(declared.bytes) || declared.bytes < 1 || declared.bytes > RC1_MAX_PNG_BYTES) {
    return { ok: false, reason: 'bad_bytes' }
  }
  if (raw.length > RC1_MAX_PNG_BYTES || raw.length !== declared.bytes) {
    return { ok: false, reason: 'bytes_mismatch' }
  }
  const actualSha = createHash('sha256').update(raw).digest('hex')
  if (actualSha !== declared.sha256) return { ok: false, reason: 'sha256_mismatch' }
  if (raw.length < 33 || !raw.subarray(0, 8).equals(PNG_SIG)) return { ok: false, reason: 'bad_signature' }
  if (raw.readUInt32BE(8) !== 13 || raw.subarray(12, 16).toString('ascii') !== 'IHDR') {
    return { ok: false, reason: 'bad_ihdr' }
  }
  const w = raw.readUInt32BE(16)
  const h = raw.readUInt32BE(20)
  if (w !== declared.width || h !== declared.height) return { ok: false, reason: 'dimension_mismatch' }
  const bitDepth = raw[24]
  const colorType = raw[25]
  const compression = raw[26]
  const filterMethod = raw[27]
  const interlace = raw[28]
  if (bitDepth !== 8) return { ok: false, reason: 'bit_depth_forbidden' }
  if (colorType !== 2 && colorType !== 6) return { ok: false, reason: 'color_type_forbidden' }
  if (compression !== 0 || filterMethod !== 0) return { ok: false, reason: 'bad_ihdr_flags' }
  if (interlace !== 0) return { ok: false, reason: 'interlaced_forbidden' }

  let pos = 8
  const idats: Buffer[] = []
  let idatEnded = false
  let sawIend = false
  while (pos + 12 <= raw.length) {
    const size = raw.readUInt32BE(pos)
    const end = pos + 8 + size
    if (end + 4 > raw.length) return { ok: false, reason: 'truncated_png' }
    const typeBytes = raw.subarray(pos + 4, pos + 8)
    for (let i = 0; i < 4; i++) {
      const b = typeBytes[i]
      if (!((b >= 65 && b <= 90) || (b >= 97 && b <= 122))) return { ok: false, reason: 'bad_chunk_type' }
    }
    const kind = typeBytes.toString('ascii')
    const expectedCrc = raw.readUInt32BE(end)
    if (crc32(raw.subarray(pos + 4, end)) !== expectedCrc) return { ok: false, reason: 'crc_mismatch' }
    if (kind === 'IHDR' && pos !== 8) return { ok: false, reason: 'duplicate_ihdr' }
    if (kind === 'acTL' || kind === 'fcTL' || kind === 'fdAT') return { ok: false, reason: 'apng_multiframe_forbidden' }
    const isCritical = typeBytes[0] < 97
    if (isCritical && kind !== 'IHDR' && kind !== 'IDAT' && kind !== 'IEND') {
      return { ok: false, reason: 'unknown_critical_chunk' }
    }
    if (kind === 'IDAT') {
      if (idatEnded) return { ok: false, reason: 'non_contiguous_idat' }
      idats.push(raw.subarray(pos + 8, end))
    } else if (idats.length > 0) {
      idatEnded = true
    }
    if (kind === 'IEND') {
      if (size !== 0) return { ok: false, reason: 'bad_iend' }
      if (end + 4 !== raw.length) return { ok: false, reason: 'trailing_bytes' }
      sawIend = true
      break
    }
    pos = end + 4
  }
  if (!sawIend || idats.length === 0) return { ok: false, reason: 'truncated_png' }

  const channels = colorType === 2 ? 3 : 4
  const stride = 1 + w * channels
  const expectedDecoded = h * stride
  const packed = Buffer.concat(idats)
  let decoded: Buffer
  try {
    const out = inflateSync(packed, { maxOutputLength: expectedDecoded, info: true }) as unknown as {
      buffer: Buffer
      engine: { bytesWritten: number }
    }
    if (out.engine.bytesWritten !== packed.length) return { ok: false, reason: 'corrupt_zlib' }
    decoded = out.buffer
  } catch {
    return { ok: false, reason: 'corrupt_zlib' }
  }
  if (decoded.length !== expectedDecoded) return { ok: false, reason: 'corrupt_zlib' }
  for (let row = 0; row < h; row++) {
    if (decoded[row * stride] > 4) return { ok: false, reason: 'corrupt_zlib' }
  }
  return { ok: true, width: w, height: h, bytes: raw.length, sha256: actualSha }
}

export type SnapshotV2EncodeResult =
  | { ok: true; canonicalBody: string; sha256: string }
  | { ok: false; code: string; detail: string }

export function encodeSnapshotV2Request(
  snapshot: VisualSnapshotV2,
  expectedTarget: Rc1Target,
): SnapshotV2EncodeResult {
  if (!snapshot || snapshot.format !== SNAPSHOT_V2_SCHEMA) {
    return { ok: false, code: 'bad_scene', detail: 'invalid_snapshot_v2_format' }
  }
  const checkedTarget = checkTargetObject(expectedTarget, '/target', null)
  if (!checkedTarget) {
    return { ok: false, code: 'bad_scene', detail: 'bad_target' }
  }
  const envelope = {
    schema: SNAPSHOT_V2_SCHEMA,
    workflow: RC1_WORKFLOW,
    target: checkedTarget,
    snapshot,
  }
  const canonicalBody = JSON.stringify(envelope)
  if (Buffer.byteLength(canonicalBody, 'utf8') > RC1_MAX_BODY_BYTES) {
    return { ok: false, code: 'bad_length', detail: 'body_too_large' }
  }
  const sha256 = createHash('sha256').update(canonicalBody, 'utf8').digest('hex')
  return { ok: true, canonicalBody, sha256 }
}
