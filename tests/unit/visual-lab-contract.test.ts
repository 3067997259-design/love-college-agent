import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { visualLabCommandSchema } from '../../src/shared/visual-lab'

it('allows only a local order and closed actions, never provider input or credentials', () => {
  const cmd = { type: 'developer.visual.order', action: 'submit', operationId: randomUUID() }
  expect(visualLabCommandSchema.parse(cmd)).toEqual(cmd)
  for (const bad of [{ operationId: 'foreign-id' }, { url: 'http://localhost' }, { request: '私人文字' },
    { context: {} }, { token: 'secret' }, { action: 'retry' }, { action: 'enable' }, { runId: randomUUID() }]) {
    expect(visualLabCommandSchema.safeParse({ ...cmd, ...bad }).success).toBe(false)
  }
})
