import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { writerAddressSchema } from '../../src/shared/book-writer'

it('does not route a private message by reading position, proximity or a supplied file ID', () => {
  const address = { channel: 'private', recipient: 'taozi', conversation: randomUUID(), attachment: null }
  for (const attachment of [null, randomUUID()]) expect(writerAddressSchema.parse({ ...address, attachment })).toMatchObject({ attachment })
  for (const patch of [{ recipient: 'visitor' }, { channel: 'broadcast' }, { place: 'lca.place.bookstore' },
    { joined: true }, { attachment: 'doc:any' }, { conversation: '' }, { writerLocation: 'room' }]) {
    expect(writerAddressSchema.safeParse({ ...address, ...patch }).success).toBe(false)
  }
})
