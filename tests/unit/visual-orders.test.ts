import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { openArtifactFacts } from '../../src/main/artifacts/facts'
import { worldScenesRuntimePath } from '../../src/main/world/scenes-history'
import { digest } from '../../src/main/life/ledger'
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { libraryComposition, libraryEvidence, libraryWorkflow, qingxi, qingxiBody } from '../../scripts/fixtures/visual-scenes'
import { visualSimulator } from '../../scripts/fixtures/visual-simulator'
import type { IllustrationScene, VisualLabCommand, VisualOrderView } from '../../src/shared'
import { createManualClock, systemClock } from '../../src/main/clock'
import { openArtifactBudget } from '../../src/main/artifacts/budget'
import { createIllustrationAlbum } from '../../src/main/world/illustrations'
import { markedPng } from '../../src/main/developer/illustration-png'
import { coastBody } from '../../src/main/world/atelier/protocol'
import { simulatorClient } from '../../src/main/world/atelier/transport'
import { openVisualOrders } from '../../src/main/world/atelier/orders'
import { coast, shop } from '../../src/main/life/story'

const owner = { userId: 'local-user', characterId: 'default-character' }
const scene: IllustrationScene = { schemaVersion: 1, worldId: 'local', book: 'a'.repeat(64), packId: coast,
  packVersion: '1.0.0', placeId: coast, visitId: 'trip-1', occurrence: 'detail', occurrenceId: 'detail-1',
  atMs: 70, observer: 'taozi', subjects: [] }
const command = (operationId = randomUUID() as string, action: 'submit' | 'reconcile' | 'stop' | 'withdraw' = 'submit') =>
  ({ type: 'developer.visual.order', action, operationId } as const satisfies VisualLabCommand)
const cleanup: (() => Promise<void>)[] = []
afterEach(async () => { for (const close of cleanup.splice(0)) await close() })
const observe = (fn: () => void) => vi.waitFor(fn, { timeout: 4000, interval: 5 })

async function fixture(limit = 8, input?: {
  initial: IllustrationScene; composition: NonNullable<Parameters<typeof openVisualOrders>[0]['composition']>; width?: number
}) {
  const home = mkdtempSync(join(tmpdir(), 'order-'))
  const clock = createManualClock(100)
  const sim = await visualSimulator(release => markedPng(input?.width ?? 96, 60, Number(release.slice(1)), true))
  const first = input?.initial ?? scene
  let enabled = true, blocked = false, current = first
  const instances: Array<() => void> = []
  function open(name = 'primary', endpoint = sim.endpoint) {
    const root = join(home, name)
    const budget = openArtifactBudget({ root: join(root, 'budget'), clock, atomic: fn => fn() })
    if (budget.policy().dailyCalls !== limit) budget.configure({ dailyCalls: limit, dailyMaximum: null })
    const album = createIllustrationAlbum({ root, clock, owner, review: true, blocked: () => blocked,
      title: item => enabled && item.book === first.book ? input ? '图书馆' : '海边' : null })
    const client = simulatorClient(endpoint, systemClock)
    const service = openVisualOrders({ root, owner, budget, album, clock, client, scene: () => current,
      composition: input?.composition, allows: item => enabled && item.book === first.book, blocked: () => blocked, changed: () => {} })
    const close = () => { service.close(); album.close() }
    instances.push(close)
    const last = () => service.view().orders.at(-1)!
    const seen = (expected: Partial<VisualOrderView>) => observe(() => expect(last()).toMatchObject(expected))
    const count = () => budget.todaySummary().reservedCalls
    return { service, album, close, budget, last, seen, count, root, send: service.command }
  }
  cleanup.push(async () => {
    for (const close of instances) close()
    await sim.close()
    rmSync(home, { recursive: true, force: true })
  })
  return { ...open(), open, home, sim, clock, setAllowed: (next: boolean) => { enabled = next },
    block: (next: boolean) => { blocked = next }, setScene: (next: IllustrationScene) => { current = next } }
}

