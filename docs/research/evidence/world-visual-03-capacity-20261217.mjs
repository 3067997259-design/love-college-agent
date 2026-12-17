// Run from the repository root. Exercises the V03 compiler at the limits of a
// single observation. No profile, network listener, delivery or external service.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createServer } from 'vite'

const loader = await createServer({
  configFile: false, envFile: false, appType: 'custom', logLevel: 'error',
  server: { middlewareMode: true, watch: null, hmr: false, ws: false },
  optimizeDeps: { noDiscovery: true, include: [] },
})
try {
  const { libraryEvidence, observe, libraryPlan } = await loader.ssrLoadModule('/scripts/fixtures/visual-scenes.ts')
  const hash = i => createHash('sha256').update('synthetic-' + i).digest('hex')
  const { source, contacts } = libraryEvidence()
  const visible = source.views[0].visible = source.cast.slice(1).map(c => c.actorId)
  while (source.cast.length < 33) {
    const i = source.cast.length, actorId = 'person:' + hash(i)
    source.cast.push({ ...source.cast[2], actorId, label: '借阅者' + i, appearanceHash: hash(i + 100) })
    visible.push(actorId)
  }
  const seed = contacts[0], current = source.origin.occurrenceId
  contacts.length = 0
  source.sequence = 8
  for (const [i, actor] of source.cast.entries()) {
    for (const other of source.cast.slice(i + 1)) {
      const pair = [actor.actorId, other.actorId]
      for (let k = 2; k <= 8; k++) {
        const eventId = k === 8 ? current : 'history-' + k
        const previous = k === 2 ? null : { eventId: 'history-' + (k - 1) }
        contacts.push({ ...seed, eventId, sequence: k, atMs: k === 8 ? 70 : k, pair, previous })
      }
    }
  }
  const full = observe({ source, contacts })
  const { figures, relations } = full.snapshot
  assert.equal(figures.length, 32)
  assert.equal(relations.length, 528)
  assert.ok(relations.every(r => r.encounter === 7))
  assert.equal(contacts.length, 3696)
  const plan = libraryPlan({ source, contacts })
  assert.ok(plan.kind === 'unsupported' && plan.limitations.includes('subjects') && !('body' in plan))

  // Lose exactly one intermediate contact. Only its own pair must lose the count.
  const [missing] = contacts.splice(155, 1)
  const partial = observe({ source, contacts }).snapshot.relations
  assert.deepEqual(partial.filter(r => r.encounter === null).map(r => r.pair), [missing.pair])
  assert.equal(partial.filter(r => r.encounter === 7).length, 527)
  contacts.push(missing)
  for (let i = 0; i < 400; i++) contacts.push({ ...contacts[i], pair: [...contacts[i].pair].reverse() })
  assert.equal(contacts.length, 4096)
  for (let i = 0; i < 4; i++) {
    contacts.reverse()
    contacts.push(...contacts.splice(0, i + 1))
    assert.equal(observe({ source, contacts }).sceneHash, full.sceneHash)
  }
  contacts.push(missing)
  assert.equal(observe({ source, contacts }), null)

  // The two-person case keeps a summary even with the longest supported chain.
  const chain = libraryEvidence()
  chain.source.sequence = 4096
  chain.contacts = Array.from({ length: 4096 }, (_, i) => ({
    ...seed, eventId: i === 4095 ? current : 'history-' + i, sequence: i + 1,
    previous: i ? { eventId: 'history-' + (i - 1) } : null, atMs: 70,
  }))
  const pair = observe(chain).snapshot
  const bytes = snapshot => Buffer.byteLength(JSON.stringify(snapshot))
  assert.equal(pair.relations[0].encounter, 4096)
  assert.ok(bytes(pair) < 1800)
  console.log(JSON.stringify({
    subjects: figures.length, relations: relations.length, meetingsPerPair: 7, unknownAfterGap: 1,
    repeatedReversedProjections: 400, reorderedChecks: 4, rejects4097: true, bodyProduced: false,
    crowdSnapshotBytes: bytes(full.snapshot), singlePairEncounter: pair.relations[0].encounter,
    pairSnapshotBytes: bytes(pair),
  }))
} finally { await loader.close() }
