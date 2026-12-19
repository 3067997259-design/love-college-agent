import { execFileSync } from 'node:child_process'
import { appendFileSync, mkdirSync, mkdtempSync, renameSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createFakeRenderInstall } from '../../scripts/fixtures/fake-render-root'
import { openArtifactBudget } from '../../src/main/artifacts/budget'
import { createManualClock } from '../../src/main/clock'
import { createVisual04aService } from '../../src/main/developer/visual-04a-service'
import {
  buildSyntheticJournalInput, qingxiActorId, SYNTHETIC_LIBRARY_PACK_ID, SYNTHETIC_LIBRARY_PACK_VERSION,
  SYNTHETIC_LIBRARY_PLACE_ID, syntheticLibraryPack,
} from '../../src/main/developer/visual-04a-source'
import type { JournalInput, JournalRecord } from '../../src/main/journal/schema'
import { peopleKey, personId } from '../../src/main/life/people'
import { builtinWorldPacks } from '../../src/main/world/builtin'
import { archiveIllustrationParents, illustrationOrigins } from '../../src/main/world/illustration-origin'
import { createIllustrationAlbum } from '../../src/main/world/illustrations'
import { createMutableWorldRegistry } from '../../src/main/world/registry'
import { exportWorldScenesHistory, inspectWorldScenesHistory } from '../../src/main/world/scenes-history'
import type { Rc1Target } from '../../src/shared/atelier-rc1'
import type { IllustrationScene } from '../../src/shared/world-illustrations'

const owner = { userId: 'local-user', characterId: 'default-character' }
const scope = { ...owner, sessionId: 'page-04a' }
const book = peopleKey(scope, scope.sessionId)
const cleanup: Array<() => void> = []

afterEach(() => {
  for (const fn of cleanup.splice(0)) fn()
})

function makeMemoryStore(clock: { nowMs(): number }) {
  const rows: JournalRecord[] = [
    { type: 'session/header', ...scope, version: 1, seq: 1, atMs: 1 },
  ]
  return {
    scope,
    rows,
    records: () => rows,
    history: () => rows,
    append(input: JournalInput): JournalRecord {
      const rec = { ...input, version: 1 as const, seq: rows.length + 1, atMs: clock.nowMs() } as JournalRecord
      rows.push(rec)
      return rec
    },
  }
}

