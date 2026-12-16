import { z } from 'zod'

/** The writer is outside the book. Reading and attendance are not destinations.
 * These opaque handles are local to the current book window, never model credentials. */
export const writerAddressSchema = z.strictObject({
  channel: z.literal('private'),
  recipient: z.literal('taozi'),
  conversation: z.uuid(),
  attachment: z.uuid().nullable(),
})
export type WriterAddress = z.infer<typeof writerAddressSchema>
export interface BookWriterView {
  book: string
  address: WriterAddress
  /** References only. Originals still require a live authorized document read. */
  documentIds: readonly string[]
  available: boolean
}
