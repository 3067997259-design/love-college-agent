import { z } from 'zod'
import { readClock, type Clock } from '../clock'
import type { SessionStore } from '../store/session'
import type { ModelTool } from '../model/types'
import type { JournalInput } from '../journal/schema'
import manifest from './tools.json'
import type { SourceMail } from '../mail/types'

export interface ToolContext { clock: Clock; store: SessionStore; turnId: string; callId?: string; signal: AbortSignal
  /** Main-issued authored message, already delivered to this root. Never a tool argument. */
  userMessageId?: string
  /** Originals delivered in this turn, including committed clarification replies.
   * Work routing may join a reply to its request; history and tool text are excluded. */
  userMessageIds?: readonly string[]
}
type JsonValue = Extract<JournalInput, { type: 'tool/result' }>['raw']
export interface CandidateSeed {
  /** External source id; stable for revision/idempotency. */
  externalId: string
  title: string
  kind: 'deadline' | 'event'
  deadlineIso: string | null
  eventStartIso?: string
  eventEndIso?: string
  locationText?: string
  sourceLabel: string
  /** Stable source timestamp when the provider has one; keeps evidence idempotent across restarts. */
  sourceAtMs?: number
  /** User-only evidence excerpt; never placed in model projection or tool journal. */
  excerpt: string
}
export interface ToolResult { ok: boolean; raw: JsonValue; visible: JsonValue; imageRefs?: string[]; fields?: Record<string, string | number | boolean>; candidates?: readonly CandidateSeed[]; sourceMails?: readonly SourceMail[]
  /** A third-party original she asked to read (D2): handed to the model with this result only, never journaled. */
  original?: string
  /** Local references only, never accepted from model arguments. */
  lifeFactIds?: readonly string[] }
export interface HarnessTool {
  definition: ModelTool
  templateId: string
  validate(input: Record<string, unknown>): boolean
  run(input: Record<string, unknown>, context: ToolContext): Promise<ToolResult>
}
const planSchema = z.strictObject({ steps: z.array(z.strictObject({
  id: z.string().min(1).max(128), text: z.string().min(1).max(500), status: z.enum(['pending', 'active', 'done', 'failed']),
})).max(30) })

/** Only deterministic built-ins for this minimal loop. No arbitrary external plugin code is loaded. */
export function builtinTools(): HarnessTool[] {
  return [
    { definition: manifest[0], templateId: 'clock.read', validate: (input) => z.strictObject({}).safeParse(input).success,
      run: async (_input, { clock, signal }) => {
        signal.throwIfAborted()
        const value = readClock(clock)
        return { ok: true, raw: value, visible: value }
      } },
    { definition: manifest[1], templateId: 'plan.update', validate: (input) => planSchema.safeParse(input).success,
      run: async (input, { store, turnId, signal }) => {
        signal.throwIfAborted()
        store.append({ type: 'plan/update', turnId, steps: planSchema.parse(input).steps })
        return { ok: true, raw: { updated: true }, visible: { updated: true } }
      } },
  ]
}