describe('Round 2 single-scene external authorization (fake CLI only)', () => {
  const target = { workspace_id: 'a'.repeat(32), mode: 'external' as const, epoch: 3, release: 'V3' }
  const user = 'book:1'

  async function fixture() {
    const dataDir = mkdtempSync(join(tmpdir(), 'r2b-lab-'))
    cleanup.push(() => rmSync(dataDir, { recursive: true, force: true }))
    const clock = createManualClock(10000)
    const wall = createManualClock(20000)
    const store = makeMemoryStore(clock)
    const workspace = join(dataDir, 'isolated')
    mkdirSync(workspace)
    const fake = createFakeRenderInstall({ installRoot: join(dataDir, 'fixture'), ledgerDir: join(dataDir, 'ledger'),
      initialControl: { target, submitImmediateTerminal: true, terminalState: 'delivered' } })
    const budget = openArtifactBudget({ root: join(dataDir, 'budget'), clock, atomic: fn => fn() })
    budget.configure({ dailyCalls: 2, dailyMaximum: null })
    const album = createIllustrationAlbum({ root: dataDir, owner, clock, review: true, blocked: () => false, title: () => '图书馆' })
    cleanup.unshift(() => album.close())
    const confirm = vi.fn<(detail: { target: Rc1Target; fingerprint: string; request: string; bodyHash: string }) => Promise<boolean>>(async () => true)
    const open = async (scene?: 'aisle' | 'duo') => {
      const s = createVisual04aService({
        dataDir, owner, book, clock, processClock: wall, budget, album, store, allowsOrigin: () => true,
        blocked: () => false, requireIsolatedWorkspace: true, autoSchedule: false,
        external: scene ? { scene, confirm } : undefined,
        chooseRootDirectory: async () => null, chooseWorkspaceDirectory: async () => null, changed: () => {},
      })
      cleanup.unshift(() => s.close())
      if (!s.view(user).rootBound) {
        expect(await s.bindRootPath(fake.installRoot)).toBe(true)
        expect(await s.bindWorkspacePath(workspace)).toBe(true)
      }
      expect(s.view(user).enabled).toBe(false)
      expect(s.command({ type: 'developer.visual04a.check-capabilities' }, user)).toBe(true)
      const read = () => s.view(user)
      await vi.waitFor(() => expect(read().capabilities).toBeTruthy(), { timeout: 5000 })
      const arm = (canEmit = true) => {
        expect(s.command({ type: 'developer.visual04a.set-enabled', enabled: true, confirmToken: read().confirmToken! }, user)).toBe(true)
        expect(s.command({ type: 'developer.visual04a.emit-event', event: scene! }, user)).toBe(canEmit)
      }
      const submit = (confirmToken = read().confirmToken!) =>
        s.command({ type: 'developer.visual04a.submit', confirmToken }, user)
      return { s, arm, submit, read }
    }
    return { fake, wall, confirm, open, album }
  }

  it('keeps local-only books blocked, enforces r3 before r4, spends only once per scene across restarts', async () => {
    const { open, fake, confirm, album } = await fixture()
    const local = await open()
    expect(local.read().blockedReason).toBe('external_mode_forbidden')
    expect(local.read().confirmToken).toBeNull()
    local.s.close()
    const premature = await open('duo')
    premature.arm(false)
    expect(premature.read().confirmToken).toBeNull()
    premature.s.close()
    const first = await open('aisle')
    first.arm()
    expect(first.s.command({ type: 'developer.visual04a.emit-event', event: 'aisle' }, user)).toBe(true)
    expect(first.read().events).toHaveLength(1)
    expect(first.s.command({ type: 'developer.visual04a.emit-event', event: 'duo' }, user)).toBe(false)
    expect(first.s.command({ type: 'developer.visual04a.arm-drop-duo', armed: true }, user)).toBe(false)
    expect(first.s.command({ type: 'developer.visual04a.submit', confirmToken: first.read().confirmToken!, redraw: true }, user)).toBe(false)
    const token = first.read().confirmToken!
    expect(first.submit(token)).toBe(true)
    expect(first.submit(token)).toBe(false)
    await vi.waitFor(() => expect(first.read().orders[0]?.state).toBe('ready'), { timeout: 5000 })
    expect(first.read().external?.remaining).toBe(0)
    expect(first.read().confirmToken).toBeNull()
    expect(JSON.stringify(first.read())).not.toContain(target.workspace_id)
    expect(album.view(user)?.cards[0].source).toBe('atelier-external')
    expect(confirm.mock.calls[0][0]).toMatchObject({ target, request: expect.stringContaining('晴汐'), fingerprint: expect.stringMatching(/^[a-f0-9]{10}$/) })
    first.s.close()
    const resumed = await open('aisle')
    resumed.arm(false)
    expect(resumed.read().confirmToken).toBeNull()
    resumed.s.close()
    fake.setControl({ target: { ...target, epoch: 4, release: 'V4' } })
    const second = await open('duo')
    second.arm()
    expect(second.submit()).toBe(true)
    await vi.waitFor(() => expect(second.read().orders[1]?.state).toBe('ready'), { timeout: 5000 })
    expect(fake.readLedger().counters).toMatchObject({ submit: 2, accepted: 2 })
    expect(second.read().external?.remaining).toBe(0)
    expect(confirm).toHaveBeenCalledTimes(2)
  }, 20000)

  it('rejects a cancelled, expired, paused or drifted native grant before transmission', async () => {
    const { open, fake, wall, confirm } = await fixture()
    const { s, arm, submit, read } = await open('aisle')
    arm()
    confirm.mockResolvedValueOnce(false)
    expect(submit()).toBe(true)
    await vi.waitFor(() => expect(read().lastError?.code).toBe('external_not_authorized'))
    confirm.mockImplementationOnce(async () => { wall.advanceBy(120001); return true })
    expect(submit()).toBe(true)
    await vi.waitFor(() => expect(read().external?.confirming).toBe(false), { timeout: 5000 })
    confirm.mockImplementationOnce(async () => {
      s.command({ type: 'developer.visual04a.set-paused', paused: true }, user)
      s.command({ type: 'developer.visual04a.set-paused', paused: false }, user)
      return true
    })
    expect(submit()).toBe(true)
    await Promise.resolve()
    await Promise.resolve()
    confirm.mockImplementationOnce(async () => { fake.setControl({ target: { ...target, epoch: 5 } }); return true })
    expect(submit()).toBe(true)
    await vi.waitFor(() => expect(read().enabled).toBe(false), { timeout: 5000 })
    expect(fake.readLedger().counters.submit).toBe(0)
    expect(read().orders).toHaveLength(0)
    expect(read().confirmToken).toBeNull()
  }, 15000)

  it('keeps unknown sends charged and uses only original-key lookup after a cold reopen', async () => {
    const { open, fake } = await fixture()
    fake.setControl({ submitFault: 'drop-receipt' })
    const first = await open('aisle')
    first.arm()
    expect(first.submit()).toBe(true)
    await vi.waitFor(() => expect(first.read().orders[0]?.state).toBe('needs_lookup'), { timeout: 5000 })
    first.s.close()
    const next = await open('aisle')
    expect(next.read().external?.remaining).toBe(0)
    const order = next.read().orders[0]
    expect(next.read().enabled).toBe(false)
    await next.s.queue()!.reconcileOrder(order.orderId)
    expect(next.read().orders[0].state).toBe('ready')
    expect(next.read().enabled).toBe(false)
    expect(fake.readLedger().counters).toMatchObject({ lookup: 1, submit: 1, accepted: 1 })
  }, 15000)

  it('allows read-only lookup and reclaim after kill-switch rollback to local, while blocking new submits and other workspaces', async () => {
    const { open, fake } = await fixture()
    fake.setControl({ submitFault: 'drop-receipt' })
    const first = await open('aisle')
    first.arm()
    expect(first.submit()).toBe(true)
    await vi.waitFor(() => expect(first.read().orders[0]?.state).toBe('needs_lookup'), { timeout: 5000 })
    first.s.close()

    // Author triggers Atelier kill-switch by switching back to mode=local on the same workspace.
    fake.setControl({ target: { ...target, mode: 'local', epoch: 4, release: 'V2' } })
    const rolledBack = await open('aisle')
    expect(rolledBack.read().blockedReason).toBe('external_target_required')
    expect(rolledBack.read().confirmToken).toBeNull()
    expect(rolledBack.read().external?.remaining).toBe(0)
    const ord = rolledBack.read().orders[0]
    await rolledBack.s.queue()!.reconcileOrder(ord.orderId)
    expect(rolledBack.read().orders[0].state).toBe('ready')
    await rolledBack.s.queue()!.reclaimOrder(ord.orderId)
    expect(rolledBack.read().orders[0].state).toBe('ready')
    expect(rolledBack.read().orders[0].cause).toBeNull()
    expect(fake.readLedger().counters).toMatchObject({ submit: 1, accepted: 1, lookup: 1, image: 2 })

    // Switching to a different workspace must block reconcile/reclaim on the old external order.
    fake.setControl({ target: { ...target, workspace_id: 'b'.repeat(32), mode: 'local', epoch: 5 } })
    await rolledBack.s.queue()!.reclaimOrder(ord.orderId)
    expect(rolledBack.read().orders[0].cause).toBe('workspace_unverified_or_changed')
    expect(fake.readLedger().counters.submit).toBe(1)
  }, 15000)

  it('keeps unknown r3 charged, blocks duo across restart, and permits only manual read-only reconcile', async () => {
    const { open, fake } = await fixture()
    fake.setControl({ submitImmediateTerminal: true, terminalState: 'unknown' })
    const first = await open('aisle')
    first.arm()
    expect(first.submit()).toBe(true)
    await vi.waitFor(() => expect(first.read().orders[0]?.state).toBe('unknown'), { timeout: 5000 })
    expect(first.read().external?.remaining).toBe(0)
    expect(first.read().confirmToken).toBeNull()
    first.s.close()

    // Reopening for duo must refuse emitting/submitting r4 because r3 is unknown, not ready.
    const blockedDuo = await open('duo')
    blockedDuo.arm(false)
    expect(blockedDuo.read().confirmToken).toBeNull()
    expect(blockedDuo.read().external?.reason).toContain('先在同一本书和同一工作区完成 r3')
    const ord = blockedDuo.read().orders[0]
    await blockedDuo.s.queue()!.reconcileOrder(ord.orderId, { manualReconcileUnknown: true })
    expect(blockedDuo.read().orders[0].state).toBe('unknown')
    expect(fake.readLedger().counters).toMatchObject({ submit: 1, accepted: 1, status: 1 })
  }, 15000)

  it('enforces CLI launch guards on scripts/world-visual-04b-book.mjs for external-once books', () => {
    const testResultsDir = resolve(__dirname, '../../test-results')
    mkdirSync(testResultsDir, { recursive: true })
    const dataRoot = mkdtempSync(join(testResultsDir, 'r2b-cli-'))
    cleanup.push(() => rmSync(dataRoot, { recursive: true, force: true }))
    const script = resolve(__dirname, '../../scripts/world-visual-04b-book.mjs')
    const runCli = (args: string[], extraEnv: Record<string, string> = {}) => {
      try {
        const out = execFileSync(process.execPath, [script, ...args, '--check-only'], {
          env: { ...process.env, LCA_TEST_DATA_ROOT: dataRoot, LCA_FORBID_REAL_ATELIER: '', ...extraEnv },
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        })
        return { ok: true as const, out }
      } catch (err) {
        const e = err as { status?: number; stderr?: string }
        return { ok: false as const, status: e.status ?? 1, stderr: String(e.stderr ?? '') }
      }
    }

    expect(runCli(['--run', 'r2b-test1', '--mode', 'external-once', '--scene', 'aisle']).ok).toBe(false)
    expect(runCli(['--run', 'bad-prefix', '--mode', 'external-once', '--scene', 'aisle', '--i-confirm-round2-external']).ok).toBe(false)
    expect(runCli(['--run', 'r2b-test1', '--mode', 'external-once', '--scene', 'empty', '--i-confirm-round2-external']).ok).toBe(false)
    expect(runCli(['--run', 'r2b-test1', '--mode', 'external-once', '--scene', 'aisle', '--i-confirm-round2-external', '--i-confirm-v04b-local-only']).ok).toBe(false)
    expect(runCli(['--run', 'r2b-test1', '--mode', 'external-once', '--scene', 'aisle', '--i-confirm-round2-external'], { LCA_FORBID_REAL_ATELIER: '1' }).ok).toBe(false)
    expect(runCli(['--run', 'r2b-test1', '--mode', 'external-once', '--scene', 'aisle', '--i-confirm-round2-external'], { LCA_TEST_DATA_ROOT: tmpdir() }).ok).toBe(false)

    const okAisle = runCli(['--run', 'r2b-test1', '--mode', 'external-once', '--scene', 'aisle', '--i-confirm-round2-external'])
    expect(okAisle.ok).toBe(true)
    const okDuo = runCli(['--run', 'r2b-test1', '--mode', 'external-once', '--scene', 'duo', '--i-confirm-round2-external'])
    expect(okDuo.ok).toBe(true)
    const crossMode = runCli(['--run', 'r2b-test1', '--mode', 'local-real', '--i-confirm-v04b-local-only'])
    expect(crossMode.ok).toBe(false)
  })
})

