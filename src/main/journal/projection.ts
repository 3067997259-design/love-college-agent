import type { ActivityView, DegradedView, InteractionMode, MessageView, OnboardingView, PomodoroView, Scope, TaskView } from '../../shared'
import { initialOnboarding } from '../onboarding/schema'
import { idleTimer, normalizePomodoro } from '../pomodoro/schema'
import type { ContextMessage, JournalRecord } from './schema'
import { projectFailure } from '../harness/failure'
import { continuationPolicy } from '../recontinue/policy'

/** Projection mutates checkpoints while replaying; the public view exposes them as readonly. */

export interface SessionProjection {
  scope: Scope
  lastSeq: number
  mode: InteractionMode
  lightsOut: boolean
  sleeping: boolean
  onboarding: OnboardingView
  messages: MessageView[]
  activities: ActivityView[]
  task: TaskView | null
  /** D2: non-null while the running turn contained third-party originals. */
  degraded: DegradedView | null
  evidenceSeqs: number[]
  context: ContextMessage[]
  contextEntries: { seq: number; message: ContextMessage }[]
  lastModelContext?: ContextMessage[]
  requests: { requestId: string; commandHash: string }[]
  pomodoro: PomodoroView
  pomodoroPause: 'manual' | 'lights' | null
  pomodoroEvents: { id: string; text: string }[]
  pendingEvents: { id: string; source: 'pomodoro' | 'mail' | 'document' | 'work'; text: string }[]
}

