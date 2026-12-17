import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { markedPng } from '../../src/main/developer/illustration-png'
import { systemClock } from '../../src/main/clock'
import { digest } from '../../src/main/life/ledger'
import { simulatorClient } from '../../src/main/world/atelier/transport'
import { visualSimulator } from './visual-simulator'
import { inspectRehearsal, rehearsalKit, type ReviewFiles, type RehearsalKit } from './visual-preflight'

export { inspectRehearsal, rehearsalKit }

type Card = RehearsalKit['cards'][number]
export async function rehearse(kit = rehearsalKit()) {
  const sim = await visualSimulator(release => markedPng(144, 90, Number(release.slice(1)), true))
  try {
    const client = simulatorClient(sim.endpoint, systemClock)
    const signal = new AbortController().signal
    const rows: Array<{ id: string; release: string; bodyHash: string; rawHash: string }> = []
    let sends = 0
    async function one(card: Card) {
      const key = randomUUID()
      const body = JSON.stringify(card.payload)
      assert.equal(digest(body), card.bodyHash)
      const reply = await client.submit(key, body, signal, () => { sends++ })
      assert.equal(reply.http, 202)
      assert.equal(reply.state, 'queued')
      assert.equal(reply.locator.release, sim.control.release)
      assert.equal(sim.posted.at(-1)?.body, body)
      const common = { expected: { version: 'lca.v04-review/1', kitHash: kit.kitHash, expectedRelease: reply.locator.release,
        expectedKeyHash: digest(key), caseId: card.id, expectedBodyHash: card.bodyHash, maxActions: 0, reportedActions: 0 },
        order: { key, body: card.payload },
        acceptance: { key, ...reply.locator, state: reply.state, http: reply.http } }
      const get = async () => {
        const polled = await client.status(reply.locator, signal)
        assert.equal(polled.state, 'delivered')
        assert.ok(polled.image)
        const image = await client.image(reply.locator, signal)
        assert.equal(digest(image), polled.image.sha256)
        assert.equal(image.length, polled.image.bytes)
        const details = { ...reply.locator, http: 200, state: 'delivered', ok: true }
        const files: ReviewFiles = { ...common, status: { ...details, ready: true },
          delivery: { ...details, width: polled.image.width, height: polled.image.height, sha256: polled.image.sha256 },
          picture: () => image }
        const review = inspectRehearsal(files, kit)
        assert.equal(review.code, 'verified-files')
        assert.equal(review.mayAdopt, false)
        return { imageHash: polled.image.sha256, review }
      }
      const initial = await get()
      rows.push({ id: card.id, release: reply.locator.release, bodyHash: card.bodyHash, rawHash: initial.imageHash })
      return async () => { assert.deepEqual(await get(), initial) }
    }
    const [a, b, ...rest] = kit.cards
    assert.equal(a.bodyHash, b.bodyHash)
    const claimA = await one(a)
    sim.control.release = 'V2'
    await claimA()
    const claimB = await one(b)
    sim.control.release = 'V1'
    await claimB()
    await claimA()
    assert.notEqual(rows[0].rawHash, rows[1].rawHash)
    assert.deepEqual([sends, sim.stats.starts, sim.stats.posts, sim.stats.gets], [2, 2, 2, 5])
    for (const card of rest) await one(card)
    assert.equal(sim.stats.posts, kit.cards.length)
    assert.equal(new Set(sim.posted.map(r => r.key)).size, kit.cards.length)
    assert.equal(sim.stats.starts, kit.cards.length)
    assert.equal(sim.stats.unverified + sim.stats.traps, 0)
    const successes = { ...sim.stats }
    // One deliberately lost acknowledgement. Never reuse the key as a lookup.
    sim.control.mode = 'drop-accepted'
    await assert.rejects(client.submit(randomUUID(), JSON.stringify(a.payload), signal, () => { sends++ }))
    assert.equal(sim.stats.starts, successes.starts + 1)
    assert.equal(sim.stats.posts, successes.posts + 1)
    assert.equal(sim.stats.polls, successes.polls)
    assert.equal(sim.stats.gets, successes.gets)
    assert.equal(sends, successes.posts + 1)
    return { simulation: true, results: rows, newOrders: successes.starts, reclaimedByGet: successes.gets - successes.starts,
      withheld: kit.blocked.length, lostAcknowledgements: 1, retriesAfterLoss: 0, realOrders: 0, realModelActions: 0 }
  } finally { await sim.close() }
}
