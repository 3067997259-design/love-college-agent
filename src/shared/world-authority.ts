import { z } from 'zod'

/** A book client can change a synthetic setup, never supply an actor, policy,
 * command, mail fragment, reply, approval, project or delegation as evidence. */
const seat = z.enum(['taozi', 'visitor', 'namesake', 'vacant'])
const ticket = z.uuid()
export const authorityCommandSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('developer.authority.seat'), ticket, seat }),
  z.strictObject({ type: z.literal('developer.authority.say'), ticket, topic: z.enum(['invite', 'relay', 'reply']) }),
  z.strictObject({ type: z.literal('developer.authority.stop'), ticket }),
])
export type AuthorityCommand = z.infer<typeof authorityCommandSchema>
export type AuthoritySeat = z.infer<typeof seat>
export type AuthorityTopic = Extract<AuthorityCommand, { topic: string }>['topic']
export type Disclosure = 'details' | 'busy' | 'none'
export type DialogueOutcome = 'idle' | 'pending' | 'delivered' | 'conflict' | 'withheld' | 'denied' | 'stopped' | 'unknown'
/** Writer's own book window only. No DSH address, speaker identity key or live approval. */
export interface AuthorityView {
  ticket: string
  seat: AuthoritySeat
  outcome: DialogueOutcome
  speaker?: string
  reply?: string
  submitted: number
  refused: number
  mailReads: number
  modelRequests: number
  offeredTools: number
}
export interface ScheduleConflict {
  messageId: string
  candidateId: string
  revision: number
}
