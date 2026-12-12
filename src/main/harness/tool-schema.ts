/**
 * Some providers read a JSON Schema `enum` as a typed field and refuse the whole request when a
 * property carries `enum` without `type` (Gemini's OpenAI-compatible path answers 400 with
 * "functionDeclaration ... schema didn't specify the schema type field"). OpenAI tolerates it, so an
 * untyped enum can pass every local test and still break every real turn once the endpoint changes.
 * The book already rejects an unusable declaration for its own tools; third-party plugin and MCP
 * schemas arrive as their authors wrote them, so the last step before a schema reaches a model makes
 * the type explicit instead of failing the turn.
 */
const TYPE_OF = (values: readonly unknown[]): string | undefined => {
  if (!values.length) return undefined
  if (values.every((value) => typeof value === 'string')) return 'string'
  if (values.every((value) => typeof value === 'number')) return 'number'
  if (values.every((value) => typeof value === 'boolean')) return 'boolean'
  return undefined
}

type SchemaNode = Record<string, unknown>

function typed(node: unknown): unknown {
  if (Array.isArray(node)) return node.map((item) => typed(item))
  if (!node || typeof node !== 'object') return node
  const source = node as SchemaNode
  const result: SchemaNode = {}
  for (const [key, value] of Object.entries(source)) {
    if (['properties', 'patternProperties', '$defs', 'definitions'].includes(key) && value && typeof value === 'object') {
      result[key] = Object.fromEntries(Object.entries(value as SchemaNode).map(([name, child]) => [name, typed(child)]))
    } else if (['items', 'additionalProperties', 'not', 'contains', 'propertyNames'].includes(key)) {
      result[key] = typed(value)
    } else if (['anyOf', 'oneOf', 'allOf', 'prefixItems'].includes(key)) {
      result[key] = Array.isArray(value) ? value.map((child) => typed(child)) : value
    } else result[key] = value
  }
  // Only a missing type is filled in: a declaration that already names one keeps it, and a keyword
  // the provider does not know is not silently dropped.
  if (result.type === undefined) {
    const declared = Array.isArray(result.enum) ? TYPE_OF(result.enum) : undefined
    const fixed = declared ?? (result.properties ? 'object' : result.items ? 'array' : undefined)
    if (fixed) result.type = fixed
  }
  return result
}

/** A copy of the tool parameters with every inferable `type` filled in. */
export function typedToolSchema(parameters: Record<string, unknown>): Record<string, unknown> {
  const value = typed(parameters)
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : parameters
}
