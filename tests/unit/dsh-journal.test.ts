import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createManualClock } from '../../src/main/clock'
import { createAttention, turnAttention } from '../../src/main/attention/service'
import { createDshExecution, failureOf } from '../../src/main/dsh/execution'
import type { DshApproval, DshEvent, DshHostOptions, startDshHost } from '../../src/main/dsh/host'
import { builtinTools, type HarnessTool } from '../../src/main/harness/tools'
import { openJournal } from '../../src/main/journal/file'
import { witnessedPage } from '../../src/main/history/seen'
import { projectJournal } from '../../src/main/journal/projection'
import { seenFragments } from '../../src/main/memory/seen'
import type { SessionStore } from '../../src/main/store/session'
import { createQuestions } from '../../src/main/questions/service'
import { createScheduler } from '../../src/main/scheduler'
import { createMemoryService } from '../../src/main/memory/service'
import { projectMemory } from '../../src/main/memory/projection'
import { testMemoryFacts } from '../helpers/memory'
import { mailForTurn } from '../../src/main/mail/reveal'
import type { AppCommand } from '../../src/shared'
import type { DshConversationState } from '../../src/shared/dsh-protocol'

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) {
  if (!resolve(root).startsWith(join(resolve(tmpdir()), 'lca-dsh-journal-'))) throw new Error('Unsafe test cleanup path')
  rmSync(root, { recursive: true, force: true })
} })

const mailTool: HarnessTool = { definition: { name: 'read_mail', description: 'synthetic', parameters: { type: 'object', properties: {} } }, templateId: 'mail.read',
  validate: () => true, run: async () => ({ ok: true, raw: {}, visible: { subject: 'synthetic' } }) }
const fileTool: HarnessTool = { definition: { name: 'read_uploaded_file', description: 'synthetic', parameters: { type: 'object', properties: {} } }, templateId: 'document.read',
  validate: () => true, run: async () => ({ ok: true, raw: { documentId: 'doc-1', sourceRead: true }, visible: { documentId: 'doc-1', sourceRead: true }, original: 'UPLOADED_ORIGINAL' }) }

const recallTool: HarnessTool = { definition: { name: 'life_recall', description: 'synthetic', parameters: { type: 'object', properties: {} } }, templateId: 'life.recall',
  validate: () => true, run: async () => ({ ok: true, raw: {}, visible: { known: true }, lifeFactIds: ['fact-1'] }) }
const opticalTool: HarnessTool = { definition: { name: 'recall_optical', description: 'synthetic', parameters: { type: 'object', properties: {} } }, templateId: 'memory.optical',
  validate: () => true, run: async () => ({ ok: true, raw: {}, visible: { impression: 'synthetic', trust: 'unreviewed-impression' } }) }

function setup(dataDir?: string, admit?: (input: { bucket: 'work' | 'autonomous'; units: number }) => 'budget-exceeded' | 'unavailable' | null, revealed?: () => { reference: Record<string, unknown>; text: string; source: 'mail' } | null, includeReference = true) {
  const root = dataDir ?? mkdtempSync(join(tmpdir(), 'lca-dsh-journal-')); if (!dataDir) roots.push(root)
  const clock = createManualClock(1_000)
  const journal = openJournal(join(root, 'journal'), { userId: 'u', characterId: 'c' }, clock)
  let currentScope = journal.scope
  const store: SessionStore = { get scope() { return currentScope }, records: journal.records, projection: () => projectJournal(journal.records()), append: journal.append, close: journal.close }
  const asked: { question: string; choices: string[] }[] = []
  let project = join(root, 'project')
  let personaText = '', suffixText = ''
  let answer: (choices: string[]) => string | null | Promise<string | null> = (choices) => choices[0]
  const host = {
    destinations: [] as string[], released: [] as string[], onRelease: undefined as ((id: string) => void) | undefined,
    rejectUntrust: '', revoked: [] as { id: string; messagesSent: number }[], states: [] as DshConversationState[], options: undefined as DshHostOptions | undefined, opening: undefined as Promise<void> | undefined, onOpen: undefined as (() => void) | undefined, opened: [] as unknown[][], sent: [] as string[], references: [] as (string | null)[], liveContexts: [] as (string | null)[], modes: [] as string[], origins: [] as string[], degrades: [] as string[][], trusted: [] as string[], current: 'dsh-1' }
  let runtimeRestarts = 0
  const referenceAsks: boolean[] = []
  const startedTurns: { turnId: string; requestId: string }[] = []
  const answeredCalls: { turnId: string; callId: string }[] = []
  const hooks: string[] = []
  const launch = ((options: DshHostOptions) => {
    host.options = options
    return { started: Promise.resolve(), open: async (...args: unknown[]) => { host.opened.push(args); host.onOpen?.(); if (host.opening) await host.opening; const id = typeof args[1] === 'string' ? args[1] : `dsh-${host.opened.length}`; host.current = id; return id }, trust: (id: string) => { host.trusted.push(id) },
      collaboration: async () => ({ view: { status: 'ready', runtimeId: 'test-runtime', projectId: 'test-project', members: [], tasks: [] } }),
      state: (id: string, state: DshConversationState) => { if (!id) throw new Error('DSH_ROOT_UNAVAILABLE'); host.states.push(state) },
      tools: () => {}, liveContext: () => {}, send: (id: string, text: string, mode = 'followup', reference: string | null = null, origin = 'user', degrade: string[] = [], _attachments?: unknown, _trigger?: unknown, _effort?: unknown, _forceRole?: unknown, liveContext: string | null = null) => { host.destinations.push(id); host.sent.push(text); host.references.push(reference); host.liveContexts.push(liveContext); host.modes.push(mode); host.origins.push(origin); host.degrades.push(degrade); return true }, cancel: (id: string) => { if (!id) throw new Error('DSH_ROOT_UNAVAILABLE') }, release: async (id: string) => { host.released.push(id); host.onRelease?.(id) },
      untrust: (id: string) => { host.revoked.push({ id, messagesSent: host.sent.length }); return id !== host.rejectUntrust }, close: async () => null }
  }) as unknown as typeof startDshHost
  // Her questions go to the book's question card (questions/service.ts), as in index.ts.
  const questions = createQuestions({ store, clock, changed: () => {}, safeText: (text) => text })
  const execution = createDshExecution({ store, clock, dataDir: root, dshRoot: 'unused', bridge: 'unused', routes: { env: {}, chat: { provider: 'deepseek-official', model: 'deepseek-flash' }, work: { provider: 'deepseek-official', model: 'deepseek-flash' } }, guardedRoots: [],
    project: () => project, persona: () => personaText, suffix: () => suffixText, tools: () => [mailTool, fileTool, opticalTool, recallTool], restartHost: async () => { runtimeRestarts++ },
    ask: async (question, choices) => { asked.push({ question, choices }); return answer(choices) }, changed: () => {}, launch, admit, revealed, started: (input) => { startedTurns.push(input) }, answered: (input) => { answeredCalls.push(input); questions.commit(input.turnId, [input.callId]) },
    question: (items, context) => questions.ask(items, { clock, store, ...context }).then((result) => result.raw as { status?: unknown; answers?: unknown; answerMessageId?: unknown }),
    foreground: () => { hooks.push('foreground') }, userWork: () => { hooks.push('userWork') }, settled: () => { hooks.push('settled') },
    setMode: (mode, requestId) => { store.append({ type: 'companion/mode', mode, requestId, commandHash: 'model-state' }); return true },
    reference: ({ firstOfSession }) => { referenceAsks.push(firstOfSession); return includeReference ? { memoryReference: [{ text: '你喜欢用 TypeScript' }], ...(firstOfSession ? { previousDaysReference: [{ text: '昨天一起写了质数脚本' }] } : {}) } : null } })
  const emit = (event: Omit<DshEvent, 'sessionId'>) => host.options!.onEvent({ sessionId: host.current, ...(event.t === 'turn-start' ? { sourcePolicy: 2 } : {}), ...event } as DshEvent)
  const approval = (patch: Partial<DshApproval>) => host.options!.onApproval({ approvalId: 'approval-x', activationId: 'activation-x', policyRevision: 0, signal: new AbortController().signal, sessionId: 'dsh-1', origin: { protocolVersion: 2, runtimeId: 'test-runtime', projectId: 'test-project', rootSessionId: 'dsh-1', sessionId: 'dsh-1', parentSessionId: null, cwd: resolve(project) }, toolName: 'pwsh', callId: 'call-x', reason: null, kind: 'escalation', command: 'node a.js', subject: 'node a.js', degraded: null, ...patch })
  const opened = () => execution.prepared()
  const question = (questions: unknown, callId = 'call-ask') => host.options!.onQuestion!({ sessionId: host.current, callId, questions, signal: new AbortController().signal })
  const command = (body: Record<string, unknown>) => ({ protocolVersion: 1, epoch: 'test', requestId: 'answer-' + body.type, ...body }) as AppCommand
  return { root, clock, journal, store, execution, host, emit, approval, asked, opened, questions, question, command, referenceAsks, startedTurns, answeredCalls, hooks, get runtimeRestarts() { return runtimeRestarts }, setProject: (next: string) => { project = next }, setPersona: (next: string, suffix = '') => { personaText = next; suffixText = suffix }, nextDay: () => { currentScope = { ...currentScope, sessionId: 'next-day' } }, setAnswer: (next: typeof answer) => { answer = next } }
}

it.each(['next-turn', 'same-turn', 'cancelled', 'disconnected'])('keeps backup out of the gap before queued user input is consumed: %s', async outcome => {
  const f = setup()
  try {
    f.execution.postEvent('autonomous', 'synthetic event', 'event-before-save')
    await f.opened()
    f.emit({ t: 'turn-start' })
    f.execution.send('message before save', 'queued-user', 'hash')
    await f.opened()
    expect(f.host.modes).toEqual(['followup', 'steer'])
    if (outcome === 'same-turn') f.emit({ t: 'user-message' })
    f.emit({ t: 'turn-end', reason: { kind: outcome === 'cancelled' ? 'cancelled' : 'completed' } })
    if (outcome === 'next-turn' || outcome === 'disconnected') {
      expect(f.execution.busy()).toBe(true)
      expect(f.execution.turnBusy()).toBe(true)
      if (outcome === 'disconnected') f.emit({ t: 'host-unavailable' })
      else {
        f.emit({ t: 'turn-start' })
        f.emit({ t: 'user-message' })
        f.emit({ t: 'turn-end', reason: { kind: 'completed' } })
      }
    }
    expect(f.execution.busy()).toBe(false)
    expect(f.execution.turnBusy()).toBe(false)
  } finally { await f.execution.close(); f.store.close() }
})

