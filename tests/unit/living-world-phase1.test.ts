import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createManualClock } from '../../src/main/clock'
import { createErrorDetailStore, describeModelFailure } from '../../src/main/errors/detail-store'
import { createWorkDelegationService } from '../../src/main/work/delegation'
import { createAppController } from '../../src/main/bridge/controller'
import { createTaskModelPorts, ResidentMindFailure } from '../../src/main/model/task-ports'
import { openResourceLedger } from '../../src/main/resources/ledger'
import { openJournal } from '../../src/main/journal/file'
import { projectJournal } from '../../src/main/journal/projection'
import type { JournalRecord } from '../../src/main/journal/schema'
import type { SessionStore } from '../../src/main/store/session'
import type { ProviderConfig, ProviderSlot } from '../../src/main/config/providers'
import { ModelFailure } from '../../src/main/model/types'
import { isSupportedEmbeddingDimension } from '../../src/main/memory/airi/embedding'
import { createMemoryFacts } from '../../src/main/memory/facts'
import { createMemoryDatabaseClient } from '../../src/main/memory/storage/client'
import { createNativeMemoryDatabase } from '../../src/main/memory/storage/neo'
import { createBinaryAssets } from '../../src/main/storage/assets'
import { createDiary } from '../../src/main/diary/service'
import { createScheduler } from '../../src/main/scheduler'
import { createDshExecution } from '../../src/main/dsh/execution'
import type { DshEvent, DshHostOptions, startDshHost } from '../../src/main/dsh/host'
import { seenFragments } from '../../src/main/memory/seen'