/** Raw tool data is deliberately absent from both UI and model projections. */
export function projectJournal(records: readonly JournalRecord[]): SessionProjection {
  const header = records[0]
  if (!header || header.type !== 'session/header') throw new Error('JOURNAL_HEADER_REQUIRED')
  const result: SessionProjection = { scope: { userId: header.userId, characterId: header.characterId, sessionId: header.sessionId },
    lastSeq: 0, mode: 'rest', lightsOut: false, sleeping: false, onboarding: initialOnboarding(), messages: [], activities: [], task: null, degraded: null, evidenceSeqs: [], context: [], contextEntries: [], requests: [], pomodoro: idleTimer(), pomodoroPause: null, pomodoroEvents: [], pendingEvents: [] }
  const context: { seq: number; order?: number; message: ContextMessage }[] = []
  const policy = continuationPolicy(records)
  const withdrawn = (seq: number) => policy.withdrawn(header.sessionId, seq)
  const compacted = records.filter((record) => record.type === 'context/compact')
  const inbox = new Map<string, ContextMessage>()
  const pendingEvents = new Map<string, SessionProjection['pendingEvents'][number]>()
  const heldMessages: MessageView[] = []
  // Approvals are LCA asking on her behalf (DSH permissions): the book shows them, and the chosen answer, apart from speech.
  const approvals = new Set<string>()
  const quiet = () => result.mode === 'quiet' || result.pomodoro.phase === 'focus' || result.lightsOut || result.sleeping
  const release = () => { if (!quiet()) { result.messages.push(...heldMessages.splice(0)); result.messages.sort((a, b) => a.createdAtMs - b.createdAtMs) } }
  for (const record of records) {
    result.lastSeq = record.seq
    if ('requestId' in record && 'commandHash' in record && record.requestId && record.commandHash) result.requests.push({ requestId: record.requestId, commandHash: record.commandHash })
    switch (record.type) {
      case 'session/carry':
        result.onboarding = record.onboarding ?? initialOnboarding()
        result.mode = record.mode; result.lightsOut = record.lightsOut; result.sleeping = record.sleeping ?? false; result.pomodoro = normalizePomodoro(record.pomodoro)
        result.pomodoroPause = record.pomodoroPause
        // The journal shares cached carry records across replays. Only the projection owns this accumulator.
        result.pomodoroEvents = record.pomodoroEvents.map(event => ({ ...event }))
        for (const event of record.pendingEvents ?? []) { pendingEvents.set(event.id, event); inbox.set(event.id, { role: 'user', content: JSON.stringify({ source: event.source, facts: event.text }) }) }
        break
      case 'companion/mode': result.mode = record.mode; release(); break
      case 'companion/lights': result.lightsOut = record.lightsOut; release(); break
      case 'companion/sleep': result.sleeping = record.sleeping; release(); break
      case 'onboarding/state': result.onboarding = structuredClone(record.view); break
      case 'pomodoro/state':
        result.pomodoro = normalizePomodoro(record.view); result.pomodoroPause = record.pauseReason
        if (record.mode) result.mode = record.mode
        release()
        if (record.event) result.pomodoroEvents.push({ ...record.event })
        break
      case 'user/message':
        if (withdrawn(record.seq)) break
        result.messages.push({ id: record.id, role: 'user', text: record.text, createdAtMs: record.atMs, status: 'complete' })
        inbox.set(record.id, { role: 'user', content: record.text })
        break
      case 'inbox/event':
        if (withdrawn(record.seq)) break
        inbox.set(record.id, { role: 'user', content: JSON.stringify({ source: record.source, facts: record.text }) })
        if (record.source !== 'autonomous') pendingEvents.set(record.id, { id: record.id, source: record.source, text: record.text })
        break
      case 'inbox/drain':
        for (const id of record.ids) { const message = inbox.get(id); if (message) { context.push({ seq: record.seq, message }); inbox.delete(id) }; pendingEvents.delete(id) }
        break
      case 'inbox/drop':
        for (const id of record.ids) { inbox.delete(id); pendingEvents.delete(id); const message = result.messages.find((item) => item.id === id); if (message) message.status = 'undelivered' }
        break
      case 'assistant/message':
        if (withdrawn(record.seq)) break
        if (record.text) (record.delivery === 'rest' && quiet() ? heldMessages : result.messages).push({ id: record.id, role: 'assistant', text: record.text, createdAtMs: record.atMs, status: record.status, ...(record.displayOnly && approvals.has(record.id) ? { kind: 'approval' as const } : {}) })
        if (!record.displayOnly) context.push({ seq: record.seq, message: { role: 'assistant', content: record.text, ...(record.toolCalls?.length ? { toolCalls: record.toolCalls } : {}) } }); break
      case 'reply/feedback': {
        const target = result.messages.find(message => message.id === record.messageId) ?? heldMessages.find(message => message.id === record.messageId)
        if (target && target.role === 'assistant' && !target.kind) target.feedback = record.verdict
        break
      }
      case 'narrator/failure':
        if (withdrawn(record.seq)) break
        (record.delivery === 'rest' && quiet() ? heldMessages : result.messages).push({ id: record.id, role: 'narrator', text: record.text, createdAtMs: record.atMs, status: 'complete', failure: projectFailure(records, record.failure, record.seq) }); break
      case 'question/requested':
        if (record.approval) approvals.add(record.id)
        if (result.task?.id === record.turnId && result.task.status === 'running') result.task.status = 'waiting-user'; break
      case 'question/answered': {
        const answer = approvals.has(record.id) ? result.messages.find((message) => message.id === record.answerMessageId) : undefined
        if (answer) answer.kind = 'approval-answer'
      }
      // falls through
      case 'question/closed': if (result.task?.id === record.turnId && result.task.status === 'waiting-user') result.task.status = 'running'; break
      case 'flow/command':
        if (record.turnId && result.task?.id === record.turnId) {
          if (record.status === 'awaiting-approval' && result.task.status === 'running') result.task.status = 'waiting-user'
          else if (record.status !== 'preparing' && result.task.status === 'waiting-user') result.task.status = 'running'
        }
        break
      case 'turn/start': result.task = { id: record.turnId, status: 'running', steps: [] }; break
      case 'turn/degraded': result.degraded = { active: true, turnId: record.turnId, sources: record.sources }; break
      case 'turn/cancelling': if (result.task?.id === record.turnId) result.task.status = 'cancelling'; break
      case 'turn/paused': if (result.task?.id === record.turnId) result.task.status = 'waiting-user'; break
      case 'turn/resumed': if (result.task?.id === record.turnId) result.task.status = 'running'; break
      case 'turn/end':
        if (result.degraded?.turnId === record.turnId) result.degraded = null
        if (result.task?.id === record.turnId) result.task = { ...result.task,
          status: record.reason === 'completed' ? 'completed' : record.reason === 'aborted' ? 'aborted' : 'failed', ...(record.error ? { error: record.error } : {}) }
        for (const activity of result.activities) if (activity.taskId === record.turnId && activity.status === 'running') activity.status = record.reason === 'aborted' ? 'cancelled' : 'unknown'
        break
      case 'plan/update': if (result.task?.id === record.turnId) result.task.steps = record.steps; break
      case 'tool/call': result.activities.push({ id: record.callId, taskId: record.turnId, toolCallId: record.callId, templateId: record.templateId, status: 'running', fields: {}, startedAtMs: record.atMs }); break
      // DSH work rows are display only: results stay in DSH's session, never in LCA's model context.
      case 'work/activity': {
        const activity = result.activities.find((item) => item.toolCallId === record.callId && item.taskId === record.turnId)
        // A step handed to the work model never ran: it leaves the book's activity rows.
        if (record.status === 'handed-off') { if (activity) result.activities.splice(result.activities.indexOf(activity), 1) }
        else if (activity) activity.status = record.status
        else result.activities.push({ id: record.callId, taskId: record.turnId, toolCallId: record.callId, templateId: record.templateId, status: record.status, fields: {}, startedAtMs: record.atMs })
        break
      }
      case 'tool/result': {
        const activity = result.activities.find((item) => item.toolCallId === record.callId && item.taskId === record.turnId)
        if (activity) {
          const detail = record.visible && typeof record.visible === 'object' && !Array.isArray(record.visible) ? record.visible : {}
          activity.status = record.ok ? 'completed' : detail.error === 'cancelled' ? 'cancelled' : detail.execution === 'unknown' ? 'unknown' : 'failed'
          activity.fields = record.fields ?? {}
        }
        result.evidenceSeqs.push(record.seq)
        context.push({ seq: record.seq, message: { role: 'tool', content: JSON.stringify(record.visible), toolCallId: record.callId, ...(record.ok && record.imageRefs?.length ? { imageRefs: record.imageRefs } : {}) } }); break
      }
      case 'context/inject': context.push({ seq: record.seq, message: { role: 'system', content: record.text } }); break
      case 'context/compact': context.push({ seq: record.seq, order: record.fromSeq - 0.5, message: { role: 'system', content: record.summary } }); break
      case 'model/seen': if (!withdrawn(record.seq)) result.lastModelContext = record.messages; break
    }
  }
  // Compact changes only model context. Chat history and all source events remain intact.
  result.contextEntries = context.filter((entry) => !withdrawn(entry.seq) && !compacted.some((range) => !withdrawn(range.seq) && entry.seq >= range.fromSeq && entry.seq <= range.toSeq)).sort((a, b) => (a.order ?? a.seq) - (b.order ?? b.seq)).map(({ seq, message }) => ({ seq, message }))
  result.context = result.contextEntries.map((entry) => entry.message)
  result.pendingEvents = [...pendingEvents.values()]
  return result
}
