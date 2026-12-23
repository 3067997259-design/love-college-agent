import Database from 'better-sqlite3'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createManualClock } from '../../src/main/clock'
import { createScheduler } from '../../src/main/scheduler'
import { openSessionStore } from '../../src/main/store/session'
import { createRecontinue } from '../../src/main/recontinue/service'
import { createBackupService } from '../../src/main/backup/service'
import { applyPendingRestore } from '../../src/main/backup/restore'
import { createWorkDelegationService } from '../../src/main/work/delegation'
import { createWorldRuntimeService, defaultWorldSqlitePath } from '../../src/main/world/runtime-service'
import { BetterSqliteWorldAdapter } from '../../src/main/world/storage/world-sqlite'
import { consumeRestoredWorldMinEpoch, exportWorldSqliteSnapshot, worldOwnerKey } from '../../src/main/world/storage/world-backup'
import { makeScopedDraftKey } from '../../src/shared'
import type { ResidentMindPort } from '../../src/main/model/task-ports'

const dirs: string[] = []
const closers: Array<() => void> = []
const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), 'lca-world-runtime-'))
  dirs.push(dir)
  return dir
}
function trackCloser(fn: () => void): void {
  closers.push(() => {
    try { fn() } catch { /* ignore */ }
  })
}
function seedSiblingBackupDbs(root: string): void {
  const specs: Array<[string, string]> = [
    ['campus.sqlite', 'CREATE TABLE private_mail_evidence (owner TEXT, ref TEXT, content_hash TEXT, source_key TEXT, payload TEXT, quotes TEXT); CREATE TABLE campus_projections (owner TEXT, record_count INTEGER, state_json TEXT);'],
    ['documents.sqlite', 'CREATE TABLE private_documents (owner TEXT, ref TEXT, hash TEXT, format TEXT, bytes BLOB);'],
    ['memory.sqlite', 'CREATE TABLE memory_projection (owner TEXT, record_count INTEGER, state_json TEXT);'],
  ]
  for (const [name, ddl] of specs) {
    const db = new Database(join(root, name))
    db.exec(ddl)
    db.close()
  }
}

const settle = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve()
}

afterEach(() => {
  while (closers.length) closers.pop()!()
  while (dirs.length) {
    try { rmSync(dirs.pop()!, { recursive: true, force: true }) } catch { /* ignore Windows handle delay */ }
  }
})

