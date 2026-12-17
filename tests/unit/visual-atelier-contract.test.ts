import { describe, expect, it } from 'vitest'
import { visualAtelierCommandSchema } from '../../src/shared/visual-atelier'

describe('VisualAtelier shared command contract', () => {
  it('accepts safe opaque commands and rejects arbitrary path or extra fields', () => {
    expect(visualAtelierCommandSchema.safeParse({ type: 'developer.visual04a.pick-root' }).success).toBe(true)
    expect(visualAtelierCommandSchema.safeParse({ type: 'developer.visual04a.check-capabilities' }).success).toBe(true)
    expect(visualAtelierCommandSchema.safeParse({
      type: 'developer.visual04a.set-enabled', enabled: true, confirmToken: 'cfm_1234567890abcdef',
    }).success).toBe(true)
    expect(visualAtelierCommandSchema.safeParse({
      type: 'developer.visual04a.submit', confirmToken: 'cfm_1234567890abcdef', redraw: true,
    }).success).toBe(true)
    expect(visualAtelierCommandSchema.safeParse({
      type: 'developer.visual04a.emit-event', event: 'after-duo',
    }).success).toBe(true)

    // Must reject path injection or unknown fields
    expect(visualAtelierCommandSchema.safeParse({
      type: 'developer.visual04a.pick-root', path: 'D:\\LCA-Atelier',
    }).success).toBe(false)
    expect(visualAtelierCommandSchema.safeParse({
      type: 'developer.visual04a.submit', confirmToken: 'short',
    }).success).toBe(false)
  })
})
