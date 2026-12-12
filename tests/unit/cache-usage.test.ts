import { afterEach, expect, it, vi } from 'vitest'
import { createManualClock } from '../../src/main/clock'
import { probeCacheUsage } from '../../src/main/validation/cache-usage'

const slots = vi.hoisted(() => ['chat', 'work', 'background', 'privacy', 'chat_google', 'chat_claude'])
const append = vi.hoisted(() => vi.fn())
vi.mock('../../src/main/config/providers', async importOriginal => ({
  ...await importOriginal<typeof import('../../src/main/config/providers')>(),
  readModelProviders: async () => new Map(slots.map(slot => [slot, { base_url: 'https://synthetic.invalid/v1', api_key: 'synthetic', model: 'synthetic' }])),
}))
vi.mock('../../src/main/store/session', () => ({ openSessionStore: () => ({ records: () => [], append, close: () => {} }) }))
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); append.mockReset() })

it.each([429, 503, 0])('sends at most one synthetic request per slot when status is %i', async status => {
  const network = vi.fn(async () => {
    if (!status) throw new TypeError('offline')
    return new Response('', { status })
  })
  vi.stubGlobal('fetch', network)
  vi.stubEnv('LCA_REAL_MODEL', '1')
  vi.stubEnv('LCA_CACHE_PROBE_REPORT', '')
  const report = await probeCacheUsage('unused', 'unused', createManualClock(1))
  expect(network).toHaveBeenCalledTimes(6)
  expect(append.mock.calls.filter(([row]) => row.status === 'started')).toHaveLength(6)
  expect(append.mock.calls.some(([row]) => row.status === 'retry')).toBe(false)
  expect(report).toMatchObject({ ok: false, budget: { maxCalls: 6, calls: 6 } })
})