describe('V04-A4 synthetic library origin, archive validation & service lifecycle', () => {
  it('registers syntheticLibraryPack only when explicitly added, with walk=false, and enforces negative origin checks', () => {
    const builtin = createMutableWorldRegistry(builtinWorldPacks())
    expect(builtin.getPlace(SYNTHETIC_LIBRARY_PLACE_ID, 'local')).toBeUndefined()

    const withLib = createMutableWorldRegistry([...builtinWorldPacks(), syntheticLibraryPack()])
    const libPlace = withLib.getPlace(SYNTHETIC_LIBRARY_PLACE_ID, 'local')
    expect(libPlace).toBeDefined()
    expect(libPlace?.walk).toBe(false)
    expect(withLib.observedPlaceTitle(
      SYNTHETIC_LIBRARY_PLACE_ID, 'local', SYNTHETIC_LIBRARY_PACK_ID, SYNTHETIC_LIBRARY_PACK_VERSION,
    )).toBe('图书馆')

    const clock = createManualClock(1000)
    const store = makeMemoryStore(clock)
    const origins = illustrationOrigins(store, clock)
    const qingxi = qingxiActorId(book)
    const stranger = personId(book, {
      schemaVersion: 1,
      role: 'visitor',
      firstEventId: 'evt-stranger',
      previousEventId: null,
      label: '路人甲',
      text: '路过窗边。',
    }) as `person:${string}`

    // 1. Valid aisle observation
    const aisleInput = buildSyntheticJournalInput(book, 'aisle', 1000, 0)
    store.append(aisleInput)
    const aisleScene: IllustrationScene = {
      schemaVersion: 1, book, worldId: 'local', packId: SYNTHETIC_LIBRARY_PACK_ID,
      packVersion: SYNTHETIC_LIBRARY_PACK_VERSION, visitId: aisleInput.visitId,
      placeId: SYNTHETIC_LIBRARY_PLACE_ID, occurrence: 'event', occurrenceId: aisleInput.occurrenceId,
      atMs: 1000, observer: 'taozi', subjects: [{ actorId: qingxi, appearanceHash: 'a'.repeat(64) }],
    }
    expect(origins.allows(aisleScene)).toBe(true)

    // 2. Late/unobserved actor NOT in participants -> rejected!
    expect(origins.allows({
      ...aisleScene,
      subjects: [{ actorId: stranger, appearanceHash: 'b'.repeat(64) }],
    })).toBe(false)

    // 3. Future-dated observation (observedAtMs > row.atMs) -> rejected!
    const futureInput = buildSyntheticJournalInput(book, 'empty', 5000, 0)
    store.append(futureInput)
    const futureScene: IllustrationScene = {
      schemaVersion: 1, book, worldId: 'local', packId: SYNTHETIC_LIBRARY_PACK_ID,
      packVersion: SYNTHETIC_LIBRARY_PACK_VERSION, visitId: futureInput.visitId,
      placeId: SYNTHETIC_LIBRARY_PLACE_ID, occurrence: 'event', occurrenceId: futureInput.occurrenceId,
      atMs: 5000, observer: null, subjects: [],
    }
    clock.advanceBy(10_000)
    expect(origins.allows(futureScene)).toBe(false)

    // 4. Cancelled observation revokes origin!
    store.append({ ...aisleInput, cancelled: true })
    expect(origins.allows(aisleScene)).toBe(false)

    // 5. Withdrawn via recontinue -> rejected in both live and archiveIllustrationParents!
    const duoInput = buildSyntheticJournalInput(book, 'duo', clock.nowMs(), 0)
    const duoRow = store.append(duoInput)
    const duoScene: IllustrationScene = {
      schemaVersion: 1, book, worldId: 'local', packId: SYNTHETIC_LIBRARY_PACK_ID,
      packVersion: SYNTHETIC_LIBRARY_PACK_VERSION, visitId: duoInput.visitId,
      placeId: SYNTHETIC_LIBRARY_PLACE_ID, occurrence: 'event', occurrenceId: duoInput.occurrenceId,
      atMs: duoInput.observedAtMs, observer: null, subjects: [{ actorId: qingxi, appearanceHash: 'a'.repeat(64) }],
    }
    expect(origins.allows(duoScene)).toBe(true)
    store.append({
      type: 'conversation/recontinued',
      operationId: '11111111-1111-4111-8111-111111111111',
      parentRevision: '0',
      fromSeq: duoRow.seq,
      throughSeq: duoRow.seq,
      targetMessageId: 'msg-1',
      sourceRootId: 'root-1',
      nextRootId: 'root-2',
    } as unknown as JournalInput)
    expect(origins.allows(duoScene)).toBe(false)
  })

  it('runs end-to-end synthetic aisle -> advance -> restart -> late archive -> archive export with zero secret/queue leaks', async () => {
    const work = mkdtempSync(join(tmpdir(), 'lca-a4-'))
    cleanup.push(() => rmSync(work, { recursive: true, force: true }))
    const dataDir = join(work, 'book-data')
    const installRoot = join(work, 'fake-atelier-root')
    const ledgerDir = join(work, 'fake-ledger')

    const fake = createFakeRenderInstall({
      installRoot,
      ledgerDir,
      initialControl: {
        delayMs: 30_000,
        virtualNowMs: Date.parse('2026-12-17T03:00:00.000Z'),
      },
    })

    const clock = createManualClock(Date.parse('2026-12-17T03:00:00.000Z'))
    const store = makeMemoryStore(clock)
    const registry = createMutableWorldRegistry([...builtinWorldPacks(), syntheticLibraryPack()])

    const openStack = () => {
      const budget = openArtifactBudget({ root: join(dataDir, 'budget'), clock, atomic: fn => fn() })
      if (budget.policy().dailyCalls < 16) budget.configure({ dailyCalls: 16, dailyMaximum: null })
      const origins = illustrationOrigins(store, clock)
      const album = createIllustrationAlbum({
        root: dataDir, owner, clock, review: true, blocked: () => false,
        title: scene => origins.allows(scene)
          ? registry.observedPlaceTitle(scene.placeId, scene.worldId, scene.packId, scene.packVersion) : null,
      })
      const service = createVisual04aService({
        dataDir, owner, book, clock, budget, album, store,
        allowsOrigin: scene => origins.allows(scene),
        blocked: () => false,
        chooseRootDirectory: async () => installRoot,
        chooseWorkspaceDirectory: async () => null,
        changed: () => {},
        autoSchedule: false,
      })
      return { service, album, budget, close: () => { service.close(); album.close() } }
    }

    const s1 = openStack()
    // Default off, 0 auto-probing
    expect(s1.service.view('book:1').enabled).toBe(false)
    expect(fake.readLedger().counters.capabilities).toBe(0)

    // Bind root & check capabilities
    expect(await s1.service.bindRootPath(installRoot)).toBe(true)
    expect(s1.service.command({ type: 'developer.visual04a.check-capabilities' }, 'book:1')).toBe(true)
    await new Promise(r => setTimeout(r, 400))
    const afterCaps = s1.service.view('book:1')
    expect(afterCaps.capabilities?.mode).toBe('local')
    expect(afterCaps.capabilities?.supportsScene).toBe(true)
    expect(afterCaps.confirmToken).toBeTruthy()

    // Projection MUST NOT leak raw install root path or full workspace_id!
    const viewJson = JSON.stringify(afterCaps)
    expect(viewJson).not.toContain(installRoot)
    expect(viewJson).not.toContain('11111111111111111111111111111111')

    // Wrong client token rejected; valid client token enables local mode
    expect(s1.service.command({
      type: 'developer.visual04a.set-enabled', enabled: true, confirmToken: afterCaps.confirmToken!,
    }, 'book:OTHER')).toBe(false)
    expect(s1.service.command({
      type: 'developer.visual04a.set-enabled', enabled: true, confirmToken: afterCaps.confirmToken!,
    }, 'book:1')).toBe(true)

    // Emit aisle -> submit with single-use confirm token -> double click rejected!
    expect(s1.service.command({ type: 'developer.visual04a.emit-event', event: 'aisle' }, 'book:1')).toBe(true)
    const beforeSub = s1.service.view('book:1')
    expect(beforeSub.selectedSummary?.perspective).toBe('first_person')
    expect(beforeSub.confirmToken).toBeTruthy()
    expect(s1.service.command({ type: 'developer.visual04a.submit', confirmToken: beforeSub.confirmToken! }, 'book:1')).toBe(true)
    expect(s1.service.command({ type: 'developer.visual04a.submit', confirmToken: beforeSub.confirmToken! }, 'book:1')).toBe(false)

    await new Promise(r => setTimeout(r, 600))
    const afterSub = s1.service.view('book:1')
    expect(afterSub.orders).toHaveLength(1)
    expect(afterSub.orders[0].state).toBe('queued')
    expect(fake.readLedger().counters.accepted).toBe(1)

    // Backup decoupling: while remote order is pending, busyCommit() is FALSE!
    expect(s1.service.busyCommit()).toBe(false)

    // Advance slot with duo + unrelated event, then restart!
    clock.advanceBy(10_000)
    expect(s1.service.command({ type: 'developer.visual04a.emit-event', event: 'duo' }, 'book:1')).toBe(true)
    expect(s1.service.command({ type: 'developer.visual04a.emit-event', event: 'unrelated' }, 'book:1')).toBe(true)
    expect(s1.service.view('book:1').liveSlot?.revision).toBe(4)
    s1.close()

    // Cold restart -> advance fake time so image delivers -> reconcile -> historical-late rev 3!
    clock.advanceBy(35_000)
    fake.setControl({ virtualNowMs: clock.nowMs() })
    const s2 = openStack()
    const ordId = s2.service.view('book:1').orders[0].orderId
    expect(s2.service.command({ type: 'developer.visual04a.reconcile', orderId: ordId }, 'book:1')).toBe(true)
    await new Promise(r => setTimeout(r, 700))

    const doneView = s2.service.view('book:1')
    expect(doneView.orders[0].state).toBe('ready')
    expect(doneView.orders[0].placement).toBe('historical-late')
    expect(doneView.orders[0].lateReason).toBe('event-advanced')

    // Keep the historical plate -> export scenes history -> verify archiveIllustrationParents passes cleanly!
    const card = s2.album.view('book:1')!.cards[0]
    expect(s2.album.readUser({ viewToken: card.viewToken, offset: 0 }, 'book:1').ok).toBe(true)
    expect(s2.album.command({ type: 'illustration.decide', action: 'keep', viewToken: card.viewToken }, 'book:1')).toBe(true)
    const exported = exportWorldScenesHistory(dataDir, owner, [], [], undefined, s2.album.archive())

    // Archive MUST NOT contain RC1 queue logs, bodies, or binding files!
    const exportedKeys = [...exported.keys()]
    expect(exportedKeys.some(k => k.includes('atelier-orders') || k.includes('rc1-bodies') || k.includes('atelier-binding'))).toBe(false)

    const inspected = inspectWorldScenesHistory(exported, owner)
    expect(inspected.illustrations).toHaveLength(1)
    const parents = archiveIllustrationParents(inspected.illustrations, owner, clock.nowMs())!
    for (const row of store.rows) parents.ingest(row)
    expect(() => parents.verify(store.rows)).not.toThrow()
    s2.close()
  })

  it('requires an explicit isolated workspace for real mode and pins both executables across restarts', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'lca-binding-'))
    cleanup.push(() => rmSync(dataDir, { recursive: true, force: true }))
    const clock = createManualClock(10000)
    const installRoot = join(dataDir, 'fixture')
    const workspace = join(dataDir, 'isolated')
    const daily = join(installRoot, 'data', 'atelier-v2')
    mkdirSync(workspace)
    mkdirSync(daily, { recursive: true })
    const fake = createFakeRenderInstall({ installRoot, ledgerDir: join(dataDir, 'ledger') })
    const store = makeMemoryStore(clock)
    const budget = openArtifactBudget({ root: join(dataDir, 'budget'), clock, atomic: fn => fn() })
    const album = createIllustrationAlbum({ root: dataDir, owner, clock, review: true, blocked: () => false, title: () => null })
    cleanup.unshift(() => album.close())
    const open = () => createVisual04aService({
      dataDir, owner, book, clock, budget, album, store, allowsOrigin: () => true,
      blocked: () => false, requireIsolatedWorkspace: true,
      chooseRootDirectory: async () => null, chooseWorkspaceDirectory: async () => null, changed: () => {},
    })
    const s = open()
    expect(await s.bindRootPath(installRoot)).toBe(true)
    expect(s.queue()).toBeNull()
    expect(await s.bindWorkspacePath(daily)).toBe(false)
    expect(await s.bindWorkspacePath(workspace)).toBe(true)
    s.queue()!.enable()
    s.close()
    const restarted = open()
    expect(restarted.view('book:1')).toMatchObject({ enabled: false, rootBound: true, workspaceBound: true })
    restarted.close()
    renameSync(workspace, workspace + '-away')
    const missing = open()
    expect(missing.queue()).toBeNull()
    expect(missing.command({ type: 'developer.visual04a.check-capabilities' }, 'book:1')).toBe(false)
    missing.close()
    renameSync(workspace + '-away', workspace)
    appendFileSync(fake.renderPyPath, '\n// drift')
    const drift = open()
    expect(drift.view('book:1').rootBound).toBe(false)
    expect(drift.queue()).toBeNull()
    expect(fake.readInvocations()).toHaveLength(0)
    drift.close()
  })
})
