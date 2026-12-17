import { describe, expect, it } from 'vitest'
import { extensionDigest as hash } from '../../dsh/lca-bridge/v2-files.js'
import { book, libraryEvidence, look, observe, qingxi, visitor } from '../../scripts/fixtures/visual-scenes'
import { compileScene } from '../../src/main/world/atelier/compile'
import type { VisualContact } from '../../src/shared/visual-scene'

describe('V03 select only a witnessed, event-era view', () => {
  it('reverses the camera without making the viewer a visible person or moving the emotion', () => {
    const evidence = libraryEvidence()
    const first = observe(evidence)!, reverse = observe(evidence, qingxi)!
    expect(first.snapshot.scene.subjects).toEqual([{ actorId: qingxi, appearanceHash: look.qingxi }])
    expect(first.snapshot.observer?.actorId).toBe('taozi')
    expect(first.snapshot.emotion).toEqual(evidence.source.views[0].emotion)
    expect(first.snapshot.relations[0]).toMatchObject({ pair: ['taozi', qingxi], encounter: 2 })
    expect(reverse.snapshot.relations[0]).toMatchObject({ pair: [qingxi, 'taozi'], encounter: 2 })
    expect(reverse.snapshot.scene.subjects).toEqual([{ actorId: 'taozi', appearanceHash: look.taozi }])
    expect(reverse.snapshot.observer?.actorId).toBe(qingxi)
    expect(reverse.snapshot.emotion).toBeNull()
    expect(first.sceneHash).not.toBe(reverse.sceneHash)
    expect(first.sceneHash).toBe(hash(first.snapshot))
    expect(JSON.stringify(first.snapshot)).not.toContain(visitor)
    expect(Object.isFrozen(first.snapshot.figures[0])).toBe(true)
    expect(Object.isFrozen(first.snapshot.relations[0].pair)).toBe(true)
    expect(() => { first.snapshot.figures[0].revision++ }).toThrow()
    expect(observe(evidence)?.sceneHash).toBe(first.sceneHash)
  })
  it('preserves every action, position, appearance and distinct relationship on the same page', () => {
    const evidence = libraryEvidence()
    evidence.source.views[0].visible.push(visitor)
    const compiled = observe(evidence)!
    expect(compiled.snapshot.relations.map(r => [r.pair, r.encounter])).toEqual([
      [['taozi', qingxi], 2], [['taozi', visitor], 1], [[qingxi, visitor], null],
    ])
    expect(compiled.snapshot.figures).toEqual(evidence.source.cast.slice(1))
    expect(compiled.snapshot.scene.subjects[1]).toEqual({ actorId: visitor, appearanceHash: look.visitor })
    expect(compiled.snapshot.figures[1]).toMatchObject({ action: 'turn-around', position: 'window' })
    expect(observe(evidence, visitor)!.snapshot.relations[0].encounter).toBeNull()
  })
  it('keeps the original page across a new appearance, changed name, order and corrected revision', () => {
    const evidence = libraryEvidence()
    const early = observe(evidence)!
    evidence.source.cast[2].label = '晴汐'
    evidence.source.cast.reverse()
    expect(observe(evidence)!.sceneHash).toBe(early.sceneHash)
    const later = evidence.source.cast[1]
    Object.assign(later, { label: '晓晴', appearanceHash: look.changed, revision: 2 })
    evidence.source.revision++
    const now = observe(evidence)!
    expect(now.sceneHash).not.toBe(early.sceneHash)
    expect(now.snapshot.figures[0].actorId).toBe(early.snapshot.figures[0].actorId)
    expect(early.snapshot.figures[0]).toMatchObject({ label: '晴汐', appearanceHash: look.qingxi, revision: 1 })
    expect(now.snapshot.figures[0]).toMatchObject({ label: '晓晴', appearanceHash: look.changed, revision: 2 })
    expect(observe(evidence, 'taozi', 3)).toBeNull()
  })
  it('refuses a different book, retired scene, wrong event, future moment or silent substitution', () => {
    const evidence = libraryEvidence(), { origin, revision } = evidence.source
    const selection = { observer: 'taozi', origin, revision }
    const resolver = { book, clock: { nowMs: () => origin.atMs }, read: () => evidence, allows: () => true }
    expect(compileScene(selection, resolver)).not.toBeNull()
    for (const patch of [{ read: () => null }, { allows: () => false }, { clock: { nowMs: () => 69 } }, { book: hash('another') }]) {
      expect(compileScene(selection, { ...resolver, ...patch })).toBeNull()
    }
    for (const patch of [{ visitId: 'new' }, { occurrenceId: 'other' }, { worldId: 'other' }, { packVersion: '2.0.0' }, { atMs: 30 }]) {
      expect(compileScene({ ...selection, origin: { ...origin, ...patch } }, resolver)).toBeNull()
    }
    expect(compileScene({ ...selection, observer: 'user' }, resolver)).toBeNull()
  })
  it('refuses a missing cast member, duplicate identity, unseen observer, private thought or wrong source', () => {
    for (const change of [
      (e: ReturnType<typeof libraryEvidence>) => { e.source.cast.splice(1, 1) },
      e => { e.source.views.push(e.source.views[0]) }, e => { e.source.cast.push(e.source.cast[1]) },
      e => { e.source.views[0].visible.push('taozi') }, e => { e.source.views[0].emotion!.atEvent = 'different' },
      e => { e.source.views[0].emotion!.owner = visitor },
      e => { Object.assign(e.source.views[0].emotion!, { owner: qingxi, source: 'unspoken' }) },
    ] as ((e: ReturnType<typeof libraryEvidence>) => void)[]) {
      const evidence = libraryEvidence()
      change(evidence)
      expect(observe(evidence)).toBeNull()
    }
    expect(observe(libraryEvidence(), 'person:' + hash('elsewhere'))).toBeNull()
  })
})