it.each(['cancelled', 'error', 'completed'])('admits a user after an extension ends before its first reply: %s', async (kind) => {
  const f = setup(); let valid = true
  try {
    expect(await f.execution.deliverExtension({ id: 'extension-test', text: 'bounded fixture', valid: () => valid })).toBe(true)
    f.emit({ t: 'turn-start' })
    f.store.append({ type: 'companion/mode', mode: 'quiet', requestId: 'quiet', commandHash: 'quiet' })
    f.execution.stateChanged()
    f.emit({ t: 'turn-end', reason: { kind } }); valid = false
    f.execution.send('next user message', 'next', 'next'); await f.opened()
    f.emit({ t: 'turn-start' })
    expect(await f.host.options!.onAdmit!({ sessionId: f.host.current, bucket: 'work', role: 'chat', units: 1 })).toBe(true)
    f.emit({ t: 'message', text: 'user reply' }); f.emit({ t: 'turn-end', reason: { kind: 'completed' } })
  } finally { await f.execution.close(); f.store.close() }
})

it.each(['before', 'during'])('reconciles project trust revoked %s a cold session open before sending any text', async when => {
  const first = setup(), project = resolve(first.root, 'project')
  writeFileSync(join(first.root, 'dsh-approvals.json'), JSON.stringify([{ project, tool: 'pwsh', prefix: null }]))
  try {
    first.execution.send('first', 'r1', 'h1'); await first.opened()
    expect(first.host.opened[0][2]).toBe(true)
    first.emit({ t: 'turn-start' }); first.emit({ t: 'turn-end', reason: { kind: 'completed' } })
  } finally { await first.execution.close(); first.store.close() }
  const next = setup(first.root)
  try {
    if (when === 'before') next.execution.untrust(project)
    else next.host.onOpen = () => next.execution.untrust(project)
    next.execution.send('second', 'r2', 'h2'); await next.opened()
    expect(next.execution.trusted(project)).toBe(false)
    expect(next.host.opened[0].slice(0, 3)).toEqual([project, 'dsh-1', when === 'during'])
    expect(next.host.revoked).toEqual(when === 'during' ? [{ id: 'dsh-1', messagesSent: 0 }] : [])
    expect(next.host.sent).toEqual(['second'])
  } finally { await next.execution.close(); next.store.close() }
})

it('keeps state changes local until opening registers a root, then sends the latest state', async () => {
  const f = setup()
  let release!: () => void, entered!: () => void
  f.host.opening = new Promise<void>(done => { release = done })
  const opening = new Promise<void>(done => { entered = done }); f.host.onOpen = entered
  try {
    f.execution.postEvent('autonomous', 'A reading checkpoint is ready.', 'opening-event')
    await opening
    expect(f.host.states).toEqual([])
    f.store.append({ type: 'companion/mode', mode: 'quiet', requestId: 'quiet', commandHash: 'quiet' })
    expect(() => f.execution.stateChanged()).not.toThrow()
    f.store.append({ type: 'companion/lights', lightsOut: true, requestId: 'off', commandHash: 'off' })
    expect(() => f.execution.stateChanged()).not.toThrow()
    expect(f.host.states).toEqual([])
    f.store.append({ type: 'companion/lights', lightsOut: false, requestId: 'on', commandHash: 'on' })
    f.store.append({ type: 'companion/mode', mode: 'rest', requestId: 'rest', commandHash: 'rest' })
    f.execution.stateChanged(); release(); await f.opened()
    expect(f.host.sent).toHaveLength(1)
    expect(f.host.states.at(-1)?.mode).toBe('rest')
  } finally { release(); await f.execution.close(); f.store.close() }
})

it('recovers the committed root over stale caches and retires another project\'s contaminated context', async () => {
  const f = setup(), projectB = join(f.root, 'project-b')
  for (const [index, text] of ['SAFE_PREFIX', 'WITHDRAWN_POISON'].entries()) {
    f.execution.send(text, 'r-' + index, 'h'); await f.opened()
    f.emit({ t: 'turn-start', turn: index + 1, preset: null }); f.emit({ t: 'message', text: 'reply-' + text }); f.emit({ t: 'turn-end', reason: { kind: 'completed' } })
  }
  const target = f.store.records().find(row => row.type === 'user/message' && row.text === 'WITHDRAWN_POISON')!
  f.setProject(projectB); f.execution.stateChanged(); f.execution.send('PROJECT_B_SUFFIX', 'b', 'h'); await f.opened()
  f.emit({ t: 'turn-start', turn: 1, preset: null }); f.emit({ t: 'turn-end', reason: { kind: 'completed' } })
  const oldB = f.host.current
  f.store.append({ type: 'conversation/recontinued', operationId: 'cut', parentRevision: 'initial', targetMessageId: 'id' in target ? target.id : '',
    fromSeq: target.seq, throughSeq: f.store.records().length, sourceRootId: 'dsh-1', nextRootId: 'recontinued-root', cwd: join(f.root, 'project') })
  f.journal.close()
  const g = setup(f.root)
  try {
    g.execution.send('NEW_A', 'a-new', 'h'); await g.opened()
    expect(g.host.opened[0][1]).toBe('recontinued-root')
    expect(g.host.opened[0][4]).toMatchObject({ required: true })
    g.emit({ t: 'turn-start', turn: 1, preset: null }); g.emit({ t: 'turn-end', reason: { kind: 'completed' } })
    g.setProject(projectB); g.execution.stateChanged(); g.execution.send('NEW_B', 'b-new', 'h'); await g.opened()
    expect(g.host.opened.at(-1)?.[1]).toBeUndefined()
    expect(g.host.opened.at(-1)?.[1]).not.toBe(oldB)
    expect(g.host.liveContexts.at(-1)).toContain('SAFE_PREFIX')
    expect(g.host.liveContexts.at(-1)).not.toMatch(/WITHDRAWN_POISON|PROJECT_B_SUFFIX/)
    expect(g.host.references.at(-1)).toBeNull()
  } finally { g.journal.close() }
})

async function forkForUndo() {
  const f = setup()
  for (const [index, text] of ['SAFE_PREFIX', 'WITHDRAWN_POISON'].entries()) {
    f.execution.send(text, 'u-' + index, 'h'); await f.opened()
    f.emit({ t: 'turn-start', turn: index + 1, preset: null }); f.emit({ t: 'message', text: 'reply-' + text }); f.emit({ t: 'turn-end', reason: { kind: 'completed' } })
  }
  const target = f.store.records().find(row => row.type === 'user/message' && row.text === 'WITHDRAWN_POISON')!
  const sourceRoot = f.host.current
  const fork = { sourceId: sourceRoot, target: { messageId: 'id' in target ? target.id : '', text: 'WITHDRAWN_POISON' }, plan: { messageSeq: 1, boundary: null, prefixDigest: 'a'.repeat(64), messageDigest: 'b'.repeat(64) } }
  await f.execution.recontinue(fork, 'next-root', () => {
    f.store.append({ type: 'conversation/recontinued', operationId: 'cut-undo', parentRevision: 'initial', targetMessageId: 'id' in target ? target.id : '', mode: 'manual',
      fromSeq: target.seq, throughSeq: f.store.records().length, sourceRootId: sourceRoot, nextRootId: 'next-root', cwd: join(f.root, 'project') })
  })
  expect(f.store.projection().messages.some(row => row.text === 'WITHDRAWN_POISON')).toBe(false)
  const commit = f.store.records().find(row => row.type === 'conversation/recontinued' && row.operationId === 'cut-undo')!
  if (commit.type !== 'conversation/recontinued') throw new Error('missing recontinue commit')
  const appendUndo = () => f.store.append({ type: 'conversation/recontinue-undone', operationId: commit.operationId })
  f.host.released.length = 0
  return { f, commit, appendUndo }
}

async function checkUndoRoute(f: ReturnType<typeof setup>, expectedId: string, undone: boolean) {
  expect(f.store.records().filter(row => row.type === 'conversation/recontinue-undone' && row.operationId === 'cut-undo')).toHaveLength(undone ? 1 : 0)
  expect(f.store.projection().messages.some(row => row.text === 'WITHDRAWN_POISON')).toBe(undone)
  f.execution.send('AFTER_UNDO', 'after', 'hash'); await f.opened()
  expect(f.host.sent.at(-1)).toBe('AFTER_UNDO')
  expect(f.host.destinations.at(-1)).toBe(expectedId)
}

it.each(['ok', 'release rejected', 'lost reply', 'late revoke', 'append threw after writing', 'stale cache'])(
  'routes by the committed undo before and after restart: %s', async fault => {
    const { f, commit, appendUndo } = await forkForUndo()
    const cache = join(f.root, 'dsh-sessions.json'), oldCache = readFileSync(cache)
    try {
      f.host.onRelease = id => {
        if (id !== commit.nextRootId) return
        if (fault === 'release rejected' || fault === 'lost reply') throw new Error(fault === 'lost reply' ? 'DSH_TIMEOUT' : 'DSH_RELEASE_FAILED')
        if (fault === 'late revoke') f.execution.untrust(commit.cwd)
      }
      await f.execution.undoRecontinue(commit, () => {
        appendUndo()
        if (fault === 'append threw after writing') throw new Error('AFTER_APPEND')
      })
      expect(f.host.released).toEqual([commit.nextRootId])
      if (fault === 'late revoke') expect(f.host.revoked.at(-1)?.id).toBe(commit.sourceRootId)
      await checkUndoRoute(f, commit.sourceRootId, true)
    } finally { await f.execution.close(); f.store.close() }
    if (fault === 'stale cache') writeFileSync(cache, oldCache)
    const restarted = setup(f.root)
    try {
      await checkUndoRoute(restarted, commit.sourceRootId, true)
      // A fresh session can coincidentally receive the same synthetic ID.
      expect(restarted.host.opened[0][1]).toBe(commit.sourceRootId)
    } finally { await restarted.execution.close(); restarted.store.close() }
  })

