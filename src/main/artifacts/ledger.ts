import { z } from 'zod'
import { artifactDescriptorSchema, artifactPortRequestSchema, artifactProviderSelectionSchema, artifactTaskLocatorSchema, artifactTaskRequestSchema, artifactTaskStateSchema } from '../../shared/artifact-providers'
import { EXTENSION_ERRORS, extensionIdSchema, extensionScopeSchema, extensionTimeSchema } from '../../shared/extension-contract'

/** No generation inputs, input grants, byte chunks, credentials or book view tokens. */
const publication = z.discriminatedUnion('method', [artifactPortRequestSchema.options[0].omit({ capabilityLease: true }), artifactPortRequestSchema.options[1].omit({ capabilityLease: true }), artifactPortRequestSchema.options[2].omit({ capabilityLease: true })])
export const artifactFactSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('publication'), scope: extensionScopeSchema, request: publication, atMs: extensionTimeSchema }),
  z.strictObject({ kind: z.literal('selection'), scope: extensionScopeSchema, selection: artifactProviderSelectionSchema, atMs: extensionTimeSchema }),
  z.strictObject({ kind: z.literal('task'), request: artifactTaskRequestSchema, state: artifactTaskStateSchema, locator: artifactTaskLocatorSchema }),
  z.strictObject({ kind: z.literal('artifact'), descriptor: artifactDescriptorSchema }),
  z.strictObject({ kind: z.literal('visibility'), scope: extensionScopeSchema, id: artifactDescriptorSchema.shape.ref.shape.id, hidden: z.boolean(), atMs: extensionTimeSchema }),
  z.strictObject({ kind: z.literal('import-failure'), scope: extensionScopeSchema, bindingId: extensionIdSchema, operationId: extensionIdSchema, error: z.enum(EXTENSION_ERRORS), atMs: extensionTimeSchema }),
])
export type ArtifactFact = z.infer<typeof artifactFactSchema>
