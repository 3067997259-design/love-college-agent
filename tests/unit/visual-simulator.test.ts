import { afterEach, describe, expect, it } from 'vitest'
import { visualSimulator } from '../../scripts/fixtures/visual-simulator'
import { systemClock } from '../../src/main/clock'
import { markedPng } from '../../src/main/developer/illustration-png'
import { renderBody } from '../../src/main/world/atelier/protocol'
import { simulatorClient } from '../../src/main/world/atelier/transport'

const cleanup: Array<() => Promise<void>> = []
afterEach(async () => { for (const close of cleanup.splice(0)) await close() })
const qingxi = { request: '以桃子的视角，看到书架间踮着脚尖够书的晴汐。', context: {
  place: 'library', observer: '桃子', subject: '晴汐', encounter: 2, time: 'afternoon', emotion: '意外重逢时的短暂迟疑',
} }
async function fixture() {
  const sim = await visualSimulator(() => markedPng(80, 50))
  cleanup.push(sim.close)
  const client = simulatorClient(sim.endpoint, systemClock)
  const signal = new AbortController().signal
  const submit = (body = qingxi) => client.submit('V02:manual-key', renderBody(body), signal, () => {})
  return { sim, client, submit, signal }
}
describe('V02 local wire transport', () => {
  it('preserves exact body, Unicode lengths, optional fields and flat scalar context', () => {
    const valid = { request: '边'.repeat(94) + '\n\n', context: { ok: true, maybe: null, count: 1e12, label: '🍑'.repeat(160) } }
    for (const body of [qingxi, valid, { request: '  海风。 ' }, { request: '🍑'.repeat(96) }]) {
      expect(renderBody(body)).toEqual(JSON.stringify(body))
    }
    for (const patch of [{ request: ' ' }, { request: '🍑'.repeat(97) }, { request: 'a\nb\nc\n' }, { request: '\n\tb' },
      { x: 1 }, { workflow: 'designer' }, { context: { text: 'a'.repeat(161) } }, { context: { number: 1e13 } },
      { context: { points: [1, 2] } }, { context: { chart: { x: 1 } } }, { context: { constructor: 'x' } },
      { context: { 'bad key': 1 } }, { context: Object.fromEntries(Array.from({ length: 17 }, (_, i) => ['f' + i, i])) }]) {
      expect(() => renderBody({ ...qingxi, ...patch })).toThrow()
    }
  })

  it.each(['wrong-proof', 'no-proof', 'redirect-health', 'switch'] as const)('sends no bearer to %s', async mode => {
    const { sim, submit } = await fixture()
    sim.control.mode = mode
    await expect(submit()).rejects.toThrow()
    expect(sim.stats).toMatchObject({ health: 1, posts: 0, starts: 0, unverified: 0, authorized: 0, traps: 0 })
  })
  it('rejects configurable hosts and any non-fixture token', () => {
    const local = { port: 8123, token: 'synthetic-' + '1'.repeat(64) }
    for (const bad of [{ token: 'a'.repeat(64) }, { port: 443 }, { host: 'example.test' }, { path: '/api/runs' }]) {
      expect(() => simulatorClient({ ...local, ...bad }, systemClock)).toThrow()
    }
  })
  it('reuses the same accepted job across concurrent calls and versions, never follows redirects', async () => {
    const { client, submit, signal, sim } = await fixture()
    const concurrent = await Promise.all([submit(), submit()])
    expect(concurrent.map(row => row.http).sort()).toEqual([200, 202])
    const first = concurrent[0].locator
    expect(concurrent[1].locator).toEqual(first)
    sim.control.release = 'V2'
    expect((await submit()).locator).toEqual(first)
    await expect(submit({ ...qingxi, request: '改动正文' })).rejects.toMatchObject({ code: 'conflict' })
    expect((await client.status(first, signal)).state).toBe('delivered')
    expect(await client.image(first, signal)).toEqual(markedPng(80, 50))
    sim.control.mode = 'redirect-post'
    await expect(submit()).rejects.toThrow()
    expect(sim.stats).toEqual({ health: 7, authorized: 7, posts: 5, starts: 1, polls: 1, gets: 1, unverified: 0, traps: 0 })
    expect(sim.posted[0].body).toBe(JSON.stringify(qingxi))
  })
  it('demonstrates manual same-key POST recovery after losing an acknowledgement, separately from read-only GET', async () => {
    const { sim, submit } = await fixture()
    sim.control.mode = 'drop-accepted'
    await expect(submit()).rejects.toThrow()
    expect(sim.stats).toMatchObject({ posts: 1, starts: 1, polls: 0 })
    sim.control.mode = 'normal'
    const existing = await submit()
    expect(existing).toMatchObject({ http: 200, locator: { id: [...sim.runs.values()][0].id } })
    expect(sim.stats).toMatchObject({ posts: 2, starts: 1, polls: 0 })
  })
})