it.each(['untrust', 'journal', 'scope'])('keeps the fork authoritative if undo fails before appending: %s', async fault => {
  const { f, commit, appendUndo } = await forkForUndo()
  try {
    if (fault === 'untrust') {
      writeFileSync(join(f.root, 'dsh-approvals.json'), JSON.stringify([{ project: commit.cwd, tool: 'pwsh', prefix: null }]))
      f.host.rejectUntrust = commit.sourceRootId
      f.host.onOpen = () => f.execution.untrust(commit.cwd)
    }
    if (fault === 'scope') f.host.onOpen = () => f.setProject(join(f.root, 'other'))
    await expect(f.execution.undoRecontinue(commit, () => {
      if (fault === 'journal') throw new Error('WRITE_FAILED')
      appendUndo()
    })).rejects.toThrow({ untrust: 'DSH_TRUST_REVOKE_FAILED', journal: 'WRITE_FAILED', scope: 'RECONTINUE_STALE' }[fault])
    f.host.onOpen = undefined
    f.setProject(commit.cwd)
    expect(f.host.released).toEqual([commit.sourceRootId])
    await checkUndoRoute(f, commit.nextRootId, false)
  } finally { await f.execution.close(); f.store.close() }
  const restarted = setup(f.root)
  try { await checkUndoRoute(restarted, commit.nextRootId, false) }
  finally { await restarted.execution.close(); restarted.store.close() }
})


it('accepts a current root state request, persists it and retires its credential', async () => {
  const f = setup(); f.execution.send('请找帮手完成工作', 'state-start', 'hash'); await f.opened(); f.emit({ t: 'turn-start', turn: 1 })
  const state = { ...f.host.states.at(-1)!, mode: 'work' as const }
  expect(f.host.options!.onState!({ sessionId: f.host.current, state })).toBe(true)
  expect(f.store.projection().mode).toBe('work')
  expect(f.host.options!.onState!({ sessionId: f.host.current, state })).toBe(false)
  expect(f.host.states.at(-1)!.token).not.toBe(state.token)
  await f.execution.close(); f.store.close()
})

it.each(['manual', 'stop', 'project', 'lights', 'focus', 'extra'] as const)('refuses a state response after %s without overriding user state', async (boundary) => {
  const f = setup(); f.execution.send('工作', 'state-start', 'hash'); await f.opened(); f.emit({ t: 'turn-start', turn: 1 })
  const state = { ...f.host.states.at(-1)!, mode: 'work' as DshConversationState['mode'] }
  if (boundary === 'manual') f.store.append({ type: 'companion/mode', mode: 'quiet', requestId: 'manual', commandHash: 'manual' })
  if (boundary === 'stop') f.execution.stop(f.store.projection().task!.id)
  if (boundary === 'project') f.setProject(join(f.root, 'another'))
  if (boundary === 'lights') f.store.append({ type: 'companion/lights', lightsOut: true, requestId: 'lights', commandHash: 'lights' })
  if (boundary === 'focus') {
    const view = f.store.projection().pomodoro
    f.store.append({ type: 'pomodoro/state', view: { ...view, phase: 'focus', status: 'paused', remainingMs: 1000 }, pauseReason: 'manual', cause: 'paused' })
    state.mode = 'rest'
  }
  expect(f.host.options!.onState!({ sessionId: f.host.current, state: boundary === 'extra' ? { ...state, command: 'run' } : state })).toBe(false)
  expect(f.store.projection().mode).toBe(boundary === 'manual' ? 'quiet' : 'rest')
  await f.execution.close(); f.store.close()
})

async function workTurn(f: ReturnType<typeof setup>) {
  f.execution.send('帮我跑一下 count.js', 'r-1', 'h-1')
  await f.opened()
  f.emit({ t: 'turn-start', turn: 1, preset: 'workspace-write' })
  f.emit({ t: 'message', text: '我先跑一下看看。', toolCalls: [{ id: 'call-1', name: 'pwsh' }] })
  f.emit({ t: 'tool-call', callId: 'call-1', name: 'pwsh', args: JSON.stringify({ command: 'node count.js' }) })
  f.emit({ t: 'tool-result', callId: 'call-1', isError: false })
  f.emit({ t: 'message', text: '跑出来了，一共 1229 个。', toolCalls: [] })
  f.emit({ t: 'turn-end', turn: 1, reason: { kind: 'completed' } })
}

it('does not repopulate the collaboration page from late events after a project change', async () => {
  const f = setup()
  f.execution.send('synthetic work', 'scope-test', 'scope-hash'); await f.opened()
  const view = { status: 'ready', runtimeId: 'runtime-old', projectId: 'project-old', members: [], tasks: [] }
  f.emit({ t: 'collaboration', view })
  expect(f.execution.collaboration.view().projectId).toBe('project-old')
  f.setProject(join(f.root, 'other-project')); f.execution.stateChanged()
  f.emit({ t: 'collaboration', view })
  expect(f.execution.collaboration.view().status).toBe('unavailable')
  expect(f.execution.collaboration.view().projectId).toBeNull()
  await f.execution.close(); f.store.close()
})

it('withdraws old member addresses when extension maintenance replaces the runtime', async () => {
  const f = setup()
  f.execution.send('synthetic work', 'restart-test', 'restart-hash'); await f.opened()
  f.emit({ t: 'turn-start', turn: 1 }); f.emit({ t: 'turn-end', turn: 1, reason: { kind: 'completed' } })
  f.execution.collaboration.accept({ status: 'ready', runtimeId: 'old', projectId: 'project', members: [], tasks: [] })
  await f.execution.withExtensions(async ({ restart }) => { await restart() })
  expect(f.runtimeRestarts).toBe(1)
  expect(f.execution.collaboration.view().runtimeId).toBeNull()
  expect(f.execution.collaboration.view().status).toBe('unavailable')
  await f.execution.close(); f.store.close()
})

