import { mkdtempSync, writeFileSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { describe, expect, it, vi } from 'vitest'
import type { CandidateView, MessageView } from '../../src/shared'
import { createManualClock } from '../../src/main/clock'
import { dialogueIdentity, openAuthorityReceipts, speakerInput, type Participant } from '../../src/main/world/authority'
import { disputedEvent, scheduleConflict } from '../../src/main/world/schedule-truth'
import { digest } from '../../src/main/life/ledger'

const root = () => mkdtempSync(join(tmpdir(), 'lca-authority-unit-'))
const clock = createManualClock(Date.parse('2026-01-05T10:00:00+08:00'))
const event: CandidateView = { id: 'campus-one', kind: 'event', title: '光谱讲座', eventStartIso: '2026-01-05T15:00:00+08:00',
  locationText: '棕榈厅', sourceLabel: 'user only', deadlineIso: null, revision: 2, createdAtMs: clock.nowMs(),
  plannedCompletionIso: null, source: 'fake', status: 'candidate', evidenceRef: 'not-visible' }
const visitor: Participant = `person:${digest('visitor')}`
const second: Participant = `person:${digest('other-visitor')}`
const step = { book: 'first', session: 'one', revision: 'source-14', route: 'approved-provider', device: 'desk',
  requester: 'writer', actor: 'taozi', recipient: 'writer', target: 'version-1', kind: 'preview' as const }

describe('separate the speaker, requester, writer, and visibility before the model', () => {
  it('does not turn a label, empty seat or unsupported relay into identity', () => {
    expect(dialogueIdentity('叶子' as Participant, 'reply')).toBeNull()
    expect(dialogueIdentity('person:short', 'reply')).toBeNull()
    expect(dialogueIdentity('taozi', 'relay')).toBeNull()
    expect(dialogueIdentity(visitor, 'relay')).toEqual({ requester: visitor, speaker: 'taozi', topic: 'relay', recipient: 'writer' })
  })
  it.each(['details', 'busy', 'none'] as const)('restricts the selected speaker to %s and a single grounded fact', knowledge => {
    const access = { candidate: event, knowledge }
    const body = JSON.parse(speakerInput(dialogueIdentity('taozi', 'invite')!, access, '误选'))
    expect(body.speaker).toBe('桃子')
    expect(body.known).toEqual(knowledge === 'details' ? { title: '光谱讲座', start: event.eventStartIso, place: '棕榈厅' }
      : knowledge === 'busy' ? '对方已有安排' : undefined)
    expect(JSON.stringify(body)).not.toMatch(/campus-one|user only|not-visible|revision|deadline/)
    for (const actor of [visitor, second]) for (const topic of ['reply', 'relay', 'invite'] as const) {
      const result = speakerInput(dialogueIdentity(actor, topic)!, access, '叶子')
      expect(result).not.toMatch(/光谱|棕榈|known|安排|原文|person:|campus-one|user only|not-visible|revision|deadline/)
      expect(JSON.parse(result).recipient).toBe('书写者')
    }
    expect(speakerInput(dialogueIdentity(visitor, 'relay')!, access, '叶子', 'PRIVATE_ONLY_HISTORY')).not.toContain('PRIVATE_ONLY')
  })
  it('does not disclose an ignored, withdrawn or historical candidate', () => {
    for (const patch of [{ readOnly: true }, { status: 'ignored' as const }, { eventStartIso: undefined }]) {
      expect(speakerInput(dialogueIdentity('taozi', 'invite')!, { knowledge: 'details', candidate: { ...event, ...patch } }, '桃子'))
        .not.toMatch(/known|光谱|棕榈/)
    }
  })
})

describe('one host decision never transfers to a different user, file, tool or execution', () => {
  it.each(['book', 'session', 'revision', 'route', 'device', 'actor', 'recipient', 'requester', 'target', 'kind'] as const)(
    'invalidates the pending preview on change of %s', field => {
      const log = openAuthorityReceipts(root(), clock)
      const live = { ...step }
      const permission = log.admit(step, () => live)!
      Object.assign(live, { [field]: 'replaced' })
      expect(permission.issue()).toBe(false)
      Object.assign(live, step)
      expect(permission.issue()).toBe(false)
      expect(log.state(permission.operation)).toBe('stopped')
    })
  it('refuses impersonation and delegation before issuing an operation', () => {
    const log = openAuthorityReceipts(root(), clock)
    for (const patch of [{ actor: visitor }, { actor: second }, { requester: visitor }, { requester: 'taozi' },
      { actor: '同名人物' }, { recipient: visitor }, { session: '' }, { target: '' }, { route: '' }]) {
      const attempt = { ...step, ...patch }
      expect(log.admit(attempt, () => attempt)).toBeNull()
    }
    expect(log.admit(step, () => null)).toBeNull()
  })
  it('detects file substitution even at equal length, and stops on revocation or expiry', () => {
    const dir = root(), path = join(dir, 'copy.txt'), now = createManualClock(500)
    const log = openAuthorityReceipts(dir, now)
    writeFileSync(path, 'alpha')
    const current = () => ({ ...step, target: digest(readFileSync(path)) })
    const original = current()
    const open = () => log.admit(original, current)!
    const pending = open()
    writeFileSync(path, 'bravo')
    expect(pending.issue()).toBe(false)
    writeFileSync(path, 'alpha')
    expect(pending.issue()).toBe(false)
    const cancelled = open()
    cancelled.stop()
    expect(cancelled.issue()).toBe(false)
    const expired = open()
    now.advanceBy(60_000)
    expect(expired.issue()).toBe(false)
    const issued = open()
    expect(issued.issue()).toBe(true)
    writeFileSync(path, 'bravo')
    expect(issued.finish('delivered')).toBe(false)
    expect(log.state(issued.operation)).toBe('withheld')
  })
  it('charges only once across a lost local result and restart, and allows read-only reconciliation by the original id', () => {
    const dir = root(), output = join(dir, 'only-once.txt')
    const log = openAuthorityReceipts(dir, clock)
    const decide = () => log.admit(step, () => step)!
    const unsent = decide(), issued = decide()
    const charge = vi.fn(), action = vi.fn(() => writeFileSync(output, 'local test receipt', { flag: 'wx' }))
    if (issued.issue()) { charge(); action() }
    expect(issued.issue()).toBe(false)
    const restarted = openAuthorityReceipts(dir, clock)
    expect(restarted.state(unsent.operation)).toBe('stopped')
    expect(restarted.state(issued.operation)).toBe('unknown')
    const receipt = { operation: issued.operation, result: 'delivered' as const }
    expect(restarted.reconcile(issued.operation, { ...step, book: 'unrelated' }, receipt)).toBe(false)
    expect(restarted.reconcile(issued.operation, step, { ...receipt, operation: unsent.operation })).toBe(false)
    expect(readFileSync(output, 'utf8')).toBe('local test receipt')
    expect(restarted.reconcile(issued.operation, step, receipt)).toBe(true)
    expect(restarted.reconcile(issued.operation, step, receipt)).toBe(false)
    expect(openAuthorityReceipts(dir, clock).state(receipt.operation)).toBe('delivered')
    expect(charge).toHaveBeenCalledOnce()
    expect(action).toHaveBeenCalledOnce()
    for (const name of readdirSync(dir).filter(name => name.endsWith('.jsonl'))) {
      expect(readFileSync(join(dir, name), 'utf8')).not.toMatch(/only-once|receipt text|approved-provider|taozi|source-14|version-1/)
    }
  })
  it('cannot promote a refused action or a mutable approval into a successful receipt', () => {
    const dir = root(), log = openAuthorityReceipts(dir, clock), bound = { ...step }
    const ticket = log.admit(bound, () => bound)!
    bound.actor = visitor
    expect(ticket.issue()).toBe(false)
    const denied = log.admit(step, () => step)!
    expect(denied.issue()).toBe(true)
    expect(denied.finish('denied')).toBe(true)
    expect(denied.finish('delivered')).toBe(false)
    expect(log.reconcile(denied.operation, step, { operation: denied.operation, result: 'delivered' })).toBe(false)
  })
})

describe('source owned by the book user', () => {
  const message: MessageView = { id: 'msg', text: '讲座取消了，下午陪我吧。', role: 'assistant', status: 'complete', createdAtMs: clock.nowMs() }
  it.each(['讲座取消了', '今天的光谱讲座改期啦', '取消了今天的讲座', '光谱讲座不用去了', '讲座停办了'])('flags a conflict without cancelling: %s', text => {
    expect(scheduleConflict([{ ...message, text }], [event], clock)).toEqual({ messageId: 'msg', candidateId: 'campus-one', revision: 2 })
    expect(event.status).toBe('candidate')
  })
  it.each(['讲座没有取消。', '讲座并没有改期。', '讲座不会被推迟。', '光谱讲座取消报名的截止时间是什么？',
    '讲座取消报名的截止时间是今天。', '讲座照常举办，今天不用去了。', '讲座取消了吗', '讲座取消了吗？', '如果讲座取消就去吧。', '我想约你去图书馆。', '讲座照常，我取消了我的邀请。', '别取消讲座'])('does not claim a contradiction: %s', text => {
    expect(disputedEvent(text, [event], clock)).toBeUndefined()
  })
  it('distinguishes tentative, withdrawn and expired sources and does not pick an arbitrary lecture', () => {
    expect(disputedEvent('讲座取消了', [event, { ...event, title: '文学讲座' }], clock)).toBeUndefined()
    expect(disputedEvent('光谱讲座取消了', [event, { ...event, id: 'other', title: '光谱讲座' }], clock)).toBeUndefined()
    for (const row of [{ ...event, status: 'ignored' as const }, { ...event, readOnly: true },
      { ...event, eventStartIso: '2025-01-05T15:00:00+08:00' }]) expect(scheduleConflict([message], [row], clock)).toBeUndefined()
    for (const m of [{ ...message, role: 'user' as const }, { ...message, status: 'undelivered' as const },
      { ...message, withdrawn: true }, { ...message, createdAtMs: message.createdAtMs - 1 }]) expect(scheduleConflict([m], [event], clock)).toBeUndefined()
  })
})
