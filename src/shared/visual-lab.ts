import { z } from 'zod'

/** Isolated developer books only. The main process fixes the server, observed scene and request. */
export const visualLabCommandSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('developer.visual.order'), operationId: z.uuid(),
    action: z.enum(['submit', 'reconcile', 'stop', 'withdraw']) }),
  z.strictObject({ type: z.literal('developer.visual.disable') }),
])
export type VisualLabCommand = z.infer<typeof visualLabCommandSchema>
export const visualOrderState = z.enum(['created', 'submitting', 'queued', 'running', 'delivered', 'ready',
  'failed', 'rejected', 'unknown', 'stopped', 'retired'])
export const visualOrderError = z.enum(['disabled', 'unsupported', 'source', 'budget', 'identity', 'unavailable',
  'conflict', 'not-accepted', 'receipt', 'integrity', 'missing', 'unknown', 'timeout', 'stopped', 'rejected', 'failed'])
export interface VisualOrderView {
  operationId: string
  state: z.infer<typeof visualOrderState>
  error: z.infer<typeof visualOrderError> | null
  /** Fixed explanations only. Full scene, aliases and reference hashes stay with the host. */
  limitations?: readonly import('./visual-scene').VisualLimitation[]
  receipt: boolean
  release: string | null
  reservation: 'reserved' | 'released' | 'charged' | 'uncertain' | null
  /** Local accounting cannot measure internal attempts or the provider's final invoice. */
  upstreamCalls: null
  upstreamCost: null
}
export interface VisualLabView { enabled: boolean; orders: readonly VisualOrderView[] }