describe('DSH work in the LCA journal', () => {
  it.each(['restricted', 'legacy'] as const)('does not refill source-derived text through cross-project conversation or memory (%s)', async (mode) => {
    const f = setup(); f.execution.send('USER_OWN_WORDS', 'r-1', 'h-1'); await f.opened()
    f.emit({ t: 'turn-start', turn: 1, ...(mode === 'legacy' ? { sourcePolicy: undefined } : {}) })
    if (mode === 'restricted') f.emit({ t: 'degraded', sources: ['member', 'web'] })
    f.emit({ t: 'message', text: 'SOURCE_DERIVED_MARKER', toolCalls: [] })
    f.emit({ t: 'turn-end', turn: 1, reason: { kind: 'completed' } })
    f.setProject(join(f.root, 'other')); f.execution.send('new task', 'r-2', 'h-2')
    for (let i = 0; i < 20; i++) await Promise.resolve()
    expect(f.host.liveContexts[1]).toContain('USER_OWN_WORDS')
    expect(f.host.liveContexts[1]).not.toContain('SOURCE_DERIVED_MARKER')
    expect(f.host.references[1]).toBeNull()
    expect(JSON.stringify(seenFragments(f.store.records(), true))).not.toContain('SOURCE_DERIVED_MARKER')
    expect(f.store.records().some((row) => row.type === 'assistant/message' && row.text === 'SOURCE_DERIVED_MARKER')).toBe(true)
    f.journal.close()
  })
  const memberOrigin = { protocolVersion: 2 as const, runtimeId: 'test-runtime', projectId: 'test-project', rootSessionId: 'dsh-1', sessionId: 'child', parentSessionId: 'dsh-1', cwd: 'unused' }
  it('settles the first explicit refresh after a project switch instead of invalidating its own reply', async () => {
    const f = setup(); await workTurn(f)
    f.setProject(join(f.root, 'other-project')); f.execution.stateChanged()
    expect(f.execution.collaboration.dispatch(f.command({ type: 'agent.refresh' }))).toBeUndefined()
    for (let i = 0; i < 30; i++) await Promise.resolve()
    expect(f.execution.collaboration.view()).toMatchObject({ status: 'ready', operation: { phase: 'settled', outcome: 'accepted' } })
    expect(f.host.sent).toHaveLength(1)
    f.store.close()
  })
  it.each(['project', 'day'] as const)('retires the old family projection, late approvals and admissions on a %s change', async (change) => {
    const f = setup(); await workTurn(f)
    const view = { status: 'ready', runtimeId: 'r', projectId: 'p', members: [], tasks: [], operation: null }
    f.emit({ t: 'collaboration', view }); expect(f.execution.collaboration.view().status).toBe('ready')
    let finish!: (value: string) => void
    f.setAnswer(() => new Promise((done) => { finish = done }))
    const pending = f.approval({ origin: memberOrigin, kind: 'trust' })
    await Promise.resolve(); await Promise.resolve()
    if (change === 'day') f.nextDay(); else f.setProject(join(f.root, 'other-project'))
    f.execution.stateChanged()
    expect(f.execution.collaboration.view().status).toBe('unavailable')
    f.emit({ t: 'collaboration', view }); expect(f.execution.collaboration.view().status).toBe('unavailable')
    finish('信任这个项目'); expect(await pending).toBe('rejected')
    expect(await f.approval({ origin: memberOrigin, kind: 'trust' })).toBe('rejected')
    expect(await f.host.options!.onAdmit!({ sessionId: 'dsh-1', bucket: 'work', role: 'work', units: 1 })).toBe(false)
    await expect(f.host.options!.onCall('lca_read_uploaded_file', {}, 'dsh-1', 'late-tool')).rejects.toThrow('DSH_ORIGIN_UNAVAILABLE')
    const before = f.store.records().length
    f.emit({ t: 'turn-start', turn: 2 }); f.emit({ t: 'message', text: 'OLD_SCOPE_RELAY', toolCalls: [] })
    expect(f.store.records()).toHaveLength(before)
    expect(existsSync(join(f.root, 'dsh-approvals.json'))).toBe(false)
    f.store.close()
  })
  it('approves idle-root members, rechecks serialized project trust and never shares it across projects', async () => {
    const f = setup(); await workTurn(f)
    expect(await Promise.all([f.approval({ origin: memberOrigin, kind: 'trust' }), f.approval({ origin: { ...memberOrigin, sessionId: 'child-2' }, kind: 'trust' })])).toEqual(['allowed-once', 'allowed-once'])
    expect(f.asked[0].question).toContain('协作者「child」')
    expect(f.asked).toHaveLength(1)
    const other = join(f.root, 'other'); f.setProject(other); f.execution.send('other project', 'r-other', 'h-other')
    for (let i = 0; i < 20; i++) await Promise.resolve()
    expect(f.execution.trusted(other)).toBe(false)
    expect(await f.approval({ origin: memberOrigin, kind: 'trust' })).toBe('rejected')
    f.journal.close()
  })
  it('does not save a detached member grant after project trust was revoked', async () => {
    const f = setup(); await workTurn(f)
    let finish!: (value: string) => void
    f.setAnswer(() => new Promise((done) => { finish = done }))
    const pending = f.approval({ origin: memberOrigin, kind: 'trust' })
    await Promise.resolve(); await Promise.resolve()
    f.execution.untrust(join(f.root, 'project')); finish('信任这个项目')
    expect(await pending).toBe('rejected')
    expect(f.execution.trusted(join(f.root, 'project'))).toBe(false)
    f.journal.close()
  })
  it.each(['trust', 'escalation'] as const)('does not persist a late %s grant after stopping the turn', async (kind) => {
    const f = setup(); f.execution.send('synthetic', 'r-1', 'h-1'); await f.opened()
    f.emit({ t: 'turn-start', turn: 1, preset: 'workspace-write' })
    let finish!: (value: string) => void
    f.setAnswer(() => new Promise((done) => { finish = done }))
    const pending = f.approval({ kind })
    await Promise.resolve(); await Promise.resolve()
    const turnId = f.store.projection().task!.id
    f.execution.stop(turnId)
    finish(kind === 'trust' ? '信任这个项目' : '这个项目以后都允许')
    expect(await pending).toBe('rejected')
    expect(existsSync(join(f.root, 'dsh-approvals.json'))).toBe(false)
    expect(f.host.trusted).toEqual([])
    f.journal.close()
  })
  it('records a pre-step policy rejection as failure, never completion', async () => {
    const f = setup(); f.execution.send('synthetic', 'r-1', 'h-1'); await f.opened()
    f.emit({ t: 'turn-start', turn: 1, preset: 'workspace-write' })
    f.emit({ t: 'turn-end', turn: 1, reason: { kind: 'blocked' } })
    expect(f.store.records().find((row) => row.type === 'turn/end')).toMatchObject({ reason: 'error', error: { code: 'permission-denied' } })
    f.journal.close()
  })
  it('keeps the conversation and activity rows but no tool traffic in LCA context', async () => {
    const f = setup()
    await workTurn(f)
    const records = f.store.records()
    expect(records.some((row) => row.type === 'tool/call' || row.type === 'tool/result')).toBe(false)
    expect(records.filter((row) => row.type === 'assistant/message').every((row) => row.type === 'assistant/message' && !row.toolCalls)).toBe(true)
    const turnId = (records.find((row) => row.type === 'turn/start') as { turnId: string }).turnId
    expect(records.find((row) => row.type === 'work/turn')).toMatchObject({ turnId, engine: 'dsh', sessionId: 'dsh-1', preset: 'workspace-write' })
    const view = f.store.projection()
    expect(view.context.map((message) => [message.role, message.content])).toEqual([['user', '帮我跑一下 count.js'], ['assistant', '我先跑一下看看。'], ['assistant', '跑出来了，一共 1229 个。']])
    expect(view.context.some((message) => message.role === 'tool' || message.toolCalls)).toBe(false)
    const started = (records.find((row) => row.type === 'work/activity') as { atMs: number }).atMs
    expect(view.activities).toEqual([{ id: 'call-1', taskId: turnId, toolCallId: 'call-1', templateId: 'dsh.shell', status: 'completed', fields: {}, startedAtMs: started }])
    // The turn your message opened is named to LCA (an old-page quote sent with it moves to this turn).
    expect(f.startedTurns).toEqual([{ turnId, requestId: 'r-1' }])
    expect(view.evidenceSeqs).toEqual([])
    expect(view.task).toMatchObject({ id: turnId, status: 'completed' })
    f.journal.close()
  })

  it('drops the step handed to the work model from the book and keeps the step the work model ran', async () => {
    const f = setup()
    f.execution.send('写个脚本', 'r-1', 'h-1')
    await f.opened()
    f.emit({ t: 'turn-start', turn: 1, preset: 'workspace-write' })
    f.emit({ t: 'tool-call', callId: 'call-chat', name: 'write', args: JSON.stringify({ file_path: 'a.js', content: 'x' }) })
    f.emit({ t: 'handoff', callId: 'call-chat' })
    f.emit({ t: 'tool-result', callId: 'call-chat', isError: true })
    f.emit({ t: 'tool-call', callId: 'call-work', name: 'write', args: JSON.stringify({ file_path: 'a.js', content: 'y' }) })
    f.emit({ t: 'tool-result', callId: 'call-work', isError: false })
    f.emit({ t: 'turn-end', turn: 1, reason: { kind: 'completed' } })
    expect(f.store.projection().activities.map((activity) => [activity.toolCallId, activity.status])).toEqual([['call-work', 'completed']])
    f.journal.close()
  })

  it('records what she saw in a DSH turn: your lines and her replies, never tool traffic', async () => {
    const f = setup()
    await workTurn(f)
    const turnId = (f.store.records().find((row) => row.type === 'work/turn') as { turnId: string }).turnId
    const seen = f.store.records().filter((row) => row.type === 'model/seen')
    expect(seen).toHaveLength(1)
    expect(seen[0]).toMatchObject({ turnId, source: 'real', messages: [{ role: 'user', content: '帮我跑一下 count.js' }, { role: 'assistant', content: '我先跑一下看看。' }, { role: 'assistant', content: '跑出来了，一共 1229 个。' }], eligibleIndexes: [0, 1, 2] })
    // Old pages can quote DSH lines again: a later frame shows she saw them.
    expect(witnessedPage(f.store, f.store.scope.sessionId).map((message) => message.text)).toEqual(['帮我跑一下 count.js', '我先跑一下看看。', '跑出来了，一共 1229 个。'])
    f.journal.close()
  })

  it('provides fresh application time on each turn, matching the clock tool without learning it as conversation', async () => {
    const f = setup()
    const nowMs = f.clock.parse('2026-10-26T02:59:00.000Z')
    f.clock.advanceBy(nowMs - f.clock.nowMs())
    f.execution.send('早安。', 'clock-1', 'clock-hash-1', { currentTime: { local: '23:00' } })
    await f.opened()
    const initial = JSON.parse(f.host.liveContexts[0]!).currentTime
    expect(f.host.references[0]).toBeNull()
    expect(initial).toMatchObject({ nowMs, iso: '2026-10-26T02:59:00.000Z', timeZone: 'Asia/Shanghai' })
    expect(initial.local).toContain('10:59')
    const tool = builtinTools().find((tool) => tool.templateId === 'clock.read')!
    const result = await tool.run({}, { clock: f.clock, store: f.store, turnId: 'clock', signal: new AbortController().signal })
    expect(result.raw).toEqual(initial)
    f.emit({ t: 'turn-start', turn: 1 })
    f.emit({ t: 'message', text: '早安。', toolCalls: [] })
    f.emit({ t: 'turn-end', turn: 1, reason: { kind: 'completed' } })
    f.clock.advanceBy(120_000)
    f.execution.send('现在呢？', 'clock-2', 'clock-hash-2')
    for (let i = 0; i < 20 && f.host.sent.length < 2; i++) await Promise.resolve()
    const next = JSON.parse(f.host.liveContexts[1]!).currentTime
    expect(f.host.references[1]).toBeNull()
    expect(next.nowMs).toBe(nowMs + 120_000)
    expect(next.local).toContain('11:01')
    expect(f.host.opened).toHaveLength(1)
    expect(JSON.stringify(f.store.records())).not.toContain('currentTime')
    await f.execution.close(); f.store.close()
  })

  it('sends memory references beside your words: earlier days only with the first message of a fresh session', async () => {
    const f = setup()
    await workTurn(f)
    f.execution.send('再加个测试', 'r-2', 'h-2')
    for (let i = 0; i < 20 && f.host.sent.length < 2; i++) await Promise.resolve()
    expect(f.referenceAsks).toEqual([true, false])
    expect(JSON.parse(f.host.liveContexts[0]!)).toHaveProperty('previousDaysReference')
    expect(JSON.parse(f.host.liveContexts[1]!)).not.toHaveProperty('previousDaysReference')
    expect(f.host.references[0]).toBeNull()
    expect(f.host.references[1]).toBeNull()
    expect(f.host.sent).toEqual(['帮我跑一下 count.js', '再加个测试'])
    // The references are not your words: the journal and what she saw keep only your lines.
    expect(JSON.stringify(f.store.records())).not.toContain('memoryReference')
    f.journal.close()
  })

  it('gives events to the same session: a turn of their own when free, held while quiet, steered into a running turn', async () => {
    const f = setup()
    const settle = async (count: number) => { for (let i = 0; i < 30 && f.host.sent.length < count; i++) await Promise.resolve() }
    // Free and not quiet: the event opens a turn of its own.
    expect(f.execution.postEvent('pomodoro', '{"kind":"focus-ended"}', 'ev-1')).toBe(true)
    expect(f.execution.postEvent('pomodoro', '{"kind":"focus-ended"}', 'ev-1')).toBe(false)
    await settle(1)
    expect([f.host.modes[0], f.host.origins[0]]).toEqual(['followup', 'event'])
    expect(JSON.parse(f.host.sent[0])).toEqual({ source: 'pomodoro', facts: '{"kind":"focus-ended"}' })
    f.emit({ t: 'turn-start', turn: 1, preset: 'workspace-write' })
    f.emit({ t: 'message', text: '专注结束啦，休息一下吧。', toolCalls: [] })
    f.emit({ t: 'turn-end', turn: 1, reason: { kind: 'completed' } })
    expect(f.store.records().find((row) => row.type === 'turn/start')).toMatchObject({ trigger: 'pomodoro' })
    expect(f.store.projection().messages.at(-1)).toMatchObject({ text: '专注结束啦，休息一下吧。' })
    // Memory sees it as a pomodoro fact, not as your words.
    expect(seenFragments(f.store.records(), true).find((fragment) => fragment.role === 'user')).toMatchObject({ origin: 'pomodoro' })
    // Quiet: held until the beat allows it.
    f.store.append({ type: 'companion/mode', mode: 'quiet', requestId: 'm-1', commandHash: 'h-m1' })
    f.execution.postEvent('autonomous', '她读完了一章书', 'ev-2')
    for (let i = 0; i < 10; i++) await Promise.resolve()
    expect(f.host.sent).toHaveLength(1)
    f.store.append({ type: 'companion/mode', mode: 'rest', requestId: 'm-2', commandHash: 'h-m2' })
    f.execution.stateChanged()
    await settle(2)
    expect([f.host.modes[1], f.host.origins[1]]).toEqual(['followup', 'event'])
    f.emit({ t: 'turn-start', turn: 2, preset: 'workspace-write' })
    // While she is in a turn, a new event joins it at her next step.
    f.execution.postEvent('mail', '一封来自教务处的新邮件', 'ev-3')
    await settle(3)
    expect([f.host.modes[2], f.host.origins[2]]).toEqual(['steer', 'event'])
    f.emit({ t: 'turn-end', turn: 2, reason: { kind: 'completed' } })
    f.journal.close()
  })

  it('records a turn DSH aborted (your stop, an event cap) as aborted, not completed', async () => {
    const f = setup()
    f.execution.send('写个很长的东西', 'r-1', 'h-1')
    await f.opened()
    f.emit({ t: 'turn-start', turn: 1, preset: 'workspace-write' })
    f.emit({ t: 'turn-end', turn: 1, reason: { kind: 'aborted' } })
    expect(f.store.records().find((row) => row.type === 'turn/end')).toMatchObject({ reason: 'aborted' })
    f.journal.close()
  })

  it('keeps one session per project and brings the missed conversation of today to the other one', async () => {
    const f = setup()
    const settle = async (count: number) => { for (let i = 0; i < 30 && f.host.sent.length < count; i++) await Promise.resolve() }
    await workTurn(f)
    // Another project: its own session (own sandbox root and trust), told what was said before.
    f.setProject(join(f.root, 'course-site'))
    f.execution.send('换个项目，看看这个网站', 'r-2', 'h-2')
    await settle(2)
    expect(f.host.opened.map((args) => [args[0], args[1]])).toEqual([[join(f.root, 'project'), undefined], [join(f.root, 'course-site'), undefined]])
    const earlier = JSON.parse(f.host.liveContexts[1]!).earlierToday
    expect(earlier).toEqual([{ who: 'user', text: '帮我跑一下 count.js' }, { who: 'her', text: '我先跑一下看看。' }, { who: 'her', text: '跑出来了，一共 1229 个。' }])
    f.emit({ t: 'turn-start', turn: 1, preset: 'workspace-write' })
    f.emit({ t: 'message', text: '这是一个课程网站。', toolCalls: [] })
    f.emit({ t: 'turn-end', turn: 1, reason: { kind: 'completed' } })
    // Back to the first project: its own session resumes and hears only what it missed.
    f.setProject(join(f.root, 'project'))
    f.execution.send('回到刚才那个', 'r-3', 'h-3')
    await settle(3)
    expect(f.host.opened.at(-1)?.slice(0, 2)).toEqual([join(f.root, 'project'), 'dsh-1'])
    expect(JSON.parse(f.host.liveContexts[2]!).earlierToday).toEqual([{ who: 'user', text: '换个项目，看看这个网站' }, { who: 'her', text: '这是一个课程网站。' }])
    const saved = JSON.parse(readFileSync(join(f.root, 'dsh-sessions.json'), 'utf8'))
    expect(Object.values(saved)[0]).toHaveLength(2)
    f.journal.close()
  })

  it('holds turns that run without you to the autonomous allowance, records your own, and keeps the usage DSH reports', async () => {
    const asked: string[] = []
    const f = setup(undefined, ({ bucket }) => { asked.push(bucket); return bucket === 'autonomous' ? 'budget-exceeded' : null })
    const admit = (bucket: 'work' | 'autonomous', units = 16_000) => f.host.options!.onAdmit!({ sessionId: f.host.current, bucket, role: 'chat', units })
    await workTurn(f)
    expect(admit('autonomous')).toBe(false) // An idle root cannot give its children a free step.
    expect(f.host.options!.onAdmit!({ sessionId: 'other-project', bucket: 'work', role: 'work', units: 16_000 })).toBe(false)
    f.execution.send('再说一句', 'r-2', 'h-2')
    for (let i = 0; i < 20 && f.host.sent.length < 2; i++) await Promise.resolve()
    f.emit({ t: 'turn-start', turn: 2, preset: 'workspace-write' })
    expect(admit('work')).toBe(true)
    f.emit({ t: 'message', text: '好。', toolCalls: [], usage: { inputTokens: 1200, outputTokens: 30, cacheReadTokens: 900 } })
    f.emit({ t: 'turn-end', turn: 2, reason: { kind: 'completed' } })
    const attempts = f.store.records().filter((row) => row.type === 'model/attempt')
    expect(attempts.map((row) => row.type === 'model/attempt' && [row.status, row.bucket ?? null, row.inputTokens ?? null, row.cachedInputTokens ?? null])).toEqual([['started', 'work', null, null], ['success', null, 1200, 900]])
    // An event turn past its allowance stops and says why.
    f.execution.postEvent('autonomous', '她读完了一章书', 'ev-1')
    for (let i = 0; i < 20 && f.host.sent.length < 3; i++) await Promise.resolve()
    f.emit({ t: 'turn-start', turn: 3, preset: 'workspace-write' })
    expect(admit('autonomous')).toBe(false)
    f.emit({ t: 'turn-end', turn: 3, reason: { kind: 'aborted' } })
    expect(asked).toEqual(['autonomous', 'work', 'autonomous'])
    expect(f.store.projection().messages.at(-1)).toMatchObject({ role: 'narrator', failure: { code: 'budget-exceeded' } })
    f.journal.close()
  })

  it('sends a mail original you asked to see once, and keeps that session degraded', async () => {
    let shown = false
    const f = setup(undefined, undefined, () => {
      if (shown) return null
      shown = true
      return mailForTurn({ subject: '教务通知 API key: HIDDEN_ONE', senderName: 'Sender HIDDEN_TWO', receivedAtMs: 1000,
        body: 'HIDDEN_TWO_LONG 密码：HIDDEN_THREE password=HIDDEN_FOUR Bearer HIDDEN_FIVE ORIGINAL_MAIL_BODY' }, ['HIDDEN_TWO', 'HIDDEN_TWO_LONG'])
    })
    f.execution.send('这封邮件说了什么？', 'r-1', 'h-1')
    await f.opened()
    expect(f.host.references[0]).toContain('"revealedOriginal"')
    expect(f.host.references[0]).not.toMatch(/HIDDEN_|_LONG/)
    expect(f.host.references[0]).toContain('密钥已遮盖')
    expect(f.host.references[0]!.endsWith('ORIGINAL_MAIL_BODY')).toBe(true)
    expect(f.host.degrades[0]).toEqual(['mail'])
    f.emit({ t: 'turn-start', turn: 1, preset: 'workspace-write' })
    f.emit({ t: 'turn-end', turn: 1, reason: { kind: 'completed' } })
    f.execution.send('那就这样', 'r-2', 'h-2')
    for (let i = 0; i < 20 && f.host.sent.length < 2; i++) await Promise.resolve()
    expect(f.host.references[1] ?? '').not.toContain('ORIGINAL_MAIL_BODY')
    expect(f.host.degrades[1]).toEqual([])
    f.journal.close()
  })

  it('sends a one-message reference (an old-page quote) beside your words', async () => {
    const f = setup()
    f.execution.send('那天说的桥在哪？', 'r-1', 'h-1', { recalledSeenReference: { quote: '周五桥在窗边' } })
    await f.opened()
    expect(JSON.parse(f.host.references[0]!)).toMatchObject({ recalledSeenReference: { quote: '周五桥在窗边' } })
    expect(JSON.parse(f.host.liveContexts[0]!)).toMatchObject({ memoryReference: [{ text: '你喜欢用 TypeScript' }] })
    f.journal.close()
  })

  it('maps DSH turn errors to the book vocabulary with the HTTP status only', () => {
    const of = (code: string, message: string) => failureOf({ kind: 'error', error: { code, message } })
    expect(of('AUTH', '401 Unauthorized: VENDOR_BODY')).toEqual({ code: 'configuration-failed', httpStatus: 401 })
    expect(of('SERVER', '503 upstream overloaded')).toEqual({ code: 'upstream-busy', httpStatus: 503 })
    expect(of('RATE_LIMIT', '429 slow down')).toEqual({ code: 'upstream-busy', httpStatus: 429 })
    expect(of('QUOTA_EXCEEDED', 'insufficient balance')).toEqual({ code: 'quota-exhausted' })
    expect(of('INVALID_REQUEST', '400 {"error":{"code":"content_policy_violation"}}')).toEqual({ code: 'content-filtered', httpStatus: 400 })
    // A filter word in an error body is no verdict.
    expect(of('AUTH', '401 PRIVATE content filter body')).toEqual({ code: 'configuration-failed', httpStatus: 401 })
    expect(of('INVALID_REQUEST', '400 mentions a content filter')).toEqual({ code: 'configuration-failed', httpStatus: 400 })
    expect(of('TRANSPORT', 'stream ended without done')).toEqual({ code: 'stream-interrupted' })
    expect(of('TRANSPORT', 'ECONNREFUSED')).toEqual({ code: 'connection-failed' })
    expect(JSON.stringify(of('AUTH', '401 VENDOR_BODY'))).not.toContain('VENDOR_BODY')
  })

  it('keeps what she had said when the stream broke, marked as cut off, before the failure note', async () => {
    const f = setup()
    f.execution.send('讲个长故事', 'r-1', 'h-1')
    await f.opened()
    f.emit({ t: 'turn-start', turn: 1, preset: 'workspace-write' })
    f.emit({ t: 'delta', text: '从前有座山，' })
    f.emit({ t: 'delta', text: '山里有座庙' })
    f.emit({ t: 'turn-end', turn: 1, reason: { kind: 'error', error: { code: 'TRANSPORT', message: 'stream ended before done' } } })
    const messages = f.store.projection().messages
    expect(messages.at(-2)).toMatchObject({ role: 'assistant', text: '从前有座山，山里有座庙', status: 'interrupted' })
    expect(messages.at(-1)).toMatchObject({ role: 'narrator', failure: { code: 'stream-interrupted', category: 'interrupted' } })
    f.journal.close()
  })

  it('holds what she says in a turn without you, failure note included, until your break', async () => {
    const f = setup()
    f.execution.postEvent('autonomous', '她读完了一章书', 'ev-1')
    for (let i = 0; i < 30 && !f.host.sent.length; i++) await Promise.resolve()
    f.emit({ t: 'turn-start', turn: 1, preset: 'workspace-write' })
    // You start focusing while she speaks about it, and her stream breaks.
    f.store.append({ type: 'companion/mode', mode: 'quiet', requestId: 'm-1', commandHash: 'h-m1' })
    f.emit({ t: 'delta', text: '这一章讲的是' })
    f.emit({ t: 'turn-end', turn: 1, reason: { kind: 'error', error: { code: 'SERVER', message: 'HTTP 503' } } })
    expect(f.store.projection().messages).toEqual([])
    f.store.append({ type: 'companion/mode', mode: 'rest', requestId: 'm-2', commandHash: 'h-m2' })
    expect(f.store.projection().messages.map((message) => [message.role, message.status])).toEqual([['assistant', 'interrupted'], ['narrator', 'complete']])
    f.journal.close()
  })

  it('lets background work give way when a turn starts or you write, brings her back for your message, and reads her reply aloud after', async () => {
    const f = setup()
    f.execution.send('在吗', 'r-1', 'h-1')
    expect(f.hooks).toEqual(['foreground', 'userWork'])
    await f.opened()
    f.emit({ t: 'turn-start', turn: 1, preset: 'workspace-write' })
    f.emit({ t: 'message', text: '在呀。', toolCalls: [] })
    expect(f.hooks).toEqual(['foreground', 'userWork', 'foreground'])
    f.emit({ t: 'turn-end', turn: 1, reason: { kind: 'completed' } })
    expect(f.hooks.at(-1)).toBe('settled')
    f.journal.close()
  })

  it('binds recall evidence only to successful matching DSH results and separates tool step speech', async () => {
    const f = setup()
    f.execution.send('那箱书呢？', 'req', 'hash')
    await f.opened()
    f.emit({ t: 'turn-start', turn: 1, preset: 'workspace-write' })
    f.emit({ t: 'message', text: '我想想。', toolCalls: [{ id: 'good', name: 'lca_life_recall' }] })
    for (const callId of ['good', 'error', 'unseen']) {
      f.emit({ t: 'tool-call', callId, name: 'lca_life_recall', args: '{}' })
      if (callId !== 'unseen') {
        const reply = await f.host.options!.onCall('lca_life_recall', {}, 'dsh-1', callId)
        expect(reply.value).toEqual({ known: true })
      }
    }
    for (const callId of ['unseen', 'error', 'good']) f.emit({ t: 'tool-result', callId, isError: callId === 'error' })
    f.emit({ t: 'message', text: '后来又去过一次。', toolCalls: [] })
    f.emit({ t: 'turn-end', turn: 1, reason: { kind: 'completed' } })
    const rows = f.store.records()
    expect(rows.filter(r => r.type === 'work/activity' && r.lifeFactIds)).toMatchObject([
      { callId: 'good', status: 'completed', lifeFactIds: ['fact-1'] },
    ])
    expect(rows.flatMap(r => r.type === 'assistant/message' ? [!!r.intermediate] : [])).toEqual([true, false])
    f.journal.close()
  })

  it('keeps her replies out of memory in a turn where she read an old page impression', async () => {
    const f = setup()
    f.execution.send('那张旧页上写了什么？', 'r-1', 'h-1')
    await f.opened()
    f.emit({ t: 'turn-start', turn: 1, preset: 'workspace-write' })
    await f.host.options!.onCall('lca_recall_optical', {}, 'dsh-1', 'call-optical')
    f.emit({ t: 'message', text: '好像写着周五桥，不过看不太清。', toolCalls: [] })
    f.emit({ t: 'turn-end', turn: 1, reason: { kind: 'completed' } })
    const seen = f.store.records().find((row) => row.type === 'model/seen')
    expect(seen?.type === 'model/seen' && seen.eligibleIndexes.map((index) => seen.messages[index].content)).toEqual(['那张旧页上写了什么？'])
    expect(seenFragments(f.store.records()).some((fragment) => fragment.text.includes('周五桥'))).toBe(false)
    f.journal.close()
  })

  it('applies D-4 to DSH work turns and D2 to third-party turns in memory', async () => {
    const f = setup(undefined, undefined, undefined, false)
    f.execution.send('就用 TypeScript 写，别动 config 目录', 'r-1', 'h-1')
    await f.opened()
    f.emit({ t: 'turn-start', turn: 1, preset: 'workspace-write' })
    f.emit({ t: 'tool-call', callId: 'call-1', name: 'write', args: JSON.stringify({ file_path: 'a.ts', content: 'x' }) })
    f.emit({ t: 'tool-result', callId: 'call-1', isError: false })
    f.emit({ t: 'message', text: ['好，按你说的用 TypeScript，写在 `src/a.ts`：', '', '```ts', 'export const secretLooking = 42', '```', '', 'config 目录没动。'].join('\n'), toolCalls: [] })
    f.emit({ t: 'turn-end', turn: 1, reason: { kind: 'completed' } })
    // D-4: your decisions and reasons stay; her reply keeps its words without code or file excerpts.
    expect(seenFragments(f.store.records(), true).map((fragment) => fragment.text)).toEqual(['就用 TypeScript 写，别动 config 目录', ['好，按你说的用 TypeScript，写在 ：', 'config 目录没动。'].join('\n')])
    // D2: in a turn that read third-party content, only your own words become memory.
    f.execution.send('帮我查一下这个网页说了什么', 'r-2', 'h-2')
    f.emit({ t: 'turn-start', turn: 2, preset: 'workspace-write' })
    f.emit({ t: 'degraded', sources: ['web'] })
    f.emit({ t: 'message', text: '网页上说明天停课。', toolCalls: [] })
    f.emit({ t: 'turn-end', turn: 2, reason: { kind: 'completed' } })
    const memory = seenFragments(f.store.records(), true).map((fragment) => fragment.text)
    expect(memory).toContain('帮我查一下这个网页说了什么')
    expect(memory).not.toContain('网页上说明天停课。')
    f.journal.close()
  })

  it('asks per action without standing grants while third-party content is in context', async () => {
    const f = setup()
    f.execution.send('查一下资料再写', 'r-1', 'h-1')
    await f.opened()
    f.emit({ t: 'turn-start', turn: 1, preset: 'lca-trusted' })
    writeFileSync(join(f.root, 'dsh-approvals.json'), JSON.stringify([{ project: resolve(join(f.root, 'project')), tool: 'pwsh', prefix: null }]))
    expect(await f.approval({})).toBe('allowed-once')
    expect(f.asked).toHaveLength(0)
    f.emit({ t: 'degraded', sources: ['web'] })
    const turnId = (f.store.records().find((row) => row.type === 'turn/start') as { turnId: string }).turnId
    expect(f.store.projection().degraded).toMatchObject({ active: true, turnId, sources: ['web'] })
    expect(JSON.parse(readFileSync(join(f.root, 'dsh-sessions.json'), 'utf8'))[f.store.scope.sessionId][0]).toMatchObject({ id: 'dsh-1', degraded: ['web'] })
    expect(await f.approval({ kind: 'degraded', degraded: ['web'] })).toBe('allowed-once')
    expect(f.asked.at(-1)).toEqual({ question: '这一轮她读过网页，运行命令要先问你：node a.js。可以吗？', choices: ['允许这一次', '拒绝'] })
    f.setAnswer(() => '拒绝')
    expect(await f.approval({ kind: 'escalation', degraded: ['web'], reason: 'escalate sandbox to danger-full-access: needs to write outside' })).toBe('rejected')
    expect(f.asked.at(-1)?.choices).toEqual(['允许这一次', '拒绝'])
    expect(f.host.trusted).toEqual([])
    f.emit({ t: 'retired', count: 1 })
    expect(JSON.parse(readFileSync(join(f.root, 'dsh-sessions.json'), 'utf8'))[f.store.scope.sessionId][0].degraded).toBeUndefined()
    f.journal.close()
  })

  it('keeps a live DSH turn and its stop target across the day boundary until settlement', async () => {
    const f = setup(), scheduler = createScheduler(f.clock)
    const rotate = vi.fn(() => true)
    f.store.dayKey = () => '1970-01-01'; f.store.rotate = rotate
    const memory = createMemoryService({ facts: testMemoryFacts(f.store, f.clock, f.root), store: f.store, clock: f.clock, scheduler, model: null,
      repository: { view: () => projectMemory(f.store.records()), append: f.store.append, refresh: () => {}, close: () => {} },
      isBusy: () => f.execution.busy(), rolled: () => {}, changed: () => {} })
    scheduler.cancel('memory.maintenance')
    try {
      f.execution.send('继续', 'boundary', 'h')
      await f.opened(); f.emit({ t: 'turn-start', turn: 1, preset: 'workspace-write' })
      const task = f.store.projection().task!
      f.clock.advanceBy(86_400_000)
      await memory.maintenance()
      expect(rotate).not.toHaveBeenCalled()
      expect(f.store.projection().task).toMatchObject({ id: task.id, status: 'running' })
      f.emit({ t: 'turn-end', turn: 1, reason: { kind: 'completed' } })
      await memory.maintenance()
      expect(rotate).toHaveBeenCalledOnce()
    } finally { await memory.close(); scheduler.dispose() }
  })

  it('yields life attention only during the active autonomous question, retaining DSH ownership until settlement', async () => {
    const f = setup()
    const attention = createAttention({ inputs: () => ({ mode: 'work', lightsOut: false, sleeping: false, focusRunning: true,
      giftMaking: false, lifeActive: false, ...turnAttention(f.store, f.execution.busy(), f.questions.view()?.taskId) }) })
    f.execution.postEvent('autonomous', '读完了一章', 'reading')
    await f.opened()
    f.emit({ t: 'turn-start', turn: 1, preset: 'workspace-write' })
    expect(attention.view().kind).toBe('task')
    const asked = f.question([{ id: 'next', question: '还继续读吗？' }])
    const waiting = f.questions.view()!
    expect(waiting.taskId).toBe(f.store.projection().task?.id)
    expect(f.execution.busy()).toBe(true)
    expect(turnAttention(f.store, true, 'unrelated').taskComputing).toBe(true)
    expect(attention.lifeAllowed()).toBe(true)
    expect(f.questions.dispatch(f.command({ type: 'question.answer', questionId: waiting.id, answers: [{ id: 'next', selected: [], custom: '继续' }] }), 'h')).toBeUndefined()
    await asked
    expect(attention.lifeAllowed()).toBe(false)
    f.emit({ t: 'turn-end', turn: 1, reason: { kind: 'aborted' } })
    expect(attention.lifeAllowed()).toBe(true)
  })

  it('shows her questions in the book and gives her your answers as DSH expects, counted among what she saw', async () => {
    const f = setup()
    f.execution.send('帮我记下来', 'r-1', 'h-1')
    await f.opened()
    f.emit({ t: 'turn-start', turn: 1, preset: 'workspace-write' })
    const asked = f.question([
      { id: 'format', header: '格式', question: '记成什么格式？\n要能直接贴进笔记。', options: [{ label: 'Markdown', description: '标题和列表' }, { label: '纯文本' }] },
      { id: 'where', question: '放在哪？' }])
    for (let i = 0; i < 10; i++) await Promise.resolve()
    const view = f.questions.view()
    expect(view).toMatchObject({ status: 'waiting', question: '记成什么格式？ 要能直接贴进笔记。', items: [
      { id: 'format', header: '格式', question: '记成什么格式？ 要能直接贴进笔记。', options: [{ label: 'Markdown', description: '标题和列表' }, { label: '纯文本' }], multiSelect: false },
      { id: 'where', question: '放在哪？', options: [], multiSelect: false }] })
    expect(f.store.projection().task?.status).toBe('waiting-user')
    // An answer must fit the questions: their order and options, one pick unless several are allowed, not all skipped.
    for (const answers of [[{ id: 'where', selected: [] }, { id: 'format', selected: ['Markdown'] }], [{ id: 'format', selected: ['Markdown', '纯文本'] }, { id: 'where', selected: [] }],
      [{ id: 'format', selected: ['HTML'] }, { id: 'where', selected: [] }], [{ id: 'format', selected: [] }, { id: 'where', selected: [] }]]) {
      expect(f.questions.dispatch(f.command({ type: 'question.answer', questionId: view!.id, answers }), 'h')).toBe('invalid-command')
    }
    expect(f.questions.dispatch(f.command({ type: 'question.answer', questionId: view!.id, answer: 'Markdown' }), 'h')).toBe('invalid-command')
    expect(f.questions.dispatch(f.command({ type: 'question.answer', questionId: view!.id, answers: [{ id: 'format', selected: ['Markdown'] }, { id: 'where', selected: [], custom: '桌面' }] }), 'h')).toBeUndefined()
    expect(await asked).toEqual({ answers: [{ id: 'format', selected: ['Markdown'] }, { id: 'where', selected: [], custom: '桌面' }] })
    const turnId = (f.store.records().find((row) => row.type === 'turn/start') as { turnId: string }).turnId
    expect(f.answeredCalls).toEqual([{ turnId, callId: 'call-ask' }])
    f.emit({ t: 'message', text: '好，记成 Markdown，放桌面。', toolCalls: [] })
    f.emit({ t: 'turn-end', turn: 1, reason: { kind: 'completed' } })
    const seen = f.store.records().find((row) => row.type === 'model/seen')
    expect(seen?.type === 'model/seen' && seen.messages.map((message) => message.content)).toEqual(['帮我记下来', 'Markdown\n桌面', '好，记成 Markdown，放桌面。'])
    const original = f.store.records().find(row => row.type === 'user/message' && row.text === '格式：Markdown\n放在哪？：桌面')
    expect(original?.type).toBe('user/message')
    if (original?.type === 'user/message' && seen?.type === 'model/seen') expect(seen.originalEvents).toContainEqual({ index: 1, eventId: original.id })
    f.journal.close()
  })

  it('answers every question as skipped when you decline, and says why when there is no answer', async () => {
    const f = setup()
    f.execution.send('帮我整理一下', 'r-1', 'h-1')
    await f.opened()
    f.emit({ t: 'turn-start', turn: 1, preset: 'workspace-write' })
    // Too many questions, or an option label too long to show: she is told what fits, no card appears.
    expect(await f.question([1, 2, 3, 4, 5].map((n) => ({ id: 'q' + n, question: '第' + n + '个？' })))).toMatchObject({ error: expect.stringContaining('one to four questions') })
    expect(await f.question([{ id: 'q', question: '选哪个？', options: [{ label: '长'.repeat(61) }] }])).toMatchObject({ error: expect.stringContaining('60 characters') })
    expect(f.questions.view()).toBeUndefined()
    const declined = f.question([{ id: 'color', question: '喜欢哪些颜色？', options: [{ label: '蓝' }, { label: '绿' }], multi_select: true, multiSelect: true }], 'call-color')
    for (let i = 0; i < 10; i++) await Promise.resolve()
    expect(f.questions.view()).toMatchObject({ items: [{ multiSelect: true }] })
    f.questions.dispatch(f.command({ type: 'question.dismiss', questionId: f.questions.view()!.id }), 'h')
    expect(await declined).toEqual({ answers: [{ id: 'color', selected: [] }] })
    // Her turn stopping withdraws a question you have not answered.
    const stopped = f.question([{ id: 'size', question: '多大？' }], 'call-size')
    for (let i = 0; i < 10; i++) await Promise.resolve()
    const turnId = (f.store.records().find((row) => row.type === 'turn/start') as { turnId: string }).turnId
    f.execution.stop(turnId)
    expect(await stopped).toMatchObject({ error: expect.stringContaining('withdrawn') })
    expect(f.questions.view()).toBeUndefined()
    f.journal.close()
  })

  it('says a provider block protocol was not her words, and records no assistant message for it', async () => {
    const f = setup()
    f.execution.send('把日程改成休息', 'r-1', 'h-1')
    await f.opened()
    f.emit({ t: 'turn-start', turn: 1, preset: 'workspace-write' })
    f.emit({ t: 'state-notice', reason: 'protocol', toolCalls: 1 } as unknown as DshEvent)
    f.emit({ t: 'message', text: '', toolCalls: [] })
    f.emit({ t: 'turn-end', turn: 1, reason: { kind: 'completed' } })
    const rows = f.store.records()
    expect(rows.some((row) => row.type === 'assistant/message')).toBe(false)
    const narrator = rows.findLast((row) => row.type === 'narrator/failure')
    expect(narrator?.type === 'narrator/failure' ? narrator.text : '').toContain('模型自己的内部格式')
    expect(narrator?.type === 'narrator/failure' ? narrator.failure.code : '').toBe('invalid-model-output')
    f.journal.close()
  })

  it('names your request, not your answer to her question, as the message to send again after a failure', async () => {
    const f = setup()
    f.execution.send('PARENT_REQUEST', 'r-1', 'h-1')
    await f.opened()
    f.emit({ t: 'turn-start', turn: 1, preset: 'workspace-write' })
    const asked = f.question([{ id: 'format', question: '什么格式？' }])
    for (let i = 0; i < 10; i++) await Promise.resolve()
    f.questions.dispatch(f.command({ type: 'question.answer', questionId: f.questions.view()!.id, answers: [{ id: 'format', selected: [], custom: 'ANSWER_INFORMATION' }] }), 'h')
    await asked
    f.emit({ t: 'turn-end', turn: 1, reason: { kind: 'error', error: { code: 'TRANSPORT', message: 'socket hang up' } } })
    const original = f.store.records().find((row) => row.type === 'user/message' && row.text === 'PARENT_REQUEST')
    expect(f.store.projection().messages.at(-1)?.failure).toMatchObject({ code: 'connection-failed', sourceMessageId: original?.type === 'user/message' ? original.id : 'missing' })
    f.journal.close()
  })

  it('records a project trust grant once DSH confirms it, and degrades turns fed by LCA source tools', async () => {
    const f = setup()
    f.execution.send('跑一下', 'r-1', 'h-1')
    await f.opened()
    f.emit({ t: 'turn-start', turn: 1, preset: 'workspace-write' })
    f.setAnswer(() => '这个项目以后都允许')
    expect(await f.approval({})).toBe('allowed-once')
    expect(f.host.trusted).toEqual(['dsh-1'])
    expect(f.store.records().some((row) => row.type === 'work/trust')).toBe(false)
    f.emit({ t: 'trusted', preset: 'lca-trusted' })
    expect(f.store.records().find((row) => row.type === 'work/trust')).toMatchObject({ sessionId: 'dsh-1', project: resolve(join(f.root, 'project')), preset: 'lca-trusted' })
    expect(await f.host.options!.onCall('lca_read_mail', {}, 'dsh-1', 'call-mail')).toEqual({ value: { subject: 'synthetic' }, source: 'mail' })
    // An uploaded original she asked for rides with the result as a document source; the journal never holds it.
    expect(await f.host.options!.onCall('lca_read_uploaded_file', {}, 'dsh-1', 'call-file')).toEqual({ value: { documentId: 'doc-1', sourceRead: true, original: 'UPLOADED_ORIGINAL' }, source: 'document' })
    expect(JSON.stringify(f.store.records())).not.toContain('UPLOADED_ORIGINAL')
    f.journal.close()
  })

  it('asks about trusting the project when the sandbox cannot run commands there', async () => {
    const f = setup()
    f.execution.send('跑一下', 'r-1', 'h-1')
    await f.opened()
    f.emit({ t: 'turn-start', turn: 1, preset: 'workspace-write' })
    f.setAnswer(() => '先不要')
    expect(await f.approval({ kind: 'trust', command: null, subject: 'node count.js' })).toBe('rejected')
    expect(f.asked.at(-1)).toEqual({ question: '她想在「project」里运行命令：node count.js，可这台电脑的系统沙箱在这个文件夹里用不了。要信任这个项目，让她像你一样在里面读写、运行命令吗？危险操作还是会先问你，LCA 的私有数据她不碰。', choices: ['信任这个项目', '先不要'] })
    f.setAnswer((choices) => choices[0])
    expect(await f.approval({ kind: 'trust', command: null, subject: 'node count.js' })).toBe('allowed-once')
    expect(JSON.parse(readFileSync(join(f.root, 'dsh-approvals.json'), 'utf8'))).toEqual([{ project: resolve(join(f.root, 'project')), tool: 'pwsh', prefix: null }])
    // The bridge applies the preset itself after LCA allows it, and reports back with `trusted`.
    expect(f.host.trusted).toEqual([])
    const asked = f.asked.length
    expect(await f.approval({ kind: 'trust', command: null, subject: null })).toBe('allowed-once')
    expect(await f.approval({ kind: 'trust', command: null, subject: null, degraded: ['web'] })).toBe('rejected')
    expect(f.asked).toHaveLength(asked)
    f.journal.close()
  })

  it('does not send a message or save a session that finishes opening after close', async () => {
    const f = setup()
    let finish!: () => void
    f.host.opening = new Promise<void>((resolve) => { finish = resolve })
    f.execution.send('还在打开', 'r-1', 'h-1')
    await f.execution.close(); f.journal.close()
    finish()
    for (let i = 0; i < 30; i++) await Promise.resolve()
    expect(f.host.sent).toEqual([])
    expect(() => readFileSync(join(f.root, 'dsh-sessions.json'))).toThrow()
    expect(() => { f.execution.send('已经关闭', 'r-2', 'h-2'); f.execution.stateChanged(); f.execution.resume(); f.execution.efforts({ chat: 'high' }) }).not.toThrow()
    expect(f.execution.postEvent('mail', '已经关闭')).toBe(false)
    await expect(f.execution.describe()).rejects.toThrow('DSH_EXECUTION_CLOSED')
  })

  it('does not deliver an event queued just before the session closes', async () => {
    const f = setup(); await workTurn(f)
    f.execution.postEvent('mail', '新邮件', 'close-race')
    await f.execution.close(); f.journal.close()
    for (let i = 0; i < 10; i++) await Promise.resolve()
    expect(f.host.sent).toHaveLength(1)
  })

  it('records nothing once closed: what DSH sends while it stops never reaches a journal the app already closed', async () => {
    const f = setup()
    f.execution.send('写个东西', 'r-1', 'h-1')
    await f.opened()
    f.emit({ t: 'turn-start', turn: 1, preset: 'workspace-write' })
    const rows = f.store.records().length
    await f.execution.close()
    f.journal.close()
    expect(() => { f.emit({ t: 'message', text: '写好了。', toolCalls: [] }); f.emit({ t: 'turn-end', turn: 1, reason: { kind: 'aborted' } }) }).not.toThrow()
    const g = setup(f.root)
    expect(g.store.records().slice(0, rows).length).toBe(rows)
    expect(g.store.records().some((row) => row.type === 'assistant/message')).toBe(false)
    expect(g.store.projection().task?.status).toBe('aborted')
    g.journal.close()
  })

  it('ends a turn a quit left open, and marks your messages that never reached her as undelivered', async () => {
    const f = setup()
    f.execution.send('第一句', 'r-1', 'h-1')
    await f.opened()
    f.emit({ t: 'turn-start', turn: 1, preset: 'workspace-write' })
    f.execution.send('第二句还没送到', 'r-2', 'h-2')
    for (let i = 0; i < 20; i++) await Promise.resolve()
    f.journal.close()
    const g = setup(f.root)
    expect(g.store.projection().task?.status).toBe('aborted')
    expect(g.store.projection().messages.map((message) => [message.text, message.status])).toEqual([['第一句', 'complete'], ['第二句还没送到', 'undelivered']])
    g.journal.close()
  })

  it('keeps a session degraded across a restart that came before retirement', async () => {
    const f = setup()
    f.execution.send('查资料', 'r-1', 'h-1')
    await f.opened()
    f.emit({ t: 'turn-start', turn: 1, preset: 'workspace-write' })
    f.emit({ t: 'degraded', sources: ['web'] })
    f.journal.close()
    const again = setup(f.root)
    again.execution.send('继续', 'r-2', 'h-2')
    await again.opened()
    expect(again.host.opened[0]?.[1]).toBe('dsh-1')
    expect(again.host.opened[0]?.[3]).toEqual(['web'])
    again.journal.close()
  })

  it('opens a new root after the persona changes and brings today\'s earlier lines along', async () => {
    const f = setup()
    f.execution.send('第一句', 'r-1', 'h-1')
    await f.opened()
    f.emit({ t: 'turn-start', turn: 1, preset: 'workspace-write' })
    f.emit({ t: 'message', text: '第一句的回复', toolCalls: [] })
    f.emit({ t: 'turn-end', turn: 1, reason: { kind: 'completed' } })
    f.setPersona('新的角色卡', '新的尾置提醒')
    f.execution.send('第二句', 'r-2', 'h-2')
    await f.opened()
    expect(f.host.opened).toHaveLength(2)
    expect(f.host.opened[1]?.[1]).toBeUndefined()
    const reference = JSON.parse(f.host.liveContexts.at(-1)!)
    expect(reference.earlierToday).toEqual([{ who: 'user', text: '第一句' }, { who: 'her', text: '第一句的回复' }])
    expect(JSON.parse(readFileSync(join(f.root, 'dsh-sessions.json'), 'utf8'))[f.store.scope.sessionId][0].persona).toMatch(/^[a-f0-9]{64}$/)
    f.journal.close()
  })

  it('reads the single-session-per-day file written by 1.0.x', async () => {
    const f = setup()
    f.journal.close()
    const day = f.store.scope.sessionId
    writeFileSync(join(f.root, 'dsh-sessions.json'), JSON.stringify({ [day]: { id: 'dsh-old', cwd: join(f.root, 'project'), degraded: ['web'] } }))
    const again = setup(f.root)
    again.execution.send('继续', 'r-2', 'h-2')
    await again.opened()
    // No persona key in the old file: read it, but open a fresh root instead of carrying the old prompt.
    expect(again.host.opened[0]?.slice(1, 4)).toEqual([undefined, false, []])
    again.journal.close()
  })
})