describe('V03 contacts are pair-specific and ordered at the original event', () => {
  it('deduplicates reversed projections, unrelated books and future or later same-tick contacts', () => {
    const evidence = libraryEvidence(), early = observe(evidence)!
    const r = evidence.contacts[0]
    evidence.contacts.push({ ...r, pair: [qingxi, 'taozi'] }, { ...r, eventId: 'other', book: hash('other') },
      { ...r, eventId: 'other', worldId: 'another' }, { ...r, eventId: 'later', sequence: 6, atMs: 70 },
      { ...r, eventId: 'future', sequence: 3, atMs: 71 })
    evidence.contacts.reverse()
    expect(observe(evidence)?.sceneHash).toBe(early.sceneHash)
    evidence.contacts.at(-1)!.previous = 'unknown'
    expect(observe(evidence)).toBeNull()
  })
  it('does not extrapolate a meeting for partial history, a still life or an unwitnessed pair', () => {
    const evidence = libraryEvidence()
    evidence.contacts.shift()
    expect(observe(evidence)?.snapshot.relations[0].encounter).toBeNull()
    evidence.contacts[0].previous = null
    expect(observe(evidence)?.snapshot.relations[0].encounter).toBe(1)
    evidence.source.origin.occurrence = 'detail'
    expect(observe(evidence)?.snapshot.relations[0].encounter).toBeNull()
    evidence.source.origin.occurrence = 'event'
    evidence.contacts.length = 0
    expect(observe(evidence)?.snapshot.relations[0].encounter).toBeNull()
  })
  it('keeps only contact counts and a digest over the bounded historical chain', () => {
    const evidence = libraryEvidence()
    const rows: VisualContact[] = []
    for (let i = 1; i <= 365; i++) rows.push({
      ...evidence.contacts[0], eventId: i === 365 ? 'encounter-2' : 'contact-' + i, sequence: i,
      previous: i === 1 ? null : { eventId: 'contact-' + (i - 1) }, atMs: 70,
    })
    evidence.source.sequence = 365
    evidence.contacts = rows
    const page = observe(evidence)!
    expect(page.snapshot.relations[0].encounter).toBe(365)
    expect(JSON.stringify(page.snapshot)).not.toContain('contact-1')
    expect(Buffer.byteLength(JSON.stringify(page.snapshot))).toBeLessThan(1800)
    expect(observe({ ...evidence, contacts: Array(4097).fill(rows[0]) })).toBeNull()
  })
})
