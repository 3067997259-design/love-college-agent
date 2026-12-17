import { z } from 'zod'
import { MAX_ILLUSTRATION_BYTES } from '../../../shared/world-illustrations'
import { VisualFault } from './wire'
export { VisualFault, renderBody, type OrderError } from './wire'
export { coastBody } from './adapt'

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
