import { z } from 'zod'
import { extensionEntityVersionSchema, extensionIdSchema, extensionSourceSchema, extensionTimeSchema, extensionVersionSchema } from './extension-contract'

const text = z.string().min(1).max(32000)
const singleLine = (value: string) => [...value].every(char => char.charCodeAt(0) > 31 && char.charCodeAt(0) !== 127)
const label = z.string().min(1).max(160).refine(singleLine)
const distinct = (values: string[]) => new Set(values).size === values.length

/** A read-only provider projection. Fields contain display text, never HTML, paths,
 * executable actions, original bodies or authority to change the source record. */
export const extensionRecordSchema = z.strictObject({
  id: extensionIdSchema, version: extensionVersionSchema, source: extensionSourceSchema,
  title: text.refine(singleLine), category: label,
  status: z.strictObject({ label, tone: z.enum(['neutral', 'attention', 'success', 'muted']) }),
  fields: z.array(z.strictObject({ label, value: text })).max(64),
  originalIds: z.array(extensionIdSchema).max(16).refine(distinct),
})
export type ExtensionRecord = z.infer<typeof extensionRecordSchema>

/** A bounded page in a collection, independent of calendar windows. Null
 * previousCursor starts a new snapshot; following pages must extend its exact
 * cursor. complete says whether ALL pages of that snapshot have arrived. A
 * partial or failed source remains visible even when its page is complete. */
export const extensionRecordsSnapshotSchema = z.strictObject({
  id: extensionIdSchema, title: label, cursor: extensionIdSchema,
  previousCursor: extensionIdSchema.nullable(), asOfMs: extensionTimeSchema,
  complete: z.boolean(), health: z.enum(['ready', 'partial', 'stale', 'failed']),
  summary: text,
  items: z.array(extensionRecordSchema).max(128),
  tombstones: z.array(extensionEntityVersionSchema).max(128),
}).refine(value => distinct([...value.items, ...value.tombstones].map(item => item.id)), 'duplicate-record')
  .refine(value => value.previousCursor !== value.cursor, 'invalid-record-cursor')
  .refine(value => new TextEncoder().encode(JSON.stringify(value)).length <= 262144, 'record-page-too-large')
export type ExtensionRecordsSnapshot = z.infer<typeof extensionRecordsSnapshotSchema>

/** Safe history may be restored without a plugin. Availability is computed by
 * main, never supplied by the provider or restored as live authority. */
export interface ExtensionRecordsView {
  bindingId: string
  snapshot: ExtensionRecordsSnapshot
  available: boolean
}
