import { closeSync, existsSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, writeSync } from 'node:fs'
import { dirname } from 'node:path'
import { z } from 'zod'
import { extensionConversationSchema, extensionEntityVersionSchema, extensionHashSchema, extensionIdSchema, extensionInstanceSchema, extensionOperationReceiptSchema, extensionScopeSchema, extensionSourceSchema, extensionTimeSchema } from '../../shared/extension-contract'
import { extensionDecisionSchema, extensionDeliveryReceiptSchema, extensionEventSchema, extensionOriginalSchema, extensionScheduleSnapshotSchema } from '../../shared/extension-ports'
import { extensionRecordsSnapshotSchema } from '../../shared/extension-records'
import { EXTENSION_COMMAND_EFFECTS, extensionCommandArgsSchema } from '../../shared/extension-views'

const binding = z.strictObject({ instance: extensionInstanceSchema, bindingId: extensionIdSchema, scope: extensionScopeSchema })
const publication = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('event'), event: extensionEventSchema }),
  z.strictObject({ kind: z.literal('original'), original: extensionOriginalSchema }),
  z.strictObject({ kind: z.literal('retire'), sources: z.array(extensionSourceSchema).min(1).max(16) }),
  z.strictObject({ kind: z.literal('decision'), decision: extensionDecisionSchema }),
  z.strictObject({ kind: z.literal('decision-withdraw'), decision: extensionEntityVersionSchema }),
  z.strictObject({ kind: z.literal('schedule'), snapshot: extensionScheduleSnapshotSchema }),
  z.strictObject({ kind: z.literal('records'), snapshot: extensionRecordsSnapshotSchema }),
])
/** No text chunks, connection configuration, executable leases or UI tokens in this append-only log. */
export const extensionFactSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('publication'), binding, receipt: extensionOperationReceiptSchema, publication }),
  z.strictObject({ type: z.literal('delivery'), binding, receipt: extensionDeliveryReceiptSchema, batchId: extensionIdSchema.nullable() }),
  z.strictObject({ type: z.literal('original-input'), binding, source: extensionSourceSchema, sourceLeaseId: extensionIdSchema, grantId: extensionIdSchema,
    conversation: extensionConversationSchema, route: z.enum(['follow-main', 'isolated']), purpose: z.literal('extract'),
    start: extensionTimeSchema, end: extensionTimeSchema, sha256: extensionHashSchema, atMs: extensionTimeSchema,
    /** External originals and extraction outputs are not automatic memory experiences. */
    memoryEligible: z.literal(false) }),
  z.strictObject({ type: z.literal('input-retired'), scope: extensionScopeSchema, sessionId: extensionIdSchema, revision: extensionIdSchema, atMs: extensionTimeSchema }),
  // A presentation fact is not a reusable view token or choice proof.
  z.strictObject({ type: z.literal('decision-presented'), binding, decision: extensionEntityVersionSchema, optionsHash: extensionHashSchema,
    presentationId: extensionIdSchema, clientId: extensionIdSchema, conversation: extensionConversationSchema, atMs: extensionTimeSchema }),
  z.strictObject({ type: z.literal('decision-choice'), binding, decision: extensionDecisionSchema, optionKey: extensionIdSchema,
    presentationId: extensionIdSchema, conversation: extensionConversationSchema, receipt: extensionOperationReceiptSchema }),
  z.strictObject({ type: z.literal('decision-operation'), binding, receipt: extensionOperationReceiptSchema, receivedAtMs: extensionTimeSchema }),
  z.strictObject({ type: z.literal('command-invocation'), binding, commandId: extensionIdSchema, effect: z.enum(EXTENSION_COMMAND_EFFECTS),
    args: extensionCommandArgsSchema, presentationId: extensionIdSchema.nullable(), conversation: extensionConversationSchema, receipt: extensionOperationReceiptSchema }),
  z.strictObject({ type: z.literal('command-operation'), binding, receipt: extensionOperationReceiptSchema, receivedAtMs: extensionTimeSchema }),
])
export type ExtensionFact = z.infer<typeof extensionFactSchema>
export type ExtensionFactBinding = z.infer<typeof binding>
export type ExtensionPublication = z.infer<typeof publication>
export function openExtensionLedger(path: string) {
  mkdirSync(dirname(path), { recursive: true })
  if (lstatSync(dirname(path)).isSymbolicLink()) throw new Error('EXTENSION_LEDGER_INVALID')
  if (existsSync(path) && (lstatSync(path).isSymbolicLink() || !lstatSync(path).isFile() || lstatSync(path).nlink !== 1 || lstatSync(path).size > 32 * 1024 * 1024)) throw new Error('EXTENSION_LEDGER_INVALID')
  const text = existsSync(path) ? readFileSync(path, 'utf8') : ''
  // A torn write is preserved and fails closed; never silently discard the last operation.
  if (text && !text.endsWith('\n')) throw new Error('EXTENSION_LEDGER_INCOMPLETE')
  const rows = text.split('\n').filter(Boolean).map(line => extensionFactSchema.parse(JSON.parse(line)))
  let bytes = Buffer.byteLength(text), failed = false
  return { records: (): readonly ExtensionFact[] => rows,
    append(input: ExtensionFact) {
      if (failed) throw new Error('EXTENSION_LEDGER_UNAVAILABLE')
      const row = extensionFactSchema.parse(input), line = Buffer.from(JSON.stringify(row) + '\n')
      if (bytes + line.length > 32 * 1024 * 1024) throw new Error('EXTENSION_LEDGER_FULL')
      let fd: number | undefined
      try {
        if (lstatSync(dirname(path)).isSymbolicLink() || existsSync(path) && lstatSync(path).isSymbolicLink()) throw new Error('EXTENSION_LEDGER_INVALID')
        fd = openSync(path, 'a', 0o600)
        const stat = fstatSync(fd), current = lstatSync(path)
        if (!stat.isFile() || stat.nlink !== 1 || stat.size !== bytes || stat.ino !== current.ino || stat.dev !== current.dev) throw new Error('EXTENSION_LEDGER_CHANGED')
        let written = 0
        while (written < line.length) { const count = writeSync(fd, line, written, line.length - written); if (!count) throw new Error('EXTENSION_LEDGER_INCOMPLETE'); written += count }
        fsyncSync(fd); rows.push(row); bytes += line.length
      } catch (error) { failed = true; throw error } finally { if (fd !== undefined) closeSync(fd) }
    },
  }
}
