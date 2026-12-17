import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { authorityCommandSchema } from '../../src/shared/world-authority'

it('limits the synthetic seat and line to an opaque, window-bound ticket and a closed choice', () => {
  const ticket = randomUUID()
  for (const cmd of [
    { type: 'developer.authority.seat', seat: 'visitor', ticket },
    { type: 'developer.authority.say', topic: 'relay', ticket },
    { type: 'developer.authority.stop', ticket },
  ]) {
    expect(authorityCommandSchema.parse(cmd)).toEqual(cmd)
    for (const patch of [{ ticket: '' }, { recipient: 'taozi' }, { program: 'tool' }, { approval: true },
      { model: 'work' }, { device: 'computer' }, { actorId: 'taozi' }, { turnId: randomUUID() },
      { visibility: 'details' }, { text: '好呀' }, { context: 'mail' }, { source: 'user' }, { seat: 'writer' }]) {
      expect(authorityCommandSchema.safeParse({ ...cmd, ...patch }).success).toBe(false)
    }
  }
  expect(authorityCommandSchema.safeParse({ type: 'developer.authority.say', ticket, topic: 'delegate' }).success).toBe(false)
})
