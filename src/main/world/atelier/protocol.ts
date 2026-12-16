import { z } from 'zod'
import { MAX_ILLUSTRATION_BYTES, type IllustrationScene } from '../../../shared/world-illustrations'
import type { VisualOrderView } from '../../../shared/visual-lab'
import { coast } from '../../life/story'

// Local client contract adapted from the public HTTP envelope documented for
// Atelier v2 2.0.0-local.1. No import of its launcher, assets or identity store.
export type OrderError = NonNullable<VisualOrderView['error']>
export class VisualFault extends Error {
  constructor(readonly code: OrderError) { super(code) }
}
const reserved = new Set(['constructor', 'prototype', 'toString', 'valueOf', 'hasOwnProperty', 'then',
  'isPrototypeOf', 'propertyIsEnumerable', 'toLocaleString'])
const allowedText = (s: string) => !/[\p{Cc}\p{Cs}\u202a-\u202e\u2066-\u2069]/u.test(s.replaceAll('\n', ''))
const scalar = z.union([z.boolean(), z.null(), z.number().min(-1e12).max(1e12),
  z.string().refine(s => !s.includes('\n') && [...s].length <= 160 && allowedText(s))])
const key = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,47}$/).refine(k => !reserved.has(k))
const request = z.strictObject({
  workflow: z.literal('lca-scene').optional(),
  request: z.string().refine(s => !!s.trim() && [...s].length <= 96 && s.split('\n').length <= 3 && allowedText(s)),
  context: z.record(key, scalar).refine(row => Object.keys(row).length <= 16).optional(),
})
export function renderBody(body: unknown): string {
  if (!request.safeParse(body).success) throw new VisualFault('unsupported')
  // Validate without pruning, trimming, sorting, adding defaults or dropping fields.
  const raw = JSON.stringify(body)
  if (!request.safeParse(JSON.parse(raw)).success) throw new VisualFault('unsupported')
  return raw
}

/** The current test workflow has no reliable actor references or bookstore node.
 * A valid JSON field alone is not evidence of a rendering capability. */
export function coastBody(scene: IllustrationScene): string {
  if (scene.placeId !== coast || scene.worldId !== 'local' || scene.subjects.length ||
    (scene.observer && scene.observer !== 'taozi')) throw new VisualFault('unsupported')
  return renderBody({ request: '海岸，潮水漫过沙滩。画面中没有人物。', workflow: 'lca-scene', context: { place: 'coast' } })
}

export const locatorSchema = z.strictObject({
  id: z.string().regex(/^[a-f0-9]{32}$/), release: z.string().regex(/^V[1-9][0-9]{0,15}$/),
})
export type Locator = z.infer<typeof locatorSchema>
export const imageSchema = z.strictObject({
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  width: z.number().int().positive().max(4096), height: z.number().int().positive().max(4096),
  bytes: z.number().int().positive().max(MAX_ILLUSTRATION_BYTES),
})
export type ImageReceipt = z.infer<typeof imageSchema>
const receipt = locatorSchema.extend({
  state: z.enum(['queued', 'running', 'failed', 'rejected', 'unknown', 'delivered']),
  ready: z.boolean(), pending: z.boolean(), can_retry: z.literal(false),
  status_url: z.string(), image_url: z.string(), recordedState: z.literal('delivered').optional(),
}).strip()
export const renderPath = '/v1/renders'
export const statusPath = (locator: Locator) => renderPath + '/' + locatorSchema.parse(locator).id

export function readReceipt(value: unknown, original?: Locator) {
  const result = receipt.safeParse(value)
  if (!result.success) throw new VisualFault('receipt')
  const { id, release, status_url, image_url, state, ready, pending, recordedState } = result.data
  const locator = { id, release }
  if (original && (id !== original.id || release !== original.release) ||
    status_url !== statusPath(locator) || image_url !== status_url + '/image' ||
    ready !== (state === 'delivered') || pending !== ['queued', 'running'].includes(state) ||
    recordedState && state !== 'failed') throw new VisualFault('receipt')
  // Never trust a server-supplied URL, message or local path.
  return { locator, state, missing: recordedState === 'delivered', image: state === 'delivered'
    ? imageSchema.strip().safeParse(value).data ?? null : null }
}
export type RenderReceipt = ReturnType<typeof readReceipt>