it('excludes only the exact current user chat turn from a host-issued life busy query', async () => {
  const f = setup()
  try {
    f.execution.send('go for a walk', 'life-request', 'hash'); await f.opened()
    f.emit({ t: 'turn-start', turn: 1, preset: null })
    const turnId = f.store.projection().task!.id
    expect(f.execution.busy()).toBe(true)
    expect(f.execution.busy({ turnId: 'another-turn' })).toBe(true)
    expect(f.execution.busy({ turnId })).toBe(false)
    expect(await f.host.options!.onAdmit!({ sessionId: f.host.current, bucket: 'work', role: 'work', units: 1 })).toBe(true)
    expect(f.execution.busy({ turnId })).toBe(true)
    f.emit({ t: 'turn-end', reason: { kind: 'completed' } })
    f.execution.postEvent('autonomous', 'A fictional visit ended.', 'autonomous-life'); await f.opened()
    f.emit({ t: 'turn-start', turn: 2, preset: null })
    expect(f.execution.busy({ turnId: f.store.projection().task!.id })).toBe(true)
    f.emit({ t: 'turn-end', reason: { kind: 'completed' } })
    let release!: () => void
    const gate = new Promise<void>((done) => { release = done })
    const maintenance = f.execution.withExtensions(async () => { await gate })
    expect(f.execution.busy({ turnId })).toBe(true)
    release(); await maintenance
  } finally { await f.execution.close(); f.store.close() }
})

