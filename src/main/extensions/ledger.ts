import { closeSync, existsSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, writeSync } from 'node:fs'
import { dirname } from 'node:path'
import { z } from 'zod'
import { extensionConversationSchema, extensionHashSchema, extensionIdSchema, extensionInstanceSchema, extensionOperationReceiptSchema, extensionScopeSchema, extensionSourceSchema, extensionTimeSchema } from '../../shared/extension-contract'
import { extensionDeliveryReceiptSchema, extensionEventSchema, extensionOriginalSchema } from '../../shared/extension-ports'

const binding = z.strictObject({ instance: extensionInstanceSchema, bindingId: extensionIdSchema, scope: extensionScopeSchema })
const publication = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('event'), event: extensionEventSchema }),
  z.strictObject({ kind: z.literal('original'), original: extensionOriginalSchema }),
  z.strictObject({ kind: z.literal('retire'), sources: z.array(extensionSourceSchema).min(1).max(16) }),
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
])
export type ExtensionFact = z.infer<typeof extensionFactSchema>
export type ExtensionFactBinding = z.infer<typeof binding>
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