describe('V02 synthetic orders', () => {
  it('B1 blocks disabled, budget, revoked and unsupported input before transport', async () => {
    const f = await fixture(0)
    expect(f.send(command())).toBe(true)
    expect(f.last()).toMatchObject({ state: 'failed', error: 'budget', reservation: null })
    f.block(true)
    expect(f.send(command())).toBe(false)
    f.block(false)
    f.setAllowed(false)
    expect(f.send(command())).toBe(false)
    f.setAllowed(true)
    f.setScene({ ...scene, placeId: shop })
    expect(f.send(command())).toBe(true)
    expect(f.last()).toMatchObject({ state: 'failed', error: 'unsupported', reservation: null })
    expect(f.send({ type: 'developer.visual.disable' })).toBe(true)
    expect(f.send(command())).toBe(false)
    f.close()
    expect(f.open().send(command())).toBe(false)
    expect(f.sim.stats.health).toBe(0)
    expect(f.count()).toBe(0)
  })
  it('B1 keeps unsupported people, POV and places out of the coastal workflow', () => {
    const a = { actorId: 'person:' + 'a'.repeat(64), appearanceHash: '1'.repeat(64) }
    const b = { ...a, actorId: 'person:' + 'b'.repeat(64) }
    for (const patch of [{ subjects: [a] }, { subjects: [a, b] }, { observer: a.actorId },
      { placeId: 'lca.place.library' }, { placeId: shop }]) expect(() => coastBody({ ...scene, ...patch })).toThrow()
    expect(coastBody(scene)).not.toMatch(/trip-|detail-|book|taozi/)
  })
  it.each(['wrong-proof', 'close-health', 'redirect-health'] as const)('B1 releases holds before POST on %s', async mode => {
    const f = await fixture()
    f.sim.control.mode = mode
    f.send(command())
    await f.seen({ state: 'failed', reservation: 'released', receipt: false })
    expect(f.sim.stats).toMatchObject({ unverified: 0, authorized: 0, posts: 0, starts: 0 })
    expect(f.count()).toBe(0)
  })
  it('B1 never authenticates a new socket on FIN, accounting for the send boundary race', async () => {
    const f = await fixture()
    f.sim.control.mode = 'switch'
    f.send(command())
    await observe(() => expect(f.service.busy()).toBe(false))
    const records = readdirSync(f.root, { recursive: true, encoding: 'utf8' }).find(path => path.endsWith('visual-orders.jsonl'))!
    const sent = readFileSync(join(f.root, records), 'utf8').includes('"sent":true')
    expect(f.last()).toMatchObject(sent ? { state: 'unknown', reservation: 'uncertain' } : { state: 'failed', reservation: 'released' })
    expect(f.sim.stats).toMatchObject({ unverified: 0, authorized: 0, posts: 0, starts: 0 })
  })
  it('B2 binds one accepted release across polling, switch, explicit redraw, rollback and restart', async () => {
    const f = await fixture(3)
    const first = command()
    f.sim.control.mode = 'queued'
    expect(f.send(first)).toBe(true)
    expect(f.send(first)).toBe(true)
    await f.seen({ state: 'queued', release: 'V1', reservation: 'charged' })
    await observe(() => expect(f.sim.stats.polls).toBe(1))
    f.sim.control.release = 'V2'
    f.sim.control.mode = 'running'
    f.clock.advanceBy(1000)
    await f.seen({ state: 'running', release: 'V1' })
    f.sim.control.mode = 'normal'
    f.clock.advanceBy(1000)
    await f.seen({ state: 'ready', release: 'V1' })
    f.send(command())
    await f.seen({ state: 'ready', release: 'V2' })
    f.sim.control.release = 'V1'
    f.send(command())
    await f.seen({ state: 'ready', release: 'V1' })
    expect(f.album.view('book')!.cards.map(c => c.release)).toEqual(['V1', 'V2', 'V1'])
    expect(f.album.archive()).toEqual([])
    expect(f.sim.stats).toMatchObject({ posts: 3, starts: 3, polls: 5, gets: 3 })
    expect(f.count()).toBe(3)
    expect(new Set(f.sim.posted.map(p => p.key)).size).toBe(3)
    expect(new Set(f.sim.posted.map(p => p.body))).toEqual(new Set([coastBody(scene)]))
    f.close()
    const reopened = f.open()
    expect(reopened.send(first)).toBe(true)
    f.setScene({ ...scene, visitId: 'different-trip' })
    expect(reopened.send(first)).toBe(false)
    expect(reopened.count()).toBe(3)
    expect(reopened.album.view('book')?.total).toBe(3)
    expect(JSON.stringify(reopened.service.view())).not.toMatch(/synthetic-|request|locator|secret|token|image_url|trip-1/)
    for (const path of readdirSync(f.root, { recursive: true, encoding: 'utf8' })) if (path.endsWith('.jsonl')) {
      expect(readFileSync(join(f.root, path), 'utf8')).not.toContain(f.sim.endpoint.token)
    }
  })

  it.each(['drop-accepted', '503', 'redirect-post', 'bad-json', 'false-ready', 'wrong-url'] as const)(
    'B3 leaves %s without a valid receipt unresolved and never resends', async mode => {
      const f = await fixture()
      f.sim.control.mode = mode
      const cmd = command()
      f.send(cmd)
      await f.seen({ state: 'unknown', receipt: false, reservation: 'uncertain' })
      const before = { ...f.sim.stats }
      f.close()
      f.sim.control.mode = 'normal'
      const next = f.open()
      expect(next.send({ ...cmd, action: 'reconcile' })).toBe(false)
      expect(next.send(cmd)).toBe(true)
      f.clock.advanceBy(100_000)
      expect(f.sim.stats).toEqual(before)
      expect(next.count()).toBe(1)
      expect(next.album.view('book')).toBeUndefined()
    })
  it('B3 uses only the original GET after restart and refuses a different server identity', async () => {
    const f = await fixture()
    const cmd = command()
    f.sim.control.mode = 'drop-status'
    f.send(cmd)
    await f.seen({ state: 'unknown', receipt: true, release: 'V1', reservation: 'uncertain' })
    f.close()
    const foreign = f.open('primary', { port: f.sim.endpoint.port, token: 'synthetic-' + 'd'.repeat(64) })
    expect(foreign.send({ ...cmd, action: 'reconcile' })).toBe(false)
    foreign.close()
    const next = f.open()
    f.sim.control.mode = 'normal'
    f.sim.control.release = 'V2'
    expect(next.send({ ...cmd, action: 'reconcile' })).toBe(true)
    await next.seen({ state: 'ready', reservation: 'charged', release: 'V1', upstreamCalls: null, upstreamCost: null })
    expect(f.sim.stats).toMatchObject({ posts: 1, starts: 1, polls: 2, gets: 1 })
    expect(next.count()).toBe(1)
  })
  it.each(['hold-accept', 'hold'] as const)('B3 reopens a crash snapshot at %s without posting or automatically fetching', async mode => {
    const f = await fixture()
    const cmd = command()
    f.sim.control.mode = mode
    expect(f.send(cmd)).toBe(true)
    await observe(() => expect(mode === 'hold-accept' ? f.sim.stats.starts : f.sim.stats.gets).toBe(1))
    cpSync(f.root, join(f.home, 'crash'), { recursive: true })
    f.close()
    f.sim.releaseHeld()
    f.sim.control.mode = 'normal'
    const copy = f.open('crash')
    expect(copy.last()).toMatchObject({ state: 'unknown', reservation: 'uncertain', receipt: mode === 'hold' })
    expect(copy.count()).toBe(1)
    expect(copy.album.view('book')).toBeUndefined()
    expect(copy.send({ ...cmd, action: 'reconcile' })).toBe(mode === 'hold')
    if (mode === 'hold') await copy.seen({ state: 'ready', reservation: 'charged' })
    expect(f.sim.stats).toMatchObject({ starts: 1, posts: 1, polls: mode === 'hold' ? 2 : 0 })
    expect(copy.count()).toBe(1)
  })
  it.each(['429', '409', 'failed', 'rejected', 'unknown'] as const)('B4 distinguishes refusals from attempts on %s', async mode => {
    const f = await fixture(1)
    f.sim.control.mode = mode
    const cmd = command()
    expect(f.send(cmd)).toBe(true)
    const refused = mode === '409' || mode === '429'
    await f.seen({ state: refused ? 'failed' : mode, reservation: refused ? 'released' : mode === 'unknown' ? 'uncertain' : 'charged',
      error: mode === '429' ? 'not-accepted' : mode === '409' ? 'conflict' : mode })
    f.clock.advanceBy(100_000)
    expect(f.send(cmd)).toBe(true)
    expect(f.count()).toBe(refused ? 0 : 1)
    expect(f.sim.stats).toMatchObject({ posts: 1, starts: refused ? 0 : 1, gets: 0 })
    expect(f.album.view('book')).toBeUndefined()
    if (!refused) {
      f.send(command())
      expect(f.last()).toMatchObject({ state: 'failed', error: 'budget' })
      expect(f.sim.stats.posts).toBe(1)
    }
  })
  it('B4 bounds the wait by the shared clock and does not silently restart at timeout', async () => {
    const f = await fixture()
    f.sim.control.mode = 'running'
    f.send(command())
    await f.seen({ state: 'running', receipt: true })
    f.clock.advanceBy(999)
    expect(f.sim.stats.polls).toBe(1)
    f.clock.advanceBy(59001)
    expect(f.last()).toMatchObject({ state: 'unknown', error: 'timeout', reservation: 'uncertain' })
    f.clock.advanceBy(100_000)
    expect(f.sim.stats).toMatchObject({ posts: 1, polls: 1, gets: 0 })
    expect(f.service.busy()).toBe(false)
  })
  it.each(['stop', 'withdraw', 'disable', 'retire', 'book', 'close'] as const)(
    'B4 late delivery after %s grants no picture or replacement order', async reason => {
      const f = await fixture()
      const cmd = command()
      f.sim.control.mode = 'hold'
      f.send(cmd)
      await observe(() => expect(f.sim.stats.gets).toBe(1))
      if (reason === 'retire') f.service.retire()
      else if (reason === 'book') f.setAllowed(false)
      else if (reason === 'close') f.service.close()
      else if (reason === 'disable') expect(f.send({ type: 'developer.visual.disable' })).toBe(true)
      else expect(f.send({ ...cmd, action: reason })).toBe(true)
      f.sim.releaseHeld()
      await f.seen({ state: reason === 'stop' || reason === 'close' ? 'stopped' : 'retired', reservation: 'uncertain' })
      f.setAllowed(true)
      expect(f.album.view('book')).toBeUndefined()
      expect(f.album.archive()).toEqual([])
      if (reason !== 'stop') expect(f.send({ ...cmd, action: 'reconcile' })).toBe(false)
      expect(f.sim.stats).toMatchObject({ starts: 1, posts: 1, gets: 1 })
      expect(f.count()).toBe(1)
    })
  it.each(['wrong-id', 'wrong-release', 'dimensions', 'digest', 'size', 'wrong-mime', 'bad-png', 'missing',
    'missing-status', 'oversize'] as const)('B5 rejects %s while preserving an earlier accepted plate', async mode => {
    const f = await fixture()
    f.send(command())
    await f.seen({ state: 'ready' })
    const { viewToken } = f.album.view('book')!.cards[0]
    expect(f.album.readUser({ viewToken, offset: 0 }, 'book').ok).toBe(true)
    expect(f.album.command({ type: 'illustration.decide', action: 'keep', viewToken }, 'book')).toBe(true)
    const saved = f.album.archive()
    f.sim.control.mode = mode
    f.send(command())
    const mismatch = mode === 'wrong-id' || mode === 'wrong-release'
    await f.seen({ state: mismatch ? 'unknown' : 'failed', receipt: true, release: 'V1',
      reservation: mismatch ? 'uncertain' : 'charged', error: mismatch ? 'receipt' : mode.startsWith('missing') ? 'missing' : 'integrity' })
    expect(f.album.archive()).toEqual(saved)
    expect(f.album.view('book')!.cards).toHaveLength(1)
    expect(f.sim.stats).toMatchObject({ posts: 2, starts: 2, polls: 2, gets: mismatch || mode === 'missing-status' ? 1 : 2 })
    expect(f.count()).toBe(2)
  })
})