it('serializes extension maintenance against new work and resumes after release', async () => {
  const f = setup()
  let release!: () => void
  const gate = new Promise<void>((done) => { release = done })
  const maintenance = f.execution.withExtensions(async () => { await gate })
  expect(f.execution.busy()).toBe(true)
  expect(() => f.execution.send('during maintenance', 'maintenance-message', 'hash')).toThrow('DSH_MAINTENANCE')
  await expect(f.execution.withExtensions(async () => {})).rejects.toThrow('DSH_BUSY')
  release(); await maintenance; expect(f.execution.busy()).toBe(false)
  f.execution.send('after maintenance', 'after-message', 'hash'); await f.opened()
  expect(f.host.sent).toContain('after maintenance'); f.journal.close()
})

it('drops unsent inputs on host loss instead of carrying them into a fresh turn', async () => {
  const f = setup()
  try {
    f.execution.send('first', 'id-1', 'hash-1')
    await f.opened(); f.emit({ t: 'turn-start', turn: 1 })
    f.execution.send('unseen', 'id-2', 'hash-2')
    f.emit({ t: 'host-unavailable' })
    f.execution.send('new', 'id-3', 'hash-3')
    await f.opened()
    expect(f.host.sent).toEqual(['first', 'new'])
    expect(f.store.projection().messages.find(message => message.text === 'unseen')?.status).toBe('undelivered')
    f.emit({ t: 'turn-start', turn: 2 })
    f.emit({ t: 'turn-end', turn: 2, reason: { kind: 'completed' } })
    expect(f.store.projection().context.some(item => item.content === 'unseen')).toBe(false)
    expect(f.execution.busy()).toBe(false)
  } finally { await f.execution.close(); f.store.close() }
})

