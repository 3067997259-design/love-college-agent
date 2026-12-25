import type { ResolvedModelCapabilities } from '../../shared/model-capabilities'

const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value), 'utf8')
const optionalLists = ['workCheckpoints', 'currentDecisions', 'memoryDirectory', 'memoryReference', 'earlierToday', 'previousDaysReference', 'experienceIndex', 'experiencePeriods', 'recentPreviousDay'] as const
export class ContextBudgetFailure extends Error { readonly code = 'context-too-large'; constructor() { super('CONTEXT_REFERENCE_BUDGET_EXCEEDED') } }

/** One budget for all producer projections. UTF-8 bytes are a conservative text
 * token estimate; DSH still owns actual tokenizer pressure and history compaction.
 * Current source restrictions/world state are indivisible. Optional facts are
 * whole references: truncating a negation or a revision would change its meaning. */
export function composeContext(input: {
  reference: Record<string, unknown>; capabilities?: ResolvedModelCapabilities
  systemText: string; tools: unknown; inputText: string; revealedText?: string
}) {
  const window = input.capabilities?.contextWindow ?? 32_768
  const output = input.capabilities?.maxOutputTokens ?? Math.min(4096, Math.floor(window / 4))
  const overhead = Buffer.byteLength(input.systemText + input.inputText, 'utf8') + bytes(input.tools) + 1024
  const available = Math.max(0, window - output - overhead)
  const result: Record<string, unknown> = Object.fromEntries(Object.entries(input.reference).filter(([key]) => !optionalLists.includes(key as typeof optionalLists[number])))
  const suffix = input.revealedText ? '\n\n' + input.revealedText : ''
  const length = () => bytes(result) + Buffer.byteLength(suffix, 'utf8')
  // Normally leave half the window for DSH history. Fixed inputs can already
  // occupy nearly that much. In that case only the indivisible projection and
  // its omission notice may borrow space. Keep half the usable remainder for
  // history and never increase the allowance for optional references.
  const ordinary = Math.max(0, available - Math.floor(window / 2))
  const mandatory = length()
  const notice = 96
  const budget = Math.min(32_000, Math.max(ordinary, Math.min(mandatory + notice, Math.floor(available / 2))))
  if (mandatory > budget) throw new ContextBudgetFailure()
  let omitted = 0
  for (const key of optionalLists) {
    const values = input.reference[key]
    if (!Array.isArray(values) || !values.length) continue
    const selected: unknown[] = []
    result[key] = selected
    // Reserve room to say that omission occurred; never imply full coverage.
    for (const value of values) {
      selected.push(value)
      if (length() + notice > budget) { selected.pop(); omitted++ }
    }
    if (!selected.length) delete result[key]
  }
  if (omitted && length() + notice <= budget) result.contextCoverage = { omittedReferences: omitted, fullHistory: false }
  return { reference: result, text: JSON.stringify(result) + suffix, budget, bytes: length(), omitted,
    capacitySource: input.capabilities?.contextWindow ? 'adapter' as const : 'conservative-default' as const }
}