describe('V03 composition through the same reservations, simulator and local album', () => {
  it('can still claim an interrupted V02 order without upgrading its facts or repeating the POST', async () => {
    const f = await fixture()
    f.close()
    const client = simulatorClient(f.sim.endpoint, systemClock)
    const old = command(), taskId = randomUUID()
    const held = f.budget.reserve(taskId)
    const body = '{"request":"海岸，潮水漫过沙滩。画面中没有人物。","workflow":"lca-scene","context":{"place":"coast"}}'
    const receipt = await client.submit('original-v02', body, new AbortController().signal, () => {})
    f.budget.charge(held.id)
    f.budget.uncertain(held.id)
    const original = { kind: 'order', operationId: old.operationId, taskId, ledgerId: f.budget.id,
      service: client.binding, scene, intentHash: digest(body), atMs: f.clock.nowMs(), image: null, error: null }
    const log = openArtifactFacts(join(f.root, worldScenesRuntimePath(owner)), 'visual-orders', z.record(z.string(), z.unknown()))
    log.append({ ...original, revision: 1, sent: false, state: 'created', locator: null })
    log.append({ ...original, revision: 2, sent: true, state: 'submitting', locator: null })
    log.append({ ...original, revision: 3, sent: true, state: 'queued', locator: receipt.locator })
    log.append({ ...original, revision: 4, sent: true, state: 'unknown', locator: receipt.locator, error: 'unknown' })
    const restored = f.open()
    f.sim.control.release = 'V2'
    expect(restored.send(old)).toBe(true)
    expect(restored.send(command(old.operationId, 'reconcile'))).toBe(true)
    await restored.seen({ state: 'ready', reservation: 'charged', release: 'V1' })
    expect(f.sim.stats).toMatchObject({ posts: 1, starts: 1, gets: 1 })
    expect(restored.count()).toBe(1)
    expect(log.records().every(row => !Object.hasOwn(row, 'composition') && !Object.hasOwn(row, 'snapshot'))).toBe(true)
  })
  it('submits from each point of view once, keeps the original on replay and isolates local metadata', async () => {
    const forward = libraryComposition(), reverse = libraryComposition(undefined, qingxi)
    const f = await fixture(3, { initial: forward.compiled.snapshot.scene,
      composition: scene => scene.observer === 'taozi' ? forward : reverse })
    const order = command()
    expect(f.send(order)).toBe(true)
    expect(f.send(order)).toBe(true)
    await f.seen({ state: 'ready', reservation: 'charged' })
    f.setScene(reverse.compiled.snapshot.scene)
    expect(f.send(order)).toBe(false)
    expect(f.send(command())).toBe(true)
    await f.seen({ state: 'ready', reservation: 'charged' })
    expect(f.sim.stats).toMatchObject({ posts: 2, starts: 2, gets: 2 })
    expect(f.sim.posted[0].body).toEqual(JSON.stringify(qingxiBody))
    expect(f.sim.posted[1].body).toContain('以晴汐的视角，看到过道里抱着书的桃子。')
    expect(f.count()).toBe(2)
    expect(f.album.view('book')!.total).toBe(2)
    expect(f.album.archive()).toEqual([])
    f.close()
    const fresh = f.open()
    expect(fresh.album.view('book')!.total).toBe(2)
    expect(JSON.stringify(fresh.service.view())).not.toMatch(/晴汐|桃子|person:|appearanceHash|decisionHash|referenceHash|请求|observer|lca.visual/)
    expect(f.sim.stats.starts).toBe(2)
    const path = readdirSync(f.root, { recursive: true, encoding: 'utf8' }).find(name => name.endsWith('visual-orders.jsonl'))!
    const journal = readFileSync(join(f.root, path), 'utf8')
    expect(journal).not.toMatch(/以桃子的视角|以晴汐的视角|踮着脚尖够书|referenceHash|synthetic-/)
    const rows = journal.trim().split('\n').slice(1).map(line => JSON.parse(line).data)
    expect(rows.filter(r => r.snapshot).map(r => r.snapshot)).toEqual([forward.compiled.snapshot, reverse.compiled.snapshot])
    expect(rows.filter(r => r.revision > 1).every(r => !r.snapshot)).toBe(true)
  })
  it('keeps a whole two-person frame locally and persists the reason, without reserving or contacting the simulator', async () => {
    const evidence = libraryEvidence()
    evidence.source.views[0].visible.push(evidence.source.cast[2].actorId)
    const multi = libraryComposition(evidence)
    const f = await fixture(1, { initial: multi.compiled.snapshot.scene, composition: () => multi })
    const order = command()
    expect(f.send(order)).toBe(true)
    await f.seen({ state: 'failed', reservation: null, error: 'unsupported', limitations: ['subjects'] })
    const path = readdirSync(f.root, { recursive: true, encoding: 'utf8' }).find(name => name.endsWith('visual-orders.jsonl'))!
    const row = JSON.parse(readFileSync(join(f.root, path), 'utf8').trim().split('\n').at(-1)!).data
    expect(row.snapshot).toEqual(multi.compiled.snapshot)
    expect(row.snapshot.figures.map((r: { label: string }) => r.label)).toEqual(['晴汐', '叶子'])
    expect(row.sent).toBe(false)
    expect(row.intentHash).toBeNull()
    f.close()
    const opened = f.open()
    expect(opened.last().limitations).toEqual(['subjects'])
    expect(opened.send(order)).toBe(true)
    expect(opened.count()).toBe(0)
    expect(f.sim.stats).toMatchObject({ health: 0, starts: 0, gets: 0 })
  })
  it('rejects substitution, stale revisions and expired disclosures even when the text is identical', async () => {
    const evidence = libraryEvidence()
    let current = libraryComposition(evidence)
    const f = await fixture(2, { initial: current.compiled.snapshot.scene, composition: () => current })
    expect(f.send(command())).toBe(true)
    await f.seen({ state: 'ready' })
    const { viewToken } = f.album.view('book')!.cards[0]
    expect(f.album.readUser({ viewToken, offset: 0 }, 'book').ok).toBe(true)
    expect(f.album.command({ type: 'illustration.decide', action: 'keep', viewToken }, 'book')).toBe(true)
    const original = f.album.archive()
    expect(original).toHaveLength(1)
    const once = command()
    f.sim.control.mode = 'hold'
    expect(f.send(once)).toBe(true)
    await observe(() => expect(f.sim.stats.gets).toBe(2))
    evidence.source.revision++
    current = libraryComposition(evidence)
    f.sim.releaseHeld()
    await f.seen({ state: 'retired', error: 'source', reservation: 'uncertain' })
    expect(f.album.view('book')!.total).toBe(1)
    expect(f.album.archive()).toEqual(original)
    expect(JSON.stringify(original)).not.toMatch(/晴汐|桃子|referenceHash|decisionHash|encounter-1|visual-scene/)
    expect(f.send(once)).toBe(false)
    expect(f.send(command(once.operationId, 'reconcile'))).toBe(false)
    current = libraryComposition(evidence, qingxi)
    expect(f.send(command())).toBe(false)
    expect(f.sim.stats).toMatchObject({ posts: 2, starts: 2, gets: 2 })
  })
  it('reconciles the old release by GET only if the original authorization still matches', async () => {
    const original = libraryComposition()
    let current = original
    const f = await fixture(2, { initial: current.compiled.snapshot.scene, composition: () => current })
    const once = command(), check = command(once.operationId, 'reconcile')
    f.sim.control.mode = 'drop-status'
    f.send(once)
    await f.seen({ state: 'unknown', reservation: 'uncertain', receipt: true })
    f.close()
    const next = f.open()
    f.sim.control.mode = 'normal'
    f.sim.control.release = 'V2'
    current = libraryComposition(undefined, 'taozi', libraryWorkflow('2.0.0-local.1'))
    expect(next.send(check)).toBe(false)
    expect(next.send(once)).toBe(false)
    current = original
    expect(next.send(check)).toBe(true)
    await next.seen({ state: 'ready', reservation: 'charged', release: 'V1' })
    expect(next.count()).toBe(1)
    expect(f.sim.stats).toMatchObject({ posts: 1, starts: 1, polls: 2, gets: 1 })
  })
  it('stops before a download outside the selected model.1 pixel limit', async () => {
    const portrait = libraryComposition()
    const f = await fixture(1, { initial: portrait.compiled.snapshot.scene, composition: () => portrait, width: 3201 })
    expect(f.send(command())).toBe(true)
    await f.seen({ state: 'failed', error: 'integrity', reservation: 'charged' })
    expect(f.sim.stats).toMatchObject({ posts: 1, gets: 0 })
  })
})
