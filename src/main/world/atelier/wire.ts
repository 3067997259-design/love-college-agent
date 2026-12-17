import { z } from 'zod'
import { renderProtocol, type RenderProtocol } from '../../../shared/visual-scene'
import type { VisualOrderView } from '../../../shared/visual-lab'

export type OrderError = NonNullable<VisualOrderView['error']>
export class VisualFault extends Error {
  constructor(readonly code: OrderError) { super(code) }
}

// The HTTP envelope is shared. Its limits are versioned independently of
// the author's V1 / V2 workflow releases and of LCA's durable order format.
const reserved = new Set(['constructor', 'prototype', 'toString', 'valueOf', 'hasOwnProperty', 'then',
  'isPrototypeOf', 'propertyIsEnumerable', 'toLocaleString'])
const allowedText = (s: string) => !/[\p{Cc}\p{Cs}\u202a-\u202e\u2066-\u2069]/u.test(s.replaceAll('\n', ''))
const scalar = z.union([z.boolean(), z.null(), z.number().min(-1e12).max(1e12),
  z.string().refine(s => s.length <= 320 && !s.includes('\n') && [...s].length <= 160 && allowedText(s))])
const key = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,47}$/).refine(k => !reserved.has(k))
const envelope = (characters: number, lines: number) => z.strictObject({
  workflow: z.literal('lca-scene').optional(),
  request: z.string().refine(s => s.length <= characters * 2 && !!s.trim() && [...s].length <= characters &&
    s.split('\n').length <= lines && Buffer.byteLength(s, 'utf8') <= 32768 && allowedText(s)),
  context: z.record(key, scalar).refine(row => Object.keys(row).length <= 16).optional(),
})
const schemas = { '2.0.0-local.1': envelope(96, 3), '2.1.0-model.1': envelope(8192, 128) }

// Do not validate one body and send another via an implicit conversion,
// omitted field, toJSON, inherited property, getter or non-enumerable key.
function plain(value: unknown, context = false) {
  if (!value || typeof value !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) return false
  const keys = Reflect.ownKeys(value)
  if (keys.length > (context ? 16 : 3)) return false
  for (const field of keys) {
    const d = Object.getOwnPropertyDescriptor(value, field)
    if (typeof field !== 'string' || !d?.enumerable || !('value' in d) || d.value === undefined) return false
    if (context && !key.safeParse(field).success) return false
    if (!context && field === 'context') {
      if (!plain(d.value, true)) return false
    } else if (d.value !== null && !['number', 'string', 'boolean'].includes(typeof d.value)) return false
  }
  return true
}

export function renderBody(body: unknown, protocol: RenderProtocol = '2.0.0-local.1'): string {
  if (!renderProtocol.safeParse(protocol).success || !plain(body) || !schemas[protocol].safeParse(body).success) {
    throw new VisualFault('unsupported')
  }
  const raw = JSON.stringify(body)
  if (Buffer.byteLength(raw, 'utf8') > (protocol === '2.0.0-local.1' ? 65536 : 512 * 1024)) throw new VisualFault('unsupported')
  return raw
}

export {
  canonicalJsonForIdempotency,
  encodeRc1Request,
  parseStrictJson,
  sameRc1Target,
  validateRc1CapabilitiesRaw,
  validateRc1CapabilitiesValue,
  validateRc1JobRaw,
  validateRc1JobValue,
  validateRc1RequestRaw,
  verifyRc1Png,
} from './rc1-wire'