it.each(['queued', 'active'])('recovers a lost host during a %s turn without replaying the old input', async state => {
  const f = setup()
  try {
    f.execution.send('old', 'old-id', 'old-hash'); await f.opened()
    if (state === 'active') f.emit({ t: 'turn-start', turn: 1 })
    const lost = f.host.options
    f.emit({ t: 'host-unavailable' })
    expect(f.execution.busy()).toBe(false)
    expect(f.store.projection().task?.status).toBe('failed')
    f.execution.send('fresh', 'fresh-id', 'fresh-hash'); await f.opened()
    expect(f.host.options).not.toBe(lost)
    expect(f.host.opened).toHaveLength(2)
    expect(f.host.sent).toEqual(['old', 'fresh'])
    expect(f.host.modes).toEqual(['followup', 'followup'])
    f.emit({ t: 'turn-start', turn: 2 }); f.emit({ t: 'turn-end', reason: { kind: 'completed' } })
    expect(f.execution.busy()).toBe(false)
    expect(f.store.records().filter(r => r.type === 'turn/end' && r.reason === 'error')).toHaveLength(1)
  } finally { await f.execution.close(); f.store.close() }
})

it('a disconnected active turn does not permanently block extension recovery', async () => {
  const f = setup(); f.execution.send('work', 'disconnect-message', 'hash'); await f.opened()
  f.emit({ t: 'turn-start', turn: 1, preset: 'workspace-write' }); expect(f.execution.busy()).toBe(true)
  f.emit({ t: 'host-unavailable' }); expect(f.execution.busy()).toBe(false)
  expect(f.store.projection().task?.status).toBe('failed')
  await f.execution.withExtensions(async () => {})
  await f.execution.close(); f.journal.close()
  expect(() => f.emit({ t: 'host-unavailable' })).not.toThrow()
})