describe('WorldRuntimeService — living-world kernel invariants', () => {
  it('enforces hard Taozi/DSH vs residentMind split and 3-stage OCC conflict discard', async () => {
    const dir = tempDir()
    const clock = createManualClock(0)
    clock.advanceBy(clock.parse('2026-10-17T10:00:00+08:00'))
    const sqlite = BetterSqliteWorldAdapter.open(join(dir, 'world.sqlite'), {
      worldId: 'local',
      initialWallMs: clock.nowMs(),
    })

    const mindActors: string[] = []
    let triggerConcurrentConflict = false
    const runtimeBox: { current?: ReturnType<typeof createWorldRuntimeService> } = {}

    const mockMind: ResidentMindPort = {
      source: 'fake',
      async completeJson(req) {
        if (req.actorId) mindActors.push(req.actorId)
        if (triggerConcurrentConflict && runtimeBox.current && req.actorId) {
          // Mutate the resident's record concurrently during async LLM call to trigger OCC conflict!
          const current = runtimeBox.current.engine.getResident(req.actorId)!
          const tables = runtimeBox.current.engine.getCurrentTables()
          const ver = tables.versions.get(`actor:${req.actorId}`) ?? 1
          sqlite.appendRow({
            seq: sqlite.getLatestSeq() + 1,
            id: `race:${req.actorId}:${sqlite.getLatestSeq() + 1}`,
            at: runtimeBox.current.engine.getCurrentTick(),
            domain: 'resident_race_touch',
            actor: req.actorId,
            summary: '并发变动',
            reads: [[`actor:${req.actorId}`, ver]],
            changes: [[`actor:${req.actorId}`, current, { ...current, recentTraceFacet: '并发变动' }]],
          })
        }
        return {
          moveToPlaceId: 'coast',
          activitySummary: '在海堤边站了一会儿',
          eventSummary: '沿着海堤石阶看了会儿浪。',
        }
      },
      async completeText() {
        return '你好。'
      },
      async streamText(req) {
        req.onDelta('你好。')
        return '你好。'
      },
    }

    const runtime = createWorldRuntimeService({
      sqlite,
      clock,
      scenarioCartridge: 'hanaikada',
      getResidentMind: () => mockMind,
      changed: () => {},
    })
    trackCloser(() => runtime.close())
    runtimeBox.current = runtime

    // Advance 90 minutes so genesis residents (linwan, qingxi, shopkeeper) are due
    clock.advanceBy(90 * 60_000)
    await runtime.stepOnce(true)
    expect(mindActors.length).toBeGreaterThanOrEqual(1)
    expect(mindActors).toContain('linwan')
    expect(mindActors).not.toContain('taozi')

    // Advance another 90 minutes and force OCC conflict during proposeAsync
    clock.advanceBy(90 * 60_000)
    triggerConcurrentConflict = true
    const seqBefore = sqlite.getLatestSeq()
    await runtime.stepOnce(true)
    const rowsAfter = sqlite.listRows(seqBefore + 1)
    // Concurrent race mutations committed, while stale resident proposals were discarded!
    expect(rowsAfter.some(r => r.domain === 'resident_race_touch')).toBe(true)
    expect(rowsAfter.some(r => r.domain === 'resident_step')).toBe(false)

    runtime.close()
  })

  it('freezes completely on lights-out and preserves Taozi in-situ during Pomodoro focus + BreakHandoffSlip', async () => {
    const dir = tempDir()
    const clock = createManualClock(0)
    clock.advanceBy(clock.parse('2026-10-17T14:00:00+08:00'))
    const sqlite = BetterSqliteWorldAdapter.open(join(dir, 'world.sqlite'), {
      worldId: 'local',
      initialWallMs: clock.nowMs(),
    })
    const delegation = createWorkDelegationService({ clock, sessionId: () => 's1', changed: () => {} })

    const runtime = createWorldRuntimeService({
      sqlite,
      clock,
      scenarioCartridge: 'hanaikada',
      delegation,
      changed: () => {},
    })

    // Move Taozi to coast first
    runtime.engine.updateTaoziState(
      { placeId: 'coast', activitySummary: '在海堤吹风' },
      { atTick: 1, dayOfBook: 1, dayKey: '2026-10-17', reason: 'test_move_coast' },
    )
    expect(runtime.view().taozi.placeId).toBe('coast')
    expect(runtime.view().taozi.inRoom).toBe(false)

    // Start Pomodoro focus: Taozi MUST stay at coast (NO teleportation to room!)
    runtime.syncPomodoro({ phase: 'focus', status: 'running', focusIndex: 1 })
    expect(runtime.view().taozi.placeId).toBe('coast')
    expect(runtime.view().taozi.occupation).toBe('pomodoro_focus')

    // Transition to short-break with no queued world items -> quiet BreakHandoffSlip
    runtime.syncPomodoro({ phase: 'short-break', status: 'running', focusIndex: 1 })
    const quietSlip = runtime.view().breakHandoffSlip
    expect(quietSlip).not.toBeNull()
    expect(quietSlip!.quiet).toBe(true)
    expect(quietSlip!.items).toHaveLength(0)
    expect(runtime.view().taozi.occupation).toBe('idle')

    // Dismiss slip
    expect(runtime.dispatch(
      { type: 'world.break_slip.dismiss', slipId: quietSlip!.id },
      { requestId: 'r1', commandHash: 'h1' },
    )).toBeUndefined()
    expect(runtime.view().breakHandoffSlip?.dismissed).toBe(true)

    // Second focus session where residents step -> BreakHandoffSlip carries the world notes
    runtime.syncPomodoro({ phase: 'focus', status: 'running', focusIndex: 2 })
    clock.advanceBy(90 * 60_000)
    await runtime.stepOnce(true)
    runtime.syncPomodoro({ phase: 'short-break', status: 'running', focusIndex: 2 })
    const noteSlip = runtime.view().breakHandoffSlip
    expect(noteSlip).not.toBeNull()
    expect(noteSlip!.quiet).toBe(false)
    expect(noteSlip!.items.length).toBeGreaterThanOrEqual(1)

    // Lights-out freeze invalidates pending delegation & blocks mutations
    delegation.propose({
      turnId: 't1',
      seatActorId: 'taozi',
      requesterId: 'user',
      projectId: 'proj-1',
      projectRootLabel: 'D:\\proj',
      reason: 'resident_relay',
      summary: '帮我整理笔记',
      requestedTaskSummary: '整理课程笔记',
      sourceLabels: ['桌前对话'],
      allowedActions: ['read'],
      approvalMode: 'per_risky_action',
    })
    expect(delegation.pendingView()).not.toBeNull()
    runtime.setLightsOut(true)
    expect(runtime.view().worldNow.lightsOutFrozen).toBe(true)
    expect(delegation.pendingView()).toBeNull()
    expect(runtime.dispatch(
      { type: 'world.draft.sketch', placeId: 'coast', label: '小路', note: '熄灯时不允许修改' },
      { requestId: 'r2', commandHash: 'h2' },
    )).toBe('unavailable')

    // Re-open lights after 3 hours -> re-anchored cleanly without fabricating events
    const seqBeforeWake = sqlite.getLatestSeq()
    clock.advanceBy(3 * 3_600_000)
    runtime.setLightsOut(false)
    expect(sqlite.getLatestSeq()).toBe(seqBeforeWake)
    expect(sqlite.getSettledWallMs()).toBe(clock.nowMs())

    runtime.close()
  })

  it('isolates cross-wall borrowed seats (canUseProjectWorkspace=false, addressVersion check, zero DSH calls)', async () => {
    const dir = tempDir()
    const clock = createManualClock(0)
    clock.advanceBy(clock.parse('2026-10-17T11:00:00+08:00'))
    const sqlite = BetterSqliteWorldAdapter.open(join(dir, 'world.sqlite'), {
      worldId: 'local',
      initialWallMs: clock.nowMs(),
    })

    const sendToDsh = vi.fn()
    const streamReplies: string[] = []
    const mockStream: ResidentMindPort = {
      source: 'fake',
      async completeJson() { return {} },
      async completeText() { return '' },
      async streamText(req) {
        streamReplies.push(`${req.actorId}:${String(req.userInput)}`)
        const reply = '海风刚好转小了，晚点再聊。'
        req.onDelta(reply)
        return reply
      },
    }

    const runtime = createWorldRuntimeService({
      sqlite,
      clock,
      scenarioCartridge: 'hanaikada',
      getResidentStream: () => mockStream,
      sendToDsh,
      changed: () => {},
    })
    trackCloser(() => runtime.close())

    // Day-1 fresh book MUST NOT pre-expose un-met residents or pre-unlock terminal borrowing
    expect(runtime.view().chronicle.residents).toEqual([])
    expect(runtime.dispatch(
      { type: 'world.seat.select', seatActorId: 'linwan' },
      { requestId: 's-premature', commandHash: 'h-premature' },
    )).toBe('permission-denied')

    // Explicitly grant terminal borrow after an actual visit/encounter milestone
    expect(runtime.engine.grantTerminalBorrow({
      actorId: 'linwan',
      dayOfBook: 1,
      dayKey: '2026-10-17',
      summary: '在海堤结识后来房间借用桌前终端。',
    })).toBe(true)
    expect(runtime.view().chronicle.residents.map(r => r.actorId)).toEqual(['linwan'])
    expect(runtime.view().chronicle.residents[0]?.canBorrowTerminal).toBe(true)

    // Select borrowed seat
    const selectErr = runtime.dispatch(
      { type: 'world.seat.select', seatActorId: 'resident:linwan' },
      { requestId: 's1', commandHash: 'h1' },
    )
    expect(selectErr).toBeUndefined()

    const seat = runtime.view().terminalSeat
    expect(seat.seatActorId).toBe('linwan')
    expect(seat.isHostCompanion).toBe(false)
    expect(seat.canUseProjectWorkspace).toBe(false)

    // Non-borrowable resident (shopkeeper) is rejected
    expect(runtime.dispatch(
      { type: 'world.seat.select', seatActorId: 'resident:shopkeeper' },
      { requestId: 's-deny', commandHash: 'h-deny' },
    )).toBe('permission-denied')

    const validKey = makeScopedDraftKey({
      bookId: runtime.view().worldNow.worldId,
      branchId: runtime.view().worldNow.branchId,
      seatActorId: seat.seatActorId,
      borrowSessionId: seat.borrowSessionId,
      channelId: seat.activeChannelId,
    })

    // Stale addressVersion MUST fail with stale-epoch (U2/U3 protection)
    expect(runtime.dispatch({
      type: 'message.send.scoped',
      draftKey: validKey,
      expectedAddressVersion: seat.addressVersion - 1,
      text: '不应该错发',
    }, { requestId: 'm-stale', commandHash: 'h-stale' })).toBe('stale-epoch')

    // Valid send on borrowed seat goes to residentStream, NEVER sendToDsh
    expect(runtime.dispatch({
      type: 'message.send.scoped',
      draftKey: validKey,
      expectedAddressVersion: seat.addressVersion,
      text: '海边冷吗？',
    }, { requestId: 'm-ok', commandHash: 'h-ok' })).toBeUndefined()

    await settle()
    expect(sendToDsh).not.toHaveBeenCalled()
    expect(streamReplies).toEqual(['linwan:海边冷吗？'])
    expect(runtime.residentMessages().length).toBe(2)

    // Return to host seat -> canUseProjectWorkspace=true and routes to DSH
    expect(runtime.dispatch(
      { type: 'world.seat.return_host' },
      { requestId: 'ret', commandHash: 'h-ret' },
    )).toBeUndefined()

    const hostSeat = runtime.view().terminalSeat
    expect(hostSeat.isHostCompanion).toBe(true)
    expect(hostSeat.canUseProjectWorkspace).toBe(true)

    const hostKey = makeScopedDraftKey({
      bookId: runtime.view().worldNow.worldId,
      branchId: runtime.view().worldNow.branchId,
      seatActorId: hostSeat.seatActorId,
      borrowSessionId: hostSeat.borrowSessionId,
      channelId: hostSeat.activeChannelId,
    })

    expect(runtime.dispatch({
      type: 'message.send.scoped',
      draftKey: hostKey,
      expectedAddressVersion: hostSeat.addressVersion,
      text: '桃子，帮我看下代码',
    }, { requestId: 'm-host', commandHash: 'h-host' })).toBeUndefined()
    expect(sendToDsh).toHaveBeenCalledTimes(1)

    runtime.close()
  })

  it('tracks Coastal Footpath 3-record pencil draft and non-spoiling Day 13 vs Day 68 readBookPage', () => {
    const dir = tempDir()
    const clock = createManualClock(0)
    const startMs = clock.parse('2026-10-01T09:00:00+08:00')
    clock.advanceBy(startMs)
    const sqlite = BetterSqliteWorldAdapter.open(join(dir, 'world.sqlite'), {
      worldId: 'local',
      initialWallMs: clock.nowMs(),
    })

    const runtime = createWorldRuntimeService({ sqlite, clock, scenarioCartridge: 'hanaikada', changed: () => {} })
    trackCloser(() => runtime.close())

    // Day 13: resident:linwan is still known only as "那位女生", specimen petal is private rev 1 (hidden from taozi!),
    // while bookmark is public rev 1 (visible to taozi on Day 13 and updates to rev 2 on Day 68).
    clock.advanceBy(12 * 86_400_000)
    const day13Tick = runtime.engine.getCurrentTick()
    runtime.engine.recordSpecimenRevision({
      entityId: 'spec:petal',
      label: '压干的樱花瓣',
      placeId: 'coast',
      variant: 'petal-in-bag',
      note: '夹在牛皮纸袋里的小花瓣',
      visibility: 'private_container',
      containerLabel: '牛皮纸袋',
      witnessedBy: ['resident:linwan'],
      atTick: day13Tick,
      dayOfBook: 13,
      dayKey: '2026-10-13',
    })
    runtime.engine.recordSpecimenRevision({
      entityId: 'spec:bookmark',
      label: '牛皮纸书签',
      placeId: 'coast',
      variant: 'bookmark-flat',
      note: '海堤旧书摊夹起的平整书签',
      visibility: 'public',
      witnessedBy: ['taozi'],
      atTick: day13Tick,
      dayOfBook: 13,
      dayKey: '2026-10-13',
    })
    runtime.engine.recordEvent({
      id: 'ev:day13-coast',
      atTick: day13Tick,
      dayOfBook: 13,
      dayKey: '2026-10-13',
      kind: 'encounter',
      placeId: 'coast',
      summary: '在海堤边瞥见那位女生把纸袋折好。',
      witnessIds: ['taozi'],
      actorId: 'resident:linwan',
      visibility: 'public',
    })

    // Coastal Footpath 3-record interactive pencil draft: sketch -> erase -> sketch -> commit -> traces
    runtime.dispatch(
      { type: 'world.draft.sketch', placeId: 'coast', label: '海堤小径草稿', note: '先在石阶下画出窄路' },
      { requestId: 'd1', commandHash: 'hd1' },
    )
    const draftId = runtime.view().activeDraft!.draftId
    expect(runtime.view().activeDraft?.stage).toBe('pencil_draft')

    runtime.dispatch(
      { type: 'world.draft.erase', draftId },
      { requestId: 'd2', commandHash: 'hd2' },
    )
    expect(runtime.view().activeDraft).toBeNull()

    runtime.dispatch(
      { type: 'world.draft.sketch', placeId: 'coast', label: '海堤石阶小路', note: '重画一条通往旧礁石的小路' },
      { requestId: 'd3', commandHash: 'hd3' },
    )
    const secondDraftId = runtime.view().activeDraft!.draftId
    runtime.dispatch(
      { type: 'world.draft.commit', draftId: secondDraftId },
      { requestId: 'd4', commandHash: 'hd4' },
    )
    expect(runtime.view().activeDraft?.stage).toBe('committed')

    runtime.recordDraftTrace({ draftId: secondDraftId, trace: 'rain_puddle', witnessedByTaozi: true, summary: '雨后石阶积起一小洼水' })
    runtime.recordDraftTrace({ draftId: secondDraftId, trace: 'footprints', witnessedByTaozi: true, summary: '湿泥边留下一串浅浅脚印' })
    expect(runtime.view().activeDraft?.surfaceTraces).toEqual(['rain_puddle', 'footprints'])

    // Day 68: name revealed as "晴汐" and specimen becomes public rev 2
    clock.advanceBy(55 * 86_400_000)
    const day68Tick = runtime.engine.getCurrentTick()
    runtime.engine.setAppellation({
      observerId: 'taozi',
      actorId: 'resident:linwan',
      label: '晴汐',
      atTick: day68Tick,
      dayOfBook: 68,
      dayKey: '2026-12-07',
    })
    runtime.engine.recordSpecimenRevision({
      entityId: 'spec:petal',
      label: '压干的樱花瓣',
      placeId: 'shop',
      variant: 'petal-shown',
      note: '晴汐从纸袋里拿出来放在桌上的花瓣',
      visibility: 'public',
      witnessedBy: ['resident:linwan', 'taozi'],
      atTick: day68Tick,
      dayOfBook: 68,
      dayKey: '2026-12-07',
    })
    runtime.engine.recordSpecimenRevision({
      entityId: 'spec:bookmark',
      label: '折角牛皮纸书签',
      placeId: 'shop',
      variant: 'bookmark-creased',
      note: '右下角压出折痕的旧书签',
      visibility: 'public',
      witnessedBy: ['taozi'],
      atTick: day68Tick,
      dayOfBook: 68,
      dayKey: '2026-12-07',
    })

    // Non-spoiling historical check: Day 13 MUST still show "那位女生", hide H08 private petal, and keep bookmark at rev 1!
    const page13 = runtime.readBookPage({ dayOfBook: 13 })
    const actor13 = page13.actors.find(a => a.actorId === 'linwan')
    expect(actor13?.appellationAtPage).toBe('那位女生')
    expect(actor13?.appellationAtPage).not.toBe('晴汐')
    expect(actor13?.todayMarginalia?.recognizedLabel).toBe('晴汐')
    expect(page13.artifacts.find(e => e.entityId === 'spec.petal')).toBeUndefined()
    const bookmark13 = page13.artifacts.find(e => e.entityId === 'spec.bookmark')
    expect(bookmark13?.stateRevision).toBe(1)
    expect(bookmark13?.artifactVariant).toBe('bookmark-flat')
    expect(bookmark13?.todayMarginalia?.laterRevision).toBe(2)

    // Day 68 shows "晴汐", revealed petal rev 2, and creased bookmark rev 2
    const page68 = runtime.readBookPage({ dayOfBook: 68 })
    expect(page68.actors.find(a => a.actorId === 'linwan')?.appellationAtPage).toBe('晴汐')
    expect(page68.artifacts.find(e => e.entityId === 'spec.petal')?.stateRevision).toBe(2)
    expect(page68.artifacts.find(e => e.entityId === 'spec.bookmark')?.stateRevision).toBe(2)

    runtime.close()
  })

  it('settles offline multi-day interlude in a single zero-model pass and supports recontinue fork/undo + backup epoch bump', async () => {
    const dir = tempDir()
    const clock = createManualClock(0)
    clock.advanceBy(clock.parse('2026-10-17T10:00:00+08:00'))
    const owner = { userId: 'u-recontinue', characterId: 'taozi' }
    seedSiblingBackupDbs(dir)
    const store = openSessionStore(dir, owner, clock)
    const scheduler = createScheduler(clock)
    trackCloser(() => scheduler.dispose())
    trackCloser(() => store.close())
    const dbPath = defaultWorldSqlitePath(dir, worldOwnerKey(owner))

    const mindSpy = vi.fn()
    const mockMind: ResidentMindPort = {
      source: 'fake',
      async completeJson(req) { mindSpy(req); return {} },
      async completeText() { return '' },
      async streamText() { return '' },
    }

    let sqlite = BetterSqliteWorldAdapter.open(dbPath, { worldId: 'local', initialWallMs: clock.nowMs() })
    let runtime = createWorldRuntimeService({ sqlite, clock, scheduler, getResidentMind: () => mockMind, changed: () => {} })
    trackCloser(() => runtime.close())

    const say = (id: string, text: string) => {
      store.append({
        type: 'user/message',
        id,
        text,
        requestId: id,
        commandHash: id,
        worldBranchId: sqlite.getActiveBranchId(),
        worldSeq: sqlite.getLatestSeq(),
      })
      store.append({ type: 'turn/start', turnId: id, trigger: 'user' })
      store.append({ type: 'inbox/drain', ids: [id] })
      store.append({ type: 'assistant/message', id: `a-${id}`, turnId: id, text: `Reply ${text}`, status: 'complete' })
      store.append({ type: 'turn/end', turnId: id, reason: 'completed' })
    }
    say('u1', '第一句')
    say('u2', '第二句')

    // Append a world event AFTER u2
    runtime.engine.recordEvent({
      id: 'ev.after-u2',
      atTick: 5,
      dayOfBook: 1,
      dayKey: '2026-10-17',
      kind: 'scene',
      placeId: 'room',
      summary: '之后的新事件',
      witnessIds: ['taozi'],
      visibility: 'public',
    })
    const mainSeqAfter = sqlite.getLatestSeq('main')

    const recontinue = createRecontinue({
      store,
      clock,
      execution: () => ({
        inspectRecontinue: async target => ({
          sourceId: 'old',
          target,
          cwd: dir,
          plan: { messageSeq: 3, boundary: 2, prefixDigest: 'a'.repeat(64), messageDigest: 'b'.repeat(64) },
        }),
        recontinue: async (_fork, _id, commit) => { commit() },
        undoRecontinue: async (_commit, undo) => { undo() },
        send: () => {},
        recontinueCandidates: ids => Object.fromEntries(ids.map(id => [id, { available: true }])),
        recontinueTargets: () => ({}),
      }),
      world: runtime.recontinue,
      unavailable: () => false,
      impact: () => ({ memories: 0, works: 0, effects: 0, version: 'v1' }),
      quiesce: async () => {},
      changed: () => {},
    })

    const errPreview = recontinue.dispatch({
      protocolVersion: 1,
      requestId: 'p1',
      epoch: 'e1',
      type: 'recontinue.preview',
      sessionId: store.scope.sessionId,
      messageId: 'u2',
      revision: recontinue.view().revision,
    })
    expect(errPreview).toBeUndefined()
    await settle()
    const preview = recontinue.view().preview!
    expect(preview).toBeDefined()

    const errCommit = recontinue.dispatch({
      protocolVersion: 1,
      requestId: 'c1',
      epoch: 'e1',
      type: 'recontinue.commit',
      previewId: preview.id,
    })
    expect(errCommit).toBeUndefined()
    await settle()

    // Active branch forked from main!
    const forkedBranch = sqlite.getActiveBranchId()
    expect(forkedBranch).not.toBe('main')
    const opId = recontinue.view().completed!.operationId

    // Undo recontinue switches back to main cleanly
    expect(recontinue.dispatch({
      protocolVersion: 1,
      requestId: 'u-undo',
      epoch: 'e1',
      type: 'recontinue.undo',
      operationId: opId,
    })).toBeUndefined()
    await settle()
    expect(sqlite.getActiveBranchId()).toBe('main')
    expect(sqlite.getLatestSeq('main')).toBe(mainSeqAfter)

    // Backup export + restore roundtrip with monotonic epoch bump
    const saveFile = join(dir, 'backup.lca-save')
    const backup = createBackupService({
      root: dir,
      store,
      clock,
      source: 'fake',
      fileFilteringEnabled: () => false,
      credentials: [],
      onboarding: () => ({ status: 'completed', characterName: '桃子', userName: '测试', completedAtMs: clock.nowMs() }),
      worldSnapshot: () => exportWorldSqliteSnapshot(dir, owner, (dest) => runtime.exportCleanSnapshotTo(dest)),
      canStart: () => true,
      freeze: async () => () => {},
      chooseExport: async () => saveFile,
      chooseImport: async () => saveFile,
      restart: () => {},
      changed: () => {},
    })

    expect(backup.dispatch({ protocolVersion: 1, requestId: 'b1', epoch: 'e1', type: 'backup.export' })).toBeUndefined()
    await backup.idle()
    expect(backup.view().status).toBe('exported')

    expect(backup.dispatch({ protocolVersion: 1, requestId: 'b2', epoch: 'e1', type: 'backup.import' })).toBeUndefined()
    await backup.idle()
    expect(backup.view().status).toBe('awaiting-confirmation')

    const restoreId = backup.view().restoreId!
    expect(backup.dispatch({ protocolVersion: 1, requestId: 'b3', epoch: 'e1', type: 'backup.restore', restoreId })).toBeUndefined()
    await backup.idle()

    runtime.close()
    scheduler.dispose()
    store.close()

    const restored = await applyPendingRestore(dir, owner, 'fake', clock)
    expect(restored?.status).toBe('restored')

    // Reopen world.sqlite after restore: minEpoch bumped strictly above previous epoch!
    const minEpoch = consumeRestoredWorldMinEpoch(dir, owner)
    expect(minEpoch).toBeGreaterThan(1)

    // Advance 5 days offline -> single-pass zero-model interlude settlement
    clock.advanceBy(5 * 86_400_000)
    sqlite = BetterSqliteWorldAdapter.open(dbPath, { worldId: 'local', initialWallMs: clock.nowMs(), minEpoch })
    runtime = createWorldRuntimeService({ sqlite, clock, getResidentMind: () => mockMind, changed: () => {} })
    expect(sqlite.getScope().epoch).toBe(minEpoch)
    expect(mindSpy).not.toHaveBeenCalled()
    expect(runtime.view().chronicle.interludes.length).toBeGreaterThanOrEqual(1)
    runtime.close()
  })

  it('defaults to pure minimal genesis (room/coast/swing + taozi, zero preset cast) and syncs emergent places & residents', async () => {
    const dir = tempDir()
    const clock = createManualClock(0)
    clock.advanceBy(clock.parse('2026-10-17T08:00:00+08:00'))
    const sqlite = BetterSqliteWorldAdapter.open(join(dir, 'world.sqlite'), {
      worldId: 'local',
      initialWallMs: clock.nowMs(),
    })

    const runtime = createWorldRuntimeService({ sqlite, clock, changed: () => {} })
    trackCloser(() => runtime.close())

    expect(runtime.engine.scenarioCartridge).toBe('minimal')
    const tables0 = runtime.engine.getCurrentTables()
    const placeKeys0 = [...tables0.records.keys()].filter(k => k.startsWith('place:')).sort()
    const actorKeys0 = [...tables0.records.keys()].filter(k => k.startsWith('actor:')).sort()
    expect(placeKeys0).toEqual(['place:coast', 'place:room', 'place:swing'])
    expect(actorKeys0).toEqual(['actor:taozi'])
    expect(tables0.records.has('actor:linwan')).toBe(false)
    expect(tables0.records.has('actor:qingxi')).toBe(false)
    expect(tables0.records.has('actor:shopkeeper')).toBe(false)
    expect(tables0.records.has('place:shop')).toBe(false)

    // Advance 6 hours and run autonomous ecology -> discovers a connected place & emerges an orthogonal P2 resident
    clock.advanceBy(6 * 3_600_000)
    const eco = await runtime.engine.stepAutonomousEcology({ forceFrontierCheck: true })
    expect(eco.discoveredPlaces.length).toBeGreaterThanOrEqual(1)
    expect(eco.emergedResidents.length).toBeGreaterThanOrEqual(1)

    const tables1 = runtime.engine.getCurrentTables()
    const placeKeys1 = [...tables1.records.keys()].filter(k => k.startsWith('place:'))
    const actorKeys1 = [...tables1.records.keys()].filter(k => k.startsWith('actor:'))
    expect(placeKeys1.length).toBeGreaterThan(3)
    expect(actorKeys1.length).toBeGreaterThan(1)
    // Emerged resident stays un-exposed in chronicle until met
    expect(runtime.view().chronicle.residents).toEqual([])

    runtime.close()
  })

  it('drives minimal-genesis ecology & emergence purely through WorldRuntimeService scheduler ticks (#106)', async () => {
    const dir = tempDir()
    const clock = createManualClock(0)
    clock.advanceBy(clock.parse('2026-10-17T08:00:00+08:00'))
    const scheduler = createScheduler(clock)
    trackCloser(() => scheduler.dispose())
    const sqlite = BetterSqliteWorldAdapter.open(join(dir, 'world.sqlite'), {
      worldId: 'local',
      initialWallMs: clock.nowMs(),
    })

    const runtime = createWorldRuntimeService({
      sqlite,
      clock,
      scheduler,
      stepIntervalMs: 30 * 60_000,
      changed: () => {},
    })
    trackCloser(() => runtime.close())

    expect(runtime.engine.scenarioCartridge).toBe('minimal')
    expect([...runtime.engine.getCurrentTables().records.keys()].filter(k => k.startsWith('actor:'))).toEqual(['actor:taozi'])
    expect([...runtime.engine.getCurrentTables().records.keys()].filter(k => k.startsWith('place:')).sort()).toEqual(['place:coast', 'place:room', 'place:swing'])

    // Advance across 18 six-hour ecology heartbeats (~4.5 days) solely via clock + scheduler (never calling stepAutonomousEcology directly)
    for (let i = 0; i < 20; i++) {
      clock.advanceBy(6 * 3_600_000)
      await settle()
    }

    const tables = runtime.engine.getCurrentTables()
    const placeKeys = [...tables.records.keys()].filter(k => k.startsWith('place:'))
    const actorKeys = [...tables.records.keys()].filter(k => k.startsWith('actor:'))
    expect(actorKeys.length).toBeGreaterThan(1)
    expect(placeKeys.length).toBeGreaterThan(3)
    // Emerged residents stay unexposed in chronicle until actually met (#101 mainline guard)
    expect(runtime.view().chronicle.residents).toEqual([])

    runtime.close()
  })

  it('freezes minimal ecology during lights-out and keeps hanaikada cartridge isolated (#106)', async () => {
    const dirMin = tempDir()
    const clockMin = createManualClock(0)
    clockMin.advanceBy(clockMin.parse('2026-10-17T08:00:00+08:00'))
    const schedMin = createScheduler(clockMin)
    trackCloser(() => schedMin.dispose())
    const sqliteMin = BetterSqliteWorldAdapter.open(join(dirMin, 'world.sqlite'), {
      worldId: 'local',
      initialWallMs: clockMin.nowMs(),
    })
    const runtimeMin = createWorldRuntimeService({
      sqlite: sqliteMin,
      clock: clockMin,
      scheduler: schedMin,
      stepIntervalMs: 30 * 60_000,
      changed: () => {},
    })
    trackCloser(() => runtimeMin.close())
    runtimeMin.setLightsOut(true)
    clockMin.advanceBy(12 * 3_600_000)
    await settle()
    const frozenTables = runtimeMin.engine.getCurrentTables()
    expect([...frozenTables.records.keys()].filter(k => k.startsWith('actor:'))).toEqual(['actor:taozi'])
    expect([...frozenTables.records.keys()].filter(k => k.startsWith('place:')).sort()).toEqual(['place:coast', 'place:room', 'place:swing'])
    runtimeMin.close()

    const dirHana = tempDir()
    const clockHana = createManualClock(0)
    clockHana.advanceBy(clockHana.parse('2026-10-17T08:00:00+08:00'))
    const sqliteHana = BetterSqliteWorldAdapter.open(join(dirHana, 'world.sqlite'), {
      worldId: 'local',
      initialWallMs: clockHana.nowMs(),
    })
    const runtimeHana = createWorldRuntimeService({
      sqlite: sqliteHana,
      clock: clockHana,
      scenarioCartridge: 'hanaikada',
      changed: () => {},
    })
    trackCloser(() => runtimeHana.close())
    const actorsBefore = [...runtimeHana.engine.getCurrentTables().records.keys()].filter(k => k.startsWith('actor:')).sort()
    const placesBefore = [...runtimeHana.engine.getCurrentTables().records.keys()].filter(k => k.startsWith('place:')).sort()
    clockHana.advanceBy(12 * 3_600_000)
    await runtimeHana.stepOnce(false)
    const actorsAfter = [...runtimeHana.engine.getCurrentTables().records.keys()].filter(k => k.startsWith('actor:')).sort()
    const placesAfter = [...runtimeHana.engine.getCurrentTables().records.keys()].filter(k => k.startsWith('place:')).sort()
    expect(actorsAfter).toEqual(actorsBefore)
    expect(placesAfter).toEqual(placesBefore)
    runtimeHana.close()
  })

  it('projects zero-leak seen/heard epistemic observations in dshReference and rolls back post-message drafts on recontinue', async () => {
    const dir = tempDir()
    const clock = createManualClock(0)
    clock.advanceBy(clock.parse('2026-10-17T13:30:00+08:00'))
    const owner = { userId: 'u-dsh-ref', characterId: 'taozi' }
    const sqlite = BetterSqliteWorldAdapter.open(join(dir, 'world.sqlite'), {
      worldId: 'local',
      initialWallMs: clock.nowMs(),
    })
    const runtime = createWorldRuntimeService({
      sqlite,
      clock,
      scenarioCartridge: 'hanaikada',
      changed: () => {},
    })
    trackCloser(() => runtime.close())

    // Advance 1 day so atTick = 1440 (Day 2), then open today's session store
    clock.advanceBy(86_400_000)
    const store = openSessionStore(dir, owner, clock)
    trackCloser(() => store.close())

    // Seed H01-like heard vs seen observations on taozi + H08 private paper-bag petal on qingxi
    const atTick = runtime.engine.getCurrentTick()
    runtime.engine.coreWorld.mutate('seed-dsh-ref-epistemic', (d) => {
      d.spawnEntity({
        id: 'paper-bag',
        label: '牛皮纸袋',
        kind: 'paper_bag',
        caps: ['portable', 'pouch', 'closable'],
        precision: 'P3',
        v: { closed: true, opaque: true },
      })
      d.link('held', 'paper-bag', 'qingxi')
      d.spawnEntity({
        id: 'secret-petal-h08',
        label: '捞起的樱花瓣',
        kind: 'sakura_petal',
        caps: ['portable'],
        precision: 'P3',
        v: { state: 'fresh', privateTo: 'qingxi' },
      })
      d.link('inside', 'secret-petal-h08', 'paper-bag')
      d.notice({
        id: 'obs-taozi-heard-raft',
        who: 'taozi',
        at: atTick - 14,
        placeId: 'room',
        mode: 'heard',
        topic: 'petal_raft',
        subject: 'slow-bend',
        aspect: 'petal_raft',
        viaActor: 'qingxi',
        salience: 2,
        detail: { summary: '回水弯聚起了一整片花筏，快过来看。' },
      })
      d.notice({
        id: 'obs-taozi-seen-scattered',
        who: 'taozi',
        at: atTick - 5,
        placeId: 'wood-bridge',
        mode: 'seen',
        topic: 'scattered_petals',
        subject: 'wood-bridge',
        aspect: 'scattered_petals',
        salience: 2,
        detail: { summary: '渡船经过后，木桥下只剩顺流飘散的零星花瓣。' },
      })
    })
    runtime.engine.recordSpecimenRevision({
      entityId: 'secret-petal-h08',
      label: '捞起的樱花瓣',
      placeId: 'slow-bend',
      atTick: atTick - 16,
      dayOfBook: 2,
      dayKey: '2026-10-18',
      variant: 'petal-in-bag',
      note: '晴汐私下收进牛皮纸袋的花瓣',
      visibility: 'private_container',
      containerLabel: '牛皮纸袋',
      witnessedBy: ['qingxi'],
    })

    const ref = runtime.dshReference()
    const refJson = JSON.stringify(ref)
    expect(ref.epistemicObservations.some(o => o.mode === 'heard' && o.topic === 'petal_raft' && o.subjectId === 'slow-bend')).toBe(true)
    expect(ref.epistemicObservations.some(o => o.mode === 'seen' && o.topic === 'scattered_petals' && o.subjectId === 'wood-bridge')).toBe(true)
    expect(refJson).not.toContain('paper-bag')
    expect(refJson).not.toContain('secret-petal-h08')
    expect(refJson).not.toContain('捞起的樱花瓣')
    expect(refJson).not.toContain('withheldPrivate')

    // Anchor a user message before sketching a post-message world draft, then recontinue + undo
    const anchorBefore = runtime.recontinue.anchorNow()
    store.append({
      type: 'user/message',
      id: 'u-cut',
      text: '待撤回消息',
      requestId: 'req-cut',
      commandHash: 'hash-cut',
      worldBranchId: anchorBefore.branchId,
      worldSeq: anchorBefore.seq,
    })
    store.append({ type: 'turn/start', turnId: 'u-cut', trigger: 'user' })
    store.append({ type: 'inbox/drain', ids: ['u-cut'] })
    store.append({ type: 'assistant/message', id: 'a-cut', turnId: 'u-cut', text: '回答', status: 'complete' })
    store.append({ type: 'turn/end', turnId: 'u-cut', reason: 'completed' })

    expect(runtime.dispatch(
      { type: 'world.draft.sketch', placeId: 'coast', label: '撤回后应消失的草稿', note: 'post-cut' },
      { requestId: 'd-post', commandHash: 'h-post' },
    )).toBeUndefined()
    expect(runtime.view().activeDraft?.label).toBe('撤回后应消失的草稿')

    const recontinue = createRecontinue({
      store,
      clock,
      execution: () => ({
        inspectRecontinue: async target => ({
          sourceId: 'old',
          target,
          cwd: dir,
          plan: { messageSeq: 1, boundary: null, prefixDigest: 'a'.repeat(64), messageDigest: 'b'.repeat(64) },
        }),
        recontinue: async (_fork, _id, commit) => { commit() },
        undoRecontinue: async (_commit, undo) => { undo() },
        send: () => {},
        recontinueCandidates: ids => Object.fromEntries(ids.map(id => [id, { available: true }])),
        recontinueTargets: () => ({}),
      }),
      world: runtime.recontinue,
      unavailable: () => false,
      impact: () => ({ memories: 0, works: 0, effects: 0, version: 'v1' }),
      quiesce: async () => {},
      changed: () => {},
    })

    expect(recontinue.dispatch({
      protocolVersion: 1,
      requestId: 'p-cut',
      epoch: 'e1',
      type: 'recontinue.preview',
      sessionId: store.scope.sessionId,
      messageId: 'u-cut',
      revision: recontinue.view().revision,
    })).toBeUndefined()
    await settle()
    const preview = recontinue.view().preview!
    expect(recontinue.dispatch({
      protocolVersion: 1,
      requestId: 'c-cut',
      epoch: 'e1',
      type: 'recontinue.commit',
      previewId: preview.id,
    })).toBeUndefined()
    await settle()

    // Forked branch rolled back the post-message world draft!
    expect(runtime.view().worldNow.branchId).not.toBe('main')
    expect(runtime.view().activeDraft).toBeNull()
    expect(runtime.dshReference().activeDraft).toBeNull()

    // Undo switches back to main and restores the draft intact
    const opId = recontinue.view().completed!.operationId
    expect(recontinue.dispatch({
      protocolVersion: 1,
      requestId: 'u-undo-cut',
      epoch: 'e1',
      type: 'recontinue.undo',
      operationId: opId,
    })).toBeUndefined()
    await settle()
    expect(runtime.view().worldNow.branchId).toBe('main')
    expect(runtime.view().activeDraft?.label).toBe('撤回后应消失的草稿')

    runtime.close()
  })
})