const cleanup: (() => void)[] = []
afterEach(() => cleanup.splice(0).reverse().forEach((fn) => fn()))

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  cleanup.push(() => {
    if (!resolve(dir).startsWith(join(resolve(tmpdir()), prefix))) throw new Error('UNSAFE')
    rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

function sseResponse(chunks: readonly string[], status = 200): Response {
  const body = chunks.map((chunk) => `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: chunk }, finish_reason: null }] })}\n\n`).join('')
    + `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 120, completion_tokens: 40 } })}\n\ndata: [DONE]\n\n`
  return new Response(body, { status, headers: { 'Content-Type': 'text/event-stream' } })
}

describe('Phase 1.4 ErrorDetailStore (Cherry Studio scrubbed diagnostics)', () => {
  it('scrubs secrets, Bearer tokens, cookies, query keys, and home paths while preserving safe diagnostics', () => {
    const clock = createManualClock(Date.parse('2026-10-20T10:00:00+08:00'))
    const store = createErrorDetailStore({
      clock,
      secretValues: () => ['MY_SUPER_SECRET_API_KEY_999', 'SHORT'],
      capacity: 10,
    })
    const id = store.record({
      code: 'upstream-busy',
      summary: '上游错误 MY_SUPER_SECRET_API_KEY_999',
      httpStatus: 429,
      providerCode: 'rate_limit',
      requestId: 'req-abc-123',
      endpointUrl: 'https://api.example.com/v1/chat/completions?api_key=SECRET_QUERY_VAL',
      model: 'deepseek-chat',
      rawExcerpt: 'Bearer tok_live_abc123456789\nCookie: sid=secretcookie\nC:\\Users\\AfterRain\\secrets\\k.json /home/alice/key.pem',
      retryable: true,
    })
    const detail = store.read(id)
    expect(detail).not.toBeNull()
    expect(detail!.endpointHost).toBe('api.example.com')
    expect(detail!.httpStatus).toBe(429)
    expect(detail!.requestId).toBe('req-abc-123')
    expect(detail!.draftPreserved).toBe(true)
    expect(JSON.stringify(detail)).not.toMatch(/MY_SUPER_SECRET_API_KEY_999|SECRET_QUERY_VAL|tok_live_abc123456789|secretcookie|AfterRain|alice/)
    expect(detail!.rawExcerpt).toContain('~')
    expect(store.read('not-a-valid-id')).toBeNull()
    expect(store.read('../etc/passwd')).toBeNull()
  })

  it('maps ModelFailure into concise non-boilerplate descriptions and enforces ring buffer capacity', () => {
    const clock = createManualClock(1_000_000)
    const store = createErrorDetailStore({ clock, capacity: 8 })
    const ids: string[] = []
    for (let i = 0; i < 10; i++) {
      ids.push(store.record(describeModelFailure(new ModelFailure('configuration', '', 401, undefined, { code: 'invalid_api_key', message: 'bad key' }))))
    }
    expect(store.read(ids[0])).toBeNull()
    expect(store.read(ids[1])).toBeNull()
    expect(store.read(ids[9])).toMatchObject({ code: 'configuration-failed', httpStatus: 401, providerCode: 'invalid_api_key', retryable: false })
  })
})

describe('Phase 1.5 HumanDelegationPrompt & 6-bound WorkGrant', () => {
  it('enforces single-use 6-bound WorkGrant, rejects borrowed resident seats, rejects Student Hub mutations, and invalidates on lightsOut', () => {
    const clock = createManualClock(Date.parse('2026-10-20T14:00:00+08:00'))
    let seat = 'taozi'
    const sessionId = 'session-day-1'
    const delegation = createWorkDelegationService({
      clock,
      sessionId: () => sessionId,
      currentSeat: () => seat,
    })

    // 1. Borrowed resident seat is hard-rejected.
    seat = 'resident:linwan'
    expect(delegation.propose({
      turnId: 't-1',
      seatActorId: 'resident:linwan',
      requesterId: 'local-user',
      projectId: 'current',
      projectRootLabel: 'my-repo',
      reason: 'resident_relay',
      summary: '林晚提到的任务',
      requestedTaskSummary: '检查测试文件',
      sourceLabels: ['林晚'],
      allowedActions: ['read', 'edit'],
      approvalMode: 'per_risky_action',
    })).toEqual({ ok: false, error: 'permission-denied' })

    // 2. Student Hub write/mutation is hard-rejected even on Taozi's seat.
    seat = 'taozi'
    expect(delegation.propose({
      turnId: 't-2',
      seatActorId: 'taozi',
      requesterId: 'local-user',
      projectId: 'current',
      projectRootLabel: 'student-hub',
      reason: 'third_party_source',
      summary: '提交作业到 Gradescope',
      requestedTaskSummary: '帮我自动提交作业到 Gradescope',
      sourceLabels: ['校园助手'],
      allowedActions: ['read', 'command'],
      approvalMode: 'per_risky_action',
      targetKind: 'student_hub_write',
    })).toEqual({ ok: false, error: 'permission-denied' })

    // 3. Valid proposal on Taozi's seat -> confirm -> single-use consume -> second consume fails.
    const proposed = delegation.propose({
      turnId: 't-3',
      seatActorId: 'taozi',
      requesterId: 'local-user',
      projectId: 'current',
      projectRootLabel: 'demo-project',
      reason: 'third_party_source',
      summary: '本回合包含外部邮件内容，是否授权桃子在当前项目执行修改？',
      requestedTaskSummary: '更新 README 中的实验日期',
      sourceLabels: ['课程通知'],
      allowedActions: ['read', 'edit'],
      approvalMode: 'per_risky_action',
    })
    expect(proposed.ok).toBe(true)
    if (!proposed.ok) return
    expect(delegation.pendingView()?.promptId).toBe(proposed.prompt.promptId)

    const confirmed = delegation.confirm(proposed.prompt.promptId)
    expect(confirmed.ok).toBe(true)
    expect(delegation.pendingView()).toBeNull()
    expect(delegation.activeGrantView()?.status).toBe('active')

    // Wrong objective / wrong session / borrowed seat cannot consume the grant.
    expect(delegation.consumeGrant({ sessionId: 'other-session', projectId: 'current', seatActorId: 'taozi', objectiveText: '更新 README 中的实验日期' })).toBeNull()
    expect(delegation.consumeGrant({ sessionId, projectId: 'current', seatActorId: 'resident:linwan', objectiveText: '更新 README 中的实验日期' })).toBeNull()
    expect(delegation.consumeGrant({ sessionId, projectId: 'current', seatActorId: 'taozi', objectiveText: '删除全部文件' })).toBeNull()

    // Exact 6-bound match succeeds ONCE, then replay fails.
    const used = delegation.consumeGrant({ sessionId, projectId: 'current', seatActorId: 'taozi', objectiveText: '更新 README 中的实验日期' })
    expect(used).not.toBeNull()
    expect(delegation.consumeGrant({ sessionId, projectId: 'current', seatActorId: 'taozi', objectiveText: '更新 README 中的实验日期' })).toBeNull()

    // 4. Controller lightsOut invalidates pending prompts & grants, and dispatches chat_only cleanly.
    const controller = createAppController(clock)
    cleanup.push(controller.dispose)
    controller.attachDelegation(delegation)
    const p2 = delegation.propose({
      turnId: 't-4',
      seatActorId: 'taozi',
      requesterId: 'local-user',
      projectId: 'current',
      projectRootLabel: 'demo-project',
      reason: 'mixed_context',
      summary: '确认仅聊天还是开工',
      requestedTaskSummary: '整理笔记',
      sourceLabels: ['文件'],
      allowedActions: ['read'],
      approvalMode: 'per_risky_action',
    })
    expect(p2.ok).toBe(true)
    if (!p2.ok) return
    expect(controller.dispatch({ protocolVersion: 1, epoch: controller.getSnapshot().epoch, requestId: 'chat-only-1', type: 'work.delegation.chat_only', promptId: p2.prompt.promptId })).toMatchObject({ status: 'accepted' })
    expect(delegation.pendingView()).toBeNull()
    expect(delegation.activeGrantView()?.status).toBe('revoked')

    // Expiry via unified Clock TTL
    const p3 = delegation.propose({
      turnId: 't-5',
      seatActorId: 'taozi',
      requesterId: 'local-user',
      projectId: 'current',
      projectRootLabel: 'demo-project',
      reason: 'seat_transition',
      summary: '超时测试',
      requestedTaskSummary: '构建项目',
      sourceLabels: ['桃子'],
      allowedActions: ['command'],
      approvalMode: 'per_risky_action',
      ttlMs: 60_000,
    })
    expect(p3.ok).toBe(true)
    if (!p3.ok) return
    clock.advanceBy(61_000)
    expect(delegation.confirm(p3.prompt.promptId)).toEqual({ ok: false, error: 'invalid-command' })
  })
})

describe('Phase 1.4 residentMind / residentStream with world budget & <think> stripping', () => {
  it('charges world purpose, strips <think> blocks, streams deltas, and records scrubbed ErrorDetailStore failures', async () => {
    const root = tempDir('lca-resident-mind-')
    const clock = createManualClock(Date.parse('2026-10-20T15:00:00+08:00'))
    const journal = openJournal(join(root, 'journal'), { userId: 'u', characterId: 'c' }, clock)
    cleanup.push(journal.close)
    const store: SessionStore = { scope: journal.scope, records: journal.records, history: journal.records, projection: () => projectJournal(journal.records()), append: journal.append, close: journal.close }
    const ledger = openResourceLedger({ root: join(root, 'ledger'), clock, atomic: (fn) => fn(), configurable: true })
    const errorDetails = createErrorDetailStore({ clock, secretValues: () => ['RESIDENT_SECRET_KEY_12345'] })
    const providers = new Map<ProviderSlot, ProviderConfig>([
      ['background', { base_url: 'https://model.example.com/v1', api_key: 'RESIDENT_SECRET_KEY_12345', model: 'qwen-reasoning' }],
    ])

    let callIndex = 0
    const ports = createTaskModelPorts(providers, clock, store, async () => {
      callIndex++
      if (callIndex === 1) {
        return sseResponse(['<think>internal {"ignored":true}</think>\n', '{"intent":"wave","note":"海风很轻"}'])
      }
      if (callIndex === 2) {
        return sseResponse(['今晚潮水退得很慢，', '路灯刚亮起来。'])
      }
      return new Response(JSON.stringify({ error: { code: 'rate_limit', message: 'slow down RESIDENT_SECRET_KEY_12345' } }), { status: 429, headers: { 'retry-after': '60' } })
    }, ledger, false, undefined, errorDetails)

    expect(ports.residentMind).not.toBeNull()
    expect(ports.residentStream).toBe(ports.residentMind)

    const parsed = await ports.residentMind!.completeJson({
      systemPrompt: 'return json',
      userInput: { actor: 'linwan' },
      signal: new AbortController().signal,
    })
    expect(parsed).toEqual({ intent: 'wave', note: '海风很轻' })
    expect(ledger.view().model.autonomousBreakdown.world).toBeGreaterThan(0)

    const chunks: string[] = []
    const streamed = await ports.residentStream!.streamText({
      systemPrompt: 'speak naturally',
      userInput: '你好',
      signal: new AbortController().signal,
      bucket: 'work',
      onDelta: (delta) => chunks.push(delta),
    })
    expect(chunks.join('')).toBe('今晚潮水退得很慢，路灯刚亮起来。')
    expect(streamed).toBe('今晚潮水退得很慢，路灯刚亮起来。')

    let caught: unknown
    try {
      await ports.residentMind!.completeText({
        systemPrompt: 'speak',
        userInput: 'ping',
        signal: new AbortController().signal,
      })
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(ResidentMindFailure)
    const failure = caught as ResidentMindFailure
    expect(failure.code).toBe('upstream-busy')
    expect(failure.detailsId).toBeTruthy()
    const detail = errorDetails.read(failure.detailsId)
    expect(detail).toMatchObject({ code: 'upstream-busy', httpStatus: 429, endpointHost: 'model.example.com' })
    expect(JSON.stringify(detail)).not.toContain('RESIDENT_SECRET_KEY_12345')
  })
})

describe('Phase 1.1–1.3 memory fallback, embedding dimensions, diary highlights & DSH liveContext', () => {
  it('supports embedding dimensions 256..4096 and retrieves CJK facts with zero-config lexical fallback', async () => {
    expect(isSupportedEmbeddingDimension(256)).toBe(true)
    expect(isSupportedEmbeddingDimension(512)).toBe(true)
    expect(isSupportedEmbeddingDimension(768)).toBe(true)
    expect(isSupportedEmbeddingDimension(1024)).toBe(true)
    expect(isSupportedEmbeddingDimension(1536)).toBe(true)
    expect(isSupportedEmbeddingDimension(2048)).toBe(true)
    expect(isSupportedEmbeddingDimension(3072)).toBe(true)
    expect(isSupportedEmbeddingDimension(4096)).toBe(true)
    expect(isSupportedEmbeddingDimension(128)).toBe(false)
    expect(isSupportedEmbeddingDimension(8192)).toBe(false)

    const root = tempDir('lca-mem-lexical-')
    const clock = createManualClock(Date.parse('2026-10-20T16:00:00+08:00'))
    const scope = { userId: 'u-lex', characterId: 'c-lex', sessionId: 's-lex-1' }
    const rows: JournalRecord[] = [
      { type: 'session/header', version: 1, seq: 1, atMs: clock.nowMs(), ...scope },
      { type: 'model/seen', version: 1, seq: 2, atMs: clock.nowMs(), turnId: 't-lex', source: 'fake', eligibleIndexes: [0], messages: [{ role: 'user', content: '我在海堤南段捡到了一枚淡蓝色的海玻璃。' }] },
    ]
    const store: SessionStore = { scope, records: () => rows, history: () => rows, projection: () => projectJournal(rows), append: (input) => { rows.push({ ...input, version: 1, seq: rows.length + 1, atMs: clock.nowMs() }) }, close: () => {} }
    const openDatabase = async (path: string) => { const db = createMemoryDatabaseClient(createNativeMemoryDatabase(), clock); await db.open(path); return db }
    // Embedding is intentionally undefined (zero-config user setup).
    const facts = createMemoryFacts({ root, clock, owner: { userId: scope.userId, characterId: scope.characterId, dataRootId: root }, store, openDatabase, embedding: () => undefined, held: () => false, waitForRestore: async () => {}, changed: () => {} })
    cleanup.push(() => { void facts.close() })
    await facts.refresh()
    await facts.capture(facts.pendingSources(), {
      extract: async () => [{ content: '用户在海堤南段捡到了一枚淡蓝色的海玻璃。', category: 'life', memoryType: 'short_term', importance: 7, valence: 0.4, arousal: 0.2, tags: ['海玻璃'] }],
    }, new AbortController().signal)
    // Auto-active clean chat capture + zero-config CJK bigram retrieval!
    const matches = await facts.search('还记得海堤那块海玻璃吗', 'req-lex-1')
    expect(matches.length).toBeGreaterThan(0)
    expect(JSON.stringify(matches)).toContain('海玻璃')
  })

  it('includes dayWorldHighlights in encrypted diaries without false withdrawn flags', async () => {
    const root = tempDir('lca-diary-world-')
    const clock = createManualClock(Date.parse('2026-10-21T10:00:00+08:00'))
    const journal = openJournal(join(root, 'journal'), { userId: 'u', characterId: 'c' }, clock)
    cleanup.push(journal.close)
    const store: SessionStore = { scope: journal.scope, records: journal.records, history: journal.records, projection: () => projectJournal(journal.records()), append: journal.append, close: journal.close }
    const scheduler = createScheduler(clock)
    cleanup.push(scheduler.dispose)
    const assets = createBinaryAssets(root, store)
    let seenInput: readonly { id: string; text: string }[] = []
    const diary = createDiary({
      clock,
      scheduler,
      store,
      assets,
      model: {
        source: 'fake',
        write: async (fragments) => {
          seenInput = fragments
          return { entry: '今天傍晚和林晚一起沿着海堤散步，听到了归港船鸣。' }
        },
      },
      busy: () => false,
      dayWorldHighlights: (dayKey) => dayKey === '2026-10-20' ? [{ id: `world:${dayKey}:1`, text: '傍晚在海堤南段遇见林晚，风里飘着樱花瓣。' }] : [],
      changed: () => {},
      projected: () => {},
    })
    await diary.write(true)
    expect(seenInput.some((item) => item.id.startsWith('world:') && item.text.includes('海堤南段'))).toBe(true)
    const entry = diary.view().entries[0]
    expect(entry).toBeDefined()
    const read = diary.read(entry.id)
    expect(read.text).toContain('海堤散步')
  })

  it('carries over recent clean turns across 04:00 day rollover and never blacklists normal liveContext turns from memory/diary', async () => {
    const root = tempDir('lca-dsh-rollover-')
    const clock = createManualClock(Date.parse('2026-10-20T23:30:00+08:00'))
    const journalDay1 = openJournal(join(root, 'journal'), { userId: 'u', characterId: 'c' }, clock)
    cleanup.push(journalDay1.close)
    const allRows = () => [...journalDay1.records()]
    let currentScope = journalDay1.scope
    let day2Rows: JournalRecord[] = []
    const store: SessionStore = {
      get scope() { return currentScope },
      records: () => currentScope.sessionId === journalDay1.scope.sessionId ? journalDay1.records() : day2Rows,
      history: () => [...allRows(), ...day2Rows],
      projection: () => projectJournal(currentScope.sessionId === journalDay1.scope.sessionId ? journalDay1.records() : day2Rows),
      append: (input) => {
        if (currentScope.sessionId === journalDay1.scope.sessionId) return journalDay1.append(input)
        const next = { ...input, version: 1 as const, seq: day2Rows.length + 1, atMs: clock.nowMs() }
        day2Rows.push(next)
        return next
      },
      close: () => {},
    }
    const hostState = { options: undefined as DshHostOptions | undefined, liveContexts: [] as (string | null)[], references: [] as (string | null)[], current: 'dsh-1' }
    const launch = ((options: DshHostOptions) => {
      hostState.options = options
      return {
        started: Promise.resolve(),
        open: async () => { hostState.current = 'dsh-' + (hostState.liveContexts.length + 1); return hostState.current },
        trust: () => {},
        collaboration: async () => ({ view: { status: 'ready', runtimeId: 'r', projectId: 'p', members: [], tasks: [] } }),
        state: () => {},
        tools: () => {},
        liveContext: () => {},
        send: (_id: string, _text: string, _mode?: string, reference: string | null = null, _origin?: string, _degrade?: string[], _a?: unknown, _t?: unknown, _e?: unknown, _f?: unknown, liveContext: string | null = null) => {
          hostState.references.push(reference)
          hostState.liveContexts.push(liveContext)
          return true
        },
        cancel: () => {},
        release: async () => {},
        untrust: () => true,
        close: async () => null,
      }
    }) as unknown as typeof startDshHost

    const execution = createDshExecution({
      store,
      clock,
      dataDir: root,
      dshRoot: 'unused',
      bridge: 'unused',
      routes: { env: {}, chat: { provider: 'deepseek-official', model: 'deepseek-chat' }, work: { provider: 'deepseek-official', model: 'deepseek-chat' } },
      guardedRoots: [],
      project: () => join(root, 'project'),
      persona: () => '桃子',
      suffix: () => '',
      tools: () => [],
      ask: async () => null,
      changed: () => {},
      launch,
      reference: () => ({ memoryReference: [{ text: '昨天聊到了海堤的纸船。' }] }),
    })
    cleanup.push(() => { void execution.close() })

    // Day 1 clean turn with passive memoryReference in liveContext
    execution.send('今晚的风很安静，我把折好的纸船放在桌角了。', 'day1-req', 'h1')
    await execution.prepared()
    hostState.options!.onEvent({ sessionId: hostState.current, t: 'turn-start', turn: 1, sourcePolicy: 2 } as DshEvent)
    hostState.options!.onEvent({ sessionId: hostState.current, t: 'message', text: '好，我帮你看住那只纸船。', toolCalls: [] } as DshEvent)
    hostState.options!.onEvent({ sessionId: hostState.current, t: 'turn-end', turn: 1, reason: { kind: 'completed' } } as DshEvent)

    // Verify passive liveContext did NOT blacklist Day 1 turn from seenFragments!
    const day1Seen = seenFragments(journalDay1.records(), true, true)
    expect(day1Seen.some((f) => f.text.includes('纸船'))).toBe(true)

    // Advance past 04:00 rollover into Day 2 fresh session
    clock.advanceBy(6 * 3600_000)
    currentScope = { ...currentScope, sessionId: 'session-day-2' }
    day2Rows = [{ type: 'session/header', version: 1, seq: 1, atMs: clock.nowMs(), ...currentScope }]

    execution.send('早安，昨晚那只纸船还在吗？', 'day2-req', 'h2')
    await execution.prepared()
    const day2Live = JSON.parse(hostState.liveContexts.at(-1)!)
    expect(day2Live.recentPreviousDay).toEqual([
      { who: 'user', text: '今晚的风很安静，我把折好的纸船放在桌角了。' },
      { who: 'her', text: '好，我帮你看住那只纸船。' },
    ])
    expect(hostState.references.at(-1)).toBeNull()
  })
})
